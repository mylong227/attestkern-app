import { NOTIFY } from '@attestkern/app-contracts';
import { RuntimeConfig } from '../../config/RuntimeConfig.ts';
import type { ServerResponse } from 'node:http';
import type { RpcMessage } from '../../../host/kernel/runtime.ts';
import { SseBackpressureGuard } from './SseBackpressureGuard.ts';
import { SSE_HISTORY_MAX_BYTES as SSE_REPLAY_MAX_BYTES } from '../services/appLimits.ts';

/** 重放历史帧上限（条数）：覆盖一次短暂断网即可。 */
const SSE_HISTORY_MAX = RuntimeConfig.server.sseHistoryMax;

/**
 * 重放历史字节上限（缺省 8 MiB）。
 *
 * 为什么条数上限不够：`thread.event` 帧里可能带 `tool_result.files[].data`（截图 base64，
 * 单张上限 5 MiB）。256 条 × 6.7 MiB 的理论上限是 ~1.7 GB；只按条数限制等于没有内存上限。
 * 超限帧（单帧就大于预算）不进入重放历史，但照常广播给在线客户端。
 */
const SSE_HISTORY_MAX_BYTES = SSE_REPLAY_MAX_BYTES;

/** SSE 扇出回调。 */
export interface SseFanoutHooks {
  /** 首个客户端接入（用于「曾有过客户端」的跃迁判断）。 */
  readonly onClientAdded: () => void;
  /** 客户端集合从非空变为空（用于把挂起审批按 deny 收尾）。 */
  readonly onClientsGone: () => void;
}

/** SSE 扇出选项（可选；缺省与历史行为一致，只多一个字节上限）。 */
export interface SseFanoutOptions {
  /** 重放历史最大帧数（缺省 256）。 */
  readonly maxHistoryFrames?: number;
  /** 重放历史最大字节数（缺省 8 MiB）。 */
  readonly maxHistoryBytes?: number;
}

/**
 * SSE 客户端扇出器（2026-10-21 从 `HttpBridgeTransport` 拆出）。
 *
 * 职责：维护 SSE 连接集合、背压淘汰、`thread.event` 的全局序号与断线重放。
 * 抽出的机械原因：`HttpBridgeTransport` 的属性/方法数已贴着「上帝类」门禁，
 * 而重连重放又必须新增状态；把这块内聚逻辑独立成类，宿主只保留一行 `sse.broadcast(...)`。
 */
export class SseFanout {
  /**
   * 单客户端允许积压的未写字节上限（16 MiB）。
   *
   * 只按「连续 64 帧写失败」淘汰是不够的：单帧可带 5 MiB base64（约 6.7 MiB），
   * 64 帧就是 ~400 MiB/连接，多个停读客户端即可把进程内存打满。这里以 Node 的
   * `writableLength`（真实内核缓冲）为准，超限立即 `destroy()`——`end()` 会尝试 flush
   * 已排队数据，释放不及时且仍可能把坏连接留在集合里。
   */
  private static readonly MAX_PENDING_BYTES = 16 * 1024 * 1024;

  /** 当前 SSE 连接。 */
  private readonly clients = new Set<ServerResponse>();
  /**
   * 每连接心跳（25s）。
   *
   * 没有心跳时，半开连接（对端掉网但不发 FIN）会一直占着 `maxConnections`，直到 OS TCP
   * 超时；2048 个僵尸连接就能让新 UI/API 全部接不进来。心跳同时是「这条连接还能不能写」
   * 的探针：写失败/积压超限即销毁。
   */
  private readonly heartbeats = new Map<ServerResponse, ReturnType<typeof setInterval>>();
  /** 慢客户端背压守卫。 */
  private readonly guard = new SseBackpressureGuard();
  /** 已分配的全局序号（仅 `thread.event` 使用）。 */
  private seq = 0;
  /** `thread.event` 的环形历史（seq + 已格式化帧）。 */
  private readonly history: { seq: number; frame: string; bytes: number }[] = [];
  /** 历史帧累计字节数（与 `history` 同增同减）。 */
  private historyBytes = 0;
  /** 最大历史帧数。 */
  private readonly maxHistoryFrames: number;
  /** 最大历史字节数。 */
  private readonly maxHistoryBytes: number;

  /**
   * @param hooks 客户端增减回调。
   * @param options 历史条数/字节上限（可缺省）。
   */
  public constructor(
    private readonly hooks: SseFanoutHooks,
    options: SseFanoutOptions = {},
  ) {
    this.maxHistoryFrames = SseFanout.positiveOr(options.maxHistoryFrames, SSE_HISTORY_MAX);
    this.maxHistoryBytes = SseFanout.positiveOr(options.maxHistoryBytes, SSE_HISTORY_MAX_BYTES);
  }

  /**
   * 当前连接数（宿主判断「全部断开」用）。
   * @returns 当前 SSE 连接数。
   */
  public count(): number {
    return this.clients.size;
  }

  /** 当前重放历史的帧数与字节数（观测/判据用）。
   * @returns `{ frames, bytes }`。
   */
  public historyStats(): { readonly frames: number; readonly bytes: number } {
    return { frames: this.history.length, bytes: this.historyBytes };
  }

