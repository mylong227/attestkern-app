import type { CollaborationDirectoryPermission } from '../../../../types/delivery/CollaborationDirectoryPermission.ts';
import { AppError } from '../../runtime/AppError.ts';

/** Directory scopes are relative to a repository and never accept absolute or traversing paths. */
export class CollaborationPathPolicy {
  private constructor() {}
  public static normalize(value: string, label = 'path'): string {
    const path = value.trim().replaceAll('\\', '/').replace(/^\.\//, '');
    if (!path || path.startsWith('/') || /^[A-Za-z]:/.test(path) || path.includes('\0') || path.split('/').some((part) => part === '..' || part === '.git')) throw AppError.validation('Invalid ' + label);
    return path.replace(/\/+$/, '');
  }
  public static allows(scopes: readonly CollaborationDirectoryPermission[], repositoryId: string, path: string, write: boolean): boolean {
    const scope = scopes.find((item) => item.repositoryId === repositoryId);
    if (!scope || (!scope.read.length && !scope.write.length)) return true;
    const normalized = this.normalize(path);
    const patterns = write ? scope.write : [...scope.read, ...scope.write];
    return patterns.some((pattern) => this.matches(pattern, normalized));
  }
  public static assert(scopes: readonly CollaborationDirectoryPermission[], repositoryId: string, path: string, write: boolean): void {
    if (!this.allows(scopes, repositoryId, path, write)) throw AppError.forbidden((write ? 'Write' : 'Read') + ' path denied: ' + path);
  }
  private static matches(pattern: string, path: string): boolean {
    const normalized = this.normalize(pattern, 'directory permission');
    let expression = '';
    for (let index = 0; index < normalized.length; index++) {
      const character = normalized[index]!;
      if (character === '*' && normalized[index + 1] === '*') { expression += '.*'; index++; }
      else if (character === '*') expression += '[^/]*';
      else expression += character.replace(/[|\\{}()[\]^$+?.]/g, '\\$&');
    }
    return new RegExp('^' + expression + '(?:/.*)?$').test(path);
  }
}
