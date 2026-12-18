import { COLLAB_AUDIT_OP, COLLAB_ROLE, STATUS } from '@attestkern/app-contracts';
import { randomUUID } from 'node:crypto';
import type { CollaborationOrganization } from '../../../../types/delivery/CollaborationOrganization.ts';
import type { CollaborationMembership } from '../../../../types/delivery/CollaborationMembership.ts';
import type { CollaborationState } from '../../../../types/delivery/CollaborationState.ts';
import { CollaborationStore } from './CollaborationStore.ts';
import { CollaborationAccess } from './CollaborationAccess.ts';
import { CollaborationInput } from './CollaborationInput.ts';
import { AppError } from '../../runtime/AppError.ts';

/** Organization lifecycle and tenant selection; deletion is a reversible read-only tombstone. */
export class CollaborationOrganizations {
  public constructor(private readonly store: CollaborationStore, private readonly access: CollaborationAccess, private readonly projectId: string) {}
  public static resolve(state: CollaborationState, projectId?: string): CollaborationOrganization {
    const id = projectId === undefined ? undefined : state.projectOrganizations[projectId];
    const organization = state.organizations.find((item) => item.id === id) ?? state.organizations[0];
    if (!organization) throw AppError.notFound('Organization is not configured');
    return organization;
  }
  public static membership(member: { memberships: CollaborationMembership[] }, organizationId: string): CollaborationMembership | undefined {
    return member.memberships.find((item) => item.organizationId === organizationId);
  }
  public static mirrorLegacySettings(state: CollaborationState, organization: CollaborationOrganization): void {
    state.settings = { ...state.settings, ...structuredClone(organization.settings) };
  }
  public create(actor: string, input: Record<string, unknown>, version: number): CollaborationOrganization {
    this.access.assert(actor, 'members');
    if (this.access.role(actor) !== COLLAB_ROLE.owner) throw AppError.forbidden('Only an organization owner may create an organization');
    const name = CollaborationInput.text(input['name'], 'organization name', 120);
    return this.store.change((state) => {
      if (state.orders.some((item) => item.projectId === this.projectId)) throw AppError.conflict('Create an organization before this project has delivery history');
      const previous = CollaborationOrganizations.resolve(state, this.projectId), now = new Date().toISOString();
      const repositoryIds = state.repositories.filter((item) => item.projectId === this.projectId).map((item) => item.id);
      const organization: CollaborationOrganization = { id: randomUUID(), name, ownerId: actor, active: true, createdAt: now, projectIds: [this.projectId], repositoryIds, settings: structuredClone(previous.settings) };
      previous.projectIds = previous.projectIds.filter((id) => id !== this.projectId);
      previous.repositoryIds = previous.repositoryIds.filter((id) => !repositoryIds.includes(id));
      for (const member of state.members) {
        const oldMembership = CollaborationOrganizations.membership(member, previous.id);
        if (!oldMembership) continue;
        oldMembership.repositoryIds = oldMembership.repositoryIds.filter((id) => !repositoryIds.includes(id));
        oldMembership.directories = oldMembership.directories.filter((scope) => !repositoryIds.includes(scope.repositoryId));
      }
      for (const repository of state.repositories.filter((item) => repositoryIds.includes(item.id))) repository.organizationId = organization.id;
      state.organizations.push(organization);
      state.projectOrganizations[this.projectId] = organization.id;
      const member = state.members.find((item) => item.id === actor)!;
      member.memberships.push({ organizationId: organization.id, role: COLLAB_ROLE.owner, repositoryIds, directories: [] });
      this.access.audit(state, actor, COLLAB_AUDIT_OP.organizationCreate, organization.id, name);
      return organization;
    }, version);
  }
  public rename(actor: string, name: string, version: number): void {
    this.access.assert(actor, 'members');
    if (this.access.role(actor) !== COLLAB_ROLE.owner) throw AppError.forbidden('Only an organization owner may rename it');
    this.store.change((state) => {
      const organization = CollaborationOrganizations.resolve(state, this.projectId);
      const before = organization.name;
      organization.name = CollaborationInput.text(name, 'organization name', 120);
      this.access.audit(state, actor, COLLAB_AUDIT_OP.organizationRename, organization.id, JSON.stringify({ before, after: organization.name }));
    }, version);
  }
  public transfer(actor: string, newOwnerId: string, version: number): void {
    this.access.assert(actor, 'members');
    if (this.access.role(actor) !== COLLAB_ROLE.owner) throw AppError.forbidden('Only an organization owner may transfer ownership');
    this.store.change((state) => {
      const organization = CollaborationOrganizations.resolve(state, this.projectId);
      const target = state.members.find((item) => item.id === newOwnerId && item.active);
      const membership = target && CollaborationOrganizations.membership(target, organization.id);
      if (!target || (target.expiresAt !== undefined && Date.parse(target.expiresAt) <= Date.now()) || !membership || membership.role === COLLAB_ROLE.owner) throw AppError.validation('Target must be another active organization member');
      const current = state.members.find((item) => item.id === actor)!;
      const currentMembership = CollaborationOrganizations.membership(current, organization.id)!;
      currentMembership.role = COLLAB_ROLE.admin;
      membership.role = COLLAB_ROLE.owner;
      organization.ownerId = target.id;
      current.role = COLLAB_ROLE.admin;
      target.role = COLLAB_ROLE.owner;
      this.access.audit(state, actor, COLLAB_AUDIT_OP.organizationTransfer, organization.id, target.id);
    }, version);
  }
  public remove(actor: string, confirmed: boolean, version: number): void {
    this.access.assert(actor, 'members');
    if (this.access.role(actor) !== COLLAB_ROLE.owner || !confirmed) throw AppError.forbidden('Owner confirmation is required to delete an organization');
    this.store.change((state) => {
      const organization = CollaborationOrganizations.resolve(state, this.projectId);
      const projectIds = new Set(organization.projectIds), orderIds = new Set(state.orders.filter((item) => projectIds.has(item.projectId)).map((item) => item.id));
      if (state.orders.some((item) => orderIds.has(item.id) && ([STATUS.running, STATUS.paused] as readonly string[]).includes(item.status))) throw AppError.conflict('Stop active deliveries before deleting the organization');
      if (state.charges.some((item) => orderIds.has(item.orderId) && ([STATUS.reserved, STATUS.unknown] as readonly string[]).includes(item.status))) throw AppError.conflict('Reconcile outstanding charges before deleting the organization');
      organization.active = false;
      for (const repository of state.repositories.filter((item) => organization.repositoryIds.includes(item.id))) repository.active = false;
      for (const webhook of state.webhooks.filter((item) => organization.repositoryIds.includes(item.repositoryId))) webhook.enabled = false;
      this.access.audit(state, actor, COLLAB_AUDIT_OP.organizationDelete, organization.id, 'Soft-deleted; history and settled receipts retained');
    }, version);
  }
}
