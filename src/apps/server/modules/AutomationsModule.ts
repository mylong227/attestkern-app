import { RPC } from '@attestkern/app-contracts';
import { AppText } from '../../i18n/AppText.ts';
import type { ServerModule, ServerModuleContext } from '../core/ServerModule.ts';
import type { AutomationsModuleDependencies } from '../core/ModuleDependencies.ts';
import { unresolvedModuleDependencies } from '../core/ModuleDependencies.ts';
import { AppError } from '../runtime/AppError.ts';

/**
 * 自动化任务模块：`automations.*`（列表/创建/删除/启停/立即运行）。
 *
 * 存储来自组合根注入（`options.automations`）——**仅 HTTP serve 路径接线**（见
 * composedServerCore 的 serve-only 边界登记）：stdio 面下 `automations.list` 回空表、其余方法
 * 经 {@link AutomationsModule.requireStore} fail-closed，这是登记过的边界而非缺陷。
 * `automations.run` 经 `TurnOrchestration.createThread` 触发真回合（与 `threads.create`
 * 同一事实源）。
 *
 * P2-7（2026-12-14）：域模块从工厂函数统一为 class——服务端业务面 OOP 化，模块 = 一个
 * 职责封装单元（`register` 是唯一公开副作用）。
 */
export class AutomationsModule implements ServerModule {
  public readonly name = 'automations';
  public constructor(private readonly s: AutomationsModuleDependencies) {}

  public register(ctx: ServerModuleContext): void {
    const s = this.s;
    const store = s.store;
    const requireStore = (): NonNullable<typeof store> => {
      if (store === undefined) throw AppError.unavailable(AppText.t('自动化未接线'));
      return store;
    };
    ctx.rpc(RPC.automations.list, () => Promise.resolve(store?.list() ?? []));
    ctx.rpc(RPC.automations.create, (params) => Promise.resolve(requireStore().create(params)));
    ctx.rpc(RPC.automations.delete, (params) =>
      Promise.resolve(requireStore().delete(String(params['id'] ?? ''))),
    );
    ctx.rpc(RPC.automations.setEnabled, (params) => {
      const id = String(params['id'] ?? '');
      return Promise.resolve(requireStore().setEnabled(id, params['enabled'] === true));
    });
    ctx.rpc(RPC.automations.run, async (params) => {
      const target = requireStore();
      const id = String(params['id'] ?? '');
      const automation = target.get(id);
      if (automation === undefined) throw AppError.notFound(AppText.t('自动化不存在'));
      const result = await s.turns.createThread({ prompt: automation.prompt });
      target.markRun(id);
      return result;
    });
  }
}

/** 便捷注册入口（与 `new AutomationsModule()` 等价；嵌入方/清单仍可用函数式构造）。 */
export function automationsModule(): ServerModule {
  return automationsModuleFor(unresolvedModuleDependencies<'automations'>());
}

/** W7 explicit-dependency factory used by the composition root. */
export function automationsModuleFor(deps: AutomationsModuleDependencies): ServerModule {
  return new AutomationsModule(deps);
}
