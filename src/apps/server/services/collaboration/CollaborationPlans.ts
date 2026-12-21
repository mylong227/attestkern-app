import { COLLAB_AUDIT_OP, DEPENDENCY_POLICY, REPAIR_SOURCE, STATUS } from '@attestkern/app-contracts';
import { randomUUID } from 'node:crypto';
import type { CollaborationOrder } from '../../../../types/delivery/CollaborationOrder.ts';
import type { CollaborationTask } from '../../../../types/delivery/CollaborationTask.ts';
import type { CollaborationReference } from '../../../../types/delivery/CollaborationReference.ts';
import { CollaborationStore } from './CollaborationStore.ts';
import { CollaborationAccess } from './CollaborationAccess.ts';
import { CollaborationBudget } from './CollaborationBudget.ts';
import { CollaborationInput } from './CollaborationInput.ts';
import { DeliveryInput } from '../delivery/DeliveryInput.ts';
import { GIT } from '../GitCommand.ts';
import { AppError } from '../../runtime/AppError.ts';

export class CollaborationPlans {
  public constructor(private readonly store: CollaborationStore, private readonly access: CollaborationAccess, private readonly budget: CollaborationBudget, private readonly projectId: string) {}
  public create(actor: string, input: Record<string, unknown>, version: number, references: CollaborationReference[] = []): CollaborationOrder {
    this.access.assert(actor, 'run');
    if (input['jointChecks'] !== undefined) this.access.assert(actor, 'repositories');
    const requestId = CollaborationInput.text(input['requestId'], 'request id', 100);
    const tasks = this.tasks(input['tasks']);
    this.access.assert(actor, 'run', tasks.map((item) => item.repositoryId));
    const reads = CollaborationInput.strings(input['readRepositoryIds'] ?? [], 'reference repositories');
    this.access.assert(actor, 'read', reads);
    const budgetMicros = CollaborationInput.integer(input['budgetMicros'], 'delivery budget', 1);
    const now = new Date().toISOString(), organizationId = this.access.organization().id;
    const order: CollaborationOrder = {
      id: randomUUID(), projectId: this.projectId, organizationId, requestId, version: 1, createdBy: actor, createdAt: now, updatedAt: now,
      goal: CollaborationInput.text(input['goal'], 'goal'), acceptance: CollaborationInput.strings(input['acceptance'], 'acceptance'),
      readRepositoryIds: reads, references, repositories: [], baseCandidates: [], diagnoses: [], tasks, taskHistory: [],
      jointChecks: input['jointChecks'] === undefined ? [] : DeliveryInput.checks(input['jointChecks']), jointEvidence: [],
      concurrency: CollaborationInput.integer(input['concurrency'] ?? 2, 'concurrency', 1, 3), dependencyPolicy: input['dependencyPolicy'] === DEPENDENCY_POLICY.lockfile ? DEPENDENCY_POLICY.lockfile : DEPENDENCY_POLICY.manual,
      status: STATUS.draft, candidates: [], candidateHistory: [], approvals: [],
      repair: { enabled: input['repairEnabled'] === true, maxRounds: CollaborationInput.integer(input['repairRounds'] ?? 2, 'repair rounds', 1, 5), rounds: 0, budgetMicros: CollaborationInput.integer(input['repairBudgetMicros'] ?? 0, 'repair budget'), spentMicros: 0, lastFailure: '', repeated: 0, sources: [...(input['repairWebhookChecks'] === true ? [REPAIR_SOURCE.checks] as const : []), ...(input['repairWebhookReview'] === true ? [REPAIR_SOURCE.review] as const : [])] },
    };
    if (!order.acceptance.length || order.tasks.some((item) => !item.acceptance.length)) throw AppError.validation('Acceptance criteria are required');
    if (order.repair.enabled && order.repair.budgetMicros <= 0) throw AppError.validation('Repair requires an explicit budget');
    const createDigest = CollaborationInput.hash({
      goal: order.goal, acceptance: order.acceptance, tasks: order.tasks.map((task) => [task.id, task.repositoryId, task.title, task.prompt, task.acceptance, task.dependencies, task.contract, task.budgetMicros ?? null]),
      reads: order.readRepositoryIds, references: order.references, checks: order.jointChecks, concurrency: order.concurrency,
      dependencyPolicy: order.dependencyPolicy, repair: order.repair, budgetMicros,
    });
    order.createDigest = createDigest;
    // Replays ignore the caller's now-stale expectedVersion, as before; verify digest before the commit path.
    const earlier = this.store.read().orders.find((item) => item.projectId === this.projectId && item.requestId === requestId && item.createdBy === actor);
    if (earlier) return this.replay(earlier, createDigest);
    return this.store.change((state) => {
      const duplicate = state.orders.find((item) => item.projectId === this.projectId && item.createdBy === actor && item.requestId === requestId);
      if (duplicate) return this.replay(duplicate, createDigest);
      const organization = this.access.organization(state);
      if (!organization.active || organization.id !== order.organizationId) throw AppError.conflict('Organization is archived or changed');
      if ([...reads, ...tasks.map((task) => task.repositoryId)].some((id) => !state.repositories.some((repo) => repo.id === id && repo.projectId === this.projectId && repo.organizationId === organization.id && repo.active))) throw AppError.notFound('Repository missing or inactive');
      if (reads.some((id) => !references.some((item) => item.repositoryId === id))) throw AppError.notFound('Reference snapshots are missing');
      order.repositories = state.repositories.filter((repo) => [...reads, ...tasks.map((task) => task.repositoryId)].includes(repo.id));
      order.diagnoses = [];
      state.orders.push(order); this.budget.addOrder(state, order.id, budgetMicros);
      this.access.audit(state, actor, COLLAB_AUDIT_OP.deliveryCreate, order.id, order.goal); return order;
    }, version);
  }
  /** Same requestId replays only identical intent; receipts predating digests keep their historical behavior. */
  private replay(order: CollaborationOrder, createDigest: string): CollaborationOrder {
    if (order.createDigest !== undefined && order.createDigest !== createDigest) {
      throw AppError.conflict('requestId was already used for a different delivery.create intent');
    }
    return order;
  }
  public save(actor: string, id: string, input: Record<string, unknown>, orderVersion: number): CollaborationOrder {
    const tasks = this.tasks(input['tasks']);
    this.access.assert(actor, 'run', tasks.map((item) => item.repositoryId));
    return this.store.change((state) => {
      const order = state.orders.find((item) => item.id === id && item.projectId === this.projectId); if (!order) throw AppError.notFound('Delivery not found');
      this.access.assert(actor, 'run', [...order.tasks.map((item) => item.repositoryId), ...order.readRepositoryIds]);
      CollaborationInput.mutable(order.status);
      if (order.version !== orderVersion || ([STATUS.running, STATUS.paused] as readonly string[]).includes(order.status)) throw AppError.conflict('Plan conflict or execution is active');
      if (tasks.some((task) => !task.acceptance.length || !state.repositories.some((repo) => repo.id === task.repositoryId && repo.projectId === this.projectId && repo.active))) throw AppError.notFound('Repository missing, inactive or acceptance missing');
      const previous = new Map(order.tasks.map((item) => [item.id, item]));
      for (const old of order.tasks) if (old.childId && !tasks.some((task) => task.id === old.id && CollaborationInput.hash([task.repositoryId, task.title, task.prompt, task.acceptance, task.dependencies, task.contract]) === CollaborationInput.hash([old.repositoryId, old.title, old.prompt, old.acceptance, old.dependencies, old.contract]))) order.taskHistory.push(structuredClone(old));
      for (const repo of state.repositories.filter((repo) => tasks.some((task) => task.repositoryId === repo.id))) if (!order.repositories.some((item) => item.id === repo.id)) order.repositories.push(repo);
      for (const task of tasks) {
        const old = previous.get(task.id);
        if (old && CollaborationInput.hash([old.repositoryId, old.title, old.prompt, old.acceptance, old.dependencies, old.contract]) === CollaborationInput.hash([task.repositoryId, task.title, task.prompt, task.acceptance, task.dependencies, task.contract])) Object.assign(task, old);
      }
      if (order.candidates.length) order.candidateHistory.push({ snapshot: CollaborationInput.snapshot(order), commits: order.candidates.map((item) => ({ repositoryId: item.repositoryId, commit: item.commit })), artifacts: structuredClone(order.candidates), jointEvidence: structuredClone(order.jointEvidence), time: new Date().toISOString() });
      order.tasks = tasks; order.candidates = []; order.jointEvidence = []; delete order.jointSnapshot; order.approvals = []; order.status = STATUS.draft; order.version++; order.updatedAt = new Date().toISOString();
      this.access.audit(state, actor, COLLAB_AUDIT_OP.deliveryPlan, id, 'version ' + order.version); return order;
    });
  }
  public tasks(value: unknown): CollaborationTask[] {
    if (!Array.isArray(value) || value.length < 1 || value.length > 5) throw AppError.validation('Plan requires 1–5 tasks');
    const tasks = value.map((raw): CollaborationTask => {
      const row = CollaborationInput.record(raw);
      const id = CollaborationInput.text(row['id'], 'task id', 48);
      if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(id) || id === 'candidate') throw AppError.validation('Invalid task id');
      const dependencies = row['dependencies'] ?? [];
      if (!Array.isArray(dependencies) || dependencies.length > 5) throw AppError.validation('Invalid dependencies');
      return { id, repositoryId: CollaborationInput.text(row['repositoryId'], 'repository id', 100), title: CollaborationInput.text(row['title'], 'task title', 120), prompt: CollaborationInput.text(row['prompt'], 'task prompt'), acceptance: CollaborationInput.strings(row['acceptance'], 'task acceptance'), contract: typeof row['contract'] === 'string' ? row['contract'].slice(0, 16000) : '', dependencies: dependencies.map((item) => { const edge = CollaborationInput.record(item); if (![GIT.commit, 'contract', 'order'].includes(String(edge['kind']))) throw AppError.validation('Invalid dependency kind'); return { taskId: CollaborationInput.text(edge['taskId'], 'dependency id', 48), kind: edge['kind'] as 'commit' | 'contract' | 'order' }; }), status: STATUS.pending, consumed: {} };
    });
    for (let index = 0; index < tasks.length; index++) {
      const amount = CollaborationInput.record(value[index])['budgetMicros'];
      if (amount !== undefined) tasks[index]!.budgetMicros = CollaborationInput.integer(amount, 'task budget', 1);
    }
    const byId = new Map(tasks.map((item) => [item.id, item]));
    if (byId.size !== tasks.length) throw AppError.validation('Duplicate task id');
    const visiting = new Set<string>(), visited = new Set<string>();
    const visit = (id: string): void => {
      if (visiting.has(id)) throw AppError.validation('Dependency cycle');
      if (visited.has(id)) return;
      const task = byId.get(id); if (!task) throw AppError.notFound('Missing dependency: ' + id);
      visiting.add(id);
      for (const edge of task.dependencies) {
        const upstream = byId.get(edge.taskId);
        if (!upstream) throw AppError.notFound('Missing dependency');
        if (edge.kind === 'commit' && upstream.repositoryId !== task.repositoryId) throw AppError.validation('Cross-repository dependencies must use contract or order, never Git merge');
        if (edge.kind === 'contract' && !upstream.contract.trim()) throw AppError.validation('Contract dependency requires an explicit output contract');
        visit(edge.taskId);
      }
      visiting.delete(id); visited.add(id);
    };
    for (const task of tasks) visit(task.id);
    return tasks;
  }
}
