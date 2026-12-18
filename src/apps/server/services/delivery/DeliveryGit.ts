import { AppText } from '../../../i18n/AppText.ts';
import { mkdirSync, unlinkSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { AsyncChildProcess, SecretRedactor } from '../../../../host/kernel/util.ts';
import { GIT } from '../GitCommand.ts';
import { RequestContext } from '../../runtime/RequestContext.ts';
import { AppError } from '../../runtime/AppError.ts';

/** Git operations use explicit directories and temporary indices. */
export class DeliveryGit {
  /**
   * 交付快照排除表。
   *
   * `.env*` 必须整族排除：只排 `.env` / `.env.local` 会让 `.env.production` 等未跟踪文件
   * 经 `git add --all` 进入候选提交、评审 patch 与 GitHub push。模板文件（`.env.example`
   * 等）不含密钥，用独立的一次 `git add` 重新纳入（同一命令里的 exclude 无法被反向覆盖）。
   */
  private readonly excludes = ['.attestkern', '.attestkern-storage', 'node_modules']
    .flatMap((name) => [':(exclude,glob)**/' + name, ':(exclude,glob)**/' + name + '/**'])
    .concat([':(exclude,glob)**/.env', ':(exclude,glob)**/.env.*']);

  /** 允许进入快照的环境模板（无密钥；显式重加）。 */
  private static readonly ENV_TEMPLATES = [
    ':(glob)**/.env.example',
    ':(glob)**/.env.sample',
    ':(glob)**/.env.template',
  ];
  private queue: Promise<unknown> = Promise.resolve();

  public constructor(private readonly temp: string) { mkdirSync(temp, { recursive: true }); }

  public async run(cwd: string, args: readonly string[], signal?: AbortSignal, overrides?: NodeJS.ProcessEnv, preserveWhitespace = false): Promise<string> {
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_NAMESPACE']) delete env[name];
    Object.assign(env, overrides);
    Object.assign(env, RequestContext.propagationEnv());
    const result = await AsyncChildProcess.spawnSyncAsync('git', [...args], { cwd, env, encoding: 'utf8', timeout: 120000, ...(signal === undefined ? {} : { signal }) });
    if (result.status !== 0 || result.error !== undefined) {
      throw AppError.internal(
        SecretRedactor.redactText(result.stderr || result.error?.message || AppText.t('Git 操作失败')),
      );
    }
    return preserveWhitespace ? result.stdout : result.stdout.trim();
  }

  public async root(cwd: string): Promise<string> {
    // native realpath 把 8.3 短名（TEMP=CODEXD~1 场景）解析为 git 实际输出的长路径。
    return realpathSync.native(await this.run(cwd, [GIT.revParse, '--show-toplevel']));
  }

  public async serialized<T>(action: () => Promise<T>): Promise<T> {
    const operation = this.queue.then(action, action);
    this.queue = operation.catch(() => {});
    return operation;
  }

  public async revision(cwd: string, signal?: AbortSignal): Promise<string> {
    const index = join(this.temp, randomUUID() + '.index');
    const env = { GIT_INDEX_FILE: index };
    try {
      await this.run(cwd, [GIT.readTree, 'HEAD'], signal, env);
      // 不再单独 `add --update`：它没有 pathspec，会把已跟踪 `.env` 的**修改**无条件暂存。
      // 一次 `add --all` 带排除表即可覆盖新增 + 修改；已跟踪的 `.env` 保留 HEAD 版本，
      // 因此不会出现在候选提交/评审 patch 里，也不会被 push。
      await this.run(cwd, [GIT.add, '--all', '--', '.', ...this.excludes], signal, env);
      for (const template of DeliveryGit.ENV_TEMPLATES) {
        // `--ignore-errors` 不适用于缺失 pathspec；先用 ls-files 判断是否存在可加入项。
        const found = await this.run(cwd, [GIT.lsFiles, '--others', '--cached', '--', template], signal, env);
        if (found !== '') await this.run(cwd, [GIT.add, '--force', '--', template], signal, env);
      }
      return await this.run(cwd, [GIT.writeTree], signal, env);
    } finally {
      for (const path of [index, index + '.lock']) {
        try { unlinkSync(path); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      }
    }
  }

  public async diff(cwd: string, base: string, signal?: AbortSignal): Promise<string> {
    const revision = await this.revision(cwd, signal);
    return this.run(cwd, [GIT.diff, '--no-ext-diff', '--no-textconv', '--stat', base, revision], signal);
  }

  public async patch(cwd: string, base: string, signal?: AbortSignal): Promise<string> {
    const revision = await this.revision(cwd, signal);
    return this.run(cwd, [GIT.diff, '--no-ext-diff', '--no-textconv', '--no-color', base, revision], signal);
  }

  public async seal(cwd: string, revision: string, message: string, branch: string, signal?: AbortSignal): Promise<string> {
    const ref = 'refs/heads/' + branch;
    if (!branch.startsWith('attestkern-delivery/') || await this.run(cwd, [GIT.symbolicRef, 'HEAD'], signal) !== ref) throw AppError.conflict(AppText.t('工作树分支归属已变化'));
    const parent = await this.run(cwd, [GIT.revParse, ref], signal);
    if (await this.revision(cwd, signal) !== revision) throw AppError.conflict(AppText.t('代码已变化，请重新验证和评审'));
    const parentTree = await this.run(cwd, [GIT.revParse, parent + '^{tree}'], signal);
    const commit = parentTree === revision ? parent : await this.run(cwd, ['-c', 'user.name=AttestKernel', '-c', 'user.email=attestkern@localhost', 'commit-tree', revision, '-p', parent, '-m', message], signal);
    await this.run(cwd, [GIT.updateRef, ref, commit, parent], signal);
    if (await this.run(cwd, [GIT.symbolicRef, 'HEAD'], signal) !== ref) throw AppError.conflict(AppText.t('保存过程中工作树分支被切换，已保留改动'));
    await this.run(cwd, [GIT.readTree, revision], signal);
    if (await this.revision(cwd, signal) !== revision) throw AppError.conflict(AppText.t('保存结果时检测到新改动，请重新验证'));
    return commit;
  }
}
