import {
  APPROVAL_VALUES,
  narrowEnumValue,
  REASONING_VALUES,
} from '@attestkern/app-contracts';
import type { ApprovalMode, ReasoningEffort } from '@attestkern/app-contracts';

/**
 * 配置枚举的**运行期收窄**（UI 侧的 `string` → contracts 枚举）。
 *
 * 值表不在本文件声明：全部来自 `@attestkern/app-contracts` 的 `ConfigEnums`
 * （`REASONING_VALUES` / `APPROVAL_VALUES`，与 RPC schema、CLI 白名单同一份）。
 *
 * 为什么需要收窄：下拉选项来自服务端目录（`model.catalog` 的档位、`approval.tiers` 的值），
 * 那些字段在 DTO 上是 `string`；直接塞进 `config.update` 会被 tsc 拦下，`as` 强转又等于
 * 放弃校验。收窄失败返回 undefined，调用方跳过落盘（内核同样 fail-closed 拒绝未知档位）。
 */
export class ConfigEnums {
  /**
   * 推理强度档位收窄。
   * @param value 目录/配置给出的原始字符串
   * @returns 合法档位；不在七档内 undefined
   */
  public static reasoning(value: string): ReasoningEffort | undefined {
    return narrowEnumValue(REASONING_VALUES, value);
  }

  /**
   * 审批档位收窄。
   * @param value 档位清单给出的原始字符串
   * @returns 合法档位；未知值 undefined
   */
  public static approval(value: string): ApprovalMode | undefined {
    return narrowEnumValue(APPROVAL_VALUES, value);
  }
}
