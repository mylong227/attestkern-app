/**
 * 每模型推理档位表（2026-12-18「统一 4 档」口径）：
 *   用户拍板——**任何模型一律弱 / 中 / 强 / 极强**（low/medium/high/xhigh）
 *   四档，不隐藏、不按厂商实测集合裁剪，聊天框始终可直接调节。
 *
 * 为什么不再按模型身份分族（2026-12-18 变更）：
 *   上一版按"模型是否吃 reasoning_effort"分族隐藏，用户明确否决——
 *   不隐藏思考强度是产品口径，上游是否接受该参数由适配器负责兜底，
 *   UI 不再替用户裁剪可选项。档位集合因此退化为单一常量：
 *   STANDARD_EFFORTS。所有解析方法都返回它，参数仅为兼容旧签名保留。
 *
 * 单一真源：本表 STANDARD_EFFORTS 一份。服务端 catalog() 合成的
 * effortsByModel 全部经 mapForModels() 产出，前端只读该集合渲染。
 */

/** 统一推理档位：弱 / 中 / 强 / 极强（所有模型共用，任何模型都不隐藏）。 */
const STANDARD_EFFORTS: readonly string[] = ['low', 'medium', 'high', 'xhigh'];

/** 推理档位解析（纯静态、零 IO，node 直测）。 */
export class ModelEffortTable {
  /**
   * 下发给 UI 的厂商级档位（reasoningOptions 兜底字段）：统一 4 档。
   * 为什么必须收敛再下发：前端 `ModelPicker.effortsFor()` 在模型未命中
   * effortsByModel 表时会回落到 reasoningOptions；若原样下发 deepseek 7 档 /
   * openai 5 档，聊天框会冒出 none/minimal/max 等"用不到"的强度。
   * @param _providerEffort 兼容旧签名（厂商预设的原始档位，现不参与判定）
   * @returns 统一 4 档
   */
  public static downstreamVendorEfforts(_providerEffort?: readonly string[]): readonly string[] {
    return STANDARD_EFFORTS;
  }

  /**
   * 解析某模型的推理档位（保留旧签名供外部调用）；所有模型一律统一 4 档。
   * @param _providerId 兼容旧签名（厂商 preset id）
   * @param _model 兼容旧签名（模型 id）
   * @param _providerEffort 兼容旧签名（厂商级档位）
   * @returns 统一 4 档
   */
  public static effortsFor(
    _providerId: string,
    _model: string,
    _providerEffort?: readonly string[],
  ): readonly string[] {
    return STANDARD_EFFORTS;
  }

  /**
   * 给每个模型写统一 4 档（保留旧签名供判据直接引用）。
   * @param _providerId 兼容旧签名
   * @param models 模型清单
   * @returns 模型 id → 统一 4 档
   */
  public static mapFor(
    _providerId: string,
    models: readonly string[],
  ): Record<string, readonly string[]> {
    const out: Record<string, readonly string[]> = {};
    for (const model of models) ModelEffortTable.assignEfforts(out, model);
    return out;
  }

  /**
   * 目录下发用的批量合成：模板化接入实例的模型清单全部写统一 4 档。
   * @param models 模型清单（调用方已去重去空）
   * @param _providerId 兼容旧签名（厂商 preset id）
   * @param _providerEffort 兼容旧签名（厂商原始档位）
   * @returns 模型 id → 统一 4 档
   */
  public static mapForModels(
    models: readonly string[],
    _providerId?: string,
    _providerEffort?: readonly string[],
  ): Record<string, readonly string[]> {
    const out: Record<string, readonly string[]> = {};
    for (const model of models) ModelEffortTable.assignEfforts(out, model);
    return out;
  }

  /**
   * Define an enumerable own entry even for names like `__proto__`; plain
   * assignment would target the inherited accessor and drop the model.
   * @param out URL-model id to efforts map
   * @param model configured or provider-reported model id
   */
  private static assignEfforts(out: Record<string, readonly string[]>, model: string): void {
    Object.defineProperty(out, model, {
      value: STANDARD_EFFORTS,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
}
