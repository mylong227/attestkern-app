import { routeStreamMessage, type StreamEventHandlers } from '../src/ui/controllers/StreamEventRouter.ts';
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { SessionController } from '../src/ui/controllers/SessionController.ts';
import { AppReducers } from '../src/ui/controllers/AppReducers.ts';
import type { AppHost, AppServices, AppState } from '../src/ui/controllers/AppController.ts';
import { WebLiveView } from '../../src/host/extensions/kernel/adapters/live/WebLiveView.ts';

class SessionHarness {
  public readonly state = {
    currentThreadId: 'A', workspaceEpoch: 0, sessions: [], events: [], busy: true,
    streamOwnedByView: true, streamText: '', finalizedStreamText: '', liveInputs: [], toolResults: {},
  } as unknown as AppState;
  public readonly controller: SessionController;
  public readonly requests: { includeArchived: boolean }[] = [];
  private readonly pending: ((result: { sessions: { sessionId: string; label: string; running: boolean; archived?: boolean }[] }) => void)[] = [];

  private readonly patches: (() => void)[] = [];

  public commit(): void {
    for (const patch of this.patches.splice(0)) patch();
  }

  public constructor(id: string, deferredPatch = false) {
    this.state.currentThreadId = id;
    const host: AppHost = {
      getState: () => this.state,
      patch: (change) => {
        const apply = () => { Object.assign(this.state, typeof change === 'function' ? change(this.state) : change); };
        if (deferredPatch) this.patches.push(apply);
        else apply();
      },
    };
    const services = {
      api: { threads: { getThread: async () => ({ items: [] }) }, sessions: { listSessions: (params: { includeArchived: boolean }) => {
        this.requests.push(params);
        return new Promise((resolve) => { this.pending.push(resolve); });
      } } },
      reducers: new AppReducers(), toast: () => {}, navigate: () => {},
    } as unknown as AppServices;
    this.controller = new SessionController(host, services);
    this.controller.viewAttachment.attach(id);
  }

  public resolve(index: number, id: string, running: boolean, archived = false): void {
    this.pending[index]!({ sessions: [{ sessionId: id, label: id, running, archived }] });
  }
}

test('不同窗口的正文和同名工具调用增量按会话隔离，缺少归属的旧消息不认领', () => {
  const a = new SessionHarness('A');
  const b = new SessionHarness('B');
  const live = new WebLiveView({ notify: (method, params) => {
    for (const harness of [a, b]) {
      if (method === 'thread.text_delta') harness.controller.appendTextDelta(params);
      else harness.controller.updateToolInput(params);
    }
  } });
  live.onTextDelta('A-only', 'A');
  live.onTextDelta('B-only', 'B');
  live.onTextDelta('unscoped');
  live.onToolInput({ sessionId: 'A', id: 'same', name: 'tool-A', partialJson: 'A' });
  live.onToolInput({ sessionId: 'B', id: 'same', name: 'tool-B', partialJson: 'B' });
  a.controller.streamPhase('flush');
  b.controller.streamPhase('flush');
  assert.equal(a.state.streamText, 'A-only');
  assert.equal(b.state.streamText, 'B-only');
  assert.equal(a.state.liveInputs[0]?.name, 'tool-A');
  assert.equal(b.state.liveInputs[0]?.name, 'tool-B');
  a.controller.viewAttachment.detach();
  live.onTextDelta('late-A', 'A');
  a.controller.streamPhase('flush');
  assert.equal(a.state.streamText, 'A-only');
});

test('后发列表先返回时，迟到的旧列表不能恢复旧会话和旧运行态', async () => {
  const harness = new SessionHarness('viewer');
  const first = harness.controller.refreshSessions();
  const second = harness.controller.refreshSessions();
  harness.resolve(1, 'new', false);
  await second;
  harness.resolve(0, 'old', true);
  await first;
  assert.deepEqual(harness.state.sessions.map((row) => ({ id: row.id, running: row.running })), [{ id: 'new', running: false }]);
});

test('React 延迟提交工作区状态时，切换后的最新列表仍生效，旧项目列表被丢弃', async () => {
  const harness = new SessionHarness('viewer', true);
  const pending = harness.controller.refreshSessions();
  harness.controller.onWorkspaceSwitched();
  assert.equal(harness.state.workspaceEpoch, 0);
  harness.commit();
  assert.equal(harness.state.workspaceEpoch, 1);
  harness.resolve(1, 'new-project', false);
  await new Promise((resolve) => setTimeout(resolve, 0));
  harness.commit();
  harness.resolve(0, 'old-project', true);
  await pending;
  harness.commit();
  assert.deepEqual(harness.state.sessions.map((row) => row.id), ['new-project']);
});

