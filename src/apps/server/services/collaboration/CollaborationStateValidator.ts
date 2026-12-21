import {
  COLLAB_ROLE,
  COLLAB_ROLE_VALUES,
  ORDER_STATUS_VALUES,
  REPAIR_SOURCE_VALUES,
  STATUS,
} from '@attestkern/app-contracts';
import type { CollaborationState } from '../../../../types/delivery/CollaborationState.ts';
import type { CollaborationMember } from '../../../../types/delivery/CollaborationMember.ts';
import type { CollaborationMembership } from '../../../../types/delivery/CollaborationMembership.ts';
import { CollaborationInput } from './CollaborationInput.ts';
import { CollaborationOrganizations } from './CollaborationOrganizations.ts';
import { AppError } from '../../runtime/AppError.ts';
import { CollaborationPathPolicy } from './CollaborationPathPolicy.ts';

/** Fail closed on damaged or future data, while migrating schema 2 without losing receipts. */
export class CollaborationStateValidator {
  public static validate(value: unknown): CollaborationState {
    const parsed = CollaborationInput.record(value), schema = Number(parsed['schema']);
    if (schema !== 2 && schema !== 3) throw AppError.internal('Unsupported collaboration state schema');
    const state = schema === 2 ? this.migrate(parsed) : parsed as unknown as CollaborationState;
    this.validateVersionThree(state);
    return state;
  }
  private static migrate(parsed: Record<string, unknown>): CollaborationState {
    const state = structuredClone(parsed) as unknown as CollaborationState;
    const now = new Date().toISOString();
    const owner = state.members.find((item) => item.role === COLLAB_ROLE.owner && item.active) ?? state.members[0];
    if (!owner) throw AppError.internal('Organization requires an owner');
    const organizationId = 'default-organization';
    const projectIds = [...new Set(state.repositories.map((item) => item.projectId))];
    const prices = state.settings.prices.map((price) => ({ ...price, source: 'legacy-manual', effectiveAt: '1970-01-01T00:00:00.000Z', currency: state.settings.currency, capability: 'bounded' as const }));
    state.organizations = [{ id: organizationId, name: '默认组织', ownerId: owner.id, active: true, createdAt: now, projectIds, repositoryIds: state.repositories.map((item) => item.id), settings: { currency: state.settings.currency, timeZone: state.settings.timeZone, authorCannotApprove: state.settings.authorCannotApprove, strictBudget: true, organizationLimitMicros: state.settings.organizationLimitMicros, projectLimitMicros: state.settings.projectLimitMicros, projectLimits: state.settings.projectLimits, prices } }];
    state.projectOrganizations = Object.fromEntries(projectIds.map((id) => [id, organizationId]));
    state.webhooks = [];
    state.settings.strictBudget = true;
    state.settings.prices = prices;
    for (const member of state.members) member.memberships = [{ organizationId, role: member.role, repositoryIds: member.repositoryIds, directories: [] }];
    for (const repository of state.repositories) repository.organizationId = organizationId;
    for (const order of state.orders) { order.organizationId = organizationId; order.repair.sources = []; }
    for (const account of state.accounts) account.organizationId = organizationId;
    for (const charge of state.charges) { charge.revisions = []; charge.price.source = 'legacy-manual'; charge.price.effectiveAt = '1970-01-01T00:00:00.000Z'; charge.price.currency = state.settings.currency; charge.price.capability = 'bounded'; }
    state.schema = 3;
    return state;
  }
  private static validateVersionThree(state: CollaborationState): void {
    if (state.schema !== 3) throw AppError.internal('Unsupported collaboration state schema');
    CollaborationInput.integer(state.version, 'state version', 1);
    for (const key of ['organizations', 'repositories', 'orders', 'members', 'accounts', 'charges', 'pullRequests', 'audit', 'operations', 'webhooks'] as const) {
      if (!Array.isArray(state[key])) throw AppError.internal('Malformed collaboration state: ' + key);
    }
    if (!state.projectOrganizations || typeof state.projectOrganizations !== 'object' || Array.isArray(state.projectOrganizations)) throw AppError.internal('Malformed project organizations');
    for (const rows of [state.organizations, state.repositories, state.orders, state.members, state.accounts, state.charges, state.pullRequests, state.audit, state.webhooks]) {
      const ids = rows.map((row) => CollaborationInput.text(row.id, 'record id'));
      if (new Set(ids).size !== ids.length) throw AppError.internal('Duplicate persisted record id');
    }
    for (const organization of state.organizations) this.organization(organization);
    for (const [projectId, organizationId] of Object.entries(state.projectOrganizations)) {
      CollaborationInput.text(projectId, 'project id');
      const organization = state.organizations.find((item) => item.id === organizationId);
      if (!organization || !organization.projectIds.includes(projectId)) throw AppError.internal('Project organization mapping is inconsistent');
    }
    for (const repository of state.repositories) {
      CollaborationInput.text(repository.path, 'repository path'); CollaborationInput.text(repository.projectId, 'repository project'); CollaborationInput.text(repository.target, 'target'); CollaborationInput.text(repository.name, 'repository name');
      if (!state.organizations.some((item) => item.id === repository.organizationId && item.repositoryIds.includes(repository.id))) throw AppError.internal('Repository organization mapping is inconsistent');
      if (typeof repository.active !== 'boolean' || !Array.isArray(repository.checks)) throw AppError.internal('Malformed repository');
    }
    for (const member of state.members) this.member(member, state);
    for (const organization of state.organizations) {
      const owner = state.members.find((item) => item.id === organization.ownerId && item.active);
      if (!owner || CollaborationOrganizations.membership(owner, organization.id)?.role !== COLLAB_ROLE.owner) throw AppError.internal('Organization requires an active owner');
    }
    const settings = this.settings(state.settings);
    for (const account of state.accounts) {
      this.choice(account.scope, ['organization', 'project', 'order', 'task'], 'account scope');
      if (!state.organizations.some((item) => item.id === account.organizationId)) throw AppError.internal('Malformed account organization');
      for (const amount of [account.limitMicros, account.spentMicros, account.reservedMicros]) CollaborationInput.integer(amount, 'account amount');
    }
    for (const charge of state.charges) {
      this.choice(charge.status, ['reserved', 'unknown', 'settled', 'released'], 'charge status');
      CollaborationInput.integer(charge.reservedMicros, 'charge reservation');
      if (charge.actualMicros !== undefined) CollaborationInput.integer(charge.actualMicros, 'actual charge');
      if (!Array.isArray(charge.accountIds) || ![3, 4].includes(charge.accountIds.length) || new Set(charge.accountIds).size !== charge.accountIds.length || charge.accountIds.some((id) => !state.accounts.some((item) => item.id === id))) throw AppError.internal('Malformed charge accounts');
      for (const amount of [charge.price.input, charge.price.output, charge.price.version]) CollaborationInput.integer(amount, 'charge price');
      this.choice(charge.price.capability, ['bounded', 'unknown'], 'charge price capability');
      CollaborationInput.text(charge.price.source, 'charge price source'); this.date(charge.price.effectiveAt, 'charge price effective time'); if (!/^[A-Z]{3}$/.test(charge.price.currency)) throw AppError.internal('Malformed charge currency');
      if (!Array.isArray(charge.revisions)) throw AppError.internal('Malformed charge revisions');
      for (const revision of charge.revisions) { this.date(revision.time, 'charge revision time'); CollaborationInput.text(revision.actorId, 'charge revision actor'); for (const amount of [revision.amountMicros, revision.differenceMicros]) CollaborationInput.integer(amount, 'charge revision', Number.MIN_SAFE_INTEGER); CollaborationInput.text(revision.receipt, 'charge revision receipt', 1000); }
    }
    // 一次遍历聚合所有账户的 reserved/spent：此前每个账户都 filter 全部 charges，
    // 账户 × 流水呈 O(n²)，而 read() 在每次 access.assert/order/snapshot 都跑一遍。
    const reservedByAccount = new Map<string, number>();
    const spentByAccount = new Map<string, number>();
    for (const charge of state.charges) {
      for (const accountId of charge.accountIds) {
        if (charge.status === STATUS.reserved || charge.status === STATUS.unknown) {
          reservedByAccount.set(accountId, (reservedByAccount.get(accountId) ?? 0) + charge.reservedMicros);
        } else if (charge.status === STATUS.settled) {
          spentByAccount.set(accountId, (spentByAccount.get(accountId) ?? 0) + (charge.actualMicros ?? 0));
        }
      }
    }
    for (const account of state.accounts) {
      const reserved = reservedByAccount.get(account.id) ?? 0;
      const spent = spentByAccount.get(account.id) ?? 0;
      if (!Number.isSafeInteger(reserved) || !Number.isSafeInteger(spent) || account.reservedMicros !== reserved || account.spentMicros !== spent) throw AppError.internal('Ledger balances do not match charge receipts');
    }
    for (const order of state.orders) {
      CollaborationInput.text(order.projectId, 'delivery project'); CollaborationInput.integer(order.version, 'delivery version', 1);
      if (order.createDigest !== undefined && !/^[a-f0-9]{64}$/u.test(order.createDigest)) throw AppError.internal('Malformed delivery create digest');
      if (!state.organizations.some((item) => item.id === order.organizationId && item.projectIds.includes(order.projectId))) throw AppError.internal('Malformed delivery organization');
      this.choice(order.status, [...ORDER_STATUS_VALUES], 'delivery status');
      if (!Array.isArray(order.tasks) || order.tasks.length < 1 || order.tasks.length > 5 || !Array.isArray(order.candidates) || !Array.isArray(order.candidateHistory) || !Array.isArray(order.approvals) || !Array.isArray(order.readRepositoryIds) || !Array.isArray(order.acceptance)) throw AppError.internal('Malformed delivery');
      for (const key of ['references', 'repositories', 'baseCandidates', 'taskHistory', 'diagnoses', 'jointChecks', 'jointEvidence'] as const) if (!Array.isArray(order[key])) throw AppError.internal('Malformed delivery ' + key);
      CollaborationInput.integer(order.concurrency, 'concurrency', 1, 3);
      for (const task of order.tasks) { this.choice(task.status, ['pending', 'running', 'ready', 'failed', 'blocked', 'canceled', 'interrupted'], 'task status'); if (!Array.isArray(task.dependencies) || !Array.isArray(task.acceptance)) throw AppError.internal('Malformed task'); CollaborationInput.record(task.consumed); }
      const repair = CollaborationInput.record(order.repair);
      if (typeof repair['enabled'] !== 'boolean' || !Array.isArray(repair['sources'])) throw AppError.internal('Malformed repair policy');
      for (const source of repair['sources']) this.choice(source, [...REPAIR_SOURCE_VALUES], 'repair source');
      for (const key of ['rounds', 'maxRounds', 'budgetMicros', 'spentMicros', 'repeated']) CollaborationInput.integer(repair[key], key);
    }
    for (const webhook of state.webhooks) {
      if (!state.repositories.some((item) => item.id === webhook.repositoryId)) throw AppError.internal('Malformed webhook repository');
      if (!state.members.some((item) => item.id === webhook.actorId)) throw AppError.internal('Malformed webhook actor');
      if (!/^[a-f0-9]{64}$/.test(webhook.secretHash) || typeof webhook.enabled !== 'boolean' || typeof webhook.autoRepair !== 'boolean' || !Array.isArray(webhook.repairSources)) throw AppError.internal('Malformed webhook');
      for (const source of webhook.repairSources) this.choice(source, ['checks', 'review'], 'webhook source');
      this.date(webhook.createdAt, 'webhook time'); if (webhook.lastDeliveryAt !== undefined) this.date(webhook.lastDeliveryAt, 'webhook delivery time');
    }
    for (const operation of state.operations) {
      CollaborationInput.text(operation.key, 'operation key'); CollaborationInput.text(operation.result, 'operation result');
      if (operation.repositoryId !== undefined) CollaborationInput.text(operation.repositoryId, 'operation repository');
      if (operation.digest !== undefined && !/^[a-f0-9]{64}$/u.test(operation.digest)) throw AppError.internal('Malformed operation digest');
      if ((operation.repositoryId === undefined) !== (operation.digest === undefined)) throw AppError.internal('Malformed operation receipt');
    }
    const team = CollaborationInput.record(settings['team']);
    if (typeof team['enabled'] !== 'boolean' || team['host'] !== '127.0.0.1') throw AppError.internal('Malformed team listener');
    CollaborationInput.integer(team['port'], 'team port', 0, 65535);
  }
  private static organization(organization: CollaborationState['organizations'][number]): void {
    CollaborationInput.text(organization.id, 'organization id'); CollaborationInput.text(organization.name, 'organization name'); CollaborationInput.text(organization.ownerId, 'organization owner');
    if (typeof organization.active !== 'boolean' || !Array.isArray(organization.projectIds) || !Array.isArray(organization.repositoryIds)) throw AppError.internal('Malformed organization');
    this.date(organization.createdAt, 'organization time');
    this.settings(organization.settings);
  }
  private static settings(settings: unknown): Record<string, unknown> {
    const value = CollaborationInput.record(settings);
    if (!/^[A-Z]{3}$/.test(CollaborationInput.text(value['currency'], 'currency', 3))) throw AppError.internal('Malformed currency');
    new Intl.DateTimeFormat('en', { timeZone: CollaborationInput.text(value['timeZone'], 'time zone') }).format();
    for (const key of ['organizationLimitMicros', 'projectLimitMicros']) CollaborationInput.integer(value[key], key, 1);
    for (const amount of Object.values(CollaborationInput.record(value['projectLimits']))) CollaborationInput.integer(amount, 'project limit', 1);
    if (!Array.isArray(value['prices']) || typeof value['authorCannotApprove'] !== 'boolean' || typeof value['strictBudget'] !== 'boolean') throw AppError.internal('Malformed price settings');
    const versions = new Set<string>();
    for (const price of value['prices']) {
      CollaborationInput.text(price.model, 'price model'); for (const amount of [price.input, price.output]) CollaborationInput.integer(amount, 'price'); CollaborationInput.integer(price.version, 'price version', 1);
      CollaborationInput.text(price.source, 'price source', 200); this.date(price.effectiveAt, 'price effective time'); if (!/^[A-Z]{3}$/.test(price.currency)) throw AppError.internal('Malformed price currency'); this.choice(price.capability, ['bounded', 'unknown'], 'price capability');
      const key = price.model + ':' + price.version; if (versions.has(key)) throw AppError.internal('Duplicate price version'); versions.add(key);
    }
    return value;
  }
  private static member(member: CollaborationMember, state: CollaborationState): void {
    this.choice(member.role, [...COLLAB_ROLE_VALUES], 'role');
    if (typeof member.active !== 'boolean' || !Array.isArray(member.repositoryIds) || !member.repositoryIds.every((id) => typeof id === 'string') || typeof member.tokenHash !== 'string' || (member.tokenHash !== '' && !/^[a-f0-9]{64}$/.test(member.tokenHash)) || !Array.isArray(member.memberships)) throw AppError.internal('Malformed member');
    if (member.expiresAt !== undefined) this.date(member.expiresAt, 'member expiry');
    for (const membership of member.memberships) this.membership(membership, state);
    if (member.active && !member.memberships.length) throw AppError.internal('Active member has no organization');
  }
  private static membership(membership: CollaborationMembership, state: CollaborationState): void {
    if (!state.organizations.some((item) => item.id === membership.organizationId)) throw AppError.internal('Malformed membership organization');
    this.choice(membership.role, [...COLLAB_ROLE_VALUES], 'membership role');
    if (!Array.isArray(membership.repositoryIds) || !Array.isArray(membership.directories)) throw AppError.internal('Malformed membership');
    for (const repositoryId of membership.repositoryIds) if (!state.repositories.some((item) => item.id === repositoryId && item.organizationId === membership.organizationId)) throw AppError.internal('Membership repository is outside organization');
    for (const directory of membership.directories) {
      if (!membership.repositoryIds.includes(directory.repositoryId) || !Array.isArray(directory.read) || !Array.isArray(directory.write)) throw AppError.internal('Malformed directory permission');
      for (const path of [...directory.read, ...directory.write]) CollaborationPathPolicy.normalize(path, 'directory permission');
    }
  }
  private static date(value: string, label: string): void { if (!Number.isFinite(Date.parse(value))) throw AppError.internal('Malformed ' + label); }
  private static choice(value: unknown, choices: string[], name: string): void { if (typeof value !== 'string' || !choices.includes(value)) throw AppError.internal('Malformed ' + name); }
}
