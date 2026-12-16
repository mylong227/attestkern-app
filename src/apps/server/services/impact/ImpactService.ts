import { AppText } from '../../../i18n/AppText.ts';
import { SecretRedactor } from '../../../../host/kernel/util.ts';
import type {
  ImpactAnalyzeResult,
  ImpactDismissResult,
  ImpactListResult,
  ImpactReportView,
} from '@attestkern/app-contracts';
import { join, resolve } from 'node:path';
import { DeliveryGit } from '../delivery/DeliveryGit.ts';
import { ImpactCollaborationReader } from './ImpactCollaborationReader.ts';
import { ImpactDeliveryReader } from './ImpactDeliveryReader.ts';
import { ImpactGitReader } from './ImpactGitReader.ts';
import { ImpactProject } from './ImpactProject.ts';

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
  private closed = false;

  public constructor(private readonly deps: ImpactServiceDeps) {
    this.git = new DeliveryGit(join(deps.directory, 'indices'));
    this.reader = new ImpactGitReader(this.git);
  }

  public async analyze(params: Record<string, unknown>): Promise<ImpactAnalyzeResult> {
    return this.guarded(async () => {
      const entry = await this.project();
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
  }

  private keyOf(root: string): string {
    return process.platform === 'win32' ? root.toLowerCase() : root;
  }

  /** 影响分析对外错误统一经内核脱敏器处理（凭据/URL 口令等不进入错误正文）。 */
  private async guarded<T>(action: () => Promise<T>): Promise<T> {
    try {
      return await action();
    } catch (error) {
      throw new Error(SecretRedactor.redactText(error instanceof Error ? error.message : String(error)));
    }
  }

  private async project(): Promise<ProjectEntry> {
    if (this.closed) throw new Error(AppText.t('影响分析服务正在关闭'));
    const workspace = this.deps.workspaceRoot();
    let root: string;
    try {
      root = await this.reader.root(workspace, undefined);
    } catch (error) {
      const cached = this.projects.get(this.keyOf(resolve(workspace)));
      if (cached !== undefined) return cached;
      throw error;
    }
    const key = this.keyOf(root);
    const existing = this.projects.get(key);
    if (existing !== undefined) return existing;
    const pending = this.pending.get(key);
    if (pending !== undefined) return pending;
    const creation = Promise.resolve().then(() => {
      if (this.closed) throw new Error(AppText.t('影响分析服务正在关闭'));
      const safeKey = Buffer.from(key, 'utf8').toString('hex').slice(0, 48);
      const baseDirectory = join(this.deps.directory, safeKey);
      const project = new ImpactProject({
        repoRoot: async () => root,
        workspaceRoot: this.deps.workspaceRoot,
        directory: baseDirectory,
        git: this.reader,
        ordersOf: async () => {
          const read = ImpactDeliveryReader.read(this.deps.deliveriesDirectory, root);
          return read.orders;
        },
        collaborationViewOf: () => ImpactCollaborationReader.read(join(this.deps.deliveriesDirectory, 'collaboration.sqlite'), root),
        collaborationDbPath: join(this.deps.deliveriesDirectory, 'collaboration.sqlite'),
      });
      const entry: ProjectEntry = { root, project };
      this.projects.set(key, entry);
      return entry;
    }).finally(() => { this.pending.delete(key); });
    this.pending.set(key, creation);
    return creation;
  }
}
