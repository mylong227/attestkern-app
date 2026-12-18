import { COLLAB_AUDIT_OP, COLLAB_ROLE } from '@attestkern/app-contracts';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { CollaborationOrganization } from '../../../../types/delivery/CollaborationOrganization.ts';
import type { CollaborationDirectoryPermission } from '../../../../types/delivery/CollaborationDirectoryPermission.ts';
import type { CollaborationMembership } from '../../../../types/delivery/CollaborationMembership.ts';
import type { CollaborationState } from '../../../../types/delivery/CollaborationState.ts';
import type { CollaborationMember } from '../../../../types/delivery/CollaborationMember.ts';
import { CollaborationStore } from './CollaborationStore.ts';
import { CollaborationInput } from './CollaborationInput.ts';
import { CollaborationOrganizations } from './CollaborationOrganizations.ts';
import { CollaborationPathPolicy } from './CollaborationPathPolicy.ts';
import { DIGEST_ALGORITHM, DIGEST_ENCODING } from '../DigestAlgorithm.ts';
import { AppError } from '../../runtime/AppError.ts';

/** Member identities belong to the collaboration gateway, not the legacy serve token. */
/**
 * 可被邀请的角色（`owner` 不在其中：所有者只能由转移产生，不能邀请一个）。
 *
 * 与 `COLLAB_ROLE_VALUES` 的差集在此显式声明，而不是在判定点写 `['admin', …]` 字面量——
 * 加一个新角色时，这里不改就邀请不到，改错就邀请到 owner。
 */
const INVITABLE_ROLES: readonly CollaborationMembership['role'][] = [
  COLLAB_ROLE.admin,
  COLLAB_ROLE.developer,
  COLLAB_ROLE.reviewer,
  COLLAB_ROLE.observer,
  COLLAB_ROLE.budget,
];


