import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import {
  AuditBundles,
  ExecutionCertificates,
  JoseReceiptSigner,
  AttestHome,
} from '../../../../host/kernel/util.ts';
import type {
  AuditBundle,
  ExecutionCertificate,
  ReceiptSigner,
  SignedAuditBundle,
  SignedExecutionCertificate,
  TrustStore,
} from '../../../../host/kernel/util.ts';
import { DIGEST_ALGORITHM, DIGEST_ENCODING } from '../DigestAlgorithm.ts';
import { SIGNATURE_ALGORITHM } from '@attestkern/app-contracts';

/** 本机签名器端口（ProofService 只依赖这个窄接口）。 */
export interface ProofSignerPort {
  /** 密钥标识。 */
  readonly kid: string;
  /** 算法标识。 */
  readonly alg: typeof SIGNATURE_ALGORITHM.edDsa;
  /** 本机信任根（kid → SPKI PEM）。 */
  readonly trustStore: TrustStore;
  /** 签名执行证书。 */
  signCertificate(certificate: ExecutionCertificate): Promise<SignedExecutionCertificate>;
  /** 签名整包。 */
  signBundle(bundle: AuditBundle): Promise<SignedAuditBundle>;
}

/**
 * 本机回执签名器：Ed25519 私钥落在 `~/.attestkern/receipt-signing-key.pem`（首次生成 0600）。
 *
 * 诚实边界：
 * - 这是**本机自签**信任根，不是外部 CA；UI 必须写「已签名（本机信任根）」，不能写「可信/已验证」；
 * - 私钥文件权限在 Windows 上不受 POSIX mode 完全约束，仍应放在用户级 AttestHome 而非工作区；
 * - 导入他人的包时，未知 kid 会如实 `UNPROVEN_ORIGIN`，不会被本机信任根“洗白”。
 */
export class ProofSignerService implements ProofSignerPort {
  /** 密钥标识（SPKI 摘要前 16 hex）。 */
  public readonly kid: string;
  /** 算法。 */
  public readonly alg = SIGNATURE_ALGORITHM.edDsa;
  /** 本机信任根。 */
  public readonly trustStore: TrustStore;
  /** 私钥。 */
  private readonly privateKey: KeyObject;
  /** 延迟构造的 signer 实例。 */
  private signerPromise?: Promise<ReceiptSigner>;

  /**
   * 打开/生成本机签名密钥。
   * @param home 显式归属根（测试/隔离实例直接指定 ATTESTKERN_HOME 布局）；
   *             缺省沿用内核 `AttestHome.dir()` 的解析口径。
   * @throws Error 密钥文件损坏且无法解析时抛出（组合根应降级为未签名）。
   */
  public constructor(home?: string) {
    const root = home === undefined ? AttestHome.dir() : resolve(home);
    const path = join(root, 'receipt-signing-key.pem');
    mkdirSync(dirname(path), { recursive: true });
    if (!existsSync(path)) {
      const pair = generateKeyPairSync('ed25519');
      const pem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
      ProofSignerService.writeKeyAtomically(path, pem);
    }
    let pem = readFileSync(path, 'utf8');
    try {
      this.privateKey = createPrivateKey(pem);
    } catch {
      // 半截/损坏密钥：隔离留证并重建（旧回执将无法验签，这是唯一可行动的自愈路径）。
      const quarantine = `${path}.corrupt-${String(Date.now())}`;
      try {
        renameSync(path, quarantine);
      } catch {
        /* 隔离失败仍继续重建 */
      }
      const pair = generateKeyPairSync('ed25519');
      pem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
      // 重建与首次生成走同一条原子写路径：崩溃窗口不留半截 PEM（下次启动可正常自愈）。
      ProofSignerService.writeKeyAtomically(path, pem);
      this.privateKey = createPrivateKey(pem);
    }
    const spki = createPublicKey(this.privateKey).export({ type: 'spki', format: 'pem' }).toString();
    this.kid = createHash(DIGEST_ALGORITHM.sha256).update(spki).digest(DIGEST_ENCODING.hex).slice(0, 16);
    this.trustStore = { [this.kid]: spki };
  }

  /**
   * 原子写 PEM 私钥：临时文件 + fsync + rename，避免崩溃窗口留下半截密钥文件。
   * 首次生成与损坏重建共用此路径，保证两条写入路径的持久性语义一致。
   */
  private static writeKeyAtomically(path: string, pem: string): void {
    // 临时文件名带 pid + 随机后缀，避免同机多进程并发重建时相互覆盖。
    const temp = `${path}.${String(process.pid)}.${String(Date.now())}.tmp`;
    writeFileSync(temp, pem, { mode: 0o600 });
    const fd = openSync(temp, 'r+');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, path);
  }

  /** @inheritdoc */
  public async signCertificate(certificate: ExecutionCertificate): Promise<SignedExecutionCertificate> {
    return ExecutionCertificates.sign(certificate, await this.signer());
  }

  /** @inheritdoc */
  public async signBundle(bundle: AuditBundle): Promise<SignedAuditBundle> {
    return AuditBundles.sign(bundle, await this.signer());
  }

  /**
   * 懒构造内核 signer（`JoseReceiptSigner.create` 是异步的）。
   * @returns 签名器
   */
  private signer(): Promise<ReceiptSigner> {
    this.signerPromise ??= JoseReceiptSigner.create({
      kid: this.kid,
      privateKey: this.privateKey,
    });
    return this.signerPromise;
  }
}
