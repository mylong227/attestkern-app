/**
 * 领域 store 的最小外部状态发布器（W9）。
 * 零 React 依赖：React 层经 `useSyncExternalStore(store.subscribe, store.getSnapshot)` 订阅。
 * 快照只在引用变化时发布，避免稳定空态触发无限重渲染。
 * @typeParam T 快照类型（必须只读）
 */
export class StorePublisher<T> {
  private readonly listeners = new Set<() => void>();
  private current: T;

  public constructor(initial: T) {
    this.current = initial;
  }

  /** 当前快照（未变化时引用稳定）。 */
  public getSnapshot(): T {
    return this.current;
  }

  /** 订阅变化；返回取消函数。 */
  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** 仅在引用变化时发布。 */
  public publish(next: T): void {
    if (Object.is(next, this.current)) return;
    this.current = next;
    for (const listener of [...this.listeners]) listener();
  }
}
