// MermaidWorkerLibrary 单元判据：用假 Worker 验证消息往返、加载失败回收、传输故障与在途取消。
import assert from 'node:assert/strict';
import { afterEach, test, vi } from 'vitest';
import type { SvgRenderOptions } from '@mermaid-js/mermaid-base';
import { MermaidWorkerLibrary } from '../src/ui/diagram/MermaidWorkerLibrary.ts';
import type {
  MermaidWorkerRenderRequest,
  MermaidWorkerResponse,
} from '../src/ui/diagram/MermaidWorkerProtocol.ts';

/** 假 Worker：记录构造/发送，允许测试主动触发消息、错误或发送异常。 */
class FakeWorkerTransport {
  public static instances: FakeWorkerTransport[] = [];
  public static nextPostMessageError: Error | undefined;
  public readonly url: string;
  public readonly options: WorkerOptions | undefined;
  public readonly posted: unknown[] = [];
  public onmessage: ((event: MessageEvent<MermaidWorkerResponse>) => void) | null = null;
  public onerror: ((event: ErrorEvent) => void) | null = null;
  public onmessageerror: (() => void) | null = null;
  public terminated = false;

  /**
   * @param url Worker 地址
   * @param options Worker 构造选项
   */
  public constructor(url: URL | string, options?: WorkerOptions) {
    this.url = String(url);
    this.options = options;
    FakeWorkerTransport.instances.push(this);
  }

  /**
   * 记录发送；按夹具配置可抛出异常。
   * @param message 发送消息
   */
  public postMessage(message: unknown): void {
    const failure = FakeWorkerTransport.nextPostMessageError;
    FakeWorkerTransport.nextPostMessageError = undefined;
    if (failure !== undefined) throw failure;
    this.posted.push(message);
  }

  /** @returns 无 */
  public terminate(): void {
    this.terminated = true;
  }

  /**
   * 触发 Worker 响应消息。
   * @param response 响应
   */
  public emitMessage(response: MermaidWorkerResponse): void {
    this.onmessage?.({ data: response } as MessageEvent<MermaidWorkerResponse>);
  }

  /**
   * 触发 Worker error 事件。
   * @param message 错误消息
   */
  public emitError(message: string): void {
    this.onerror?.({ message } as ErrorEvent);
  }

  /** 触发 Worker messageerror 事件。 */
  public emitMessageError(): void {
    this.onmessageerror?.();
  }
}

/** 安装假 Worker 并清空上一用例实例。 */
function installFakeWorker(): void {
  FakeWorkerTransport.instances = [];
  FakeWorkerTransport.nextPostMessageError = undefined;
  vi.stubGlobal('Worker', FakeWorkerTransport);
}

/**
 * 取首个发送请求。
 * @param worker 假 Worker
 * @returns 渲染请求
 */
function firstRequest(worker: FakeWorkerTransport): MermaidWorkerRenderRequest {
  const request = worker.posted[0] as MermaidWorkerRenderRequest | undefined;
  assert.ok(request !== undefined, 'Worker 未收到渲染请求');
  return request;
}

/**
 * 断言 Promise 以指定机读错误码失败。
 * @param promise 待结算 Promise
 * @param code 期望错误码
 */
async function expectCode(promise: Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.equal((error as { readonly code?: string }).code, code);
    return true;
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  FakeWorkerTransport.instances = [];
  FakeWorkerTransport.nextPostMessageError = undefined;
});

test('Worker 往返：首次 render 惰性创建 ES module Worker，并按 id 结算 SVG', async () => {
  installFakeWorker();
  const library = new MermaidWorkerLibrary();
  const api = await library.load();
  const options: SvgRenderOptions = {};
  const promise = api.render('ignored-id', 'flowchart TD\n  A --> B', options);
  assert.equal(FakeWorkerTransport.instances.length, 1);
  const worker = FakeWorkerTransport.instances[0];
  assert.ok(worker !== undefined);
  assert.match(worker.url, /MermaidWorker\.ts$/u);
  assert.equal(worker.options?.type, 'module');
  const request = firstRequest(worker);
  assert.equal(request.source, 'flowchart TD\n  A --> B');
  worker.emitMessage({ id: request.id, ok: true, svg: '<svg/>' });
  assert.deepEqual(await promise, { svg: '<svg/>' });
});

