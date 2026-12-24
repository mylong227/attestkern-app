import { COLLAB_RPC, COLLAB_ROLE, CollaborationCommandValidator, WEBHOOK_REPAIR_SOURCE } from '@attestkern/app-contracts';
import type { CollaborationRpcMethod } from '@attestkern/app-contracts';
import type { CollaborationReply } from '@attestkern/app-contracts/delivery/CollaborationReply.ts';
import type { CollaborationOrder } from '@attestkern/app-contracts/delivery/CollaborationOrder.ts';
import type { CollaborationViewState } from './CollaborationViewState.ts';
import type { CollaborationTaskDraft } from './CollaborationTaskDraft.ts';
import { DeliveryId } from '../delivery/DeliveryId.ts';

/** Owns drafts and request generations; polling never replaces unsaved input. */
export class CollaborationController {
  private state: CollaborationViewState = { snapshot: null, page: 'overview', selectedId: null, busy: false, error: null, modal: null, draft: {}, tasks: [], result: null };
  private readonly listeners = new Set<() => void>();
  private generation = 0;
  private mounted = false;
  private loading = false;
  private requestId = DeliveryId.create();
  public constructor(private readonly call: (method: CollaborationRpcMethod, input: Record<string, unknown>, repo?: string) => Promise<CollaborationReply>) {}
  public readonly snapshot = (): CollaborationViewState => this.state;
  public readonly subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  public mount(): () => void {
    this.mounted = true; this.generation++; void this.refresh();
    const timer = setInterval(() => { if (!this.state.busy) void this.refresh(); }, 3000);
    return () => { this.mounted = false; this.generation++; clearInterval(timer); this.state = { ...this.state, draft: {}, result: null }; };
  }
  public async refresh(): Promise<void> {
    if (this.loading) return; this.loading = true; const generation = this.generation;
    try { const reply = await this.call(COLLAB_RPC.snapshot, {}, this.state.snapshot?.repo); if (this.current(generation) && reply.snapshot.data.version >= (this.state.snapshot?.data.version ?? 0)) this.patch({ snapshot: reply.snapshot, error: null }); }
    catch (error) { if (this.current(generation)) this.patch({ error: this.message(error) }); }
    finally { this.loading = false; }
  }
  public select(id: string): void { this.patch({ selectedId: id, page: 'delivery', result: null }); }
  public page(page: string): void { this.patch({ page, result: null }); }
  public draft(name: string, value: string | boolean): void { this.patch({ draft: { ...this.state.draft, [name]: value } }); }
  public open(modal: string, id?: string): void {
    const order = this.order();
    this.requestId = DeliveryId.create();
    const baseStateVersion = String(this.state.snapshot?.data.version ?? 0), baseOrderVersion = String(order?.version ?? 0);
    const initial: Record<string, string | boolean> = { budget: '10', concurrency: '2', dependencyPolicy: 'manual', repairRounds: '2', repairBudget: '1', repairEnabled: false, repairWebhookChecks: false, repairWebhookReview: false, role: COLLAB_ROLE.developer, days: '7', target: 'main', currency: this.state.snapshot?.data.settings.currency ?? 'USD', strictBudget: this.state.snapshot?.data.settings.strictBudget !== false, model: this.state.snapshot?.model ?? '', organizationLimit: String((this.state.snapshot?.data.settings.organizationLimitMicros ?? 100000000) / 1000000), projectLimit: String((this.state.snapshot?.data.settings.projectLimitMicros ?? 100000000) / 1000000), inputPrice: '', outputPrice: '', priceSource: 'manual', effectiveAt: new Date().toISOString().slice(0, 16), capability: 'bounded', reason: '', id: id ?? '', organizationName: this.state.snapshot?.data.organizations[0]?.name ?? '', newOwnerId: '', confirmed: false, autoRepair: this.state.snapshot?.data.webhooks.find((item) => item.repositoryId === id)?.autoRepair === true, repairChecks: true, repairReview: true, secret: '' };
    if (modal === 'plan' && order) {
      this.patch({ tasks: order.tasks.map((task) => ({ id: task.id, repositoryId: task.repositoryId, title: task.title, prompt: task.prompt, acceptance: task.acceptance.join('\n'), contract: task.contract, budget: task.budgetMicros === undefined ? '' : String(task.budgetMicros / 1000000), dependencies: structuredClone(task.dependencies) })) });
    } else this.patch({ tasks: [] });
    if (modal === 'repository' && id) {
      const repo = this.state.snapshot?.data.repositories.find((item) => item.id === id);
      if (repo) Object.assign(initial, { name: repo.name, path: repo.path, target: repo.target, checks: repo.checks.map((item) => item.command).join('\n'), remoteOwner: repo.remote?.owner ?? '', remoteRepository: repo.remote?.repository ?? '', active: repo.active });
    }
    if (modal === 'budget' && order) initial['orderBudget'] = String((this.state.snapshot?.data.accounts.find((item) => item.scope === 'order' && item.ownerId === (order.parentId ?? order.id))?.limitMicros ?? 0) / 1000000);
    if (modal === 'webhook' && id) { const hook = this.state.snapshot?.data.webhooks.find((item) => item.repositoryId === id); Object.assign(initial, { repositoryId: id, autoRepair: hook?.autoRepair === true, repairChecks: hook?.repairSources.includes(WEBHOOK_REPAIR_SOURCE.checks) !== false, repairReview: hook?.repairSources.includes(WEBHOOK_REPAIR_SOURCE.review) !== false }); }
    this.patch({ modal, draft: { ...initial, baseStateVersion, baseOrderVersion }, error: null, result: null });
  }
  public closeModal(): void { this.patch({ modal: null, draft: {}, result: null }); }
  public async cancelRepair(): Promise<void> {
    const generation = this.generation, order = this.order(); if (!order) return;
    try { await this.call(COLLAB_RPC.order.stop, { id: order.id }, this.state.snapshot?.repo); }
    catch (error) { if (this.current(generation)) this.patch({ error: this.message(error) }); }
  }
  public addTask(): void {
    if (this.state.tasks.length >= 5) return;
    const repositoryId = this.state.snapshot?.data.repositories.find((item) => item.active)?.id ?? '';
    let n = this.state.tasks.length + 1; while (this.state.tasks.some((item) => item.id === 'task' + n)) n++;
    this.patch({ tasks: [...this.state.tasks, { id: 'task' + n, repositoryId, title: '', prompt: '', acceptance: '', contract: '', budget: '', dependencies: [] }] });
  }
  public task(id: string, update: Partial<CollaborationTaskDraft>): void { this.patch({ tasks: this.state.tasks.map((item) => item.id === id ? { ...item, ...update } : item) }); }
  public removeTask(id: string): void { this.patch({ tasks: this.state.tasks.filter((item) => item.id !== id).map((item) => ({ ...item, dependencies: item.dependencies.filter((edge) => edge.taskId !== id) })) }); }
  public order(): CollaborationOrder | undefined { return this.state.snapshot?.data.orders.find((item) => item.id === this.state.selectedId); }
  public async action(method: CollaborationRpcMethod, extra: Record<string, unknown> = {}): Promise<void> {
    if (this.state.busy) return;
    const generation = this.generation, order = this.order(), previous = this.state.snapshot;
    this.patch({ busy: true, error: null });
    try {
      // Only publish envelope fields that this scoped method declares; e.g. start does not accept a state version.
      const accepted = new Set(CollaborationCommandValidator.fieldsOf(method).map((field) => field.name));
      const payload: Record<string, unknown> = { version: previous?.data.version, id: order?.id, orderVersion: order?.version, snapshot: order ? previous?.snapshots[order.id] : undefined, ...extra };
      for (const key of ['version', 'id', 'orderVersion', 'snapshot']) if (!accepted.has(key)) delete payload[key];
      const reply = await this.call(method, payload, previous?.repo);
      if (!this.current(generation)) return;
      const result = reply.result;
      const createdId = ([COLLAB_RPC.order.create, COLLAB_RPC.repair.trigger] as readonly CollaborationRpcMethod[]).includes(method) && typeof result === 'object' && result !== null && 'id' in result ? String(result.id) : null;
      const visibleResult = this.state.selectedId === order?.id || !order ? result : null;
      this.patch({ snapshot: reply.snapshot.data.version >= (this.state.snapshot?.data.version ?? 0) ? reply.snapshot : this.state.snapshot, result: method === COLLAB_RPC.member.invite && this.state.modal !== 'invite' ? null : visibleResult ?? null, busy: false, ...(createdId ? { selectedId: createdId, page: 'delivery' } : {}) });
    } catch (error) { if (this.current(generation)) { this.patch({ busy: false, error: this.message(error) }); await this.refresh(); if (this.current(generation)) this.patch({ error: this.message(error) }); } }
  }
  public async submit(): Promise<void> {
    const form = this.state.draft, modal = this.state.modal;
    const text = (key: string): string => typeof form[key] === 'string' ? String(form[key]) : '';
    const money = (key: string): number => Math.round(Number(text(key)) * 1000000);
    const lines = (value: string): string[] => value.split('\n').map((item) => item.trim()).filter(Boolean);
    let method: CollaborationRpcMethod, input: Record<string, unknown>;
    if (modal === 'repository') {
      method = text('id') ? COLLAB_RPC.repository.update : COLLAB_RPC.repository.add; input = { id: text('id'), name: text('name'), path: text('path'), target: text('target'), remoteOwner: text('remoteOwner'), remoteRepository: text('remoteRepository'), active: form['active'] !== false, checks: lines(text('checks')).map((command, index) => ({ name: 'check ' + (index + 1), command, timeoutMs: 120000 })) };
    } else if (modal === 'create' || modal === 'plan') {
      method = modal === 'create' ? COLLAB_RPC.order.create : COLLAB_RPC.order.plan;
      const acceptance = lines(text('acceptance'));
      const referenceIds = this.state.snapshot?.data.repositories.filter((repo) => form['reference:' + repo.id] === true && !this.state.tasks.some((task) => task.repositoryId === repo.id)).map((repo) => repo.id) ?? [];
      input = { ...(text('jointChecks').trim() ? { jointChecks: lines(text('jointChecks')).map((command, index) => ({ name: 'joint ' + (index + 1), command, timeoutMs: 120000 })) } : {}), requestId: this.requestId, goal: text('goal'), acceptance, readRepositoryIds: referenceIds, readFiles: Object.fromEntries(referenceIds.map((id) => [id, lines(text('reference-files:' + id))])), budgetMicros: money('budget'), concurrency: Number(text('concurrency')), dependencyPolicy: text('dependencyPolicy'), repairEnabled: form['repairEnabled'] === true, repairRounds: Number(text('repairRounds')), repairBudgetMicros: money('repairBudget'), repairWebhookChecks: form['repairWebhookChecks'] === true, repairWebhookReview: form['repairWebhookReview'] === true, tasks: this.state.tasks.map((task) => ({ ...task, ...(task.budget.trim() ? { budgetMicros: Math.round(Number(task.budget) * 1000000) } : {}), prompt: task.prompt || task.title, acceptance: lines(task.acceptance).length ? lines(task.acceptance) : acceptance })) };
    } else if (modal === 'budget') {
      method = COLLAB_RPC.budget.configure; input = { ...(text('orderBudget') ? { orderId: this.order()?.id, orderLimitMicros: money('orderBudget') } : {}), currency: text('currency'), organizationLimitMicros: money('organizationLimit'), projectLimitMicros: money('projectLimit'), strictBudget: form['strictBudget'] === true, reason: text('reason'), ...(text('inputPrice') && text('outputPrice') ? { model: text('model'), inputPrice: money('inputPrice'), outputPrice: money('outputPrice'), priceSource: text('priceSource'), effectiveAt: new Date(text('effectiveAt')).toISOString(), capability: text('capability') } : {}) };
    } else if (modal === 'invite') {
      const repositoryIds = this.state.snapshot?.data.repositories.filter((item) => item.active && form['scope:' + item.id] === true).map((item) => item.id) ?? [];
      method = COLLAB_RPC.member.invite; input = { name: text('name'), role: text('role'), days: Number(text('days')), repositoryIds, directoryPermissions: repositoryIds.map((repositoryId) => ({ repositoryId, read: lines(text('readPaths:' + repositoryId)), write: lines(text('writePaths:' + repositoryId)) })).filter((item) => item.read.length || item.write.length) };
    } else if (modal === 'github') {
      method = COLLAB_RPC.github.connect; input = { id: text('id'), token: text('token') };
    } else if (modal === 'webhook') {
      method = COLLAB_RPC.webhook.configure; input = { repositoryId: text('repositoryId'), secret: text('secret'), autoRepair: form['autoRepair'] === true, enabled: true, repairSources: [...(form['repairChecks'] === true ? [WEBHOOK_REPAIR_SOURCE.checks] : []), ...(form['repairReview'] === true ? [WEBHOOK_REPAIR_SOURCE.review] : [])] };
    } else if (modal === 'organization-create') {
      method = COLLAB_RPC.organization.create; input = { name: text('organizationName') };
    } else if (modal === 'organization-rename') {
      method = COLLAB_RPC.organization.rename; input = { name: text('organizationName') };
    } else if (modal === 'organization-transfer') {
      method = COLLAB_RPC.organization.transfer; input = { newOwnerId: text('newOwnerId') };
    } else if (modal === 'organization-delete') {
      method = COLLAB_RPC.organization.delete; input = { confirmed: form['confirmed'] === true };
    } else if (modal === 'repair') {
      method = COLLAB_RPC.repair.trigger; input = { evidence: text('evidence'), authorized: form['authorized'] === true };
    } else if (modal === 'reconcile') {
      method = COLLAB_RPC.budget.reconcile; input = { id: text('id'), amountMicros: money('amount'), receipt: text('receipt') };
    } else if (modal === 'merge') {
      const pull = this.state.snapshot?.data.pullRequests.find((item) => item.id === text('id'));
      method = COLLAB_RPC.pr.merge; input = { id: pull?.id, head: pull?.head, authorized: form['authorized'] === true };
    } else if (modal === 'publish') {
      const row = this.state.result;
      if (typeof row !== 'object' || row === null || !('id' in row) || !('snapshot' in row)) return;
      method = COLLAB_RPC.pr.publish; input = { id: row.id, snapshot: row.snapshot, authorizePush: form['authorizePush'] === true, authorizeCreate: form['authorizeCreate'] === true, ready: form['ready'] === true };
    } else if (modal === 'archive') {
      method = COLLAB_RPC.order.archive; input = { discard: form['discard'] === true, confirmed: form['confirmed'] === true };
    } else return;
    await this.action(method, { version: Number(form['baseStateVersion']), orderVersion: Number(form['baseOrderVersion']), ...input });
    if (!this.state.error) {
      if (method === COLLAB_RPC.member.invite) this.patch({ draft: {}, modal: 'invite-result' });
      else this.patch({ modal: null, draft: {} });
    }
  }
  public async preview(repositoryId: string): Promise<void> { await this.action(COLLAB_RPC.pr.preview, { repositoryId }); if (!this.state.error) this.patch({ modal: 'publish', draft: {} }); }
  public async estimate(): Promise<void> {
    const generation = this.generation, form = this.state.draft, text = (key: string): string => typeof form[key] === 'string' ? String(form[key]) : '';
    const inputTokens = Math.max(256, Math.ceil((text('goal').length + this.state.tasks.reduce((sum, task) => sum + task.prompt.length + task.acceptance.length, 0)) / 3));
    try {
      const reply = await this.call(COLLAB_RPC.budget.estimate, { model: text('model') || this.state.snapshot?.model, inputTokens, outputTokens: Math.max(512, this.state.tasks.length * 2048), calls: Math.max(1, this.state.tasks.length * 3), repairMicros: Math.ceil(Number(text('repairBudget') || 0) * 1000000) }, this.state.snapshot?.repo);
      if (this.current(generation)) this.patch({ result: reply.result ?? null, error: null });
    } catch (error) { if (this.current(generation)) this.patch({ error: this.message(error) }); }
  }
  public export(): void {
    if (!this.state.snapshot) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(this.state.snapshot, null, 2)], { type: 'application/json' }));
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = 'attestkern-delivery.json'; anchor.click(); URL.revokeObjectURL(url);
  }
  public format(amount: number): string { return (amount / 1000000).toLocaleString(undefined, { maximumFractionDigits: 6 }); }
  private current(generation: number): boolean { return this.mounted && this.generation === generation; }
  private patch(update: Partial<CollaborationViewState>): void { this.state = { ...this.state, ...update }; for (const listener of this.listeners) listener(); }
  private message(error: unknown): string { return error instanceof Error ? error.message : String(error); }
}
