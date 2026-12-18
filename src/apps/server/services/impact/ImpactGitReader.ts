import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { AppText } from '../../../i18n/AppText.ts';
import { IMPACT_WARNING_CODE } from '@attestkern/app-contracts';
import type { ImpactWarning } from '@attestkern/app-contracts';
import { DeliveryGit } from '../delivery/DeliveryGit.ts';
import { GIT } from '../GitCommand.ts';
import { AppError } from '../../runtime/AppError.ts';

/** 只读 Git 读取结果：提交范围差异 + 工作区脏状态告警。 */
export interface ImpactGitDiff {
  readonly base: string;
  readonly head: string;
  readonly entries: readonly { readonly path: string; readonly status: string; readonly oldPath?: string }[];
  readonly warnings: ImpactWarning[];
}

/**
 * 影响分析的只读 Git 边界：
 *  - 只运行 `rev-parse` / `diff --name-status --find-renames -z` / `status --porcelain`；
 *  - 不写 index、不 checkout、不 commit；
 *  - 仅接受当前仓库根，ref 只接受 HEAD 或 40–64 位提交哈希。
 */
export class ImpactGitReader {
  /** Git 只读命令禁止可选锁与索引刷新（防止 `status` 回写 `.git/index`）。 */
  private static readonly READ_ONLY_ENV: NodeJS.ProcessEnv = { GIT_OPTIONAL_LOCKS: '0' };

  public constructor(private readonly git: DeliveryGit) {}

  /** 解析并核对当前仓库根；请求仓库与当前根不一致时拒绝。 */
  public async root(workspaceRoot: string, repoOverride: string | undefined): Promise<string> {
    const root = await this.git.root(workspaceRoot);
    const normalized = process.platform === 'win32' ? root.toLowerCase() : root;
    if (repoOverride !== undefined) {
      const requested = process.platform === 'win32' ? repoOverride.toLowerCase() : repoOverride;
      if (requested !== normalized) {
        throw AppError.conflict(AppText.t('当前项目已变化，请刷新影响分析'));
      }
    }
    return root;
  }

  /** 读取 base..head 差异（名字与状态，不含文件内容；`-z` 保留原样路径，避免非 ASCII 转义）。 */
  public async diff(root: string, baseInput: string, headInput: string): Promise<ImpactGitDiff> {
    const base = await this.commit(root, baseInput);
    const head = await this.commit(root, headInput);
    const warnings: ImpactWarning[] = [];
    const ancestor = await this.isAncestor(root, base, head);
    if (!ancestor) warnings.push({ code: IMPACT_WARNING_CODE.nonAncestor });
    const nameStatus = await this.git.run(
      root,
      [GIT.diff, '--name-status', '--find-renames', '-z', base, head],
      undefined,
      ImpactGitReader.READ_ONLY_ENV,
      true,
    );
    const entries = this.parseNameStatus(nameStatus);
    const dirty = await this.readOnly(root, [GIT.status, '--porcelain']);
    if (dirty.trim() !== '') warnings.push({ code: IMPACT_WARNING_CODE.uncommittedChanges });
    return { base, head, entries, warnings };
  }

  /** 当前仓库根是否仍是可用的 Git 工作树（只检查目录与 `.git`，不写盘）。 */
  public exists(root: string): boolean {
    return existsSync(root) && existsSync(join(root, '.git'));
  }

  /** 读取当前 HEAD 提交哈希（用于 stale 判定）。 */
  public async head(root: string): Promise<string | undefined> {
    try {
      return await this.commit(root, 'HEAD');
    } catch {
      return undefined;
    }
  }

  /** 判断提交是否落在解析后的 `base..head` 范围内（只读 ancestry 检查）。 */
  public async isCommitInRange(root: string, base: string, head: string, commit: string): Promise<boolean> {
    if (!/^[a-f0-9]{40,64}$/u.test(commit) || commit === base) return false;
    try {
      const type = await this.readOnly(root, [GIT.catFile, '-t', commit]);
      if (type !== 'commit') return false;
    } catch {
      return false;
    }
    if (!(await this.isAncestor(root, base, commit))) return false;
    return this.isAncestor(root, commit, head);
  }

  /** 解析 `git diff --name-status -z`：`<status>\0<path>\0`，rename/copy 为 `<status>\0<old>\0<new>\0`。 */
  private parseNameStatus(raw: string): { path: string; status: string; oldPath?: string }[] {
    const tokens = raw.split('\0');
    if (tokens.at(-1) === '') tokens.pop();
    const entries: { path: string; status: string; oldPath?: string }[] = [];
    let index = 0;
    while (index < tokens.length) {
      const status = tokens[index++] ?? '';
      if (!/^[A-Z][0-9]*$/u.test(status)) {
        throw new AppError({
          code: 'internal',
          effect: 'none',
          message: AppText.t('Git 差异输出格式无效'),
        });
      }
      const letter = status.charAt(0);
      const renames = letter === 'R' || letter === 'C';
      const first = tokens[index++];
      if (first === undefined) {
        throw new AppError({
          code: 'internal',
          effect: 'none',
          message: AppText.t('Git 差异输出格式无效'),
        });
      }
      if (renames) {
        const second = tokens[index++];
        if (second === undefined) {
          throw new AppError({
            code: 'internal',
            effect: 'none',
            message: AppText.t('Git 差异输出格式无效'),
          });
        }
        entries.push({ status, path: second, ...(letter === 'R' ? { oldPath: first } : {}) });
      } else {
        entries.push({ status, path: first });
      }
    }
    return entries;
  }

  private async commit(root: string, ref: string): Promise<string> {
    if (ref !== 'HEAD' && !/^[a-f0-9]{40,64}$/u.test(ref)) {
      throw AppError.validation(AppText.t('提交引用必须是 40–64 位哈希或 HEAD'));
    }
    const resolved = await this.readOnly(root, [GIT.revParse, '--verify', ref + '^{commit}']);
    if (!/^[a-f0-9]{40,64}$/u.test(resolved)) {
      throw AppError.notFound(AppText.t('无法解析提交：') + ref);
    }
    await this.assertCommit(root, resolved, ref);
    return resolved;
  }

  private async assertCommit(root: string, hash: string, original: string): Promise<void> {
    try {
      const type = await this.readOnly(root, [GIT.catFile, '-t', hash]);
      if (type === 'commit') return;
    } catch {
      /* fall through to the single typed error below */
    }
    throw AppError.notFound(AppText.t('无法解析提交：') + original);
  }

  private async isAncestor(root: string, base: string, head: string): Promise<boolean> {
    try {
      await this.readOnly(root, [GIT.mergeBase, '--is-ancestor', base, head]);
      return true;
    } catch {
      return false;
    }
  }

  private readOnly(root: string, args: readonly string[]): Promise<string> {
    return this.git.run(root, args, undefined, ImpactGitReader.READ_ONLY_ENV);
  }
}
