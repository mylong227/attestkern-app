import type { RpcParamsOf } from '@attestkern/app-contracts';

/** `config.update` 补丁里某个键的合法取值域（含 null 清除语义）。 */
type PatchOf<K extends keyof RpcParamsOf['config.update']> = NonNullable<
  RpcParamsOf['config.update'][K]
>;

/**
 * 配置枚举的**运行期收窄**（UI 侧的字符串 → contracts 枚举）。
 *
 * 为什么需要：下拉选项来自服务端目录（`model.catalog` 的 reasonIng 档位、`approval.tiers`
 * 的档位值）——那些字段在 DTO 里是 `string`。直接把它们塞进 `config.update` 会因为
 * 「string 不能赋给枚举联合」被 tsc 拦下，而用 `as` 强转等于放弃校验。
 *
 * 这里的做法是：**值表与 contracts 枚举同源**（类型层面用 `PatchOf<K>` 承接，编译期保证
 * 每个值确实在枚举内），运行期对目录给定的字符串做成员判定——不在表内就返回 undefined，
 * 调用方跳过落盘（服务端内核也会 fail-closed 拒绝未知档位，跳过比写坏更诚实）。
 */
export class ConfigEnums {
  /** 推理强度七档（镜像内核 `REASONING_EFFORTS`；与 contracts `config.update.reasoning` 同集）。 */
  private static readonly REASONING: readonly PatchOf<'reasoning'>[] = [
    'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max',
  ];

  /** 审批档位（镜像内核 `ENUM_VALUES.approval`）。 */
  private static readonly APPROVAL: readonly PatchOf<'approval'>[] = [
    'auto', 'deny', 'rules', 'guardian', 'ask', 'plan',
  ];

  /**
   * 推理强度档位收窄。
   * @param value 目录/配置给出的原始字符串
   * @returns 合法档位；不在七档内 undefined
   */
  public static reasoning(value: string): PatchOf<'reasoning'> | undefined {
    return ConfigEnums.REASONING.find((level) => level === value);
  }

  /**
   * 审批档位收窄。
   * @param value 档位清单给出的原始字符串
   * @returns 合法档位；未知值 undefined
   */
  public static approval(value: string): PatchOf<'approval'> | undefined {
    return ConfigEnums.APPROVAL.find((tier) => tier === value);
  }
}