test('快速刷新替代未完成的完整读取时，保留归档读取意图', async () => {
  const harness = new SessionHarness('viewer');
  const first = harness.controller.refreshSessions(true);
  const second = harness.controller.refreshSessions(false);
  assert.deepEqual(harness.requests.map((request) => request.includeArchived), [true, true]);
  harness.resolve(1, 'latest', false);
  await second;
  harness.resolve(0, 'stale', true);
  await first;
  const quick = harness.controller.refreshSessions(false);
  assert.equal(harness.requests[2]?.includeArchived, false);
  harness.resolve(2, 'latest', false);
  await quick;
});


test('切换会话时丢弃节流器中旧会话的待刷文本', () => {
  const harness = new SessionHarness('A');
  harness.controller.appendTextDelta({ sessionId: 'A', text: 'A-first' });
  harness.controller.appendTextDelta({ sessionId: 'A', text: 'A-pending' });
  harness.controller.newSession();
  harness.controller.viewAttachment.attach('B');
  Object.assign(harness.state, { currentThreadId: 'B', busy: true, streamOwnedByView: true });
  harness.controller.appendTextDelta({ sessionId: 'B', text: 'B-only' });
  harness.controller.streamPhase('flush');
  assert.equal(harness.state.streamText, 'B-only');
});


test('加载另一在跑会话的历史时也丢弃旧视图待刷文本', async () => {
  const harness = new SessionHarness('A');
  harness.controller.appendTextDelta({ sessionId: 'A', text: 'A-first' });
  harness.controller.appendTextDelta({ sessionId: 'A', text: 'A-pending' });
  Object.assign(harness.state, { sessions: [{ id: 'B', label: 'B', running: true }] });
  await harness.controller.loadThread('B');
  harness.controller.appendTextDelta({ sessionId: 'B', text: 'B-only' });
  harness.controller.streamPhase('flush');
  assert.equal(harness.state.currentThreadId, 'B');
  assert.equal(harness.state.streamText, 'B-only');
});


test('完整列表已返回但 React 尚未提交时，后续快刷仍保留归档读取意图', async () => {
  const harness = new SessionHarness('viewer', true);
  const full = harness.controller.refreshSessions(true);
  harness.resolve(0, 'archive', false, true);
  await full;
  const quick = harness.controller.refreshSessions(false);
  assert.equal(harness.requests[1]?.includeArchived, true);
  harness.resolve(1, 'archive', false, true);
  await quick;
  harness.commit();
  assert.deepEqual(harness.state.sessions.map((row) => ({ id: row.id, archived: row.archived })), [{ id: 'archive', archived: true }]);
  const next = harness.controller.refreshSessions(false);
  assert.equal(harness.requests[2]?.includeArchived, false);
  harness.resolve(2, 'latest', false);
  await next;
  harness.commit();
  assert.equal(harness.state.sessions.some((row) => row.id === 'archive' && row.archived), true);
});


test('retry resets retract provisional text and tool inputs only in their owning session', () => {
  const a = new SessionHarness('A'); const b = new SessionHarness('B');
  a.state.events = [{ id: 'kept', type: 'assistant', payload: { content: 'completed earlier' } }]; a.state.finalizedStreamText = 'completed earlier';
  const live = new WebLiveView({ notify: (method, params) => {
    for (const harness of [a, b]) routeStreamMessage({ method, params }, {
      textDelta: (data) => harness.controller.appendTextDelta(data),
      toolInput: (data) => harness.controller.updateToolInput(data),
      streamReset: (data) => harness.controller.streamPhase('reset', data),
    } as StreamEventHandlers);
  } });
  live.onTextDelta('A-old', 'A'); live.onTextDelta('A-pending', 'A'); live.onTextDelta('B-kept', 'B');
  live.onToolInput({ sessionId: 'A', id: 'same', name: 'A-tool', partialJson: 'A' });
  live.onToolInput({ sessionId: 'B', id: 'same', name: 'B-tool', partialJson: 'B' });
  live.onStreamReset('unknown', 2); live.onStreamReset('A', 2); live.onTextDelta('A-new', 'A');
  a.controller.streamPhase('flush'); b.controller.streamPhase('flush');
  assert.equal(a.state.streamText, 'A-new'); assert.deepEqual(a.state.liveInputs, []);
  assert.equal(b.state.streamText, 'B-kept'); assert.equal(b.state.liveInputs[0]?.name, 'B-tool');
  assert.equal(a.state.events[0]?.id, 'kept'); assert.equal(a.state.finalizedStreamText, 'completed earlier'); assert.equal(a.state.busy, true);
});

test('a delayed reset cannot clear the conversation selected after it arrived', () => {
  const harness = new SessionHarness('A', true);
  harness.controller.streamPhase('reset', { sessionId: 'A', attempt: 2 });
  harness.controller.viewAttachment.attach('B');
  Object.assign(harness.state, { currentThreadId: 'B', streamText: 'B-kept' }); harness.commit();
  assert.equal(harness.state.streamText, 'B-kept');
});
