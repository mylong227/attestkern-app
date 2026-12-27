import { RPC } from '@attestkern/app-contracts';
import type { ServerModule, ServerModuleContext } from '../core/ServerModule.ts';
import type { ConfigModuleDependencies } from '../core/ModuleDependencies.ts';
import { unresolvedModuleDependencies } from '../core/ModuleDependencies.ts';
// 内核价表单一真源（routePricing.js）：出货默认族在表内或有明确「故意不定价」登记
// （UNPRICED_DEFAULT_FAMILIES，兜底价方向性问题的诚实面）——下发即服务端事实，前端
// 内置表只做拉取失败时的兜底（2026-11-20 遗留 #9 收口）。
import {
  DEFAULT_FALLBACK_PRICE,
  DEFAULT_ROUTE_PRICING,
  UNPRICED_DEFAULT_FAMILIES,
} from '../../../host/kernel/adapters-model.ts';
import { appModelAdapters } from '../../composition/ModelAdapters.ts';
import { endpointDefaults } from '../../../host/kernel/util.ts';

/**
 * 配置与模型模块：`config.get/update`、`model.catalog/probe/pricing/adapters`、`usage.stats`。
 * （skills.* 已迁独立域模块 `skills.ts`，2026-11-20 Skill Lab v1。）
 *
 * P2-7（2026-12-14）：域模块从工厂函数统一为 class——`register` 是唯一公开副作用。
 */
export class ConfigModule implements ServerModule {
  public readonly name = 'config';
  public constructor(private readonly s: ConfigModuleDependencies) {}

  public register(ctx: ServerModuleContext): void {
    const s = this.s;
    ctx.rpc(RPC.config.get, () => Promise.resolve(s.configStore.get()));
    ctx.rpc(RPC.config.update, (params) => Promise.resolve(s.configStore.update(params)));
    ctx.rpc(RPC.model.catalog, () => Promise.resolve(s.modelCatalog.catalog()));
    // 单价表下发（#S29/#9）：纯静态内核常量，零 service 解引用；会话成本估算由前端
    // ModelPricing 消费（服务端表优先、内置表兜底），路由卡条目单价同源。
    ctx.rpc(RPC.model.pricing, () =>
      Promise.resolve({
        pricing: DEFAULT_ROUTE_PRICING,
        unpricedFamilies: UNPRICED_DEFAULT_FAMILIES,
        fallback: DEFAULT_FALLBACK_PRICE,
      }),
    );
    ctx.rpc(RPC.model.probe, (params) => s.modelCatalog.probe(params));
    // 适配器凭据面（2026-11-21 P2，Router 卡保存时 env 预检）：registry.ids() 逐个走
    // endpointDefaults.resolveAdapter（env=进程环境），credentialReady=false = 该适配器
    // requiresApiKey 且 env 缺钥——路由条目落到它时生成期落占位模型（真正导致启动
    // fail-closed 的是受管凭据引用，见 model.adapters 之外的 catalog 禁路由信号）。
    // 只回布尔与 env 名，不回凭据值。
    ctx.rpc(RPC.model.adapters, () =>
      Promise.resolve({
        adapters: appModelAdapters.ids().map((id) => {
          const resolved = endpointDefaults.resolveAdapter(id);
          return {
            id,
            ...(resolved === undefined
              ? { requiresApiKey: false, credentialReady: true }
              : {
                  requiresApiKey: resolved.requiresApiKey,
                  credentialReady: !(resolved.requiresApiKey && resolved.apiKey === undefined),
                  ...(resolved.apiKeyEnv === undefined ? {} : { apiKeyEnv: resolved.apiKeyEnv }),
                }),
          };
        }),
      }),
    );
    ctx.rpc(RPC.usage.stats, () => s.sessionArchive.usage());
  }
}

/** 便捷注册入口（与 `new ConfigModule()` 等价）。 */
export function configModule(): ServerModule {
  return configModuleFor(unresolvedModuleDependencies<'config'>());
}

/** W7 explicit-dependency factory used by the composition root. */
export function configModuleFor(deps: ConfigModuleDependencies): ServerModule {
  return new ConfigModule(deps);
}
