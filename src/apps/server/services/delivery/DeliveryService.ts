import { NOTIFY } from '@attestkern/app-contracts';
import { AppText } from '../../../i18n/AppText.ts';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { AttestHome } from '../../../../host/kernel/util.ts';
import type { SubagentPortsShape } from '../../../../host/kernel/contracts.ts';
import { DeliveryGit } from './DeliveryGit.ts';
import { DeliveryCapacity } from './DeliveryCapacity.ts';
import { DeliveryProject } from './DeliveryProject.ts';
import type { DeliveryRuntimeFactory } from './DeliveryRuntimeFactory.ts';
import type { ModelPort } from '../../../../host/kernel/contracts.ts';
import { CollaborationService } from '../collaboration/CollaborationService.ts';
import { CollaborationStore } from '../collaboration/CollaborationStore.ts';
import { DIGEST_ALGORITHM, DIGEST_ENCODING } from '../DigestAlgorithm.ts';
import { AppError } from '../../runtime/AppError.ts';
import type { WorkspaceMetadataStore } from '../../storage/WorkspaceMetadataStore.ts';
import { SqliteDeliveryRepository } from './SqliteDeliveryRepository.ts';
import type { DeliveryOrderStore } from './DeliveryOrderStore.ts';
import { GitHubConnectionStore } from '../security/GitHubConnectionStore.ts';
import { WebhookSecretStore } from '../security/WebhookSecretStore.ts';

/** Application-wide admission and project registry; active projects stay bound. */
export class DeliveryService {
  private readonly projects = new Map<string, DeliveryProject>();
  private readonly pending = new Map<string, Promise<DeliveryProject>>();
  private readonly capacity = new DeliveryCapacity(3);
  private readonly validationCapacity = new DeliveryCapacity(1);
  private readonly git: DeliveryGit;
  private closed = false;
  private readonly collaborations = new Map<string, CollaborationService>();
  private collaborationStore: CollaborationStore | undefined;
  private githubCredentials: GitHubConnectionStore | undefined;
  private webhookSecrets: WebhookSecretStore | undefined;
  public constructor(
    private readonly workspace: () => string,
    private readonly ports: () => Promise<SubagentPortsShape>,
    private readonly factory: (model?: ModelPort) => DeliveryRuntimeFactory,
    private readonly notify: (event: string, params: Record<string, unknown>) => void,
    private readonly directory = join(AttestHome.dir(), 'deliveries'),
    private readonly metadata?: WorkspaceMetadataStore | undefined,
    private readonly githubCredentialFile?: string | undefined,
  ) { this.git = new DeliveryGit(join(directory, 'indices')); }

  /**
   * 每项目独立订单 scope：SQLite 可用时同库事务保存订单、序列与 outbox；
   * 无 StorageKit 的独立/托管单测才构造旧 JSON 适配器。
   */
  private ordersFor(repo: string, directory: string, onCompromise: () => void): DeliveryOrderStore | undefined {
    const metadata = this.metadata;
    if (metadata === undefined) return undefined;
    const repository = new SqliteDeliveryRepository(
      metadata.kit(),
      metadata,
      repo,
      directory,
      repo,
      onCompromise,
    );
    repository.bindNotifier((event, params) => this.notify(event, params));
    return repository;
  }

  public async project(expectedRepo?: unknown): Promise<DeliveryProject> {
    if (this.closed) throw AppError.unavailable(AppText.t('任务中心正在关闭'));
    const repo = await this.git.root(this.workspace());
    if (this.closed) throw AppError.unavailable(AppText.t('任务中心正在关闭'));
    if (expectedRepo !== undefined && expectedRepo !== repo) throw AppError.conflict(AppText.t('当前项目已变化，请刷新任务中心'));
    const registryKey = process.platform === 'win32' ? repo.toLowerCase() : repo;
    const existing = this.projects.get(registryKey);
    if (existing !== undefined) return existing;
    const pending = this.pending.get(registryKey);
    if (pending !== undefined) return pending;
    const creation = Promise.resolve().then(() => {
      if (this.closed) throw AppError.unavailable(AppText.t('任务中心正在关闭'));
      const key = createHash(DIGEST_ALGORITHM.sha256).update(process.platform === 'win32' ? repo.toLowerCase() : repo).digest(DIGEST_ENCODING.hex).slice(0, 24);
      const projectDirectory = join(this.directory, key);
      const project = new DeliveryProject(repo, projectDirectory, this.ports, this.factory, this.capacity, this.validationCapacity, (params) => this.notify(NOTIFY.delivery.changed, params), this.ordersFor(repo, projectDirectory, () => {}));
      this.projects.set(registryKey, project);
      return project;
    }).finally(() => { this.pending.delete(registryKey); });
    this.pending.set(registryKey, creation);
    return creation;
  }

