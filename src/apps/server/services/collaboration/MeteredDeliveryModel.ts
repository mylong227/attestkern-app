import type { ModelPort, ModelRequest, ModelOutput } from '../../../../host/kernel/contracts.ts';
import { CollaborationBudget } from './CollaborationBudget.ts';

/** Covers planning, review and the actual isolated Agent model, including streaming retries. */
export class MeteredDeliveryModel implements ModelPort {
  public readonly name: string;
  public readonly stream?: NonNullable<ModelPort['stream']>;
  public constructor(private readonly inner: ModelPort, private readonly budget: CollaborationBudget, private readonly actor: string, private readonly orderId: string, private readonly phase: string, private readonly authorize: () => void) {
    this.name = inner.name;
    if (inner.stream) {
      this.stream = async (request, callbacks) => {
        const bounded = this.bounded(request);
        // 一次流式调用只预约一次：reset 是同一请求的重试，旧预约仍覆盖本次最大成本。
        // 之前每次 reset 都 `unknown(old) + begin(new)`，unknown 不释放 reservedMicros，
        // 多轮重试后预算被重复占用，实际消费为 0 却显示 exhausted。
        const reservation = this.begin(bounded);
        try {
          const result = await inner.stream!(bounded, callbacks);
          this.budget.complete(reservation, result);
          return result;
        } catch (error) { this.budget.unknown(reservation); throw error; }
      };
    }
  }
  public async generate(request: ModelRequest): Promise<ModelOutput> {
    const bounded = this.bounded(request);
    const reservation = this.begin(bounded);
    try { const result = await this.inner.generate(bounded); this.budget.complete(reservation, result); return result; }
    catch (error) { this.budget.unknown(reservation); throw error; }
  }
  private begin(request: ModelRequest): string { this.authorize(); request.signal?.throwIfAborted(); return this.budget.reserve(this.actor, this.orderId, this.name, request, this.phase); }
  private bounded(request: ModelRequest): ModelRequest { return { ...request, maxOutputTokens: Math.min(request.maxOutputTokens ?? 2048, 16384) }; }
}