test('LOAD_FAILED：主线程回收 Worker，下一次 render 使用新实例', async () => {
  installFakeWorker();
  const api = await new MermaidWorkerLibrary().load();
  const first = api.render('id-1', 'source-1', {});
  const worker = FakeWorkerTransport.instances[0];
  assert.ok(worker !== undefined);
  worker.emitMessage({
    id: firstRequest(worker).id,
    ok: false,
    error: { code: 'LOAD_FAILED', message: 'chunk failed' },
  });
  await expectCode(first, 'LOAD_FAILED');
  assert.equal(worker.terminated, true, '加载失败后必须终止被模块缓存污染的 Worker');
  assert.equal(worker.onmessage, null, '终止前应摘掉旧 Worker 回调');

  const second = api.render('id-2', 'source-2', {});
  assert.equal(FakeWorkerTransport.instances.length, 2, '重试必须新建 Worker');
  const retryWorker = FakeWorkerTransport.instances[1];
  assert.ok(retryWorker !== undefined);
  retryWorker.emitMessage({ id: firstRequest(retryWorker).id, ok: true, svg: '<svg id="retry"/>' });
  assert.deepEqual(await second, { svg: '<svg id="retry"/>' });
});

test('传输与生命周期故障：onerror / onmessageerror / postMessage 抛错均拒绝挂起请求并重建', async () => {
  installFakeWorker();
  const api = await new MermaidWorkerLibrary().load();

  const first = api.render('id-1', 'source-1', {});
  const crashed = FakeWorkerTransport.instances[0];
  assert.ok(crashed !== undefined);
  crashed.emitError('worker crash');
  await expectCode(first, 'LOAD_FAILED');
  assert.equal(crashed.terminated, true);

  const second = api.render('id-2', 'source-2', {});
  const corrupt = FakeWorkerTransport.instances[1];
  assert.ok(corrupt !== undefined);
  corrupt.emitMessageError();
  await expectCode(second, 'LOAD_FAILED');
  assert.equal(corrupt.terminated, true);

  FakeWorkerTransport.nextPostMessageError = new Error('port closed');
  const third = api.render('id-3', 'source-3', {});
  const closed = FakeWorkerTransport.instances[2];
  assert.ok(closed !== undefined);
  await expectCode(third, 'LOAD_FAILED');
  assert.equal(closed.terminated, true, 'postMessage 失败也必须回收旧实例');
  assert.equal(FakeWorkerTransport.instances.length, 3, '三次失败渲染各创建一个 Worker');

  const fourth = api.render('id-4', 'source-4', {});
  assert.equal(FakeWorkerTransport.instances.length, 4);
  const healthy = FakeWorkerTransport.instances[3];
  assert.ok(healthy !== undefined);
  healthy.emitMessage({ id: firstRequest(healthy).id, ok: true, svg: '<svg/>' });
  assert.deepEqual(await fourth, { svg: '<svg/>' });
});

test('取消：在途请求终止 Worker 并立即以 CANCELLED 失败，下一次 render 重建并成功', async () => {
  installFakeWorker();
  const api = await new MermaidWorkerLibrary().load();
  const alreadyAborted = new AbortController();
  alreadyAborted.abort();
  await expectCode(api.render('id-0', 'source-0', {}, alreadyAborted.signal), 'CANCELLED');
  assert.equal(FakeWorkerTransport.instances.length, 0, '已取消请求不应创建 Worker');

  const controller = new AbortController();
  const inFlight = api.render('id-1', 'source-1', {}, controller.signal);
  const first = FakeWorkerTransport.instances[0];
  assert.ok(first !== undefined);
  controller.abort();
  await expectCode(inFlight, 'CANCELLED');
  assert.equal(first.terminated, true, '同步布局无法撤回，必须终止 Worker 释放串行队列');

  const retry = api.render('id-2', 'source-2', {});
  assert.equal(FakeWorkerTransport.instances.length, 2);
  const second = FakeWorkerTransport.instances[1];
  assert.ok(second !== undefined);
  second.emitMessage({ id: firstRequest(second).id, ok: true, svg: '<svg id="after-cancel"/>' });
  assert.deepEqual(await retry, { svg: '<svg id="after-cancel"/>' });
});
