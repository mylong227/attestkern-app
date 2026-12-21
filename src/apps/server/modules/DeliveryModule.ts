import { RPC } from '@attestkern/app-contracts';
import type { ServerModule, ServerModuleContext } from '../core/ServerModule.ts';
import type { DeliveryModuleDependencies } from '../core/ModuleDependencies.ts';
import { unresolvedModuleDependencies } from '../core/ModuleDependencies.ts';
import { DeliveryInput } from '../services/delivery/DeliveryInput.ts';

/** Framework registration only; all delivery behavior belongs to the facade. */
export class DeliveryModule implements ServerModule {
  public readonly name = 'delivery';
  public constructor(private readonly delivery: DeliveryModuleDependencies['delivery']) {}

  public register(ctx: ServerModuleContext): void {
    const delivery = this.delivery;
    ctx.rpc(RPC.delivery.collaboration, async (params) => (await delivery.collaboration(params['repo'])).dispatch('local-owner', params));
    const project = (params: Record<string, unknown>) => delivery.project(params['repo']);
    const id = (params: Record<string, unknown>) => DeliveryInput.text(params['id'], '交付单 id', 100);
    ctx.rpc(RPC.delivery.list, async (params) => (await project(params)).list());
    ctx.rpc(RPC.delivery.get, async (params) => (await project(params)).get(id(params)));
    ctx.rpc(RPC.delivery.create, async (params) => (await project(params)).create(params));
    ctx.rpc(RPC.delivery.propose, async (params) => (await project(params)).propose(id(params)));
    ctx.rpc(RPC.delivery.criteria, async (params) => (await project(params)).proposeAcceptance(id(params), params['acceptance']));
    ctx.rpc(RPC.delivery.applyDraft, async (params) => (await project(params)).applyDraft(id(params)));
    ctx.rpc(RPC.delivery.updateBase, async (params) => (await project(params)).updateBase(id(params)));
    ctx.rpc(RPC.delivery.plan, async (params) => (await project(params)).savePlan(id(params), params));
    ctx.rpc(RPC.delivery.start, async (params) => (await project(params)).start(id(params), params['planVersion']));
    ctx.rpc(RPC.delivery.pause, async (params) => (await project(params)).pause(id(params)));
    ctx.rpc(RPC.delivery.stop, async (params) => (await project(params)).stop(id(params)));
    ctx.rpc(RPC.delivery.cancelTask, async (params) => (await project(params)).cancelTask(id(params), DeliveryInput.text(params['taskId'], '任务 id', 48)));
    ctx.rpc(RPC.delivery.integrate, async (params) => (await project(params)).integrate(id(params)));
    ctx.rpc(RPC.delivery.accept, async (params) => (await project(params)).accept(id(params), DeliveryInput.text(params['commit'], '候选提交', 64)));
    ctx.rpc(RPC.delivery.resolveFinding, async (params) => (await project(params)).resolveFinding(id(params), DeliveryInput.text(params['taskId'], '任务 id', 48), DeliveryInput.text(params['findingId'], '问题 id', 100), DeliveryInput.text(params['resolution'], '处理方式', 30), DeliveryInput.text(params['reason'], '处理依据', 4000)));
    ctx.rpc(RPC.delivery.inspect, async (params) => (await project(params)).inspect(id(params), DeliveryInput.text(params['taskId'], '任务 id', 48)));
    ctx.rpc(RPC.delivery.archive, async (params) => (await project(params)).archive(id(params), params['discard'] === true));
    ctx.rpc(RPC.delivery.log, async (params) => (await project(params)).log(id(params), DeliveryInput.text(params['evidenceId'], '证据 id', 100)));
    ctx.rpc(RPC.delivery.conversation, async (params) => (await project(params)).conversation(id(params), DeliveryInput.text(params['taskId'], '任务 id', 48), DeliveryInput.text(params['attemptId'], '执行 id', 100)));
    ctx.rpc(RPC.delivery.report, async (params) => (await project(params)).report(id(params)));
  }
}

/** 便捷注册入口（与 `new DeliveryModule()` 等价）。 */
export function deliveryModule(): ServerModule {
  return deliveryModuleFor(unresolvedModuleDependencies<'delivery'>());
}

/** W7 explicit-dependency factory used by the composition root. */
export function deliveryModuleFor(deps: DeliveryModuleDependencies): ServerModule {
  return new DeliveryModule(deps.delivery);
}
