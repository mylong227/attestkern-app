// 上下文工作台的展示规则（纯函数、零 React）：
// 分类键收敛、单位换算、记录时间与倒序。组件只消费这里的结果，不再从展示文案猜 CSS 类。

import type {
  CompactionMarkLike,
  HandoffNoteLike,
} from '../../types/Models.ts';
import { currentLocale } from '../i18n/I18n.ts';
import { TokenScaleFormatter } from './TokenScaleFormatter.ts';

/** 上下文六类稳定键（与服务端 `ContextUsageRow.key` 同集合，顺序不参与语义）。 */
type ContextCategoryKey = 'messages' | 'mcpTools' | 'systemTools' | 'systemPrompt' | 'skills' | 'other';

/** 格式化器无状态，复用单例。 */
const FORMATTER = new TokenScaleFormatter();

/** 小于 1 万时保留千位分隔（图例里 4,600 比 4600 好扫）；万级以上交给 TokenScaleFormatter 压成「万」。 */
const TOKEN_GROUPING_THRESHOLD = 10_000;

/**
 * 把后端 row.key 收敛成可用的分类键；未知键归到 other（颜色仍可辨，标签沿用服务端原文）。
 * @param key 行键（可能来自旧服务端 / 异常数据）
 * @returns 六个已知键之一
 */
export function contextCategoryKeyOf(key: string | undefined): ContextCategoryKey {
  switch (key) {
    case 'messages':
    case 'mcpTools':
    case 'systemTools':
    case 'systemPrompt':
    case 'skills':
    case 'other':
      return key;
    default:
      return 'other';
  }
}

/**
 * 完整整数计数（千位分隔；固定 en-US 只取分隔符规则，中文也读 48,720）。
 * @param value 计数
 * @returns 分隔后的整数字符串
 */
export function contextIntegerText(value: number): string {
  if (!Number.isFinite(value)) return '0';
  return Math.round(value).toLocaleString('en-US');
}

/**
 * 紧凑 token 数（沿用 TokenScaleFormatter 的中文万/亿口径）。
 * @param value token 数
 * @returns 如 `2.2万` / `9999`
 */
export function contextCompactTokenText(value: number): string {
  if (Number.isFinite(value) && value >= 0 && value < TOKEN_GROUPING_THRESHOLD) return contextIntegerText(value);
  return FORMATTER.compact(value);
}

/**
 * 百分比文本（保留无意义 .0 的裁剪规则）。
 * @param value 0–100 的百分数；undefined 显示 —
 * @returns 如 `38.1%`
 */
export function contextPercentText(value: number | undefined): string {
  return FORMATTER.percent(value);
}

/**
 * 去掉百分号的数字部分，供大号数字 + 小号单位的排版拆分。
 * @param value 0–100 的百分数
 * @returns 如 `38.1` / `0`
 */
export function contextPercentNumberText(value: number): string {
  return FORMATTER.percent(value).replace(/%$/u, '');
}

/**
 * 把 0–1 的比例显示成百分数（缓存守卫的 0.8 → 80%）。
 * @param ratio 0–1 的比例
 * @returns 如 `80%`
 */
export function contextRatioPercentText(ratio: number): string {
  return FORMATTER.percent(ratio * 100);
}

/**
 * 累计命中率是否低于缓存守卫下限。任一侧未上报都不判越线（「未上报」不是失败）。
 * @param floor 0–1 的下限（内核 cacheGuard.hitRateFloor）
 * @param hitRate 0–100 的累计命中率
 * @returns 是否低于下限
 */
export function isCacheGuardBelowFloor(floor: number | undefined, hitRate: number | undefined): boolean {
  return floor !== undefined && hitRate !== undefined && Number.isFinite(floor) && Number.isFinite(hitRate) && hitRate < floor * 100;
}

/** 时间展示形态：记录（月日 + 时分）/ 概览时间（仅时分）。 */
type ContextTimeStyle = 'record' | 'clock';

/** 运行环境无法报告时区时的保底时区（只用于避免构造非法 timeZone 抛错）。 */
const FALLBACK_TIME_ZONE = 'UTC';

/**
 * 探测当前 IANA 时区（Intl 没有无分配的时区查询入口）。
 * 只在 ContextMode 每次渲染调用一次，再把结果显式传给格式化函数；不要放进逐条记录的格式化热路径。
 * @returns 如 `Asia/Shanghai` / `UTC`
 */
export function currentContextTimeZone(): string {
  try {
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return timeZone === '' ? FALLBACK_TIME_ZONE : timeZone;
  } catch {
    return FALLBACK_TIME_ZONE;
  }
}

