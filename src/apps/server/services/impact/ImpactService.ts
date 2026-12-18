import { AppText } from '../../../i18n/AppText.ts';
import { SecretRedactor } from '../../../../host/kernel/util.ts';
import type {
  ImpactAnalyzeResult,
  ImpactDismissResult,
  ImpactListResult,
  ImpactReportView,
} from '@attestkern/app-contracts';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { DIGEST_ALGORITHM, DIGEST_ENCODING } from '../DigestAlgorithm.ts';
import { DeliveryGit } from '../delivery/DeliveryGit.ts';
import { ImpactCollaborationReader } from './ImpactCollaborationReader.ts';
import { ImpactDeliveryReader } from './ImpactDeliveryReader.ts';
import { ImpactGitReader } from './ImpactGitReader.ts';
import { ImpactProject } from './ImpactProject.ts';
import { AppError } from '../../runtime/AppError.ts';

export interface ImpactServiceDeps {
  readonly workspaceRoot: () => string;
  readonly directory: string;
  readonly deliveriesDirectory: string;
}

interface ProjectEntry {
  readonly root: string;
  readonly project: ImpactProject;
}

/** 跨项目影响分析注册表：按仓库根解析当前项目与只读依赖源。 */
export class ImpactService {
  private readonly git: DeliveryGit;
  private readonly reader: ImpactGitReader;
  private readonly projects = new Map<string, ProjectEntry>();
  private readonly pending = new Map<string, Promise<ProjectEntry>>();
  /** workspace 路径 → git 仓库根 key 的映射，供仓库瞬时失效时按 workspace 反查缓存。 */
  private readonly workspaceRootKeys = new Map<string, string>();
  private closed = false;

  public constructor(private readonly deps: ImpactServiceDeps) {
    this.git = new DeliveryGit(join(deps.directory, 'indices'));
    this.reader = new ImpactGitReader(this.git);
  }

  public async analyze(params: Record<string, unknown>): Promise<ImpactAnalyzeResult> {
    return this.guarded(async () => {
      const entry = await this.project(false);
      return entry.project.analyze(params);
    });
  }

  public async get(params: Record<string, unknown>): Promise<ImpactReportView> {
    return this.guarded(async () => {
      const entry = await this.project();
      return entry.project.get(params);
    });
  }

  public async list(params: Record<string, unknown>): Promise<ImpactListResult> {
    return this.guarded(async () => {
      const entry = await this.project();
      return entry.project.list(params);
    });
  }

  public async dismiss(params: Record<string, unknown>): Promise<ImpactDismissResult> {
    return this.guarded(async () => {
      const entry = await this.project();
      return entry.project.dismiss(params);
    });
  }

  public async close(): Promise<void> {
    this.closed = true;
    await Promise.allSettled([...this.pending.values()]);
    for (const entry of this.projects.values()) entry.project.close();
    this.projects.clear();
    this.workspaceRootKeys.clear();
  }

  private keyOf(root: string): string {
    return process.platform === 'win32' ? root.toLowerCase() : root;
  }

  /** 影响分析对外错误统一经内核脱敏器处理（凭据/URL 口令等不进入错误正文）。 */
  private async guarded<T>(action: () => Promise<T>): Promise<T> {
    try {
      return await action();
    } catch (error) {
      if (error instanceof AppError) {
        throw new AppError({
          code: error.appCode,
          message: SecretRedactor.redactText(error.message),
          effect: error.effect,
          retryable: error.retryable,
          cause: error,
          ...(error.details === undefined ? {} : { details: error.details }),
          ...(error.operationId === undefined ? {} : { operationId: error.operationId }),
        });
      }
      throw AppError.fromUnknown(error);
    }
  }

  private async project(allowMissingRepository = true): Promise<ProjectEntry> {
    if (this.closed) throw AppError.unavailable(AppText.t('影响分析服务正在关闭'));
    const workspace = this.deps.workspaceRoot();
    const workspaceKey = this.keyOf(resolve(workspace));
    let root: string;
    try {
      root = await this.reader.root(workspace, undefined);
    } catch (error) {
      if (!allowMissingRepository) throw error;
      // workspace 可能是仓库子目录，直接按 workspaceKey 查 projects 必然 miss。
      // 正常路径始终以 git 根为 key 写入；此处经映射反查同一个 key，保证降级路径命中同一份缓存。
      const rootKey = this.workspaceRootKeys.get(workspaceKey);
      const cached = rootKey === undefined ? undefined : this.projects.get(rootKey);
      if (cached !== undefined) return cached;
      throw error;
    }
    const key = this.keyOf(root);
    // 记录映射：同一 workspace 若指向仓库子目录，rootKey 与 workspaceKey 不同。
    this.workspaceRootKeys.set(workspaceKey, key);
    const existing = this.projects.get(key);
    if (existing !== undefined) return existing;
    const pending = this.pending.get(key);
    if (pending !== undefined) return pending;
    const creation = Promise.resolve().then(() => {
      if (this.closed) throw AppError.unavailable(AppText.t('影响分析服务正在关闭'));
      const projectKey = createHash(DIGEST_ALGORITHM.sha256).update(key).digest(DIGEST_ENCODING.hex);
      // 旧目录只用了路径前 24 字节，可能混有多个仓库的报告。只按归属读取，所有新写入使用完整路径摘要。
      const legacyKey = Buffer.from(key, 'utf8').toString('hex').slice(0, 48);
      const project = new ImpactProject({
        repoRoot: async () => root,
        directory: join(this.deps.directory, projectKey),
        legacyDirectory: join(this.deps.directory, legacyKey),
        git: this.reader,
        deliveryReadOf: async (repoRoot) => ImpactDeliveryReader.read(this.deps.deliveriesDirectory, repoRoot),
        collaborationReadOf: (repoRoot) => ImpactCollaborationReader.read(join(this.deps.deliveriesDirectory, 'collaboration.sqlite'), repoRoot),
        foreignOrderExists: (repoRoot, orderId) => ImpactDeliveryReader.findInOtherProject(this.deps.deliveriesDirectory, repoRoot, orderId),
      });
      const entry: ProjectEntry = { root, project };
      this.projects.set(key, entry);
      return entry;
    }).finally(() => { this.pending.delete(key); });
    this.pending.set(key, creation);
    return creation;
  }
}
