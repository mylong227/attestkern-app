import type { ApprovalRequest, QuestionRequest } from '@attestkern/app-contracts';
import { StorePublisher } from './StorePublisher.ts';

/** 等待用户响应的单槽控制器（审批 / 提问共享同一纪律）。 */
export interface PendingCardSnapshot<T> {
  /** 当前显示的卡片（null = 无）。 */
  readonly current: T | null;
  /** 占用期间收到的排队请求（仅计数，服务端挂起表为真源）。 */
  readonly queued: number;
  /** 用户开始提交的请求 ID（防重复提交；成功后清空）。 */
  readonly submitting: string | null;
}

/** 单槽纪律：占用时不覆盖，请求入队由服务端挂起表接续；字段形状与既有 AppState 一致。 */
export class ApprovalStore {
  private readonly publisher = new StorePublisher<PendingCardSnapshot<ApprovalRequest>>(Object.freeze({
    current: null, queued: 0, submitting: null,
  }));

  public getSnapshot = (): PendingCardSnapshot<ApprovalRequest> => this.publisher.getSnapshot();

  public subscribe = (listener: () => void): (() => void) => this.publisher.subscribe(listener);

  /**
   * 到达一条审批请求：槽位空闲 ⇒ 显示；占用 ⇒ 保持原卡并记排队计数。
   * @returns 是否发生排队（调用方据此提示 + 桌面通知）
   */
  public arrive(request: ApprovalRequest): boolean {
    const snapshot = this.publisher.getSnapshot();
    if (snapshot.current !== null) {
      this.publisher.publish({ ...snapshot, queued: snapshot.queued + 1 });
      return true;
    }
    this.publisher.publish({ ...snapshot, current: request });
    return false;
  }

  /** 重连恢复：已有卡不覆盖；否则填入挂起表的第一条。 */
  public restore(request: ApprovalRequest | undefined): void {
    if (request === undefined) return;
    const snapshot = this.publisher.getSnapshot();
    if (snapshot.current === null) this.publisher.publish({ ...snapshot, current: request });
  }

  /** 提交开始：仅当该请求仍是当前卡且未在提交中。 */
  public beginSubmit(requestId: string): boolean {
    const snapshot = this.publisher.getSnapshot();
    if (snapshot.current?.requestId !== requestId || snapshot.submitting !== null) return false;
    this.publisher.publish({ ...snapshot, submitting: requestId });
    return true;
  }

  /** 提交失败：保留卡，清 submitting 以允许重试。 */
  public submitFailed(): void {
    const snapshot = this.publisher.getSnapshot();
    if (snapshot.submitting !== null) this.publisher.publish({ ...snapshot, submitting: null });
  }

  /** 提交成功：只在仍是同一请求时清空卡（防止迟到回执收掉新卡）。 */
  public settled(requestId: string): boolean {
    const snapshot = this.publisher.getSnapshot();
    if (snapshot.current?.requestId !== requestId) return false;
    this.publisher.publish({ ...snapshot, current: null, submitting: null, queued: Math.max(0, snapshot.queued - 1) });
    return true;
  }
}

/** 提问单槽（与审批同纪律；提问另有 `expire` 到期收卡）。 */
export class QuestionStore {
  private readonly publisher = new StorePublisher<PendingCardSnapshot<QuestionRequest>>(Object.freeze({
    current: null, queued: 0, submitting: null,
  }));

  public getSnapshot = (): PendingCardSnapshot<QuestionRequest> => this.publisher.getSnapshot();

  public subscribe = (listener: () => void): (() => void) => this.publisher.subscribe(listener);

  public arrive(request: QuestionRequest): boolean {
    const snapshot = this.publisher.getSnapshot();
    if (snapshot.current !== null) {
      this.publisher.publish({ ...snapshot, queued: snapshot.queued + 1 });
      return true;
    }
    this.publisher.publish({ ...snapshot, current: request });
    return false;
  }

  public restore(request: QuestionRequest | undefined): void {
    if (request === undefined) return;
    const snapshot = this.publisher.getSnapshot();
    if (snapshot.current === null) this.publisher.publish({ ...snapshot, current: request });
  }

  public beginSubmit(requestId: string): boolean {
    const snapshot = this.publisher.getSnapshot();
    if (snapshot.current?.requestId !== requestId || snapshot.submitting !== null) return false;
    this.publisher.publish({ ...snapshot, submitting: requestId });
    return true;
  }

  public submitFailed(): void {
    const snapshot = this.publisher.getSnapshot();
    if (snapshot.submitting !== null) this.publisher.publish({ ...snapshot, submitting: null });
  }

  public settled(requestId: string): boolean {
    const snapshot = this.publisher.getSnapshot();
    if (snapshot.current?.requestId !== requestId) return false;
    this.publisher.publish({ ...snapshot, current: null, submitting: null, queued: Math.max(0, snapshot.queued - 1) });
    return true;
  }

  /** 到期只收掉自己那一次请求（防止竞态下误收新提问）。 */
  public expire(requestId: string): boolean {
    const snapshot = this.publisher.getSnapshot();
    if (snapshot.current?.requestId !== requestId) return false;
    this.publisher.publish({ ...snapshot, current: null, submitting: null });
    return true;
  }
}
