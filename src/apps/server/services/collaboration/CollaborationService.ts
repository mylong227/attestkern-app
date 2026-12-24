import { COLLAB_OP, COLLAB_ROLE, STATUS } from '@attestkern/app-contracts';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { ModelPort } from '../../../../host/kernel/contracts.ts';
import { SecretRedactor } from '../../../../host/kernel/util.ts';
import type { CollaborationSnapshot } from '../../../../types/delivery/CollaborationSnapshot.ts';
import type { CollaborationReply } from '../../../../types/delivery/CollaborationReply.ts';
import type { DeliveryRuntimeFactory } from '../delivery/DeliveryRuntimeFactory.ts';
import { DeliveryProject } from '../delivery/DeliveryProject.ts';
import { DeliveryGit } from '../delivery/DeliveryGit.ts';
import { CollaborationStore } from './CollaborationStore.ts';
import { CollaborationAccess } from './CollaborationAccess.ts';
import { CollaborationRepositories } from './CollaborationRepositories.ts';
import { CollaborationBudget } from './CollaborationBudget.ts';
import { CollaborationPlans } from './CollaborationPlans.ts';
import { CollaborationExecution } from './CollaborationExecution.ts';
import { CollaborationPullRequests } from './CollaborationPullRequests.ts';
import { CollaborationRepairs } from './CollaborationRepairs.ts';
import { CollaborationTeamGateway } from './CollaborationTeamGateway.ts';
import { CollaborationInput } from './CollaborationInput.ts';
import { CollaborationReferences } from './CollaborationReferences.ts';
import { DeliveryCapacity } from '../delivery/DeliveryCapacity.ts';
import { CollaborationOrganizations } from './CollaborationOrganizations.ts';
import { CollaborationWebhooks } from './CollaborationWebhooks.ts';
import { DIGEST_ALGORITHM, DIGEST_ENCODING } from '../DigestAlgorithm.ts';
import { AppError } from '../../runtime/AppError.ts';
import { GitHubConnectionStore } from '../security/GitHubConnectionStore.ts';
import type { GitHubDeliveryClient } from './GitHubDeliveryClient.ts';
import { WebhookSecretStore } from '../security/WebhookSecretStore.ts';

/** Optional host wiring for GitHub credentials and API transport. */
export interface CollaborationServiceOptions {
  readonly githubCredentials?: GitHubConnectionStore | undefined;
  readonly githubClient?: GitHubDeliveryClient | undefined;
  readonly webhookSecrets?: WebhookSecretStore | undefined;
}