  /**
   * 注册客户端；带 `lastEventId` 时先重放该序号之后的会话事件。
   * @param response event-stream 响应对象。
   * @param lastEventId 客户端重连携带的 `Last-Event-ID`（可缺省）。
   * @returns 无返回值。
   */
  public register(response: ServerResponse, lastEventId?: number): void {
    this.clients.add(response);
    this.hooks.onClientAdded();
    const heartbeat = setInterval(() => {
      if (response.destroyed || response.writableEnded) {
        this.drop(response);
        return;
      }
      if (response.writableLength > SseFanout.MAX_PENDING_BYTES) {
        this.drop(response);
        return;
      }
      try {
        // 注释帧：EventSource 会忽略内容，但写失败会暴露半开连接。
        response.write(': ping\n\n');
      } catch {
        this.drop(response);
      }
    }, 25_000);
    heartbeat.unref?.();
    this.heartbeats.set(response, heartbeat);
    response.on('close', () => {
      this.clearHeartbeat(response);
      this.clients.delete(response);
      this.guard.remove(response);
      this.hooks.onClientsGone();
    });
    if (lastEventId === undefined) {
      return;
    }
    for (const entry of this.history) {
      if (entry.seq > lastEventId) {
        this.write(response, entry.frame);
      }
    }
  }

  /**
   * 广播一条通知给全部 SSE 客户端；`thread.event` 会分配 `id:` 并记入重放历史。
   * @param message 通知消息。
   * @returns 无返回值。
   */
  public broadcast(message: RpcMessage): void {
    const isThreadEvent =
      'method' in message && (message as { method?: string }).method === NOTIFY.thread.event;
    let frame = `data: ${JSON.stringify(message)}\n\n`;
    if (isThreadEvent) {
      // 一条流混合多个会话，重放水位用**全局序号**才不会漏掉别的会话在断线窗口内的事件。
      const seq = (this.seq += 1);
      frame = `id: ${seq}\ndata: ${JSON.stringify(message)}\n\n`;
      this.remember(seq, frame);
    }
    for (const client of this.clients) {
      this.write(client, frame);
    }
  }

  /**
   * 写入一条重放历史，并按条数/字节双上限淘汰最旧。
   *
   * 单帧就超过总预算时不入历史（否则「一条大图帧」会让上限形同虚设）；该帧仍会广播给
   * 在线客户端，只是断线重连拿不到它——这是内存安全优先的取舍。
   * @param seq 全局序号。
   * @param frame 已格式化帧。
   * @returns 无返回值。
   */
  private remember(seq: number, frame: string): void {
    const bytes = Buffer.byteLength(frame, 'utf8');
    if (bytes > this.maxHistoryBytes) {
      return;
    }
    this.history.push({ seq, frame, bytes });
    this.historyBytes += bytes;
    while (
      this.history.length > this.maxHistoryFrames ||
      (this.historyBytes > this.maxHistoryBytes && this.history.length > 1)
    ) {
      const dropped = this.history.shift();
      if (dropped === undefined) break;
      this.historyBytes -= dropped.bytes;
    }
  }

  /**
   * 向单个客户端写一帧（含背压淘汰）。
   * @param client SSE 响应对象。
   * @param frame 已格式化帧。
   * @returns 无返回值。
   */
  private write(client: ServerResponse, frame: string): void {
    // 写入前先看已积压字节：停读客户端不应再被塞入任何一帧。
    if (client.writableLength > SseFanout.MAX_PENDING_BYTES) {
      this.drop(client);
      return;
    }
    if (client.write(frame)) {
      this.guard.clear(client);
      return;
    }
    if (client.writableLength > SseFanout.MAX_PENDING_BYTES) {
      this.drop(client);
      return;
    }
    if (!this.guard.hit(client)) {
      return;
    }
    this.drop(client);
  }

  /**
   * 丢弃一个慢/坏客户端：立即销毁 socket 并清空计数（不做 flush）。
   * @param client 要丢弃的 SSE 响应
   * @returns 无返回值
   */
  private drop(client: ServerResponse): void {
    this.clearHeartbeat(client);
    this.clients.delete(client);
    this.guard.remove(client);
    try {
      client.destroy();
    } catch {
      // 已断开：忽略
    }
    this.hooks.onClientsGone();
  }

  /**
   * 清掉某连接的心跳定时器（幂等）。
   * @param client SSE 响应
   * @returns 无返回值
   */
  private clearHeartbeat(client: ServerResponse): void {
    const timer = this.heartbeats.get(client);
    if (timer !== undefined) clearInterval(timer);
    this.heartbeats.delete(client);
  }

  /** 归一化正数选项（非法/非正回落默认）。
   * @param value 输入值。
   * @param fallback 默认值。
   * @returns 正数。
   */
  private static positiveOr(value: number | undefined, fallback: number): number {
    return value !== undefined && Number.isFinite(value) && value > 0
      ? Math.floor(value)
      : fallback;
  }
}
