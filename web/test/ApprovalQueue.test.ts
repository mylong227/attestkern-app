// 并行会话审批/提问单槽纪律 + SSE 自愈接线判据（2026-11-08 审计）。
//
// ## 缺陷形态
//
// ① `approval.request` / `question.request` 无条件 patch 单槽——服务端可同时挂起多条
//    （多线程并行回合），后到的 B 卡把用户正在看的 A 卡静默顶掉，A 的工具一直挂起而无人可见；
// ② 断连宽限期满后没有确定性重建入口——EventSource 拿旧 URL 无限重试。
//
// ## 判据
//
// ① A 卡在显示时 B 卡到达 ⇒ A 保持不动 + 排队 toast；提问同纪律；
// ② onerror 后推满 4s 宽限 ⇒ 必须重建 EventSource（实例数 +1，旧连接 closed，URL 无令牌）；
// ③ attestkern:token-updated（401 横幅换取新会话）⇒ 立即重建；unmount 后事件不再引发重建。
//
// 直跑（web 测试统一入口）：npm run web:test
// @vitest-environment jsdom

import assert from 'node:assert/strict';
import { afterEach, test, vi } from 'vitest';
import type { AppHost } from '../src/ui/controllers/AppController.ts';
import { ConfigApi } from '../src/core/api/ConfigApi.ts';

const { AppController } = await import('../src/ui/controllers/AppController.ts');

/** 记录实例的 EventSource 替身（AppController 走 connectStream → stream.connect）。 */
class FakeEventSource {
  static instances: FakeEventSource[] = [];
  public url: string;
  public closed = false;
  public readyState = 1;
  public onopen: (() => void) | null = null;
  public onerror: (() => void) | null = null;
  public onmessage: ((e: { data: string }) => void) | null = null;
  public constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }
  public close(): void {
    this.closed = true;
  }
}

const globalAsAny = globalThis as unknown as { EventSource?: unknown };

/** 最小状态宿主：connectStream / routeStreamMessage / toast 只用到这些字段。 */
function makeHost() {
  const state = {
    approval: null as unknown,
    question: null as unknown,
    connected: false,
    streamState: 'closed' as string,
    toastState: { seq: 0, message: '', kind: 'info', visible: false },
  };
  const host = {
    patch(action: Partial<typeof state> | ((prev: typeof state) => Partial<typeof state>)) {
      Object.assign(state, typeof action === 'function' ? action(state) : action);
    },
    getState: () => state,
  };
  return { host: host as unknown as AppHost, state };
}

/** 本文件创建的控制器：attestkern:token-updated 是 window 级订阅，跨测试必须卸载（否则一次派发会
 *  触发所有存活控制器同时重连，实例计数全乱）。 */
const created: Array<InstanceType<typeof AppController>> = [];

/** 建控制器并登记卸载。 */
function makeCtrl(host: AppHost): InstanceType<typeof AppController> {
  const ctrl = new AppController(host);
  created.push(ctrl);
  return ctrl;
}

/** 直发一条 SSE 信封（绕过真实网络层，驱动 onMessage 回调）。 */
function fire(es: FakeEventSource, method: string, params: Record<string, unknown>): void {
  es.onmessage?.({ data: JSON.stringify({ jsonrpc: '2.0', method, params }) });
}

function lastToast(state: ReturnType<typeof makeHost>['state']): string {
  return state.toastState.message;
}

afterEach(() => {
  for (const ctrl of created) ctrl.unmount();
  created.length = 0;
  vi.useRealTimers();
});

test('审批单槽：A 卡显示时 B 卡到达 ⇒ A 保持不动 + 排队提示', () => {
  globalAsAny.EventSource = FakeEventSource;
  FakeEventSource.instances = [];
  const { host, state } = makeHost();
  const ctrl = makeCtrl(host);
  ctrl.connectStream();
  const es = FakeEventSource.instances[0]!;

  fire(es, 'approval.request', { requestId: 'r1', toolName: 'write_file' });
  assert.equal((state.approval as { requestId: string }).requestId, 'r1');

  fire(es, 'approval.request', { requestId: 'r2', toolName: 'bash' });
  assert.equal(
    (state.approval as { requestId: string }).requestId,
    'r1',
    '单槽占用时后到请求不得覆盖（服务端挂起表为真源，处置后 restorePendingCards 接续）',
  );
  assert.match(lastToast(state), /排队/, '排队必须对用户可见');
});

