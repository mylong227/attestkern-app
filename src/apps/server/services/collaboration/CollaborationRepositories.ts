import { COLLAB_AUDIT_OP, STATUS } from '@attestkern/app-contracts';
import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import type { CollaborationRepository } from '../../../../types/delivery/CollaborationRepository.ts';
import { DeliveryGit } from '../delivery/DeliveryGit.ts';
import { DeliveryInput } from '../delivery/DeliveryInput.ts';
import { CollaborationStore } from './CollaborationStore.ts';
import { CollaborationAccess } from './CollaborationAccess.ts';
import { CollaborationInput } from './CollaborationInput.ts';
import { GIT } from '../GitCommand.ts';
import { AppError } from '../../runtime/AppError.ts';

export class CollaborationRepositories {
  public constructor(private readonly store: CollaborationStore, private readonly access: CollaborationAccess, private readonly git: DeliveryGit, private readonly projectId: string) {}
  public async register(actor: string, input: Record<string, unknown>, version: number): Promise<CollaborationRepository> {
    this.access.assert(actor, 'repositories');
    // TEMP 含 8.3 短名时，JS realpath 保留短名形式而 git 输出长路径；native realpath 对齐两者。
    const requested = realpathSync.native(CollaborationInput.text(input['path'], 'local repository path', 4096));
    const path = realpathSync.native(await this.git.root(requested));
    if (this.normalize(path) !== this.normalize(requested)) throw AppError.validation('Register the Git root, not a nested directory');
    if ((await this.git.run(path, [GIT.revParse, '--show-superproject-working-tree'])).trim() || /^160000 /m.test(await this.git.run(path, [GIT.lsFiles, '--stage']))) throw AppError.validation('Submodule repositories are not supported in this version');
    const target = CollaborationInput.text(input['target'] ?? 'main', 'target branch', 200);
    await this.git.run(path, ['check-ref-format', 'refs/heads/' + target]);
    await this.git.run(path, [GIT.revParse, '--verify', 'refs/heads/' + target]);
    const repository: CollaborationRepository = { id: randomUUID(), projectId: this.projectId, organizationId: this.access.organization().id, name: CollaborationInput.text(input['name'], 'repository name', 100), path, target, checks: DeliveryInput.checks(input['checks']), active: true };
    if (input['remoteOwner'] || input['remoteRepository']) {
      const owner = CollaborationInput.text(input['remoteOwner'], 'GitHub owner', 100);
      const name = CollaborationInput.text(input['remoteRepository'], 'GitHub repository', 100);
      if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(name)) throw AppError.validation('Invalid GitHub repository');
      repository.remote = { owner, repository: name };
    }
    return this.store.change((state) => {
      const organization = this.access.organization(state);
      if (!organization.active) throw AppError.forbidden('Organization is archived read-only');
      if (state.repositories.some((item) => item.projectId === this.projectId && this.normalize(item.path) === this.normalize(path))) throw AppError.conflict('Repository already registered');
      repository.organizationId = organization.id;
      state.projectOrganizations[this.projectId] = organization.id;
      if (!organization.projectIds.includes(this.projectId)) organization.projectIds.push(this.projectId);
      organization.repositoryIds.push(repository.id);
      state.repositories.push(repository); this.access.audit(state, actor, COLLAB_AUDIT_OP.repositoryRegister, repository.id, repository.name); return repository;
    }, version);
  }
  public deactivate(actor: string, id: string, version: number): void {
    this.access.assert(actor, 'repositories');
    this.store.change((state) => { const item = state.repositories.find((repo) => repo.id === id); if (!item) throw AppError.notFound('Repository not found'); item.active = false; this.access.audit(state, actor, COLLAB_AUDIT_OP.repositoryDeactivate, id, 'history retained'); }, version);
  }
  public async update(actor: string, id: string, input: Record<string, unknown>, version: number): Promise<CollaborationRepository> {
    this.access.assert(actor, 'repositories'); const current = this.get(id, false);
    const target = CollaborationInput.text(input['target'] ?? current.target, 'target branch', 200);
    await this.git.run(current.path, ['check-ref-format', 'refs/heads/' + target]);
    await this.git.run(current.path, [GIT.revParse, '--verify', 'refs/heads/' + target]);
    const updated: CollaborationRepository = { ...current, name: CollaborationInput.text(input['name'] ?? current.name, 'repository name', 100), target, checks: input['checks'] === undefined ? current.checks : DeliveryInput.checks(input['checks']), active: input['active'] === undefined ? current.active : input['active'] === true };
    if (input['remoteOwner'] !== undefined || input['remoteRepository'] !== undefined) {
      const owner = String(input['remoteOwner'] ?? ''), repository = String(input['remoteRepository'] ?? '');
      if (!owner && !repository) delete updated.remote;
      else { if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repository)) throw AppError.validation('Invalid GitHub repository'); updated.remote = { owner, repository }; }
    }
    return this.store.change((state) => {
      const organization = this.access.organization(state);
      if (!organization.active) throw AppError.forbidden('Organization is archived read-only');
      if (state.orders.some((order) => ([STATUS.running, STATUS.paused] as readonly string[]).includes(order.status) && order.tasks.some((task) => task.repositoryId === id))) throw AppError.conflict('Stop active work before editing repository settings');
      const index = state.repositories.findIndex((repo) => repo.id === id && repo.projectId === this.projectId); if (index < 0) throw AppError.notFound('Repository not found');
      state.repositories[index] = updated; this.access.audit(state, actor, COLLAB_AUDIT_OP.repositoryUpdate, id, 'Existing deliveries retain their frozen checks and target'); return updated;
    }, version);
  }
  public project(): string { return this.projectId; }
  public get(id: string, active = true): CollaborationRepository {
    const organizationId = this.access.organization().id;
    const item = this.store.read().repositories.find((repo) => repo.id === id && repo.projectId === this.projectId && repo.organizationId === organizationId && (!active || repo.active));
    if (!item) throw AppError.notFound('Repository missing or inactive');
    return item;
  }
  private normalize(value: string): string { return process.platform === 'win32' ? value.toLowerCase() : value; }
}
