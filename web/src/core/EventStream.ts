// 面向对象的服务层：封装 GET /events 的 SSE 长连接。以回调（而非全局事件）对外暴露，
// 由 App 统一路由到对应的状态更新，避免 vanilla 版散落的隐式耦合。
//
// P2-10 解耦浏览器全局（2026-12-14）：EventSource 构造经 `EventStreamSource` 注入——
// core 层不再直接引用 DOM 全局；默认实现取 globalThis.EventSource（浏览器运行时），
// 单测 / 非浏览器宿主可注入桩（connect/close/readyState 最小面）。

import type { SseEnvelope } from '../types/Models.ts';
import { AUTH, ROUTE } from '@attestkern/app-contracts';
import { authToken } from './AuthToken.ts';

/** EventSource 最小结构面（注入用；与 DOM EventSource 的 connect 路径同形）。 */
export interface EventStreamSourceLike {
  onopen: (() => void) | null;
  onerror: (() => void) | null;
  onmessage: ((event: { lastEventId: string; data: string }) => void) | null;
  readonly readyState: number;
  close(): void;
}

/** EventSource 工厂：URL → 实例。 */
export type EventStreamSourceFactory = (url: string) => EventStreamSourceLike;

/** 默认工厂：取全局 EventSource（真实浏览器运行时）。 */
export const defaultEventStreamSource: EventStreamSourceFactory = (url) => {
  const ctor = (globalThis as unknown as { EventSource?: new (url: string) => EventStreamSourceLike }).EventSource;
  if (ctor === undefined) throw new Error('EventSource unavailable in this runtime');
  return new ctor(url);
};

/** SSE 连通 readyState（EventSource.OPEN === 1）。 */
const SSE_OPEN = 1;

export class EventStream {
  private es: EventStreamSourceLike | null = null;
  /**
   * 最后收到的事件序号（SSE `id:`）。
   *
   * 显式 `close()` + 新建 EventSource 不会自动带 `Last-Event-ID`（那是同对象自动重连的行为），
   * 服务端重启/令牌轮换后的重连会静默丢掉断线窗口内的 tool_call/tool_result。
   * 这里记录并在 URL 上补 `lastEventId`，服务端 `openSse` 同时接受查询参数。
   */
  private lastEventId = '';
  public onMessage: ((msg: SseEnvelope) => void) | null = null;
  public onOpen: (() => void) | null = null;
  public onClose: (() => void) | null = null;

  public constructor(private readonly sourceFactory: EventStreamSourceFactory = defaultEventStreamSource) {}

  public connect(): void {
    if (this.es) return;
    // EventSource 不支持自定义请求头，故启用令牌门禁时把 Bearer 令牌经 ?token= 查询参数带上
    // （服务端 ServerAuthGuard 对该路径额外接受查询参数令牌，#A10 修复）。
    const token = authToken.resolve();
    const params = new URLSearchParams();
    if (token !== '') params.set(AUTH.sseTokenParam, token);
    if (this.lastEventId !== '') params.set(AUTH.sseLastEventIdParam, this.lastEventId);
    const query = params.toString();
    const es = this.sourceFactory(query === '' ? ROUTE.events : `${ROUTE.events}?${query}`);
    es.onopen = () => this.onOpen?.();
    es.onerror = () => this.onClose?.();
    es.onmessage = (e: { lastEventId: string; data: string }) => {
      if (typeof e.lastEventId === 'string' && e.lastEventId !== '') {
        this.lastEventId = e.lastEventId;
      }
      let msg: SseEnvelope;
      try {
        msg = JSON.parse(e.data) as SseEnvelope;
      } catch {
        return;
      }
      this.onMessage?.(msg);
    };
    this.es = es;
  }

  /** SSE 连通判断（readyState === OPEN === 1）；graph 运行据此决定是否回退轮询。 */
  public get isOpen(): boolean {
    return this.es ? this.es.readyState === SSE_OPEN : false;
  }

  /**
   * 用**当前**令牌重建连接（断连宽限期满 / 令牌更新后的自愈路径）。
   *
   * 为什么必须有它：EventSource 的自动重连永远复用**构造时**的 URL——服务端重启换令牌后
   * 它会拿旧 `?token=` 无限重试，且 `connect()` 的幂等闸门（`if (this.es) return`）会拦住
   * 一切「复用已存在连接」的重试入口。令牌变化只能由调用方显式 close 后带新令牌重建。
   * @returns 无返回值。
   */
  public reconnect(): void {
    this.close();
    this.connect();
  }

  public close(): void {
    if (this.es) this.es.close();
    this.es = null;
  }
}
