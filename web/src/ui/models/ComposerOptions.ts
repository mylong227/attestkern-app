// 输入区下拉选项构建：模型清单 / 推理档位。
// 纯静态逻辑、零 React 依赖，便于在 node 环境直接单测。
//
// 权限说明**不在这里**（2026-10-07 删除）：它原本在这里再存一份「档位 → 一句话」的映射表，与后端
// `ApprovalTierCatalog`、`PermissionTierModel` 的兜底表构成同一句话的第三份副本。现在悬浮提示
// 直接读档位表的 `description`（见 `PermissionPicker`）。

import { REASONING_VALUES } from '@attestkern/app-contracts';
import { t } from '../i18n/I18n.ts';

/** 下拉项。 */
export interface OptionItem {
  value: string;
  label: string;
}

// 推理强度兜底档位：model.catalog 未下发（或下发空数组）时使用。
// 2026-12-18 统一 4 档：与服务端 ModelEffortTable.STANDARD_EFFORTS 同口径
// （弱/中/强/极强）。任何模型都可调节，空数组不再是“隐藏强度”的信号。
const REASONING_LEVELS: readonly string[] = ['low', 'medium', 'high', 'xhigh'];

/**
 * 推理档位中文标签键：**只存键不存译文**（2026-11-14 i18n 修正）。
 * 旧实现模块顶层 `t('无')` 在模块加载时求值——locale 切到 English 后缓存仍是中文，
 * 档位弹窗/触发按钮整个变回中文（用户实测截图）。消费点经 `tierLabelOf` 现场求值。
 */
const REASONING_LABEL_KEYS: Readonly<Record<string, string>> = {
  none: '无',
  minimal: '极简',
  low: '弱',
  medium: '中',
  high: '强',
  xhigh: '极强',
  max: '极致',
};

/**
 * 单档位标签：已知档位走 i18n 现场求值，未知档位原样返回（服务端新增档位不必改前端）。
 * @param level 档位值
 * @returns 展示标签
 */
function tierLabelOf(level: string): string {
  // Provider-supplied level names are strings, and unknown ones must remain
  // displayed as-is. Inherited Object.prototype members are not label keys.
  const key = Object.prototype.hasOwnProperty.call(REASONING_LABEL_KEYS, level)
    ? REASONING_LABEL_KEYS[level]
    : undefined;
  return typeof key === 'string' ? t(key) : level;
}

/** 模型级档位表（model.catalog 下发的 `effortsByModel`）：模型 id → 该模型实际接受的档位。 */
export type EffortsByModel = Readonly<Record<string, readonly string[]>>;

/**
 * 档位的**标准强度序**（由弱到强）：仅用于「服务端未给顺序」或「顺序不可信」时把已知档位排好。
 * 为什么需要它：进度条形态的档位选择器把"档位"画成"填充比例"，顺序即读数；
 * 而 `reasoningEffort` 只保证是合法集合，不保证有序（各厂商自有字典）。
 */
// 档位序 = contracts `REASONING_VALUES` 的顺序（弱 → 强）：值表单一来源，新增档位只改 contracts。
const REASONING_ORDER: readonly string[] = REASONING_VALUES;

/** 输入区选项构建器。 */
export class ComposerOptions {
  /**
   * 模型候选：只列当前厂商可用清单（服务端 `model.catalog` 是真值），并保证当前值一定在
   * 列表里（否则下拉显示空白）。去重且去空。
   *
   * 不设离线兜底清单（2026-11-22 W7 终态）：兜底表是厂商目录的第二份手维真源，catalog
   * 下发后永不再用，且会随厂商演进静默过期（旧表里还是 claude-3.5 / gemini-2.0）。catalog
   * 缺失是**服务端异常**，此时只保留当前值（fail-closed），不拿过期清单冒充可用模型。
   * @param current 当前模型 id
   * @param providerModels 服务端下发的当前厂商模型清单（undefined = catalog 不可用）
   * @returns 去重后的模型 id 列表
   */
  public static models(current: string, providerModels?: readonly string[]): string[] {
    const pool = providerModels ?? [];
    return Array.from(new Set([current, ...pool].filter((m) => typeof m === 'string' && m !== '')));
  }

  /**
   * 推理档位：
   * - 服务端下发非空清单 → 用之；
   * - 下发空数组 → 无档位可挑（只留占位项由调用方添加）；
   * - 未下发（undefined）→ 用内置 4 档兜底（弱/中/强/极强）；
   * 当前值不在清单里时补到最前，防止换厂商后用户已选值丢失。
   */
  public static reasoning(current: string, levels?: readonly string[]): OptionItem[] {
    const pool: readonly string[] = levels !== undefined ? levels : REASONING_LEVELS;
    const seen = new Set<string>();
    const out: OptionItem[] = [];
    for (const v of pool) {
      if (seen.has(v)) continue;
      seen.add(v);
      out.push({ value: v, label: tierLabelOf(v) });
    }
    if (current !== '' && !seen.has(current)) {
      out.unshift({ value: current, label: tierLabelOf(current) });
    }
    return out;
  }

