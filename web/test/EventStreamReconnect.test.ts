// SSE 流自愈判据：EventSource 的自动重连永远复用构造时的 URL；reconnect() 是确定性
// 重建入口，同时保留 Last-Event-ID 水位。认证只走浏览器自动携带的 HttpOnly Cookie。
//
// 直跑（web 测试统一入口）：npm run web:test

import assert from 'node:assert/strict';
import { test } from 'vitest';

const { EventStream } = await import('../src/core/EventStream.ts');

/** 记录实例的 EventSource 替身（Node 环境 window 不存在也无所谓：EventStream 不碰 DOM）。 */
class FakeEventSource {
  static instances: FakeEventSource[] = [];
  public url: string;
  public closed = false;
  public readyState = 1;
  public onopen: (() => void) | null = null;
  public onerror: (() => void) | null = null;
  public onmessage: ((e: { lastEventId: string; data: string }) => void) | null = null;
  public constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }
  public close(): void {
    this.closed = true;
  }
}

const globalAsAny = globalThis as unknown as { EventSource?: unknown };

function installFake(): void {
  FakeEventSource.instances = [];
  globalAsAny.EventSource = FakeEventSource;
}

test('connect：EventSource URL 不携带任何令牌；connect 幂等（不重复建连）', () => {
  installFake();
  const stream = new EventStream();
  stream.connect();
  stream.connect();
  stream.connect();
  assert.equal(FakeEventSource.instances.length, 1, '幂等闸门必须拦住重复 connect');
  assert.equal(FakeEventSource.instances[0]!.url, '/events');
});

test('reconnect：close 旧连接并保留 Last-Event-ID，不使用查询令牌', () => {
  installFake();
  const stream = new EventStream();
  stream.connect();
  assert.equal(FakeEventSource.instances[0]!.url, '/events');
  FakeEventSource.instances[0]!.onmessage?.({ lastEventId: '17', data: '{}' });

  stream.reconnect();
  assert.equal(FakeEventSource.instances.length, 2);
  assert.equal(FakeEventSource.instances[0]!.closed, true, '旧连接必须被显式关闭');
  assert.equal(FakeEventSource.instances[1]!.url, '/events?lastEventId=17');
  assert.doesNotMatch(FakeEventSource.instances[1]!.url, /token=/);
});

test('close 后 connect 允许重开（卸载→重挂路径）', () => {
  installFake();
  const stream = new EventStream();
  stream.connect();
  stream.close();
  assert.equal(FakeEventSource.instances[0]!.closed, true);
  stream.connect();
  assert.equal(FakeEventSource.instances.length, 2);
  assert.equal(stream.isOpen, true, 'isOpen 读新实例的 readyState');
});