/**
 * 时间格式器缓存（key = locale:style:IANA 时区）。每次 tick 的 collectedAt 都变，
 * 不能每次 new 一个完整的时间格式器；同语言、同形态、同一时区复用同一个实例。
 * key 必须带 IANA 时区而不是只带 UTC offset：Europe/London 与 Africa/Abidjan 在冬天偏移
 * 同为 0，但夏天 DST 规则不同，仅按 offset 命中旧格式器会输出旧时区的夏令时。
 * 时区由调用方先经 currentContextTimeZone() 探测后显式传入，并用它固定格式器；热路径不探测。
 */
const DATE_TIME_FORMATTERS = new Map<string, Intl.DateTimeFormat>();

/**
 * 取本地化时间格式器：按当前界面语言输出，强制 24 小时制，并跨调用复用实例。
 * @param style 记录 / 概览时分
 * @param timeZone IANA 时区（如 `Asia/Shanghai`）
 * @returns 格式化器
 */
function dateTimeFormatter(style: ContextTimeStyle, timeZone: string): Intl.DateTimeFormat {
  const locale = currentLocale() === 'en' ? 'en-US' : 'zh-CN';
  const cacheKey = `${locale}:${style}:${timeZone}`;
  const cached = DATE_TIME_FORMATTERS.get(cacheKey);
  if (cached !== undefined) return cached;
  const options: Intl.DateTimeFormatOptions =
    style === 'record'
      ? { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }
      : { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
  const formatter = new Intl.DateTimeFormat(locale, { ...options, timeZone });
  DATE_TIME_FORMATTERS.set(cacheKey, formatter);
  return formatter;
}

/**
 * 压缩 / 便签记录用的日期 + 时分；非法或缺失时间戳返回空串。
 * @param value ISO 时间串或毫秒时间戳
 * @param timeZone 当前 IANA 时区；ContextMode 每次渲染只探测一次后显式传入，避免每条记录重复探测
 * @returns 如 `12月26日 17:18` / `Dec 26, 17:18`
 */
export function contextDateTimeOf(
  value: string | number | undefined,
  timeZone: string = currentContextTimeZone(),
): string {
  if (value === undefined) return '';
  const ms = typeof value === 'number' ? value : Date.parse(value);
  if (!Number.isFinite(ms)) return '';
  try {
    return dateTimeFormatter('record', timeZone).format(new Date(ms));
  } catch {
    return '';
  }
}

/**
 * 概览卡「更新于」用的时分；非法或缺失时间戳返回空串。
 * @param value ISO 时间串或毫秒时间戳
 * @param timeZone 当前 IANA 时区；由 ContextMode 每次渲染探测一次后显式传入
 * @returns 如 `18:46`
 */
export function contextClockOf(
  value: string | number | undefined,
  timeZone: string = currentContextTimeZone(),
): string {
  if (value === undefined) return '';
  const ms = typeof value === 'number' ? value : Date.parse(value);
  if (!Number.isFinite(ms)) return '';
  try {
    return dateTimeFormatter('clock', timeZone).format(new Date(ms));
  } catch {
    return '';
  }
}

/**
 * 按时间倒序复制数组；非法时间排最后，时间相同的保持原顺序（稳定排序）。
 * @param items 原始数组（不修改）
 * @param atOf 取 ISO 时间串
 * @returns 新数组
 */
function newestFirstByTime<T>(items: readonly T[], atOf: (item: T) => string): T[] {
  const withTime = items.map((item, index) => ({
    item,
    index,
    ms: Date.parse(atOf(item)),
  }));
  withTime.sort((a, b) => {
    const aBad = !Number.isFinite(a.ms);
    const bBad = !Number.isFinite(b.ms);
    if (aBad !== bBad) return aBad ? 1 : -1;
    if (!aBad && a.ms !== b.ms) return b.ms - a.ms;
    return a.index - b.index;
  });
  return withTime.map((entry) => entry.item);
}

/**
 * 压缩记录按时间倒序（最新在上）；只复制数组，不改 snapshot 里的只读数组。
 * @param items 服务端压缩记录（契约顺序为时间升序）
 * @returns 新的倒序数组
 */
export function sortCompactionsNewestFirst(items: readonly CompactionMarkLike[]): CompactionMarkLike[] {
  return newestFirstByTime(items, (item) => item.at);
}

/**
 * 交接便签按创建时间倒序；并列时保持服务端原顺序。
 * @param items 快照里的交接便签
 * @returns 新的倒序数组
 */
export function sortHandoffNewestFirst(items: readonly HandoffNoteLike[]): HandoffNoteLike[] {
  return newestFirstByTime(items, (item) => item.createdAt);
}