  public async close(): Promise<void> {
    this.closed = true;
    await Promise.all([...this.collaborations.values()].map((service) => service.close()));
    await this.githubCredentials?.close();
    await this.webhookSecrets?.close();
    await Promise.allSettled([...this.pending.values()]);
    await Promise.all([...this.projects.values()].map((project) => project.close()));
    this.collaborationStore?.close();
  }
  public async collaboration(expectedRepo?: unknown): Promise<CollaborationService> {
    if (this.closed) throw AppError.unavailable('Task center is closing');
    const root = await this.git.root(this.workspace());
    if (expectedRepo !== undefined && expectedRepo !== root) throw AppError.conflict('Current project changed; refresh the task center');
    const key = process.platform === 'win32' ? root.toLowerCase() : root;
    let service = this.collaborations.get(key);
    if (!service) {
      if (!this.collaborationStore) {
        this.collaborationStore = new CollaborationStore(join(this.directory, 'collaboration.sqlite'), true);
        this.collaborationStore.change((state) => { state.settings.team.enabled = false; state.settings.team.port = 0; });
      }
      service = new CollaborationService(root, this.directory, this.collaborationStore, this.factory, (repo, scope, factory) => this.scopedProject(repo, scope, factory), this.validationCapacity, {
        githubCredentials: this.githubConnectionStore(this.collaborationStore),
        webhookSecrets: this.webhookSecretStore(this.collaborationStore),
      });
      this.collaborations.set(key, service);
    }
    return service;
  }
  /** One shared DPAPI-backed store per host so project scopes cannot overwrite each other's encrypted entries. */
  private githubConnectionStore(store: CollaborationStore): GitHubConnectionStore {
    if (this.githubCredentials !== undefined) return this.githubCredentials;
    this.githubCredentials = this.githubCredentialFile === undefined
      ? GitHubConnectionStore.sessionOnly()
      : GitHubConnectionStore.openOsDpapi(this.githubCredentialFile, store.githubCredentialBindings()) ?? GitHubConnectionStore.sessionOnly();
    return this.githubCredentials;
  }
  /** One shared webhook-secret store for the host's collaboration project scopes. */
  private webhookSecretStore(store: CollaborationStore): WebhookSecretStore {
    if (this.webhookSecrets !== undefined) return this.webhookSecrets;
    const bindings = store.webhookSecretBindings();
    const file = this.githubCredentialFile === undefined ? undefined : join(dirname(this.githubCredentialFile), 'webhook-signing-secrets.json');
    this.webhookSecrets = file === undefined
      ? WebhookSecretStore.sessionWithBindings(bindings)
      : WebhookSecretStore.openOsDpapi(file, bindings) ?? WebhookSecretStore.sessionWithBindings(bindings);
    return this.webhookSecrets;
  }
  private async scopedProject(repo: string, scope: string, factory: () => DeliveryRuntimeFactory): Promise<DeliveryProject> {
    if (this.closed) throw AppError.unavailable('Task center is closing');
    const root = await this.git.root(repo);
    const key = 'collaboration:' + root + ':' + scope;
    let project = this.projects.get(key);
    if (!project) {
      const hash = createHash(DIGEST_ALGORITHM.sha256).update(key).digest(DIGEST_ENCODING.hex).slice(0, 24);
      const projectDirectory = join(this.directory, 'c', hash);
      project = new DeliveryProject(root, projectDirectory, this.ports, factory, this.capacity, this.validationCapacity, (params) => this.notify(NOTIFY.delivery.changed, params), this.ordersFor(root, projectDirectory, () => {}));
      this.projects.set(key, project);
    }
    return project;
  }
}