  /**
   * 推理档位的"强度阶梯"：由弱到强的**有序**清单，供进度条形态的档位选择器使用。
   *
   * 与 `reasoning()` 的区别（两者都需要，不要合并）：
   *   `reasoning()`   给下拉列表用，语义是"候选集合"——顺序不重要，当前值缺失时补最前；
   *   `ladder()`      给进度条用，语义是"有序刻度"——**顺序即强度**，进度条靠下标算填充比例，
   *                    所以顺序错了整条读数就是错的（这正是不能复用前者返回顺序的原因）。
   *
   * 顺序来源（2026-10-17 决策）：
   *   1. **已知档位一律按 `REASONING_ORDER` 的标准强度序排列**——`reasoningEffort` 的契约
   *      只保证"是合法集合"，不保证有序；若直接采信数组顺序，同一组档位换个下发顺序就会
   *      画出不同的强度读数（high 可能显示成比 low 弱）。词表本身是有序的，所以常态下
   *      结果与厂商下发顺序一致；不一致时以"强度语义"为准而不是以"数组顺序"为准。
   *   2. 清单里的**未知档位**（未来新增）排在已知项之后、保持彼此相对顺序（稳定排序，
   *      不猜它的强度）。
   *   3. 不再追加“当前值但模型不支持”的额外档位（2026-12-17 用户要求）：那是模型
   *      用不了的无用强度，留在刻度里只会多出一段假读数；越界值由调用方钳到合法集合。
   *
   * 2026-12-18 变更：**任何模型都不隐藏强度**。服务端下发空数组时按内置 4 档兜底，
   * 不再返回空阶梯（空阶梯会让进度条整条消失，用户无法直接调节）。
   *
   * @param levels 服务端下发的档位（空数组 / undefined 均走内置 4 档兜底）
   * @param _current 兼容旧签名；当前值不再参与阶梯构建
   * @returns 由弱到强的档位清单
   */
  public static ladder(levels?: readonly string[], _current?: string): OptionItem[] {
    const source =
      levels !== undefined && levels.length > 0 ? Array.from(levels) : Array.from(REASONING_LEVELS);
    // 1) 稳定排序：已知档位按强度序，未知档位整体排后并保持下发顺序。
    const ordered = source
      .map((v, i) => ({ v, i }))
      .sort((a, b) => {
        const ra = REASONING_ORDER.indexOf(a.v);
        const rb = REASONING_ORDER.indexOf(b.v);
        if (ra >= 0 && rb >= 0) return ra - rb;
        if (ra >= 0) return -1;
        if (rb >= 0) return 1;
        return a.i - b.i;
      })
      .map((x) => x.v);
    // 2) 去重（保序）。
    const seen = new Set<string>();
    const unique: string[] = [];
    for (const v of ordered) {
      if (seen.has(v)) continue;
      seen.add(v);
      unique.push(v);
    }
    return unique.map((v) => ({ value: v, label: tierLabelOf(v) }));
  }

  /**
   * 单个档位的中文标签（未知档位原样返回，便于服务端新增档位时不必同步改前端）。
   * @param level 档位值
   * @returns 展示标签
   */
  public static reasoningLabel(level: string): string {
    return tierLabelOf(level);
  }

  /**
   * 按模型解析档位集合（adaptive-reasoning，2026-11-14）：进度条与钳制的**档位源**。
   *
   * 优先级：模型级真值 > 厂商级档位。2026-12-18 起不再有"隐藏"语义：
   *   - 模型级 `[]` 原样返回，由 `ladder()` 按内置 4 档兜底（强度始终可调）；
   *   - 厂商级 `[]`/undefined 同样由 `ladder()` 兜底。
   * 模型不在表里（服务端未下发该模型，或缓存清单滞后）→ 回落厂商档。
   * @param model 当前模型 id
   * @param effortsByModel 服务端下发的模型级档位表（undefined = 旧服务端）
   * @param providerEffort 厂商级档位（回落源）
   * @returns 该模型的档位集合；两端都未知时为 undefined（走内置兜底）
   */
  public static effortsFor(
    model: string,
    effortsByModel?: EffortsByModel,
    providerEffort?: readonly string[],
  ): readonly string[] | undefined {
    // Catalog/map model ids are server or user strings. Never read Object.prototype
    // entries such as constructor/toString as an effort source.
    const hit =
      effortsByModel !== undefined && Object.prototype.hasOwnProperty.call(effortsByModel, model)
        ? effortsByModel[model]
        : undefined;
    if (Array.isArray(hit)) return hit;
    return providerEffort;
  }

  /**
   * 把当前值**钳制**到档位集合里最接近的档（adaptive-reasoning：切模型后越界值的自动落点）。
   *
   * 距离口径：按 `REASONING_ORDER` 的强度序数取 |距离| 最小者；**距离相同取更强一档**
   * （用户设了高值的意图更可能是"要强"，钳向下会悄悄降级）。当前值自身强度未知
   * （不在词表）时视为最强档处理——钳到集合里最强的一档。
   * @param levels 合法档位集合（契约只保证是集合，不保证有序；空集合 = 该模型无档位）
   * @param current 当前值（不在集合里的才有钳制的必要）
   * @returns 钳制后的档位；`levels` 为空或当前值本就未设置（''）时返回 `''`
   */
  public static closestLevel(levels: readonly string[], current: string): string {
    // '' 是"未设置/已清空"而不是"越界"：钳到最强档等于替用户悄悄开启推理（review P1-1）。
    if (levels.length === 0 || current === '') return '';
    const rank = (v: string): number => {
      const i = REASONING_ORDER.indexOf(v);
      // 未知档位排在词表末尾之后：参与"最强档"判定而不破坏已知档位的相对序。
      return i >= 0 ? i : REASONING_ORDER.length;
    };
    const cur = rank(current);
    let best = levels[0];
    let bestDist = Number.MAX_SAFE_INTEGER;
    for (const v of levels) {
      const d = Math.abs(rank(v) - cur);
      // 距离相等时取更强：仅当新档严格更近、或同距且更强时才替换 best。
      if (d < bestDist || (d === bestDist && rank(v) > rank(best))) {
        best = v;
        bestDist = d;
      }
    }
    return best;
  }
}