test('提问单槽：同一纪律（占用不覆盖 + 提示）', () => {
  globalAsAny.EventSource = FakeEventSource;
  FakeEventSource.instances = [];
  const { host, state } = makeHost();
  const ctrl = makeCtrl(host);
  ctrl.connectStream();
  const es = FakeEventSource.instances[0]!;

  fire(es, 'question.request', { requestId: 'q1', questions: [] });
  assert.equal((state.question as { requestId: string }).requestId, 'q1');
  fire(es, 'question.request', { requestId: 'q2', questions: [] });
  assert.equal((state.question as { requestId: string }).requestId, 'q1');
  assert.match(lastToast(state), /排队/);
});

test('宽限期满：必须重建 EventSource（旧连接 closed，认证仍由 Cookie 携带）', () => {
  globalAsAny.EventSource = FakeEventSource;
  FakeEventSource.instances = [];
  vi.useFakeTimers();
  const { host, state } = makeHost();
  const ctrl = makeCtrl(host);
  ctrl.connectStream();
  assert.equal(FakeEventSource.instances.length, 1);
  assert.equal(FakeEventSource.instances[0]!.url, '/events');

  FakeEventSource.instances[0]!.onerror?.();
  assert.equal(state.streamState, 'connecting', '宽限期内是「重连中」');
  vi.advanceTimersByTime(4_000);
  assert.equal(state.streamState, 'closed', '宽限期满认定断开');
  assert.equal(FakeEventSource.instances.length, 2, '宽限期满必须触发 reconnect');
  assert.equal(FakeEventSource.instances[0]!.closed, true);
  assert.equal(FakeEventSource.instances[1]!.url, '/events');
});

test('设置页保存审批档位 ⇒ 输入区权限状态同步回写（避免「设置页改了、chip 不变」）', () => {
  const { host, state } = makeHost();
  const ctrl = makeCtrl(host);
  ctrl.applyConfigPatch({ approval: 'ask' });
  assert.equal(
    (state as unknown as Record<string, unknown>)['permission'],
    'ask',
    '设置页落盘后必须把新档位回写 App 状态，权限 chip 才会立即显示新值',
  );
  assert.equal(
    (state as unknown as Record<string, unknown>)['configEpoch'],
    1,
    '设置保存必须推进 configEpoch，让配额按当前模型与工作区重取',
  );
});

test('配置身份通知与设置页切模型保存各推进一次 configEpoch', async () => {
  const { host, state } = makeHost();
  const ctrl = makeCtrl(host);
  const notify = ctrl.getContextValue().notifyConfigChanged;
  assert.ok(notify !== undefined);
  notify();
  assert.equal(
    (state as unknown as Record<string, unknown>)['configEpoch'],
    1,
    '厂商配置/探测动作必须通过配置身份通知推进 configEpoch',
  );
  const catalog = vi.spyOn(ConfigApi.prototype, 'modelCatalog').mockResolvedValue({ providers: [] });
  try {
    ctrl.applyConfigPatch({ model: 'new-model' });
    assert.equal(
      (state as unknown as Record<string, unknown>)['configEpoch'],
      2,
      '设置页切模型只推进一次 configEpoch（目录刷新不再重复推进）',
    );
    assert.equal(catalog.mock.calls.length, 1, '设置页切模型仍应刷新一次厂商目录');
    await Promise.resolve();
  } finally {
    catalog.mockRestore();
  }
});

test('attestkern:token-updated（401 横幅换取新会话）⇒ 立即重建；unmount 后不再响应', () => {
  globalAsAny.EventSource = FakeEventSource;
  FakeEventSource.instances = [];
  const { host } = makeHost();
  const ctrl = makeCtrl(host);
  ctrl.connectStream();
  assert.equal(FakeEventSource.instances.length, 1);

  window.dispatchEvent(new CustomEvent('attestkern:token-updated'));
  assert.equal(FakeEventSource.instances.length, 2, '会话更新必须立即重建 SSE 流');
  assert.equal(FakeEventSource.instances[1]!.url, '/events');

  ctrl.unmount();
  window.dispatchEvent(new CustomEvent('attestkern:token-updated'));
  assert.equal(FakeEventSource.instances.length, 2, 'unmount 后订阅必须已移除');
  assert.equal(FakeEventSource.instances[0]!.closed, true, 'unmount 必须关闭流');
});
