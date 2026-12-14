import type { ServerModule, ServerModuleContext } from '../core/serverModule.ts';
import { DeliveryInput } from '../services/delivery/DeliveryInput.ts';

/** Framework registration only; all delivery behavior belongs to the facade. */
export class DeliveryModule implements ServerModule {
  public readonly name = 'delivery';

  public register(ctx: ServerModuleContext): void {
    ctx.rpc('delivery.collaboration', async (params) => (await ctx.services.delivery.collaboration(params['repo'])).dispatch('local-owner', params));
      const project = (params: Record<string, unknown>) => ctx.services.delivery.project(params['repo']);
      const id = (params: Record<string, unknown>) => DeliveryInput.text(params['id'], '交付单 id', 100);
      ctx.rpc('delivery.list', async (params) => (await project(params)).list());
      ctx.rpc('delivery.get', async (params) => (await project(params)).get(id(params)));
      ctx.rpc('delivery.create', async (params) => (await project(params)).create(params));
      ctx.rpc('delivery.propose', async (params) => (await project(params)).propose(id(params)));
      ctx.rpc('delivery.criteria', async (params) => (await project(params)).proposeAcceptance(id(params), params['acceptance']));
      ctx.rpc('delivery.applyDraft', async (params) => (await project(params)).applyDraft(id(params)));
      ctx.rpc('delivery.updateBase', async (params) => (await project(params)).updateBase(id(params)));
      ctx.rpc('delivery.plan', async (params) => (await project(params)).savePlan(id(params), params));
      ctx.rpc('delivery.start', async (params) => (await project(params)).start(id(params), params['planVersion']));
      ctx.rpc('delivery.pause', async (params) => (await project(params)).pause(id(params)));
      ctx.rpc('delivery.stop', async (params) => (await project(params)).stop(id(params)));
      ctx.rpc('delivery.cancelTask', async (params) => (await project(params)).cancelTask(id(params), DeliveryInput.text(params['taskId'], '任务 id', 48)));
      ctx.rpc('delivery.integrate', async (params) => (await project(params)).integrate(id(params)));
      ctx.rpc('delivery.accept', async (params) => (await project(params)).accept(id(params), DeliveryInput.text(params['commit'], '候选提交', 64)));
      ctx.rpc('delivery.resolveFinding', async (params) => (await project(params)).resolveFinding(id(params), DeliveryInput.text(params['taskId'], '任务 id', 48), DeliveryInput.text(params['findingId'], '问题 id', 100), DeliveryInput.text(params['resolution'], '处理方式', 30), DeliveryInput.text(params['reason'], '处理依据', 4000)));
      ctx.rpc('delivery.inspect', async (params) => (await project(params)).inspect(id(params), DeliveryInput.text(params['taskId'], '任务 id', 48)));
      ctx.rpc('delivery.archive', async (params) => (await project(params)).archive(id(params), params['discard'] === true));
      ctx.rpc('delivery.log', async (params) => (await project(params)).log(id(params), DeliveryInput.text(params['evidenceId'], '证据 id', 100)));
      ctx.rpc('delivery.conversation', async (params) => (await project(params)).conversation(id(params), DeliveryInput.text(params['taskId'], '任务 id', 48), DeliveryInput.text(params['attemptId'], '执行 id', 100)));
      ctx.rpc('delivery.report', async (params) => (await project(params)).report(id(params)));
    }
}

/** 便捷注册入口（与 `new DeliveryModule()` 等价）。 */
export function deliveryModule(): ServerModule {
  return new DeliveryModule();
}

