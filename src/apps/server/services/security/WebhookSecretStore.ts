import { randomBytes } from 'node:crypto';
import { AppText } from '../../../i18n/AppText.ts';
import { AppError } from '../../runtime/AppError.ts';
import { OsCredentialBackend } from './OsCredentialBackend.ts';
import { OsDpapiCredentialStore } from './OsDpapiCredentialStore.ts';
import { SecretProvider } from './SecretProvider.ts';

/** Durable webhook identity to opaque secret reference; holds no plaintext or ciphertext. */
export interface WebhookSecretBindings {
  get(webhookId: string): string | undefined;
  set(webhookId: string, reference: string): void;
  remove(webhookId: string): void;
  ids(): readonly string[];
}

/** Session bindings used only when a host has no Windows DPAPI location. */
class MemoryWebhookSecretBindings implements WebhookSecretBindings {
  private readonly references = new Map<string, string>();
  public get(webhookId: string): string | undefined { return this.references.get(webhookId); }
  public set(webhookId: string, reference: string): void { this.references.set(webhookId, reference); }
  public remove(webhookId: string): void { this.references.delete(webhookId); }
  public ids(): readonly string[] { return [...this.references.keys()]; }
}

/**
 * GitHub webhook signing-secret custody. Windows persists each secret through
 * user-bound DPAPI behind an opaque reference; other hosts keep a session fallback.
 * Secrets are resolved only inside a short-lived handle and never enter error text.
 */
export class WebhookSecretStore {
  private static readonly REFERENCE = /^webhookcred\.[a-f0-9]{24}$/u;
  private readonly sessionTokens = new Map<string, string>();
  private queue: Promise<void> = Promise.resolve();

  public constructor(
    private readonly secrets: SecretProvider | undefined,
    private readonly bindings: WebhookSecretBindings = new MemoryWebhookSecretBindings(),
  ) {}

  public static sessionOnly(): WebhookSecretStore {
    return new WebhookSecretStore(undefined);
  }

  /** Open the real user-scoped Windows DPAPI file for webhook signing secrets. */
  public static openOsDpapi(file: string, bindings: WebhookSecretBindings): WebhookSecretStore | undefined {
    if (!OsDpapiCredentialStore.isAvailable()) return undefined;
    return new WebhookSecretStore(
      new SecretProvider({ os: new OsCredentialBackend(new OsDpapiCredentialStore(file)) }),
      bindings,
    );
  }

  /** Session-only custody over durable opaque bindings; after restart missing session values fail closed. */
  public static sessionWithBindings(bindings: WebhookSecretBindings): WebhookSecretStore {
    return new WebhookSecretStore(undefined, bindings);
  }

  public static isReference(value: unknown): value is string {
    return typeof value === 'string' && WebhookSecretStore.REFERENCE.test(value);
  }

  /**
   * Stage a protected replacement, switch the binding, commit the caller's ledger change,
   * and restore the prior binding if the ledger rejects it. Only then retire old ciphertext.
   */
  public replace<T>(webhookId: string, secret: string, commit: () => T | Promise<T>): Promise<T> {
    return this.serialized(() => this.replaceNow(webhookId, secret, commit));
  }

  private async replaceNow<T>(webhookId: string, secret: string, commit: () => T | Promise<T>): Promise<T> {
    if (webhookId.length === 0 || webhookId.length > 200 || webhookId.includes('\0')) {
      throw AppError.validation('Invalid webhook identifier');
    }
    if (secret.length < 32 || secret.length > 200 || secret.includes('\0')) {
      throw AppError.validation('Invalid webhook signing secret');
    }
    const reference = WebhookSecretStore.newReference();
    if (this.secrets === undefined) this.sessionTokens.set(reference, secret);
    else {
      try {
        await this.secrets.store(reference, secret);
      } catch {
        throw AppError.unavailable(AppText.t('无法安全保存 Webhook 签名密钥，请重新配置'));
      }
    }
    const previous = this.bindings.get(webhookId);
    try {
      this.bindings.set(webhookId, reference);
    } catch {
      await this.discard(reference);
      throw AppError.unavailable(AppText.t('无法安全保存 Webhook 签名密钥，请重新配置'));
    }
    try {
      const result = await commit();
      if (previous !== undefined && previous !== reference && this.bindings.get(webhookId) !== previous) await this.discard(previous);
      return result;
    } catch (error) {
      if (this.bindings.get(webhookId) === reference) {
        try {
          if (previous === undefined) this.bindings.remove(webhookId);
          else this.bindings.set(webhookId, previous);
        } catch {
          // If restoring is impossible, remove the new binding: the persisted old hash fails closed.
          try { this.bindings.remove(webhookId); } catch { /* storage is already unavailable */ }
        }
      }
      await this.discard(reference);
      throw error;
    }
  }

  /** Resolve a webhook secret within its handle and dispose immediately after verification. */
  public async withSecret<T>(webhookId: string, consume: (secret: string) => T | Promise<T>): Promise<T> {
    const reference = this.bindings.get(webhookId);
    if (reference === undefined) throw AppError.unavailable(AppText.t('Webhook 签名密钥不存在，请重新配置'));
    if (this.secrets === undefined) {
      const secret = this.sessionTokens.get(reference);
      if (secret === undefined) throw AppError.unavailable(AppText.t('Webhook 签名密钥不可用，请重新配置'));
      return consume(secret);
    }
    let handle: Awaited<ReturnType<SecretProvider['issueHandle']>>;
    try {
      handle = await this.secrets.issueHandle(reference);
    } catch (error) {
      if (error instanceof AppError && error.appCode === 'not_found') {
        // Never remove a newer binding installed while this stale reference was resolving.
        if (this.bindings.get(webhookId) === reference) this.bindings.remove(webhookId);
        await this.discard(reference);
        throw AppError.unavailable(AppText.t('Webhook 签名密钥不可用，请重新配置'));
      }
      // A transient backend failure preserves a binding that may recover.
      throw AppError.unavailable(AppText.t('Webhook 签名密钥暂时不可用，请稍后重试或重新配置'));
    }
    try {
      return await handle.use((secret) => consume(secret));
    } finally {
      handle.dispose();
    }
  }

  /** Disable/remove the binding first; ciphertext cleanup is best effort and never blocks shutdown. */
  public remove(webhookId: string): Promise<void> {
    return this.serialized(async () => {
      const reference = this.bindings.get(webhookId);
      if (reference === undefined) return;
      this.bindings.remove(webhookId);
      await this.discard(reference);
    });
  }

  public async close(): Promise<void> {
    await this.queue.catch(() => undefined);
    this.sessionTokens.clear();
    if (this.secrets === undefined) return;
    try {
      await this.secrets.close();
    } catch {
      // Shutdown must not replace the host drain result with backend error text.
    }
  }

  private async discard(reference: string): Promise<void> {
    if (!WebhookSecretStore.isReference(reference)) return;
    if (this.secrets === undefined) {
      this.sessionTokens.delete(reference);
      return;
    }
    try {
      await this.secrets.remove(reference);
    } catch {
      // Unreferenced ciphertext cannot authenticate a future webhook.
    }
  }

  private static newReference(): string {
    return `webhookcred.${randomBytes(12).toString('hex')}`;
  }

  private serialized<T>(action: () => Promise<T>): Promise<T> {
    const operation = this.queue.then(action, action);
    this.queue = operation.then(() => undefined, () => undefined);
    return operation;
  }
}
