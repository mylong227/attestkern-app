import { jsonRpc, type RpcMessage, type RpcRequest } from '../../../host/kernel/runtime.ts';
import { log } from '../../../host/kernel/util.ts';
import { RPC, validateRpcParams } from '@attestkern/app-contracts';
import { AppText } from '../../i18n/AppText.ts';
import { AppError } from '../runtime/AppError.ts';
import { RequestContext, type AppRequestContext } from '../runtime/RequestContext.ts';
import { assertRpcAccess, READ_ONLY_RPC_METHODS } from './RpcAccessPolicy.ts';
import { asRpcMessage, rpcErrorResponse } from './RpcResponses.ts';
import type { RpcHandler } from './ServerModule.ts';
import { RpcProtocolGuard } from './RpcProtocolGuard.ts';

/** Narrow boundary ports (no server, transport, or whole service facade). */
export interface RpcDispatcherDependencies {
  readonly handlers: ReadonlyMap<string, RpcHandler>;
  readonly notifier: { send(message: RpcMessage): void };
  readonly ownership: {
    readonly role: 'owner' | 'read-only';
    assertHeld(): void;
  };
  readonly lifecycle: { assertAccepting(): void };
  readonly pluginHandlerOf: (method: string) => RpcHandler | undefined;
  readonly protocol?: RpcProtocolGuard;
  /** 结构化错误观测出口（最近错误缓冲/持久日志）；不得向调用方抛出。 */
  readonly onError?: (error: AppError) => void;
}

/** JSON-RPC request boundary: correlation, validation, access, errors, and result dispatch. */
export class RpcDispatcher {
  public constructor(private readonly deps: RpcDispatcherDependencies) {}

  /** Dispatch one inbound message; notifications are ignored. */
  public async handle(message: RpcMessage, supplied?: AppRequestContext): Promise<void> {
    if (!jsonRpc.isRequest(message)) return;
    const context = supplied ?? RequestContext.create();
    await RequestContext.run(context, () =>
      log.withTrace(context.traceId, () => this.dispatch(message, context)),
    );
  }

  private async dispatch(
    message: RpcRequest,
    context: AppRequestContext,
  ): Promise<void> {
    const started = Date.now();
    const sendError = (error: AppError): void => {
      try {
        this.deps.onError?.(error);
      } catch {
        // 可观测性出口失败不得影响 RPC 错误响应。
      }
      this.deps.notifier.send(asRpcMessage(rpcErrorResponse(message.id, error, error.message, context)));
      log.warn('rpc.request.end', {
        requestId: context.requestId, method: message.method, outcome: 'error',
        errorCode: error.appCode, category: error.category, effect: error.effect,
        retryable: error.retryable, ms: Date.now() - started,
      });
    };
    try {
      context.signal.throwIfAborted();
      const handler = this.deps.handlers.get(message.method) ?? this.deps.pluginHandlerOf(message.method);
      if (handler === undefined) {
        sendError(new AppError({ code: 'method_not_found', message: AppText.t('方法不存在: {method}', { method: message.method }) }));
        return;
      }
      const params = message.params ?? {};
      const invalid = validateRpcParams(message.method, params);
      if (invalid !== null) {
        sendError(AppError.validation(
          AppText.t('参数非法：{path} {message}', { path: invalid.path, message: invalid.message }),
          { path: invalid.path, reason: invalid.message },
        ));
        return;
      }
      assertRpcAccess(this.deps.ownership.role, this.deps.ownership, message.method);
      if (!READ_ONLY_RPC_METHODS.has(message.method) && message.method !== RPC.operations.cancel) {
        this.deps.lifecycle.assertAccepting();
      }
      const result = await handler(params, context);
      this.deps.protocol?.resultOf(message.method, result, context.requestId);
      this.deps.notifier.send(jsonRpc.response(message.id, result));
      log.info('rpc.request.end', {
        requestId: context.requestId, method: message.method, outcome: 'ok',
        resultCategory: 'success', ms: Date.now() - started,
      });
    } catch (error) {
      sendError(AppError.fromUnknown(error));
    }
  }
}
