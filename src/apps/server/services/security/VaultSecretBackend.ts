import type { VaultPort } from '../../../../host/kernel/contracts.ts';
import type { SecretBackend } from './SecretBackend.ts';

/**
 * Vault 回退适配器：复用内核 `VaultPort`（如 CryptoVault / EnvVault），
 * 不在此处另造一套加密。名称原样映射，错误原样上抛由 SecretProvider 脱敏。
 */
export class VaultSecretBackend implements SecretBackend {
  public readonly kind = 'vault' as const;

  /** @param vault 既有凭据保险库端口。 */
  public constructor(private readonly vault: VaultPort) {}

  /** @inheritdoc */
  public get(name: string): Promise<string | undefined> {
    return this.vault.getSecret(name);
  }

  /** @inheritdoc */
  public set(name: string, value: string): Promise<void> {
    return this.vault.setSecret(name, value);
  }

  /** @inheritdoc */
  public delete(name: string): Promise<boolean> {
    return this.vault.deleteSecret(name);
  }

  /** @inheritdoc */
  public list(): Promise<readonly string[]> {
    return this.vault.listSecrets();
  }

  /** @inheritdoc */
  public async close(): Promise<void> {
    await this.vault.close();
  }
}
