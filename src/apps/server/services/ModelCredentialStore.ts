import { CredentialBackedModel } from './CredentialBackedModel.ts';
import { SecretProvider } from './security/SecretProvider.ts';
import { OsCredentialBackend } from './security/OsCredentialBackend.ts';
import { OsDpapiCredentialStore } from './security/OsDpapiCredentialStore.ts';
import { join } from 'node:path';

/** Owns creation and retirement of non-sensitive references to model credentials. */
export class ModelCredentialStore {
  public constructor(private readonly secrets: SecretProvider) {}

  /** Open the real Windows user-scoped store at the canonical runtime root. */
  public static openOsDpapi(runtimeRoot: string): ModelCredentialStore | undefined {
    if (!OsDpapiCredentialStore.isAvailable()) return undefined;
    return new ModelCredentialStore(new SecretProvider({
      os: new OsCredentialBackend(new OsDpapiCredentialStore(join(runtimeRoot, 'credentials', 'model-credentials.json'))),
    }));
  }

  /** Construct a real model port that resolves this opaque reference on every call. */
  public modelForReference(reference: string, adapter: string, baseUrl: string, model: string): CredentialBackedModel {
    return new CredentialBackedModel(this.secrets, reference, adapter, baseUrl, model);
  }

  public isReference(value: unknown): value is string {
    return CredentialBackedModel.isReference(value);
  }

  /** Store one plaintext credential under a fresh opaque reference. */
  public async create(scope: 'provider' | 'top', plaintext: string): Promise<string> {
    const reference = CredentialBackedModel.newReference(scope);
    await this.secrets.store(reference, plaintext);
    return reference;
  }

  /** Best-effort disposal of references that are no longer reachable from committed configuration. */
  public async discard(references: readonly string[]): Promise<void> {
    for (const reference of new Set(references)) {
      if (!CredentialBackedModel.isReference(reference)) continue;
      try {
        await this.secrets.remove(reference);
      } catch {
        // Configuration no longer references this credential; cleanup failure leaves only unreachable material.
      }
    }
  }
}
