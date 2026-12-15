/**
 * 配置枚举的**单一声明**：值表（运行期校验用）+ `typeof` 派生类型（编译期用）。
 *
 * 为什么不再到处写字面量联合：这些枚举此前在 6 处各写一遍（`RpcParams.ts` 的 schema 值、
 * `RpcParamsOf.ts` 的联合类型、web `ConfigEnums` 逐档 `find` 表、`ComposerOptions` 的档位序、
 * 设置页下拉 `options`、CLI 白名单）。新增一档要改 6 处，漏一处就是「类型允许但校验拒绝」。
 *
 * 现在唯一出处是这里的 `*_VALUES` 常量：
 *   · 类型由 `typeof VALUES[number]` 派生，不再手抄；
 *   · RPC schema 的 `enum` 直接引用同名常量（生成器负责 import）；
 *   · 前端下拉/档位序、CLI 白名单、运行期收窄都引用同一份值表。
 *
 * 与内核 `configFieldSpecs.ENUM_VALUES` 的镜像一致性由 `tests/contractsParity.test.ts` 机检
 * （contracts 不能依赖内核运行时，镜像只能靠判据钉住）。
 */

/** 模型适配器（内核 `MODEL_ADAPTER_IDS`）。 */
export const MODEL_ADAPTER_VALUES = ['mock', 'openai', 'anthropic', 'responses', 'llamacpp', 'gemini'] as const;
/** 模型适配器标识。 */
export type ModelAdapterId = (typeof MODEL_ADAPTER_VALUES)[number];

/** 会话存储后端。 */
export const STORAGE_ADAPTER_VALUES = ['memory', 'jsonl', 'sqlite'] as const;
/** 会话存储后端标识。 */
export type StorageAdapterId = (typeof STORAGE_ADAPTER_VALUES)[number];

/** 审批档位（含只读规划 `plan`）。 */
export const APPROVAL_VALUES = ['auto', 'deny', 'rules', 'guardian', 'ask', 'plan'] as const;
/** 审批档位。 */
export type ApprovalMode = (typeof APPROVAL_VALUES)[number];

/** 推理强度七档（有序：弱 → 强）。 */
export const REASONING_VALUES = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
/** 推理强度档位。 */
export type ReasoningEffort = (typeof REASONING_VALUES)[number];

/** 沙箱 profile（顺序即设置页展示顺序）。 */
export const SANDBOX_VALUES = [
  'passthrough', 'policy', 'restricted', 'windows-native', 'landlock', 'seatbelt',
  'bwrap', 'unshare', 'wsl-bwrap', 'container',
] as const;
/** 沙箱 profile 标识。 */
export type SandboxProfile = (typeof SANDBOX_VALUES)[number];
/** 沙箱 profile 常量（判定点是「哪个后端」，写裸字符串就会静默不匹配）。 */
export const SANDBOX = {
  passthrough: 'passthrough',
  policy: 'policy',
  restricted: 'restricted',
  windowsNative: 'windows-native',
  landlock: 'landlock',
  seatbelt: 'seatbelt',
  bwrap: 'bwrap',
  unshare: 'unshare',
  wslBwrap: 'wsl-bwrap',
  container: 'container',
} as const satisfies Record<string, SandboxProfile>;

/** 越权升级审批模式。 */
export const ESCALATION_VALUES = ['deny', 'ask', 'auto'] as const;
/** 越权升级审批模式。 */
export type EscalationMode = (typeof ESCALATION_VALUES)[number];

/** 提权后的复核沙箱（不得弱于基础档）。 */
export const ELEVATED_SANDBOX_VALUES = ['passthrough', 'policy', 'restricted'] as const;
/** 提权后的复核沙箱标识。 */
export type ElevatedSandboxProfile = (typeof ELEVATED_SANDBOX_VALUES)[number];

/** 界面语言。 */
export const LOCALE_VALUES = ['zh', 'en'] as const;
/** 界面语言标识。 */
export type AppLocale = (typeof LOCALE_VALUES)[number];

/** 聊天模式（queue=排队 / steer=插话）。 */
export const CHAT_MODE_VALUES = ['queue', 'steer'] as const;
/** 聊天模式。 */
export type ChatMode = (typeof CHAT_MODE_VALUES)[number];

/** 成本预算耗尽行为。 */
export const BUDGET_EXCEED_VALUES = ['fail', 'warn'] as const;
/** 成本预算耗尽行为标识。 */
export type BudgetOnExceed = (typeof BUDGET_EXCEED_VALUES)[number];

/**
 * 配置键 → 枚举条目登记表（生成器与运行期收窄共用）。
 *
 * `constName` 是值表常量名（生成器据此在 schema/类型文件里 import 同一个常量），
 * `typeName` 是派生类型名（生成器据此在 `RpcParamsOf` 里引用类型而不是展开十个字面量）。
 */
export const CONFIG_ENUMS = {
  modelAdapter: { constName: 'MODEL_ADAPTER_VALUES', typeName: 'ModelAdapterId', values: MODEL_ADAPTER_VALUES },
  storageAdapter: { constName: 'STORAGE_ADAPTER_VALUES', typeName: 'StorageAdapterId', values: STORAGE_ADAPTER_VALUES },
  approval: { constName: 'APPROVAL_VALUES', typeName: 'ApprovalMode', values: APPROVAL_VALUES },
  reasoning: { constName: 'REASONING_VALUES', typeName: 'ReasoningEffort', values: REASONING_VALUES },
  sandbox: { constName: 'SANDBOX_VALUES', typeName: 'SandboxProfile', values: SANDBOX_VALUES },
  escalation: { constName: 'ESCALATION_VALUES', typeName: 'EscalationMode', values: ESCALATION_VALUES },
  elevatedSandbox: {
    constName: 'ELEVATED_SANDBOX_VALUES',
    typeName: 'ElevatedSandboxProfile',
    values: ELEVATED_SANDBOX_VALUES,
  },
  locale: { constName: 'LOCALE_VALUES', typeName: 'AppLocale', values: LOCALE_VALUES },
  chatMode: { constName: 'CHAT_MODE_VALUES', typeName: 'ChatMode', values: CHAT_MODE_VALUES },
  costBudgetOnExceed: {
    constName: 'BUDGET_EXCEED_VALUES',
    typeName: 'BudgetOnExceed',
    values: BUDGET_EXCEED_VALUES,
  },
} as const;

/** 登记表里单个枚举条目的形状。 */
export interface ConfigEnumEntry {
  readonly constName: string;
  readonly typeName: string;
  readonly values: readonly string[];
}

/**
 * 枚举值的运行期收窄：把任意字符串收窄到值表内的字面量类型。
 *
 * 场景：下拉选项来自服务端目录（`model.catalog` 的档位、`approval.tiers` 的值），那些字段在
 * DTO 上是 `string`；直接塞进 `config.update` 会被 tsc 拦下，`as` 强转又等于放弃校验。
 * 用本函数做成员判定即可：返回 `T | undefined`，调用方跳过未知值（服务端内核同样 fail-closed）。
 *
 * 为什么是函数而不是 class：本文件是**值表 + 类型派生**的纯数据面（无状态），
 * 加 class 会让「文件名 = 主导出类」的命名门禁与文件职责打架。
 * @param values 值表（`*_VALUES` 常量）
 * @param value 待收窄的原始字符串
 * @returns 命中时返回字面量类型值；不在表内 undefined
 */
export function narrowEnumValue<T extends string>(values: readonly T[], value: string): T | undefined {
  return values.find((candidate) => candidate === value);
}
