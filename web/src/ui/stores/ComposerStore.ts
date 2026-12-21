import { ChatMessageQueue, type EnqueueInput, type QueuedMessage } from '../models/ChatMessageQueue.ts';
import { StorePublisher } from './StorePublisher.ts';

/** 输入区 / 队列域快照：队列项与暂停态（渲染只读这一份）。 */
export interface ComposerStoreSnapshot {
  readonly items: readonly QueuedMessage[];
  readonly paused: boolean;
}

/**
 * 输入区队列域 store（W9）：FIFO / 会话归属 / 插队 / 暂停 / 绑定草稿代数的唯一可变处。
 * 无 React 依赖；定时发送策略仍由 ComposerController / ChatQueueController 决定。
 */
export class ComposerStore {
  private readonly queue = new ChatMessageQueue();
  private paused = false;
  private readonly publisher = new StorePublisher<ComposerStoreSnapshot>(Object.freeze({ items: Object.freeze([]), paused: false }));

  public getSnapshot = (): ComposerStoreSnapshot => this.publisher.getSnapshot();

  public subscribe = (listener: () => void): (() => void) => this.publisher.subscribe(listener);

  /** 入队一条消息并发布快照。 */
  public enqueue(input: EnqueueInput, now?: number): QueuedMessage {
    const item = this.queue.enqueue(input, now);
    this.publish();
    return item;
  }

  /** 队列全量（只读副本）。 */
  public all(): readonly QueuedMessage[] {
    return [...this.queue.all()];
  }

  /** 按会话与视图代数可见的队列项。 */
  public forThread(threadId: string | null, draftEpoch?: number): readonly QueuedMessage[] {
    return [...this.queue.forThread(threadId, draftEpoch)];
  }

  /** 取下一条（FIFO）；没有时返回 null，不发布变化。 */
  public takeNext(threadId: string | null, draftEpoch?: number): QueuedMessage | null {
    const next = this.queue.takeNext(threadId, draftEpoch);
    if (next !== null) this.publish();
    return next;
  }

  public remove(id: string): boolean {
    const removed = this.queue.remove(id);
    if (removed && this.queue.size() === 0) this.paused = false;
    if (removed) this.publish();
    return removed;
  }

  public promote(id: string): boolean {
    const promoted = this.queue.promote(id);
    if (promoted) this.publish();
    return promoted;
  }

  /** 清空当前会话可见项；整个队列为空时同时解除暂停。返回移除条数。 */
  public clear(threadId: string | null, draftEpoch?: number): number {
    const removed = this.queue.clear(threadId, draftEpoch);
    if (removed > 0) {
      if (this.queue.size() === 0) this.paused = false;
      this.publish();
    }
    return removed;
  }

  public bindDraft(draftEpoch: number, threadId: string): void {
    this.queue.bindDraft(draftEpoch, threadId);
    this.publish();
  }

  public rebaseDraft(previousEpoch: number, draftEpoch: number): void {
    this.queue.rebaseDraft(previousEpoch, draftEpoch);
    this.publish();
  }

  public pause(): void {
    if (this.paused) return;
    this.paused = true;
    this.publish();
  }

  public resume(): void {
    if (!this.paused) return;
    this.paused = false;
    this.publish();
  }

  public size(): number {
    return this.queue.size();
  }

  private publish(): void {
    this.publisher.publish(Object.freeze({ items: Object.freeze([...this.queue.all()]), paused: this.paused }));
  }
}
