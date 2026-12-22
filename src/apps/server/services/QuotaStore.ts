import { AppText } from '../../i18n/AppText.ts';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JsonObjectFile } from '../../../host/kernel/util.ts';
import { AppError } from '../runtime/AppError.ts';
import type { WorkspaceMetadataStore } from '../storage/WorkspaceMetadataStore.ts';
import { AtomicJsonFile } from '../storage/AtomicJsonFile.ts';

/**
 * 配额设置（落盘字段，全部可选——缺失即用缺省值）。
 *
 * ⚠️ **`plan` 已不在其中**（2026-10-17）：档位改为按当前模型自动识别
 * （见 `quotaPlans.ts` 的 `QuotaPlans.forModel`），不再落盘、不再可写。
 * 旧版本的 `quota.json` 里可能仍有 `"plan"` 字段——`read()` 会忽略它，
 * 下一次 `write()` 落盘时该字段自然消失（不做迁移脚本：它是死数据，留着无害）。
 */
export interface QuotaSettings {
  /** 基础日 token 预算（倍率乘算前的基数）。 */
  readonly dailyTokens: number;
}

/** 目录名（相对工作区）：与 `.attestkern/sessions`、`.attestkern/longterm` 同级同约定。 */
const QUOTA_DIR = '.attestkern';

/** 文件名。 */
const QUOTA_FILE = 'quota.json';

/** 缺省基础日预算（100 万 token）：足够一次长会话，又不至于让人察觉不到配额存在。 */
const DEFAULT_DAILY_TOKENS = 1_000_000;
/** 日预算必须在落盘前成为正安全整数，避免小数归零或超大值令下游倍率运算溢出。 */
const MAX_DAILY_TOKENS = Number.MAX_SAFE_INTEGER;

/**
 * 配额设置存储：读写工作区内的 `.attestkern/quota.json`。
 *
 * 与 `ServerConfigStore`（配置）分离的理由：配额是**用量策略**不是运行时配置，
 * 混进 attestkern.json 会让「重置用量 / 调预算」顺带重写模型与凭据字段，风险不对等。
 *
 * 容错策略（刻意宽松）：
 *  - 文件缺失 → 缺省值（首次启动零配置可用）；
 *  - 文件损坏 / 字段非法 → 该字段回退缺省值并**不抛错**（配额面板拒绝加载比显示默认值更糟）；
 *  - 写入失败 → 抛错上抛（用户明确改了设置却没落盘必须可见，不能静默丢）。
 */
export class QuotaStore {
  /**
   * @param workspaceRoot 当前生效工作区根（getter 注入，支持运行时切换项目）
   */
  public constructor(
    private readonly workspaceRoot: () => string,
    private readonly metadata?: WorkspaceMetadataStore,
  ) {}

  /**
   * 读取设置（缺省值兜底）。
   * @returns 完整的配额设置（字段必定有值）
   */
  public read(): QuotaSettings {
    const raw = this.readRaw();
    return { dailyTokens: QuotaStore.normalizedDailyTokens(raw['dailyTokens']) ?? DEFAULT_DAILY_TOKENS };
  }

  /**
   * 归一化外部日预算：有限正数向下取整后仍须为正安全整数。
   * 调用方以 undefined 判定非法输入；读取路径以缺省值兜底。
   */
  public static normalizedDailyTokens(raw: unknown): number | undefined {
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return undefined;
    const tokens = Math.floor(raw);
    return Number.isSafeInteger(tokens) && tokens > 0 && tokens <= MAX_DAILY_TOKENS ? tokens : undefined;
  }

  /**
   * 局部更新设置并落盘。
   *
   * @param patch 待更新字段（未提供的字段保持原值）
   * @returns 落盘后的完整设置
   * @throws 日预算非正数时抛错（fail-closed：不把非法值写进磁盘）
   */
  public write(patch: Partial<QuotaSettings>): QuotaSettings {
    const current = this.read();
    if (this.metadata?.isReadOnly === true) {
      throw AppError.unavailable('Storage metadata is read-only in this runtime');
    }
    let dailyTokens = current.dailyTokens;
    if (patch.dailyTokens !== undefined) {
      const normalized = QuotaStore.normalizedDailyTokens(patch.dailyTokens);
      if (normalized === undefined) throw AppError.validation(AppText.t('日预算必需为正数'));
      dailyTokens = normalized;
    }
    const next: QuotaSettings = { dailyTokens };
    if (this.metadata !== undefined) {
      this.metadata.write(this.workspaceRoot(), 'quota', 'settings', next);
    } else {
      AtomicJsonFile.write(this.filePath(), next);
    }
    return next;
  }

  /**
   * 设置文件的绝对路径（工作区根 × `.attestkern/quota.json`）。
   * @returns quota.json 的绝对路径
   */
  public filePath(): string {
    return join(this.workspaceRoot(), QUOTA_DIR, QUOTA_FILE);
  }

  /**
   * 读原始 JSON 对象；文件缺失 / 解析失败 / 非对象一律返回空对象。
   * @returns 原始键值映射（字段级校验与缺省兜底在 {@link QuotaStore.read} 完成）
   */
  private readRaw(): Record<string, unknown> {
    if (this.metadata !== undefined) {
      this.importLegacy(this.metadata);
      const stored = this.metadata.read<Record<string, unknown>>(this.workspaceRoot(), 'quota', 'settings');
      if (stored !== undefined && stored !== null && typeof stored === 'object' && !Array.isArray(stored)) {
        return stored;
      }
    }
    return JsonObjectFile.readRecord(this.filePath());
  }

  /** 旧 quota.json 首次被 SQLite 读取时单次导入；此后 SQLite 是唯一权威源。 */
  private importLegacy(metadata: WorkspaceMetadataStore): void {
    if (metadata.isReadOnly) return;
    const root = this.workspaceRoot();
    const source = '.attestkern/quota.json';
    if (metadata.legacyImportDigest(root, source) !== undefined) return;
    let bytes: Buffer;
    try {
      bytes = readFileSync(this.filePath());
    } catch {
      return;
    }
    let value: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(bytes.toString('utf8'));
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return;
      value = parsed as Record<string, unknown>;
    } catch {
      return;
    }
    metadata.importLegacyValues(root, source, createHash('sha256').update(bytes).digest('hex'), 'quota', [['settings', value]]);
  }
}
