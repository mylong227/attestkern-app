/**
 * JSON-RPC 通知（SSE `notify`）事件名：服务端发送、前端 `StreamEventRouter` 路由的**同一份声明**。
 *
 * 为什么集中：这些事件名此前在服务端 `ServerEventBridge` / `TurnOrchestration` /
 * `DeliveryService` / `GraphsModule` / `PluginsModule` / `SkillsModule` / `MemoryModule` /
 * `PluginHost` / `host/extensions/.../WebLiveView` 与前端 `StreamEventRouter` / `notify.ts`
 * 各写一遍字符串——任一侧改名就是静默丢事件（前端路由不到，或服务端发了没人接）。
 *
 * 值表 + `typeof` 派生类型在这里声明一次；服务端与前端都引用 `NOTIFY.*` 常量。
 * 一致性由 `tests/notifyParity.test.ts` 双向机检（发送点/路由点都不得再写裸字面量）。
 */
export const NOTIFY_EVENTS = [
  'sessions.changed',
  'delivery.changed',
  'thread.event',
  'thread.tool_input',
  'thread.stream_reset',
  'thread.text_delta',
  'approval.request',
  'question.request',
  'memory.changed',
  'skills.changed',
  'profile.event',
  'profile.applied',
  'profile.error',
  'plugin.loaded',
  'plugin.loadError',
  'graph.progress',
  'graph.done',
  'operation.queued',
  'operation.running',
  'operation.progress',
  'operation.succeeded',
  'operation.failed',
  'operation.canceled',
  'operation.canceling',
  'operation.recovered',
] as const;

/** 全部通知事件名。 */
export type NotifyEvent = (typeof NOTIFY_EVENTS)[number];

/**
 * 通知事件名**常量**（按 `.` 分段嵌套）：发送方与接收方都不再手写字符串。
 *
 * 用法：`ctx.notify(NOTIFY.thread.event, ...)` / `case NOTIFY.thread.event:`。
 * 值就是事件名本身，静态类型是字面量，可直接与 `NotifyEvent` 互换。
 */
export const NOTIFY = {
  sessions: { changed: 'sessions.changed' },
  delivery: { changed: 'delivery.changed' },
  thread: {
    event: 'thread.event',
    tool_input: 'thread.tool_input',
    stream_reset: 'thread.stream_reset',
    text_delta: 'thread.text_delta',
  },
  approval: { request: 'approval.request' },
  question: { request: 'question.request' },
  memory: { changed: 'memory.changed' },
  skills: { changed: 'skills.changed' },
  profile: { event: 'profile.event', applied: 'profile.applied', error: 'profile.error' },
  plugin: { loaded: 'plugin.loaded', loadError: 'plugin.loadError' },
  graph: { progress: 'graph.progress', done: 'graph.done' },
  operation: {
    queued: 'operation.queued', running: 'operation.running', progress: 'operation.progress',
    succeeded: 'operation.succeeded', failed: 'operation.failed', canceled: 'operation.canceled',
    canceling: 'operation.canceling', recovered: 'operation.recovered',
  },
} as const satisfies Readonly<Record<string, Readonly<Record<string, NotifyEvent>>>>;

/**
 * 编译期自检：`NOTIFY` 的每个叶子都必须是 `NotifyEvent`，且值表与常量**双向覆盖**
 * （漏声明 / 多声明都会在这里报错）。
 */
const NOTIFY_REFS: readonly NotifyEvent[] = Object.values(NOTIFY).flatMap((group) => Object.values(group));
type MissingFromConst = Exclude<NotifyEvent, (typeof NOTIFY_REFS)[number]>;
type MissingFromValues = Exclude<(typeof NOTIFY_REFS)[number], NotifyEvent>;
const NOTIFY_BIJECTION: readonly [MissingFromConst?, MissingFromValues?] = [];
void NOTIFY_BIJECTION;