/** Project facade: scoped owner RPC and the scoped member gateway share business rules, not credentials. */
export class CollaborationService {
  private readonly projectId: string;
  private readonly access: CollaborationAccess;
  private readonly repositories: CollaborationRepositories;
  private readonly budget: CollaborationBudget;
  private readonly plans: CollaborationPlans;
  private readonly execution: CollaborationExecution;
  private readonly pulls: CollaborationPullRequests;
  private readonly repairs: CollaborationRepairs;
  private readonly gateway: CollaborationTeamGateway;
  private readonly references: CollaborationReferences;
  private readonly organizations: CollaborationOrganizations;
  private readonly webhooks: CollaborationWebhooks;
  private readonly closeWebhookSecrets: boolean;
  public constructor(private readonly root: string, directory: string, private readonly store: CollaborationStore, private readonly runtime: (model?: ModelPort) => DeliveryRuntimeFactory, project: (repo: string, scope: string, factory: () => DeliveryRuntimeFactory) => Promise<DeliveryProject>, checksCapacity = new DeliveryCapacity(1), options: CollaborationServiceOptions = {}) {
    this.projectId = createHash(DIGEST_ALGORITHM.sha256).update(process.platform === 'win32' ? root.toLowerCase() : root).digest(DIGEST_ENCODING.hex).slice(0, 24);
    const git = new DeliveryGit(join(directory, 'indices'));
    this.access = new CollaborationAccess(store, this.projectId);
    this.repositories = new CollaborationRepositories(store, this.access, git, this.projectId);
    this.references = new CollaborationReferences(this.repositories, this.access, git);
    this.budget = new CollaborationBudget(store, this.access, this.projectId);
    this.plans = new CollaborationPlans(store, this.access, this.budget, this.projectId);
    this.execution = new CollaborationExecution(store, this.access, this.budget, this.repositories, git, runtime, project, this.projectId, checksCapacity, directory);
    const credentials = options.githubCredentials ?? GitHubConnectionStore.sessionOnly();
    this.pulls = new CollaborationPullRequests(store, this.access, this.repositories, this.execution, git, options.githubClient, credentials, options.githubCredentials === undefined);
    this.repairs = new CollaborationRepairs(store, this.access, this.plans, this.execution);
    this.organizations = new CollaborationOrganizations(store, this.access, this.projectId);
    this.webhooks = new CollaborationWebhooks(store, this.access, this.repositories, this.execution, this.repairs, options.webhookSecrets ?? WebhookSecretStore.sessionOnly());
    this.closeWebhookSecrets = options.webhookSecrets === undefined;
    this.webhooks.recoverPendingRepairs();
    this.gateway = new CollaborationTeamGateway(this.access, (actor, method, params) => this.dispatchScoped(actor, method, params), (event, delivery, signature, body) => this.webhooks.receive(event, delivery, signature, body));
    this.recover();
  }
  /** Execute a validated method envelope without exposing an operation-dispatch entry. */
  private async perform(actor: string, input: Record<string, unknown>): Promise<CollaborationReply> {
    try {
      this.access.assert(actor, 'read');
      const op = CollaborationInput.text(input['op'], 'operation', 80);
      let result: unknown;
      const id = (): string => CollaborationInput.text(input['id'], 'id', 100);
      const version = (): number => CollaborationInput.integer(input['version'], 'state version', 1);
      const orderVersion = (): number => CollaborationInput.integer(input['orderVersion'], 'delivery version', 1);
      switch (op) {
        case COLLAB_OP.snapshot: break;
        case COLLAB_OP.repository.add: result = await this.repositories.register(actor, input, version()); break;
        case COLLAB_OP.repository.update: {
          const repositoryId = id(), updatesRemote = 'remoteOwner' in input || 'remoteRepository' in input;
          result = await this.repositories.update(actor, repositoryId, input, version());
          await this.pulls.disconnect(actor, repositoryId);
          if (updatesRemote) await this.webhooks.disable(actor, repositoryId, this.store.read().version);
          break;
        }
        case COLLAB_OP.repository.deactivate: {
          const repositoryId = id();
          this.repositories.get(repositoryId);
          this.repositories.deactivate(actor, repositoryId, version());
          await this.webhooks.disable(actor, repositoryId, this.store.read().version);
          break;
        }
        case COLLAB_OP.delivery.create: result = this.plans.create(actor, input, version(), await this.references.capture(actor, input)); break;
        case COLLAB_OP.delivery.plan: result = this.plans.save(actor, id(), input, orderVersion()); break;
        case COLLAB_OP.delivery.start: result = this.execution.start(actor, id(), orderVersion()); break;
        case COLLAB_OP.delivery.pause: this.execution.pause(actor, id()); break;
        case COLLAB_OP.delivery.stop: await this.execution.stop(actor, id()); break;
        case COLLAB_OP.delivery.integrate: result = this.execution.integrate(actor, id(), orderVersion()); break;
        case COLLAB_OP.delivery.accept: await this.execution.accept(actor, id(), CollaborationInput.text(input['snapshot'], 'snapshot', 100)); break;
        case COLLAB_OP.delivery.inspect: result = await this.execution.inspect(actor, id(), CollaborationInput.text(input['taskId'], 'task id', 48)); break;
        case COLLAB_OP.delivery.archive: await this.execution.archive(actor, id(), input['discard'] === true && input['confirmed'] === true); break;
        case COLLAB_OP.repair.trigger: result = await this.repairs.trigger(actor, id(), CollaborationInput.text(input['evidence'], 'failure evidence', 12000), input['authorized'] === true); break;
        case COLLAB_OP.budget.configure: this.budget.configure(actor, input, version()); break;
        case COLLAB_OP.budget.estimate: result = this.budget.estimate(actor, input); break;
        case COLLAB_OP.budget.reconcile: this.budget.reconcile(actor, id(), CollaborationInput.integer(input['amountMicros'], 'actual amount'), CollaborationInput.text(input['receipt'], 'billing receipt', 1000), version()); break;
        case COLLAB_OP.organization.create: result = this.organizations.create(actor, input, version()); break;
        case COLLAB_OP.organization.rename: this.organizations.rename(actor, CollaborationInput.text(input['name'], 'organization name', 120), version()); break;
        case COLLAB_OP.organization.transfer: this.organizations.transfer(actor, CollaborationInput.text(input['newOwnerId'], 'new owner id', 100), version()); break;
        case COLLAB_OP.organization.delete: this.organizations.remove(actor, input['confirmed'] === true, version()); break;
        case COLLAB_OP.member.invite: result = this.access.invite(actor, input, version()); break;
        case COLLAB_OP.member.revoke: this.access.revoke(actor, id(), version()); break;
        case COLLAB_OP.team.start: {
          if (this.access.role(actor) !== COLLAB_ROLE.owner) throw AppError.forbidden('Only the workstation owner may start the member listener');
          if (this.store.read().settings.team.enabled && this.gateway.url() === null) throw AppError.conflict('A member listener is already serving another project on this workstation');
          const url = await this.gateway.start(CollaborationInput.integer(input['port'] ?? 0, 'team port', 0, 65535), typeof input['webRoot'] === 'string' ? input['webRoot'] : undefined);
          this.store.change((state) => { state.settings.team = { enabled: true, host: '127.0.0.1', port: Number(new URL(url).port) }; this.access.audit(state, actor, COLLAB_OP.team.start, this.projectId, url); }); result = { url }; break;
        }
        case COLLAB_OP.team.stop: if (this.access.role(actor) !== COLLAB_ROLE.owner) throw AppError.forbidden('Only the workstation owner may stop the listener'); await this.gateway.close(); this.store.change((state) => { state.settings.team.enabled = false; }); break;
        case COLLAB_OP.github.connect: await this.pulls.connect(actor, id(), CollaborationInput.text(input['token'], 'GitHub token', 1000)); break;
        case COLLAB_OP.github.disconnect: await this.pulls.disconnect(actor, id()); break;
        case COLLAB_OP.webhook.configure: result = await this.webhooks.configure(actor, input, version()); break;
        case COLLAB_OP.webhook.disable: await this.webhooks.disable(actor, CollaborationInput.text(input['repositoryId'], 'repository id', 100), version()); break;
        case COLLAB_OP.pr.preview: result = await this.pulls.preview(actor, id(), CollaborationInput.text(input['repositoryId'], 'repository id', 100)); break;
        case COLLAB_OP.pr.publish: result = await this.pulls.publish(actor, id(), CollaborationInput.text(input['snapshot'], 'snapshot', 100), { push: input['authorizePush'] === true, create: input['authorizeCreate'] === true, ready: input['ready'] === true }); break;
        case COLLAB_OP.pr.sync: result = await this.pulls.sync(actor, id()); break;
        case COLLAB_OP.pr.merge: result = await this.pulls.merge(actor, id(), CollaborationInput.text(input['head'], 'expected PR head', 100), input['authorized'] === true); break;
        default: throw new AppError({ code: 'method_not_found', message: 'Unknown collaboration operation' });
      }
      return { snapshot: await this.snapshot(actor), ...(result === undefined ? {} : { result }) };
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
  /** Scoped RPC entry: the method selects the schema before the actor is authorized. */
  public async dispatchScoped(actor: string, method: string, params: unknown): Promise<CollaborationReply> {
    let input: Record<string, unknown>;
    try {
      input = CollaborationInput.scoped(method, params);
    } catch (error) {
      if (error instanceof AppError) {
        throw new AppError({ code: error.appCode, message: SecretRedactor.redactText(error.message), effect: error.effect, retryable: error.retryable, cause: error });
      }
      throw AppError.fromUnknown(error);
    }
    return this.perform(actor, input);
  }
  public async snapshot(actor: string): Promise<CollaborationSnapshot> {
    this.access.assert(actor, 'read'); const state = this.store.read(), organization = this.access.organization(state), membership = this.access.membershipFor(actor, state);
    const allRepositories = membership.role === COLLAB_ROLE.owner || membership.role === COLLAB_ROLE.admin, organizationOrders = state.orders.filter((item) => item.projectId === this.projectId && item.organizationId === organization.id);
    for (const order of state.orders.filter((item) => item.projectId === this.projectId && item.organizationId === organization.id && (allRepositories || [...item.tasks.map((task) => task.repositoryId), ...item.readRepositoryIds].every((id) => membership.repositoryIds.includes(id))))) await this.execution.refresh(order.id);
    const permitted = state.repositories.filter((item) => item.projectId === this.projectId && item.organizationId === organization.id && (allRepositories || membership.repositoryIds.includes(item.id)));
    const permittedIds = new Set(permitted.map((item) => item.id));
    state.organizations = [organization];
    state.projectOrganizations = { [this.projectId]: organization.id };
    state.repositories = permitted;
    if (membership.role === COLLAB_ROLE.budget) state.orders = [];
    else state.orders = state.orders.filter((item) => item.projectId === this.projectId && item.organizationId === organization.id && item.tasks.every((task) => permittedIds.has(task.repositoryId)) && item.readRepositoryIds.every((id) => permittedIds.has(id)) && item.repositories.every((repo) => permittedIds.has(repo.id)));
    const orderIds = new Set(state.orders.map((item) => item.id));
    this.pulls.refresh(actor, orderIds);
    const money = membership.role === COLLAB_ROLE.owner || membership.role === COLLAB_ROLE.budget;
    if (membership.role === COLLAB_ROLE.budget) {
      const ids = new Set(organizationOrders.map((item) => item.id));
      state.charges = state.charges.filter((item) => ids.has(item.orderId));
      state.accounts = state.accounts.filter((item) => item.organizationId === organization.id && (item.scope === 'project' ? item.ownerId === this.projectId : item.scope === 'organization' || ids.has(item.ownerId) || item.scope === 'task' && ids.has(item.ownerId.split(':')[0]!)));
    } else {
      state.charges = state.charges.filter((item) => orderIds.has(item.orderId));
      state.accounts = state.accounts.filter((item) => item.organizationId === organization.id && (item.scope === 'order' ? orderIds.has(item.ownerId) : item.scope === 'task' ? orderIds.has(item.ownerId.split(':')[0]!) : money && (item.scope === 'organization' || item.ownerId === this.projectId)));
    }
    state.pullRequests = state.pullRequests.filter((item) => orderIds.has(item.orderId));
    state.members = state.members.filter((item) => CollaborationOrganizations.membership(item, organization.id) !== undefined && (allRepositories || item.id === actor)).map((item) => {
      const current = CollaborationOrganizations.membership(item, organization.id)!;
      return { ...item, role: current.role, repositoryIds: current.repositoryIds.filter((id) => permittedIds.has(id)), memberships: [{ ...current, repositoryIds: current.repositoryIds.filter((id) => permittedIds.has(id)), directories: current.directories.filter((scope) => permittedIds.has(scope.repositoryId)) }], tokenHash: '' };
    });
    state.webhooks = state.webhooks.filter((item) => permittedIds.has(item.repositoryId)).map((item) => ({ ...item, secretHash: '' }));
    state.operations = [];
    state.audit = allRepositories ? state.audit.filter((item) => item.actorId === actor || orderIds.has(item.target) || permittedIds.has(item.target)).slice(-200) : [];
    state.settings = { ...structuredClone(organization.settings), team: state.settings.team };
    if (!money) { state.settings.organizationLimitMicros = 0; state.settings.projectLimitMicros = 0; state.settings.projectLimits = {}; state.settings.prices = []; }
    else state.settings.projectLimitMicros = state.settings.projectLimits[this.projectId] ?? state.settings.projectLimitMicros;
    const snapshots = Object.fromEntries(state.orders.map((item) => [item.id, this.execution.snapshot(item)]));
    return { repo: this.root, projectId: this.projectId, actorId: actor, model: this.runtime().model.name, data: state, snapshots, connections: permitted.filter((item) => this.pulls.connected(item.id)).map((item) => item.id), teamUrl: this.gateway.url(), actions: this.access.actions(actor) };
  }
  public async close(): Promise<void> { const listening = this.gateway.url() !== null; await this.gateway.close(); if (listening) this.store.change((state) => { state.settings.team.enabled = false; }); await this.webhooks.close(this.closeWebhookSecrets); await this.pulls.close(); await this.execution.close(); }
  private recover(): void {
    this.store.change((state) => {
      const ids = new Set(state.orders.filter((item) => item.projectId === this.projectId).map((item) => item.id));
      for (const order of state.orders) if (ids.has(order.id) && ([STATUS.running, STATUS.paused] as readonly string[]).includes(order.status)) { order.status = STATUS.needsAttention; order.error = 'Workstation process ended; review preserved work before continuing'; order.version++; for (const task of order.tasks) if (task.status === STATUS.running) task.status = STATUS.interrupted; }
      for (const charge of state.charges) if (ids.has(charge.orderId) && charge.status === STATUS.reserved) charge.status = STATUS.unknown;
      for (const pull of state.pullRequests) if (ids.has(pull.orderId) && pull.status === STATUS.publishing) pull.status = STATUS.unknown;
    });
  }
}
