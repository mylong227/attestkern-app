import type { OsCredentialStore } from './OsCredentialStore.ts';
import type { SecretBackend } from './SecretBackend.ts';

/**
 * 操作系统凭据库适配器：把宿主提供的原生端口包装成 SecretBackend。
 * 本类不缓存明文，不打印值；所有错误原样上抛给 SecretProvider 统一脱敏。
 */
export class OsCredentialBackend implements SecretBackend {
  public readonly kind = 'os' as const;

  /** @param store 宿主提供的操作系统凭据库端口。 */
  public constructor(private readonly store: OsCredentialStore) {}

  /** @inheritdoc */
  public get(name: string): Promise<string | undefined> {
    return this.store.get(name);
  }

  /** @inheritdoc */
  public set(name: string, value: string): Promise<void> {
    return this.store.set(name, value);
  }

  /** @inheritdoc */
  public delete(name: string): Promise<boolean> {
    return this.store.delete(name);
  }

  /** @inheritdoc */
  public list(): Promise<readonly string[]> {
    return this.store.list();
  }

  /** @inheritdoc */
  public clearMemory(): void {
    this.store.clearMemory?.();
  }

  /** @inheritdoc */
  public async close(): Promise<void> {
    await this.store.close?.();
  }
}
