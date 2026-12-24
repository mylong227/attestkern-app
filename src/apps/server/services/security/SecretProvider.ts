import { AppError } from '../../runtime/AppError.ts';
import { SecretHandle } from './SecretHandle.ts';
import { SecretReference } from './SecretReference.ts';
import type { SecretBackend, SecretBackendKind } from './SecretBackend.ts';
import { OsCredentialBackend } from './OsCredentialBackend.ts';
import { OsDpapiCredentialStore } from './OsDpapiCredentialStore.ts';
import { VaultSecretBackend } from './VaultSecretBackend.ts';
import type { VaultPort } from '../../../../host/kernel/contracts.ts';

/** 安全的状态投影：只表达存在/缺失、引用与实际后端，不含明文。 */
export interface SecretStatus {
  readonly reference: string;
  readonly configured: boolean;
  readonly backend: SecretBackendKind | null;
}

/** SecretProvider 的构造依赖（全部可注入，便于宿主与判据替换）。 */
export interface SecretProviderDeps {
  /** 操作系统凭据库后端（优先）；未提供时直接回退 Vault。 */
  readonly os?: SecretBackend | undefined;
  /** Vault 回退后端（在 OS 未命中或不可用时使用）。 */
  readonly vault?: SecretBackend | undefined;
  /** 时钟（epoch ms），默认 Date.now。 */
  readonly clock?: (() => number) | undefined;
}

/** 签发句柄的可选生命周期覆盖。 */
export interface SecretIssueOptions {
  /** 句柄存活毫秒数；必须为正的有限数。 */
  readonly ttlMs?: number | undefined;
}

/**
 * 统一 SecretProvider：领域代码只持有非敏感引用并签发短期 SecretHandle。
 *
 * 解析顺序：引用未带前缀（auto）时先 OS 凭据库，再 Vault；`os:`/`vault:`
 * 强制单一后端。所有后端错误在边界被吸收为固定文案，不透传可能含凭据的
 * 底层错误信息。提供状态查询只返回 configured/backend，不返回值。
 *
 * 未接通的部分（如实说明）：OS 凭据库需要宿主注入 OsCredentialStore；
 * Vault 后端是已有 VaultPort 的适配器。模型 Key/OIDC/webhook 既有消费点
 * 尚未全部迁移到此入口，接线由组合根负责。
 */
export class SecretProvider {
  /** 默认句柄寿命（毫秒）：按次使用、短暂有效，不长期驻留。 */
  private static readonly defaultTtlMs = 30_000;

  private readonly os: SecretBackend | undefined;
  private readonly vault: SecretBackend | undefined;
  private readonly clock: () => number;
  private readonly handles = new Set<SecretHandle>();

  public constructor(deps: SecretProviderDeps) {
    if (deps.os !== undefined && deps.os.kind !== 'os') {
      throw AppError.validation('OS secret backend has an invalid kind');
    }
    if (deps.vault !== undefined && deps.vault.kind !== 'vault') {
      throw AppError.validation('Vault secret backend has an invalid kind');
    }
    this.os = deps.os;
    this.vault = deps.vault;
    this.clock = deps.clock ?? Date.now;
  }

  /**
   * Compose the real host backends that are available, without creating a Vault.
   * Windows contributes its user-scoped DPAPI store; an explicitly injected
   * VaultPort is always wired as the fallback. The returned provider owns both
   * backends and closes them through close().
   */
  public static openHost(options: {
    readonly credentialFile: string;
    readonly vault?: VaultPort | undefined;
  }): SecretProvider | undefined {
    const os = OsDpapiCredentialStore.isAvailable()
      ? new OsCredentialBackend(new OsDpapiCredentialStore(options.credentialFile))
      : undefined;
    const vault = options.vault === undefined ? undefined : new VaultSecretBackend(options.vault);
    if (os === undefined && vault === undefined) return undefined;
    return new SecretProvider({
      ...(os === undefined ? {} : { os }),
      ...(vault === undefined ? {} : { vault }),
    });
  }

