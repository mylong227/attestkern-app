import { AppError } from '../../runtime/AppError.ts';
import type { SecretBackendKind } from './SecretBackend.ts';

/** 引用路由：auto = OS 优先、Vault 回退；os/vault 强制指定单一后端。 */
export type SecretReferencePreference = 'auto' | SecretBackendKind;

/**
 * 普通配置中唯一允许持久化的凭据形态（非敏感引用）。
 *
 * 格式：`name`（auto）、`os:name` 或 `vault:name`。名称白名单只允许
 * `[A-Za-z0-9._-]`，避免把路径、URL、控制字符或明显的明文塞进引用。
 * 解析失败的错误不回显输入，防止误把凭据值写进配置时被错误日志带出。
 */
export class SecretReference {
  /** 私有名称白名单；首字符必须字母数字，长度 1..128。 */
  private static readonly namePattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;

  private constructor(
    public readonly preference: SecretReferencePreference,
    public readonly name: string,
  ) {}

  /**
   * 解析一个配置引用。
   * @param value 引用文本。
   * @returns 不可变引用对象。
   */
  public static parse(value: string): SecretReference {
    if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) {
      throw AppError.validation('Invalid secret reference');
    }
    let preference: SecretReferencePreference = 'auto';
    let name = value;
    if (value.startsWith('os:')) {
      preference = 'os';
      name = value.slice(3);
    } else if (value.startsWith('vault:')) {
      preference = 'vault';
      name = value.slice(6);
    }
    if (!SecretReference.namePattern.test(name) || /^sk-/iu.test(name)) {
      throw AppError.validation('Invalid secret reference');
    }
    return new SecretReference(preference, name);
  }

  /** 回写配置时的规范文本（不含任何凭据值）。 */
  public toString(): string {
    return this.preference === 'auto' ? this.name : `${this.preference}:${this.name}`;
  }
}
