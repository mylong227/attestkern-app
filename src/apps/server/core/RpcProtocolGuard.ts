import { ENV, ProtocolValidator, protocolDocument } from '@attestkern/app-contracts';
import { log } from '../../../host/kernel/util.ts';
import { AppError } from '../runtime/AppError.ts';

/** W7 protocol boundary: strict results and known notification schemas when enabled. */
export class RpcProtocolGuard {
  private readonly enabled: boolean;
  private readonly document: ReturnType<typeof protocolDocument>;

  public constructor(environment: Readonly<Record<string, string | undefined>> = process.env) {
    const enabled = environment['NODE_ENV'] !== 'production' || environment[ENV.protocolValidate] === '1';
    this.enabled = enabled;
    this.document = protocolDocument();
  }

  /** Validate strict contract results; invalid output becomes a safe internal RPC error. */
  public resultOf(method: string, value: unknown, requestId?: string): void {
    if (!this.enabled) return;
    const contract = this.document.methods[method];
    if (contract === undefined || !contract.strict) return;
    const issues = ProtocolValidator.validate(contract.result, value);
    if (issues.length === 0) return;
    log.warn('rpc.result.invalid', {
      method, ...(requestId === undefined ? {} : { requestId }),
      issues: issues.slice(0, 5).map((issue) => ({ path: issue.path, reason: issue.message })),
    });
    // Stable, payload-free diagnostic: never echo the handler's result.
    throw AppError.internal('Invalid RPC result for protocol contract');
  }

  /** Validate known notifications under the same gate; return false when dropped. */
  public notification(method: string, params: unknown): boolean {
    if (!this.enabled) return true;
    const schema = this.document.notifications[method];
    if (schema === undefined) return true;
    const issues = ProtocolValidator.validate(schema, params);
    if (issues.length === 0) return true;
    log.warn('rpc.notification.invalid', { method, issues: issues.slice(0, 5) });
    return false;
  }
}