  /**
   * 解析引用并签发短期句柄。
   * @param input 配置引用文本或已解析引用。
   * @param options 可选 TTL 覆盖。
   * @returns 可用句柄；缺失/不可用时抛结构化错误。
   */
  public async issueHandle(
    input: string | SecretReference,
    options?: SecretIssueOptions,
  ): Promise<SecretHandle> {
    const reference = SecretProvider.referenceOf(input);
    const ttlMs = options?.ttlMs ?? SecretProvider.defaultTtlMs;
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
      throw AppError.validation('Secret handle ttl must be a positive finite number');
    }
    const candidates = this.candidatesFor(reference.preference);
    if (candidates.length === 0) {
      throw AppError.unavailable(`Secret backend for ${reference.toString()} is unavailable`);
    }
    let backendFailure = false;
    for (const backend of candidates) {
      let value: string | undefined = undefined;
      try {
        value = await backend.get(reference.name);
      } catch {
        // 底层错误可能包含明文；只记失败标志，不透传原错误。
        backendFailure = true;
        continue;
      }
      if (value !== undefined && value.length > 0) {
        const issuedBox: { handle?: SecretHandle } = {};
        const issued = SecretHandle.issue({
          value,
          reference: reference.toString(),
          backend: backend.kind,
          ttlMs,
          clock: this.clock,
          onDispose: () => {
            if (issuedBox.handle !== undefined) this.handles.delete(issuedBox.handle);
          },
        });
        issuedBox.handle = issued;
        this.handles.add(issued);
        return issued;
      }
    }
    if (backendFailure) {
      throw AppError.unavailable(`Secret ${reference.toString()} is unavailable`);
    }
    throw AppError.notFound(`Secret ${reference.toString()} is not configured`);
  }

  /**
   * 只读存在性与来源元数据；不返回值。
   * @param input 配置引用文本或已解析引用。
   * @returns 可安全输出的状态。
   */
  public async describe(input: string | SecretReference): Promise<SecretStatus> {
    const reference = SecretProvider.referenceOf(input);
    for (const backend of this.candidatesFor(reference.preference)) {
      try {
        const value = await backend.get(reference.name);
        if (value !== undefined && value.length > 0) {
          return {
            reference: reference.toString(),
            configured: true,
            backend: backend.kind,
          };
        }
      } catch {
        // 查询失败按未命中继续回退；错误文本不进状态。
      }
    }
    return { reference: reference.toString(), configured: false, backend: null };
  }

  /**
   * 写入凭据：auto 引用优先写 OS，OS 未注入时写 Vault；指定引用只写对应后端。
   * @param input 配置引用。
   * @param value 明文（调用方负责来源安全，不得记录）。
   * @returns 无返回值。
   */
  public async store(input: string | SecretReference, value: string): Promise<void> {
    const reference = SecretProvider.referenceOf(input);
    if (value.length === 0) {
      throw AppError.validation('Secret value must not be empty');
    }
    const target =
      reference.preference === 'os'
        ? this.os
        : reference.preference === 'vault'
          ? this.vault
          : (this.os ?? this.vault);
    if (target === undefined) {
      throw AppError.unavailable(`Secret backend for ${reference.toString()} is unavailable`);
    }
    const fallback = reference.preference === 'auto' && target === this.os ? this.vault : undefined;
    if (fallback !== undefined) {
      try {
        await fallback.delete(reference.name);
      } catch {
        throw AppError.unavailable(`Failed to clear fallback for secret ${reference.toString()}`);
      }
    }
    try {
      await target.set(reference.name, value);
    } catch {
      throw AppError.unavailable(`Failed to store secret ${reference.toString()}`);
    }
  }

  /**
   * 删除凭据：auto 引用同时删除两个后端，避免 Vault 旧值在下次读取时“复活”。
   * @param input 配置引用。
   * @returns 至少一个后端删除了条目为 true。
   */
  public async remove(input: string | SecretReference): Promise<boolean> {
    const reference = SecretProvider.referenceOf(input);
    const candidates = this.candidatesFor(reference.preference);
    if (candidates.length === 0) {
      throw AppError.unavailable(`Secret backend for ${reference.toString()} is unavailable`);
    }
    let removed = false;
    let failed = false;
    for (const backend of candidates) {
      try {
        if (await backend.delete(reference.name)) removed = true;
      } catch {
        failed = true;
      }
    }
    if (failed) {
      throw AppError.unavailable(`Failed to remove secret ${reference.toString()}`);
    }
    return removed;
  }

  /**
   * 列出可安全展示的凭据状态（名称/后端，不含值）。
   * @returns 按引用排序的状态列表。
   */
  public async listStatus(): Promise<readonly SecretStatus[]> {
    const out: SecretStatus[] = [];
    for (const backend of this.candidatesFor('auto')) {
      let names: readonly string[];
      try {
        names = await backend.list();
      } catch {
        throw AppError.unavailable(`Secret backend ${backend.kind} is unavailable`);
      }
      for (const name of names) {
        out.push({
          reference: backend.kind === 'vault' ? `vault:${name}` : name,
          configured: true,
          backend: backend.kind,
        });
      }
    }
    return out.sort((left, right) => left.reference.localeCompare(right.reference));
  }

  /** 释放全部活动句柄并清空后端内存镜像；不动持久化存储。 */
  public clearMemory(): void {
    let failure = false;
    for (const handle of [...this.handles]) {
      try { handle.dispose(); } catch { failure = true; }
    }
    this.handles.clear();
    for (const backend of [this.os, this.vault]) {
      try { backend?.clearMemory?.(); } catch { failure = true; }
    }
    if (failure) throw AppError.unavailable('Failed to clear secret memory');
  }

  /** 停机：清理内存并关闭后端资源。 */
  public async close(): Promise<void> {
    let failure = false;
    try { this.clearMemory(); } catch { failure = true; }
    for (const backend of [this.os, this.vault]) {
      try { await backend?.close?.(); } catch { failure = true; }
    }
    if (failure) throw AppError.unavailable('Failed to close secret backends');
  }

  /** 按引用路由得到候选后端（优先级：OS → Vault）。 */
  private candidatesFor(preference: SecretReference['preference']): readonly SecretBackend[] {
    if (preference === 'os') return this.os === undefined ? [] : [this.os];
    if (preference === 'vault') return this.vault === undefined ? [] : [this.vault];
    return [this.os, this.vault].filter(
      (backend): backend is SecretBackend => backend !== undefined,
    );
  }

  /** 把字符串或已解析引用统一成 SecretReference。 */
  private static referenceOf(input: string | SecretReference): SecretReference {
    return typeof input === 'string' ? SecretReference.parse(input) : input;
  }
}
