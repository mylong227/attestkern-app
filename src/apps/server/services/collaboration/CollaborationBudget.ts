import { COLLAB_AUDIT_OP, STATUS } from '@attestkern/app-contracts';
import { randomUUID } from 'node:crypto';
import type { ModelOutput, ModelRequest } from '../../../../host/kernel/contracts.ts';
import type { CollaborationState } from '../../../../types/delivery/CollaborationState.ts';
import type { CollaborationAccount } from '../../../../types/delivery/CollaborationAccount.ts';
import type { CollaborationOrganization } from '../../../../types/delivery/CollaborationOrganization.ts';
import type { CollaborationPrice } from '../../../../types/delivery/CollaborationPrice.ts';
import { CollaborationStore } from './CollaborationStore.ts';
import { CollaborationAccess } from './CollaborationAccess.ts';
import { CollaborationInput } from './CollaborationInput.ts';
import { CollaborationOrganizations } from './CollaborationOrganizations.ts';
import { AppError } from '../../runtime/AppError.ts';

/** The money ledger is independent of the legacy token quota display. Amounts use millionths. */
export class CollaborationBudget {
  public constructor(private readonly store: CollaborationStore, private readonly access: CollaborationAccess, private readonly projectId: string) {}
  public configure(actor: string, input: Record<string, unknown>, version: number): void {
    this.access.assert(actor, 'budget');
    this.store.change((state) => {
      const organization = this.organization(state), settings = organization.settings;
      const currency = CollaborationInput.text(input['currency'] ?? settings.currency, 'currency', 3);
      if (!/^[A-Z]{3}$/.test(currency)) throw AppError.validation('Currency must be an ISO currency code');
      if (currency !== settings.currency && (state.charges.length > 0 || state.accounts.length > 0)) throw AppError.conflict('Cannot change currency after accounting begins');
      const timeZone = CollaborationInput.text(input['timeZone'] ?? settings.timeZone, 'time zone', 100);
      new Intl.DateTimeFormat('en', { timeZone }).format();
      if (timeZone !== settings.timeZone && state.charges.length > 0) throw AppError.conflict('Cannot change time zone with existing charges');
      settings.currency = currency; settings.timeZone = timeZone;
      settings.organizationLimitMicros = CollaborationInput.integer(input['organizationLimitMicros'] ?? settings.organizationLimitMicros, 'organization limit', 1);
      const projectLimit = CollaborationInput.integer(input['projectLimitMicros'] ?? settings.projectLimits[this.projectId] ?? settings.projectLimitMicros, 'project limit', 1);
      settings.projectLimits[this.projectId] = projectLimit;
      if (typeof input['strictBudget'] === 'boolean') settings.strictBudget = input['strictBudget'];
      if (input['orderId'] !== undefined) {
        const order = state.orders.find((item) => item.id === input['orderId'] && item.projectId === this.projectId && item.organizationId === organization.id); if (!order) throw AppError.notFound('Delivery budget is outside this project');
        const account = state.accounts.find((item) => item.organizationId === organization.id && item.scope === 'order' && item.ownerId === (order.parentId ?? order.id)); if (!account) throw AppError.notFound('Delivery account missing');
        const before = account.limitMicros;
        account.limitMicros = CollaborationInput.integer(input['orderLimitMicros'], 'delivery budget limit', 1);
        this.access.audit(state, actor, COLLAB_AUDIT_OP.budgetDelivery, order.id, JSON.stringify({ before, after: account.limitMicros, reason: input['reason'] }));
      }
      if (input['model'] !== undefined) this.addPrice(state, organization, input, actor);
      for (const account of state.accounts.filter((item) => item.organizationId === organization.id)) {
        if (account.period !== this.period(settings.timeZone)) continue;
        if (account.scope === 'organization') account.limitMicros = settings.organizationLimitMicros;
        if (account.scope === 'project' && account.ownerId === this.projectId) account.limitMicros = projectLimit;
      }
      CollaborationOrganizations.mirrorLegacySettings(state, organization);
      this.access.audit(state, actor, COLLAB_AUDIT_OP.budgetConfigure, 'project', CollaborationInput.text(input['reason'] ?? 'Initial budget configuration', 'reason', 500));
    }, version);
  }
  public reserve(actor: string, orderId: string, model: string, request: ModelRequest, phase: string): string {
    this.access.assert(actor, 'run', this.orderRepositories(orderId, phase));
    const id = randomUUID();
    this.store.change((state) => {
      const organization = this.organization(state), order = state.orders.find((item) => item.id === orderId);
      if (!organization.active) throw AppError.forbidden('Organization is archived read-only');
      if (!order || order.projectId !== this.projectId || order.organizationId !== organization.id) throw AppError.notFound('Delivery not found');
      const price = this.price(organization, model);
      if (!price) throw AppError.conflict('Budget blocked: configure input/output prices for model ' + model);
      if (price.currency !== organization.settings.currency) throw AppError.conflict('Budget blocked: model price currency differs from the organization');
      if (organization.settings.strictBudget && price.capability !== 'bounded') throw AppError.conflict('Budget blocked: strict mode requires a bounded price capability');
      const output = CollaborationInput.integer(request.maxOutputTokens ?? 2048, 'maximum output tokens', 1, 131072);
      const input = Buffer.byteLength(JSON.stringify(request), 'utf8') + 4096;
      const amount = this.cost(input, output, price.input, price.output);
      const period = this.period(organization.settings.timeZone), root = order.parentId ?? order.id;
      const accounts = [this.account(state, organization.id, 'organization', 'organization', period, organization.settings.organizationLimitMicros), this.account(state, organization.id, 'project', this.projectId, period, organization.settings.projectLimits[this.projectId] ?? organization.settings.projectLimitMicros), ...state.accounts.filter((item) => item.organizationId === organization.id && item.scope === 'order' && item.ownerId === root)];
      if (accounts.length !== 3) throw AppError.conflict('Delivery budget is not configured');
      const taskId = phase.split('#')[1];
      if (taskId) {
        const task = order.tasks.find((item) => item.id === taskId); if (!task) throw AppError.notFound('Task budget scope missing');
        const taskOwner = root + ':' + taskId;
        let account = state.accounts.find((item) => item.organizationId === organization.id && item.scope === 'task' && item.ownerId === taskOwner);
        if (!account) { account = { id: 'task:' + organization.id + ':' + taskOwner, organizationId: organization.id, scope: 'task', ownerId: taskOwner, period: 'lifetime', limitMicros: task.budgetMicros ?? accounts[2]!.limitMicros, spentMicros: 0, reservedMicros: 0 }; state.accounts.push(account); }
        accounts.push(account);
      }
      if (accounts.some((item) => item.spentMicros + item.reservedMicros + amount > item.limitMicros)) throw AppError.conflict('Budget exhausted; existing work is preserved');
      if (phase.startsWith('repair')) {
        const chainIds = state.orders.filter((item) => item.organizationId === organization.id && (item.parentId ?? item.id) === root).map((item) => item.id);
        const used = state.charges.filter((item) => chainIds.includes(item.orderId) && item.phase.startsWith('repair') && item.status !== STATUS.released).reduce((sum, item) => sum + (item.actualMicros ?? item.reservedMicros), 0);
        const policy = state.orders.find((item) => item.id === root)?.repair;
        if (!policy?.enabled || used + amount > policy.budgetMicros) throw AppError.conflict('Repair budget exhausted');
      }
      for (const account of accounts) account.reservedMicros += amount;
      state.charges.push({ id, orderId, actorId: actor, model, accountIds: accounts.map((item) => item.id), phase, reservedMicros: amount, price: { input: price.input, output: price.output, version: price.version, source: price.source, effectiveAt: price.effectiveAt, currency: price.currency, capability: price.capability }, revisions: [], status: STATUS.reserved, createdAt: new Date().toISOString() });
    });
    return id;
  }
  public estimate(actor: string, input: Record<string, unknown>): Record<string, unknown> {
    this.access.assert(actor, 'read');
    const state = this.store.read(), organization = this.organization(state), model = CollaborationInput.text(input['model'], 'model', 200);
    const price = this.price(organization, model), calls = CollaborationInput.integer(input['calls'] ?? 1, 'estimated calls', 1, 1000);
    const inputTokens = CollaborationInput.integer(input['inputTokens'] ?? 4096, 'estimated input tokens', 1, 100_000_000);
    const outputTokens = CollaborationInput.integer(input['outputTokens'] ?? 2048, 'estimated output tokens', 1, 10_000_000);
    const repairMicros = CollaborationInput.integer(input['repairMicros'] ?? 0, 'estimated repair reserve');
    if (!price) return { known: false, model, lowMicros: repairMicros, highMicros: null, repairMicros, reason: 'Missing configured price' };
    const low = calls * this.cost(Math.ceil(inputTokens * 0.8), Math.ceil(outputTokens * 0.8), price.input, price.output) + repairMicros;
    const high = calls * this.cost(Math.ceil(inputTokens * 1.25), Math.ceil(outputTokens * 1.25), price.input, price.output) + repairMicros;
    return { known: true, model, lowMicros: low, highMicros: high, repairMicros, currency: organization.settings.currency, price: { version: price.version, source: price.source, effectiveAt: price.effectiveAt, capability: price.capability }, strictReady: price.capability === 'bounded' };
  }
  public complete(id: string, output: ModelOutput): void {
    const usage = output.usage;
    if (!usage || usage.estimated === true || usage.promptTokens === undefined || usage.completionTokens === undefined) { this.unknown(id); return; }
    this.store.change((state) => {
      const charge = state.charges.find((item) => item.id === id);
      if (!charge || charge.status === STATUS.settled || charge.status === STATUS.released) return;
      const input = CollaborationInput.integer(usage.promptTokens, 'reported input tokens');
      const outputTokens = CollaborationInput.integer(usage.completionTokens, 'reported output tokens');
      this.settle(state, id, this.cost(input, outputTokens, charge.price.input, charge.price.output), charge.actorId, 'provider usage');
    });
  }
  public unknown(id: string): void {
    this.store.change((state) => { const row = state.charges.find((item) => item.id === id); if (row?.status === STATUS.reserved) row.status = STATUS.unknown; });
  }
  public reconcile(actor: string, id: string, amount: number, receipt: string, version: number): void {
    this.access.assert(actor, 'budget');
    CollaborationInput.integer(amount, 'confirmed charge');
    const charge = this.store.read().charges.find((item) => item.id === id);
    if (!charge || !this.store.read().orders.some((item) => item.id === charge.orderId && item.projectId === this.projectId && item.organizationId === this.access.organization().id)) throw AppError.notFound('Charge is outside this project');
    this.store.change((state) => { this.settle(state, id, amount, actor, CollaborationInput.text(receipt, 'billing evidence', 1000)); this.access.audit(state, actor, COLLAB_AUDIT_OP.budgetReconcile, id, receipt); }, version);
  }
  public addOrder(state: CollaborationState, orderId: string, limitMicros: number): void {
    const organization = this.organization(state);
    state.accounts.push({ id: 'order:' + organization.id + ':' + orderId, organizationId: organization.id, scope: 'order', ownerId: orderId, period: 'lifetime', limitMicros: CollaborationInput.integer(limitMicros, 'delivery budget', 1), spentMicros: 0, reservedMicros: 0 });
  }
  private addPrice(state: CollaborationState, organization: CollaborationOrganization, input: Record<string, unknown>, actor: string): void {
    const model = CollaborationInput.text(input['model'], 'model', 200), previous = organization.settings.prices.filter((item) => item.model === model);
    const effectiveAt = CollaborationInput.text(input['effectiveAt'] ?? new Date().toISOString(), 'price effective time', 40);
    if (!Number.isFinite(Date.parse(effectiveAt))) throw AppError.validation('Invalid price effective time');
    const capability = CollaborationInput.text(input['capability'] ?? 'bounded', 'price capability', 20);
    if (!['bounded', 'unknown'].includes(capability)) throw AppError.validation('Invalid price capability');
    const price: CollaborationPrice = { model, input: CollaborationInput.integer(input['inputPrice'], 'input price per million tokens'), output: CollaborationInput.integer(input['outputPrice'], 'output price per million tokens'), version: Math.max(0, ...previous.map((item) => item.version)) + 1, source: CollaborationInput.text(input['priceSource'] ?? 'manual', 'price source', 200), effectiveAt: new Date(effectiveAt).toISOString(), currency: organization.settings.currency, capability: capability as CollaborationPrice['capability'] };
    organization.settings.prices.push(price);
    this.access.audit(state, actor, 'budget.price.add', model, JSON.stringify(price));
  }
  private settle(state: CollaborationState, id: string, amount: number, actorId: string, receipt: string): void {
    const charge = state.charges.find((item) => item.id === id);
    if (!charge) throw AppError.notFound('Charge not found');
    const current = charge.actualMicros ?? 0, difference = amount - current;
    if ((charge.status === STATUS.settled || charge.status === STATUS.released) && difference === 0) return;
    if (charge.status === STATUS.reserved || charge.status === STATUS.unknown) {
      for (const accountId of charge.accountIds) {
        const account = state.accounts.find((item) => item.id === accountId);
        if (!account || account.reservedMicros < charge.reservedMicros) throw AppError.internal('Ledger reservation mismatch', 'possible');
        account.reservedMicros -= charge.reservedMicros;
        CollaborationInput.integer(account.reservedMicros, 'reserved balance');
      }
    }
    for (const accountId of charge.accountIds) {
      const account = state.accounts.find((item) => item.id === accountId); if (!account) throw AppError.internal('Ledger account missing', 'possible');
      account.spentMicros += difference;
      if (!Number.isSafeInteger(account.spentMicros) || account.spentMicros < 0) throw AppError.internal('Invalid settled balance', 'possible');
    }
    charge.actualMicros = amount; charge.status = amount === 0 ? 'released' : 'settled'; if (charge.receipt === undefined) charge.receipt = receipt;
    charge.revisions.push({ time: new Date().toISOString(), actorId, amountMicros: amount, differenceMicros: difference, receipt });
    if (charge.phase.startsWith('repair')) { const order = state.orders.find((item) => item.id === charge.orderId); const root = state.orders.find((item) => item.id === (order?.parentId ?? order?.id)); if (root) root.repair.spentMicros += difference; }
  }
  private price(organization: CollaborationOrganization, model: string): CollaborationPrice | undefined {
    return organization.settings.prices.filter((item) => item.model === model && Date.parse(item.effectiveAt) <= Date.now()).sort((a, b) => a.version - b.version).at(-1);
  }
  private cost(input: number, output: number, inputPrice: number, outputPrice: number): number { return CollaborationInput.integer(Math.ceil((input * inputPrice + output * outputPrice) / 1_000_000), 'request cost'); }
  private period(timeZone: string): string { const parts = new Intl.DateTimeFormat('en', { timeZone, year: 'numeric', month: '2-digit' }).formatToParts(new Date()); return parts.find((item) => item.type === 'year')!.value + '-' + parts.find((item) => item.type === 'month')!.value; }
  private account(state: CollaborationState, organizationId: string, scope: 'organization' | 'project', ownerId: string, period: string, limitMicros: number): CollaborationAccount {
    const id = scope === 'project' ? 'project:' + organizationId + ':' + ownerId + ':' + period : 'organization:' + organizationId + ':' + period;
    let account = state.accounts.find((item) => item.organizationId === organizationId && item.scope === scope && item.ownerId === ownerId && item.period === period);
    if (!account) { account = { id, organizationId, scope, ownerId, period, limitMicros, spentMicros: 0, reservedMicros: 0 }; state.accounts.push(account); }
    return account;
  }
  private organization(state: CollaborationState): CollaborationOrganization { return this.access.organization(state); }
  private orderRepositories(orderId: string, phase: string): string[] { const order = this.store.read().orders.find((item) => item.id === orderId); const taskId = phase.split('#')[1]; return order?.tasks.filter((item) => !taskId || item.id === taskId).map((item) => item.repositoryId) ?? []; }
}
