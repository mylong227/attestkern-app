import { randomBytes } from 'node:crypto';
import { AppText } from '../../../i18n/AppText.ts';
import { AppError } from '../../runtime/AppError.ts';
import { OsCredentialBackend } from './OsCredentialBackend.ts';
import { OsDpapiCredentialStore } from './OsDpapiCredentialStore.ts';
import { SecretProvider } from './SecretProvider.ts';

/** Durable or session binding map: repository id to opaque, non-sensitive credential reference. */
export interface GitHubCredentialBindings {
  get(repositoryId: string): string | undefined;
  set(repositoryId: string, reference: string): void;
  remove(repositoryId: string): void;
  ids(): readonly string[];
}

/** In-memory bindings used when DPAPI is unavailable or in isolated adapter tests. */
class MemoryGitHubCredentialBindings implements GitHubCredentialBindings {
  private readonly references = new Map<string, string>();

  public get(repositoryId: string): string | undefined {
    return this.references.get(repositoryId);
  }

  public set(repositoryId: string, reference: string): void {
    this.references.set(repositoryId, reference);
  }

  public remove(repositoryId: string): void {
    this.references.delete(repositoryId);
  }

  public ids(): readonly string[] {
    return [...this.references.keys()];
  }
}

/**
 * GitHub API/push credential custody. Windows hosts store each token as a user-bound
 * DPAPI secret behind an opaque reference; other hosts keep a session-only fallback.
 * Error text and state bindings never contain plaintext tokens or ciphertext.
 */
export class GitHubConnectionStore {
  private static readonly REFERENCE = /^githubcred\.[a-f0-9]{24}$/u;
  private readonly sessionTokens = new Map<string, string>();

  public constructor(
    private readonly secrets: SecretProvider | undefined,
    private readonly bindings: GitHubCredentialBindings = new MemoryGitHubCredentialBindings(),
  ) {}

  /** Session-only store without persistent ciphertext (used when DPAPI is unavailable). */
  public static sessionOnly(): GitHubConnectionStore {
    return new GitHubConnectionStore(undefined);
  }

  /** Open the real user-scoped Windows DPAPI store for GitHub credentials. */
  public static openOsDpapi(file: string, bindings: GitHubCredentialBindings): GitHubConnectionStore | undefined {
    if (!OsDpapiCredentialStore.isAvailable()) return undefined;
    return new GitHubConnectionStore(
      new SecretProvider({ os: new OsCredentialBackend(new OsDpapiCredentialStore(file)) }),
      bindings,
    );
  }

  public static isReference(value: unknown): value is string {
    return typeof value === 'string' && GitHubConnectionStore.REFERENCE.test(value);
  }

  public bound(repositoryId: string): boolean {
    const reference = this.bindings.get(repositoryId);
    return reference !== undefined && (this.secrets !== undefined || this.sessionTokens.has(reference));
  }

  public ids(): readonly string[] {
    const ids = this.bindings.ids();
    if (this.secrets !== undefined) return ids;
    return ids.filter((id) => {
      const reference = this.bindings.get(id);
      return reference !== undefined && this.sessionTokens.has(reference);
    });
  }

  /** Validate, protect and bind one token; a previous credential becomes unreachable. */
  public async bind(repositoryId: string, token: string): Promise<string> {
    if (repositoryId.length === 0 || repositoryId.length > 200 || repositoryId.includes('\0')) {
      throw AppError.validation('Invalid repository identifier');
    }
    const reference = GitHubConnectionStore.newReference();
    const previous = this.bindings.get(repositoryId);
    if (this.secrets === undefined) this.sessionTokens.set(reference, token);
    else {
      try {
        await this.secrets.store(reference, token);
      } catch {
        throw AppError.unavailable(AppText.t('无法安全保存 GitHub 凭据，请重新连接'));
      }
    }
    try {
      this.bindings.set(repositoryId, reference);
    } catch {
      await this.discard(reference);
      throw AppError.unavailable(AppText.t('无法安全保存 GitHub 凭据，请重新连接'));
    }
    if (previous !== undefined && previous !== reference) await this.discard(previous);
    return reference;
  }

  /** Resolve the bound reference inside a short-lived handle and dispose it after the caller finishes. */
  public async withToken<T>(repositoryId: string, consume: (token: string) => Promise<T>): Promise<T> {
    const reference = this.bindings.get(repositoryId);
    if (reference === undefined) throw AppError.unavailable(AppText.t('请重新连接 GitHub（当前会话未保存可用凭据）'));
    if (this.secrets === undefined) {
      const token = this.sessionTokens.get(reference);
      if (token === undefined) throw AppError.unavailable(AppText.t('GitHub 凭据不可用，请重新连接'));
      return consume(token);
    }
    let handle: Awaited<ReturnType<SecretProvider['issueHandle']>>;
    try {
      handle = await this.secrets.issueHandle(reference);
    } catch (error) {
      if (error instanceof AppError && error.appCode === 'not_found') {
        // Never remove a newer binding installed while this stale reference was resolving.
        if (this.bindings.get(repositoryId) === reference) this.bindings.remove(repositoryId);
        await this.discard(reference);
        throw AppError.unavailable(AppText.t('GitHub 凭据不可用，请重新连接'));
      }
      // A temporary DPAPI/backend failure must not destroy a binding that may recover.
      throw AppError.unavailable(AppText.t('GitHub 凭据暂时不可用，请稍后重试或重新连接'));
    }
    try {
      return await handle.use((secret) => consume(secret));
    } finally {
      handle.dispose();
    }
  }

  /** Revoke a repository binding; unlink it before best-effort cleanup of the ciphertext. */
  public async remove(repositoryId: string): Promise<void> {
    const reference = this.bindings.get(repositoryId);
    if (reference === undefined) return;
    this.bindings.remove(repositoryId);
    await this.discard(reference);
  }

  /** Release in-memory handles/session values without deleting durable bindings or ciphertext. */
  public async close(): Promise<void> {
    this.sessionTokens.clear();
    if (this.secrets === undefined) return;
    try {
      await this.secrets.close();
    } catch {
      // Shutdown must not replace a completed host drain with backend error text.
    }
  }

  private async discard(reference: string): Promise<void> {
    if (!GitHubConnectionStore.isReference(reference)) return;
    if (this.secrets === undefined) {
      this.sessionTokens.delete(reference);
      return;
    }
    try {
      await this.secrets.remove(reference);
    } catch {
      // The binding is already unreachable; cleanup failure leaves no live credential path.
    }
  }

  private static newReference(): string {
    return `githubcred.${randomBytes(12).toString('hex')}`;
  }
}
