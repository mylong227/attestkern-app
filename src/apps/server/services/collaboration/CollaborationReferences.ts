import type { CollaborationReference } from '../../../../types/delivery/CollaborationReference.ts';
import { DeliveryGit } from '../delivery/DeliveryGit.ts';
import { CollaborationRepositories } from './CollaborationRepositories.ts';
import { CollaborationAccess } from './CollaborationAccess.ts';
import { CollaborationInput } from './CollaborationInput.ts';
import { GIT } from '../GitCommand.ts';
import { AppError } from '../../runtime/AppError.ts';

export class CollaborationReferences {
  public constructor(private readonly repositories: CollaborationRepositories, private readonly access: CollaborationAccess, private readonly git: DeliveryGit) {}
  public async capture(actor: string, input: Record<string, unknown>): Promise<CollaborationReference[]> {
    const ids = CollaborationInput.strings(input['readRepositoryIds'] ?? [], 'reference repositories', 10);
    this.access.assert(actor, 'read', ids);
    const paths = CollaborationInput.record(input['readFiles'] ?? {}), result: CollaborationReference[] = [];
    let bytes = 0;
    for (const id of new Set(ids)) {
      const repo = this.repositories.get(id), files: CollaborationReference['files'] = [];
      const commit = await this.git.run(repo.path, [GIT.revParse, '--verify', 'refs/heads/' + repo.target + '^{commit}']);
      for (const path of CollaborationInput.strings(paths[id] ?? [], 'selected reference files', 10)) {
        if (/^[/.\\]|[\x00-\x1f:]/.test(path) || path.split(/[\\/]/).some((part) => part === '..' || part === '.git') || /(^|\/)\.env(?:\.|$)|(?:private[_-]?key|credentials|secrets?)(?:\.|\/|$)/i.test(path)) throw AppError.forbidden('Reference file path is not allowed');
        this.access.assertPath(actor, id, path, false);
        const size = Number(await this.git.run(repo.path, [GIT.catFile, '-s', commit + ':' + path]));
        if (!Number.isSafeInteger(size) || size > 64000 || bytes + size > 256000) throw AppError.validation('Select smaller reference files');
        const content = await this.git.run(repo.path, [GIT.show, commit + ':' + path], undefined, undefined, true);
        if (content.includes('\0')) throw AppError.validation('Reference files must be text');
        bytes += size; files.push({ path, content });
      }
      result.push({ repositoryId: id, commit, files });
    }
    return result;
  }
}
