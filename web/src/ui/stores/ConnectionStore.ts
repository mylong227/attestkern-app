import { CONNECTION_STATE, type ConnectionState } from '@attestkern/app-contracts';
import { StorePublisher } from './StorePublisher.ts';

/** 连接域快照：只描述 SSE 连接态，不承载任何会话/提示数据。 */
export interface ConnectionSnapshot {
  readonly connected: boolean;
  readonly streamState: ConnectionState;
  /** 本连接是否经历过断线（重连后需要补读会话）。 */
  readonly dropped: boolean;
  /** 重连计数（测试/诊断用）。 */
  readonly reconnects: number;
}

const INITIAL: ConnectionSnapshot = Object.freeze({
  connected: false,
  streamState: CONNECTION_STATE.connecting,
  dropped: false,
  reconnects: 0,
});

/**
 * 连接域 store：open / dropped / closed 迁移集中在这里。
 * 只发快照；通知会话刷新、操作重同步等副作用由组合根在订阅后执行。
 */
export class ConnectionStore {
  private readonly publisher = new StorePublisher<ConnectionSnapshot>(INITIAL);

  public getSnapshot = (): ConnectionSnapshot => this.publisher.getSnapshot();

  public subscribe = (listener: () => void): (() => void) => this.publisher.subscribe(listener);

  /** 流已连接（含重连成功）：清除 dropped，并返回本连接之前是否经历过断线。 */
  public opened(): boolean {
    const current = this.publisher.getSnapshot();
    if (current.connected && current.streamState === CONNECTION_STATE.open && !current.dropped) return false;
    this.publisher.publish({ ...current, connected: true, streamState: CONNECTION_STATE.open, dropped: false });
    return current.dropped;
  }

  /** 连接抖动（onClose）：进入 connecting；记录本连接曾断开。 */
  public interrupted(): void {
    const current = this.publisher.getSnapshot();
    this.publisher.publish({ ...current, connected: true, streamState: CONNECTION_STATE.connecting, dropped: true });
  }

  /** 宽限期满仍未连上：closed；随后由组合根触发确定性重建。 */
  public closed(): void {
    const current = this.publisher.getSnapshot();
    this.publisher.publish({ ...current, connected: false, streamState: CONNECTION_STATE.closed, dropped: true });
  }

  /** 显式重建 SSE 后进入 connecting。 */
  public reconnecting(): void {
    const current = this.publisher.getSnapshot();
    this.publisher.publish({ ...current, connected: true, streamState: CONNECTION_STATE.connecting, dropped: true, reconnects: current.reconnects + 1 });
  }

  /** 判断某快照是否已经完成过断线恢复（供组合根决定是否重同步）。 */
  public consumeDropped(): boolean {
    const current = this.publisher.getSnapshot();
    if (!current.dropped) return false;
    this.publisher.publish({ ...current, dropped: false });
    return true;
  }
}
