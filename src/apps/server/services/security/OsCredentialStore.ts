/**
 * 操作系统凭据库的原生端口。
 *
 * 本仓后端进程没有内置 Keychain/Credential Manager/Secret Service 绑定，
 * 因此由宿主（桌面主进程的 safeStorage 桥接，或其它注入实现）提供此端口。
 * 未注入时 SecretProvider 不会伪造“OS 可用”，而是按顺序回退到 Vault。
 */
export interface OsCredentialStore {
  /** 读取一条凭据；不存在返回 undefined。 */
  get(name: string): Promise<string | undefined>;
  /** 写入或覆盖一条凭据。 */
  set(name: string, value: string): Promise<void>;
  /** 删除一条凭据。 */
  delete(name: string): Promise<boolean>;
  /** 列出凭据名（不包含值）。 */
  list(): Promise<readonly string[]>;
  /** 清空宿主侧可能保留的内存副本。 */
  clearMemory?(): void;
  /** 关闭底层资源。 */
  close?(): Promise<void>;
}
