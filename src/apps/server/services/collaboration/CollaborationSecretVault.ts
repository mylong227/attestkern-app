import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** AES-256-GCM 参数（密钥 32 字节，IV 12 字节，认证标签 16 字节）。 */
const ALGORITHM = 'aes-256-gcm';
const KEY_BYTES = 32;

/**
 * GitHub webhook 签名密钥的本地封存库。
 *
 * 为什么不能只存内存：台账里只有 `secretHash`（不可逆），重启后 HMAC 校验必然失败，
 * 自动修复链路会静默失效，直到 owner 重新配置。这里把明文用 AES-256-GCM 加密后落盘，
 * 密钥文件与数据文件分离、都只允许当前用户读写（POSIX 0600；Windows 继承用户目录 ACL）。
 *
 * 边界（如实说明）：这不是 DPAPI/Keychain 级别的机器绑定——能读当前用户目录的攻击者
 * 同时能拿到密钥文件。它的目标是让备份、日志、误拷的台账副本不再包含可直接使用的密钥；
 * 需要更强隔离时应把协作目录放到受控加密卷。
 */
export class CollaborationSecretVault {
  /** 密钥文件（32 字节随机数，首次写入时生成）。 */
  private readonly keyFile: string;
  /** 密文文件（`{ iv, tag, data }` 的 base64 JSON）。 */
  private readonly dataFile: string;
  /** 内存镜像（解密后的明文）。 */
  private readonly values: Map<string, string>;

  /**
   * @param directory 协作工作目录（与 collaboration.sqlite 同目录）
   */
  public constructor(directory: string) {
    mkdirSync(directory, { recursive: true });
    this.keyFile = join(directory, 'webhook-secrets.key');
    this.dataFile = join(directory, 'webhook-secrets.json');
    this.values = this.load();
  }

  /**
   * 取一个 webhook 密钥。
   * @param id webhook 记录 id
   * @returns 明文；不存在时 undefined
   */
  public get(id: string): string | undefined {
    return this.values.get(id);
  }

  /**
   * 写入并立即落盘（原子替换）。
   * @param id webhook 记录 id
   * @param secret 明文密钥
   * @returns 无返回值
   */
  public set(id: string, secret: string): void {
    const previous = this.values.get(id);
    this.values.set(id, secret);
    try {
      this.persist();
    } catch (error) {
      // 持久化失败时内存不能领先磁盘：否则重启前会接受从未封存的密钥。
      if (previous === undefined) this.values.delete(id);
      else this.values.set(id, previous);
      throw error;
    }
  }

  /**
   * 删除并立即落盘。
   * @param id webhook 记录 id
   * @returns 无返回值
   */
  public delete(id: string): void {
    const previous = this.values.get(id);
    if (previous === undefined) return;
    this.values.delete(id);
    try {
      this.persist();
    } catch (error) {
      this.values.set(id, previous);
      throw error;
    }
  }

  /** 清空内存镜像（停机用；不动磁盘，重启仍可恢复）。 @returns 无返回值。 */
  public clearMemory(): void {
    this.values.clear();
  }

  /**
   * 读密钥；缺失或损坏时重新生成（旧密文随之不可解，等价于“需要重新配置”）。
   * @returns 32 字节密钥
   */
  private key(): Buffer {
    if (existsSync(this.keyFile)) {
      const existing = readFileSync(this.keyFile);
      if (existing.length === KEY_BYTES) return existing;
    }
    const key = randomBytes(KEY_BYTES);
    writeFileSync(this.keyFile, key, { mode: 0o600 });
    return key;
  }

  /**
   * 载入并解密；文件缺失/损坏时返回空表（fail-open 到“需要重新配置”，不阻断协作页）。
   * @returns id → 明文
   */
  private load(): Map<string, string> {
    const out = new Map<string, string>();
    if (!existsSync(this.dataFile) || !existsSync(this.keyFile)) return out;
    try {
      const sealed = JSON.parse(readFileSync(this.dataFile, 'utf8')) as {
        iv?: unknown;
        tag?: unknown;
        data?: unknown;
      };
      if (
        typeof sealed.iv !== 'string' ||
        typeof sealed.tag !== 'string' ||
        typeof sealed.data !== 'string'
      ) {
        return out;
      }
      const decipher = createDecipheriv(
        ALGORITHM,
        this.key(),
        Buffer.from(sealed.iv, 'base64'),
      );
      decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'));
      const plaintext = Buffer.concat([
        decipher.update(Buffer.from(sealed.data, 'base64')),
        decipher.final(),
      ]).toString('utf8');
      const parsed: unknown = JSON.parse(plaintext);
      // Only the encrypted string map written by persist is a valid vault payload.
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return out;
      for (const [id, value] of Object.entries(parsed)) {
        if (typeof value === 'string') out.set(id, value);
      }
      return out;
    } catch {
      return out;
    }
  }

  /** 加密并原子落盘。 @returns 无返回值。 */
  private persist(): void {
    const key = this.key();
    const iv = randomBytes(12);
    const cipher = createCipheriv(ALGORITHM, key, iv);
    const data = Buffer.concat([
      cipher.update(JSON.stringify(Object.fromEntries(this.values)), 'utf8'),
      cipher.final(),
    ]);
    const sealed = JSON.stringify({
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      data: data.toString('base64'),
    });
    const temp = `${this.dataFile}.${String(process.pid)}.tmp`;
    writeFileSync(temp, sealed, { encoding: 'utf8', mode: 0o600 });
    renameSync(temp, this.dataFile);
  }
}