export class CollaborationAccess {
  public constructor(private readonly store: CollaborationStore, private readonly projectId?: string) {}
  public authenticate(token: string): string {
    if (token.length < 32 || token.length > 256) throw AppError.unauthorized('Member authentication required');
    const hash = this.digest(token);
    const member = this.store.read().members.find((item) => item.tokenHash.length === hash.length && timingSafeEqual(Buffer.from(item.tokenHash), Buffer.from(hash)));
    if (member === undefined) throw AppError.unauthorized('Member authentication required');
    this.assert(member.id, 'read');
    return member.id;
  }
  public organization(state = this.store.read()): CollaborationOrganization { return CollaborationOrganizations.resolve(state, this.projectId); }
  public assert(actor: string, action: string, repositoryIds: readonly string[] = []): CollaborationMember {
    const state = this.store.read(), organization = this.organization(state);
    const member = state.members.find((item) => item.id === actor && item.active);
    if (member === undefined || (member.expiresAt !== undefined && Date.parse(member.expiresAt) <= Date.now())) throw AppError.forbidden('Member permission revoked or expired');
    const membership = CollaborationOrganizations.membership(member, organization.id);
    if (!membership) throw AppError.forbidden('Member is outside this organization');
    if (!organization.active && action !== 'read') throw AppError.forbidden('Organization is archived read-only');
    const actions = this.granted(membership.role);
    if (!actions.includes('*') && !actions.includes(action)) throw AppError.forbidden('Permission denied: ' + action);
    if (membership.role !== COLLAB_ROLE.owner && membership.role !== COLLAB_ROLE.admin && repositoryIds.some((id) => !membership.repositoryIds.includes(id))) throw AppError.forbidden('Repository permission denied');
    return member;
  }
  public role(actor: string): CollaborationMembership['role'] { return this.membership(this.assert(actor, 'read')).role; }
  public actions(actor: string): string[] { return this.granted(this.membership(this.assert(actor, 'read')).role); }
  public authorCannotApprove(): boolean { return this.organization().settings.authorCannotApprove; }
  public assertPath(actor: string, repositoryId: string, path: string, write: boolean): void {
    const member = this.assert(actor, write ? 'run' : 'read', [repositoryId]);
    const membership = this.membership(member);
    if (membership.role === COLLAB_ROLE.owner || membership.role === COLLAB_ROLE.admin) return;
    CollaborationPathPolicy.assert(membership.directories, repositoryId, path, write);
  }
  public assertPaths(actor: string, repositoryId: string, paths: readonly string[], write: boolean): void {
    for (const path of paths) this.assertPath(actor, repositoryId, path, write);
  }
  public membershipFor(actor: string, state = this.store.read()): CollaborationMembership {
    const member = state.members.find((item) => item.id === actor);
    if (!member) throw AppError.notFound('Member not found');
    return this.membership(member);
  }
  public invite(actor: string, input: Record<string, unknown>, version: number): { id: string; token: string; reused: boolean } {
    this.assert(actor, 'members');
    const role = CollaborationInput.text(input['role'], 'role') as CollaborationMembership['role'];
    if (!INVITABLE_ROLES.includes(role)) throw AppError.validation('Invalid invite role');
    if (role === COLLAB_ROLE.admin && this.role(actor) !== COLLAB_ROLE.owner) throw AppError.forbidden('Only owner may grant admin');
    const token = randomBytes(32).toString('base64url'), hash = this.digest(token);
    const repositoryIds = CollaborationInput.strings(input['repositoryIds'] ?? [], 'repository scope');
    const directories = this.directories(input['directoryPermissions'] ?? [], repositoryIds);
    const existingId = typeof input['memberId'] === 'string' ? CollaborationInput.text(input['memberId'], 'member id', 100) : '';
    const id = existingId || randomUUID(), expiresAt = new Date(Date.now() + CollaborationInput.integer(input['days'] ?? 7, 'invitation days', 1, 365) * 86400000).toISOString();
    this.store.change((state) => {
      const organization = this.organization(state);
      if (repositoryIds.some((repo) => !state.repositories.some((item) => item.id === repo && item.organizationId === organization.id && item.active))) throw AppError.validation('Unknown repository scope');
      let member = state.members.find((item) => item.id === id);
      if (member && CollaborationOrganizations.membership(member, organization.id)) throw AppError.conflict('Member already belongs to this organization');
      if (!member) {
        member = { id, name: CollaborationInput.text(input['name'], 'member name', 100), role, repositoryIds, memberships: [], active: true, tokenHash: hash, expiresAt };
        state.members.push(member);
      } else {
        member.active = true; member.tokenHash = hash; member.expiresAt = expiresAt;
      }
      member.memberships.push({ organizationId: organization.id, role, repositoryIds, directories });
      member.role = role; member.repositoryIds = repositoryIds;
      this.audit(state, actor, COLLAB_AUDIT_OP.memberInvite, id, role);
    }, version);
    return { id, token, reused: existingId !== '' };
  }
  public revoke(actor: string, id: string, version: number): void {
    this.assert(actor, 'members');
    this.store.change((state) => {
      const organization = this.organization(state), member = state.members.find((item) => item.id === id);
      const membership = member && CollaborationOrganizations.membership(member, organization.id);
      if (!member || !membership || membership.role === COLLAB_ROLE.owner || id === actor) throw AppError.forbidden('Cannot revoke owner or current member');
      if (membership.role === COLLAB_ROLE.admin && this.role(actor) !== COLLAB_ROLE.owner) throw AppError.forbidden('Only owner may revoke admin');
      member.memberships = member.memberships.filter((item) => item.organizationId !== organization.id);
      if (!member.memberships.length) { member.active = false; member.tokenHash = ''; }
      else { member.role = member.memberships[0]!.role; member.repositoryIds = member.memberships[0]!.repositoryIds; }
      this.audit(state, actor, COLLAB_AUDIT_OP.memberRevoke, id, 'organization membership revoked; history retained');
    }, version);
  }
  public audit(state: CollaborationState, actorId: string, action: string, target: string, detail: string): void {
    state.audit.push({ id: randomUUID(), actorId, action, target, detail: detail.slice(0, 1000), time: new Date().toISOString() });
  }
  private membership(member: CollaborationMember): CollaborationMembership {
    const membership = CollaborationOrganizations.membership(member, this.organization().id);
    if (!membership) throw AppError.forbidden('Member is outside this organization');
    return membership;
  }
  private directories(value: unknown, repositoryIds: readonly string[]): CollaborationDirectoryPermission[] {
    if (!Array.isArray(value) || value.length > 20) throw AppError.validation('Invalid directory permissions');
    return value.map((raw) => {
      const row = CollaborationInput.record(raw), repositoryId = CollaborationInput.text(row['repositoryId'], 'directory repository', 100);
      if (!repositoryIds.includes(repositoryId)) throw AppError.validation('Directory permission is outside repository scope');
      const read = this.paths(row['read'] ?? [], 'read directory'), write = this.paths(row['write'] ?? [], 'write directory');
      return { repositoryId, read, write };
    });
  }
  private paths(value: unknown, label: string): string[] { return CollaborationInput.strings(value, label, 30).map((path) => CollaborationPathPolicy.normalize(path, label)); }
  private digest(value: string): string { return createHash(DIGEST_ALGORITHM.sha256).update(value).digest(DIGEST_ENCODING.hex); }
  private granted(role: CollaborationMembership['role']): string[] {
    return {
      [COLLAB_ROLE.owner]: ['*'],
      [COLLAB_ROLE.admin]: ['read', 'run', 'repositories', 'members', 'publish', 'webhooks'],
      [COLLAB_ROLE.developer]: ['read', 'run', 'publish'],
      [COLLAB_ROLE.reviewer]: ['read', 'approve'],
      [COLLAB_ROLE.observer]: ['read'],
      [COLLAB_ROLE.budget]: ['read', 'budget'],
    }[role];
  }
}
