/**
 * W11 秘密后端端口：SecretProvider 只通过该窄接口接触凭据存储。
 *
 * `get` 返回明文仅用于在 SecretProvider 内立即装入短期 SecretHandle；
 * 调用方不得把后端实例直接交给领域代码。后端抛错时不得自动记录错误详情，
 * 因为底层错误文本可能携带凭据。
 */
export type SecretBackendKind = 'os' | 'vault';

/** 凭据后端端口（操作系统凭据库适配器或 Vault 适配器）。 */
export interface SecretBackend {
  /** 后端归属，用于引用路由与安全元数据。 */
  readonly kind: SecretBackendKind;
  /** 读取一条明文；不存在时返回 undefined。 */
  get(name: string): Promise<string | undefined>;
  /** 写入或覆盖一条凭据。 */
  set(name: string, value: string): Promise<void>;
  /** 删除一条凭据；不存在返回 false。 */
  delete(name: string): Promise<boolean>;
  /** 列出名称，不返回任何值。 */
  list(): Promise<readonly string[]>;
  /** 尽力清空适配器内存镜像（若后端有缓存）。 */
  clearMemory?(): void;
  /** 释放后端资源。 */
  close?(): Promise<void>;
}
