import type { SvgRenderOptions } from '@mermaid-js/mermaid-base';
import type { MermaidLibrary, MermaidRenderApi } from './MermaidBundleLoader.ts';
import type {
  MermaidWorkerError,
  MermaidWorkerRenderRequest,
  MermaidWorkerResponse,
} from './MermaidWorkerProtocol.ts';

/** Worker 挂起请求的结算函数。 */
interface PendingRender {
  resolve(svg: string): void;
  reject(reason: unknown): void;
  cleanup(): void;
}

const RENDER_CANCELLED_MESSAGE = 'Mermaid render cancelled';

/** Mermaid 渲染的 Web Worker 客户端：主线程只发主题配置与源码，不在主窗口解析/布局。 */
export class MermaidWorkerLibrary implements MermaidLibrary {
  private worker: Worker | undefined;
  private nextId = 0;
  private readonly pending = new Map<number, PendingRender>();
  private readonly api: MermaidRenderApi = {
    render: (_id, text, options, signal) => this.renderInWorker(text, options, signal),
  };

  /**
   * 返回最小渲染 API（Worker 在首次 render 时创建，避免仅导入模块就启动）。
   * @returns Mermaid 渲染 API
   */
  public load(): Promise<MermaidRenderApi> {
    return Promise.resolve(this.api);
  }

  /**
   * 把不可序列化的错误信息还原成 Error（保留 code/shortMessage 供 MermaidRenderer 分类）。
   * @param detail Worker 错误对象
   * @returns 带 code/shortMessage 的 Error
   */
  private static errorOf(detail: MermaidWorkerError): Error {
    const error = new Error(detail.message);
    if (detail.code !== undefined) Object.assign(error, { code: detail.code });
    if (detail.shortMessage !== undefined) Object.assign(error, { shortMessage: detail.shortMessage });
    return error;
  }

  /**
   * 发送一条渲染请求并等待 Worker 返回 SVG 或错误。
   * @param text Mermaid 源文本
   * @param options 单次渲染配置（含主题与 limits）
   * @param signal 可选取消信号；在途请求取消时会终止 Worker（同步计算无法从消息队列中撤回）
   * @returns SVG 字符串；Worker 失败/加载失败时 reject
   */
  private renderInWorker(
    text: string,
    options: SvgRenderOptions,
    signal?: AbortSignal,
  ): Promise<{ readonly svg: string }> {
    if (signal?.aborted === true) {
      return Promise.reject(
        MermaidWorkerLibrary.errorOf({ code: 'CANCELLED', message: RENDER_CANCELLED_MESSAGE }),
      );
    }
    if (typeof Worker !== 'function') {
      return Promise.reject(
        MermaidWorkerLibrary.errorOf({ code: 'LOAD_FAILED', message: 'Mermaid worker is unavailable' }),
      );
    }
    let worker: Worker;
    try {
      worker = this.ensureWorker();
    } catch (error: unknown) {
      return Promise.reject(MermaidWorkerLibrary.errorOf({
        code: 'LOAD_FAILED',
        message: error instanceof Error ? error.message : 'Mermaid worker could not be created',
      }));
    }
    return new Promise<{ readonly svg: string }>((resolve, reject) => {
      const id = ++this.nextId;
      const pending: PendingRender = {
        resolve: (svg) => {
          pending.cleanup();
          resolve({ svg });
        },
        reject: (reason) => {
          pending.cleanup();
          reject(reason);
        },
        cleanup: () => {},
      };
      if (signal !== undefined) {
        const onAbort = (): void => {
          const active = this.pending.get(id);
          if (active === undefined) return;
          this.pending.delete(id);
          const detail: MermaidWorkerError = { code: 'CANCELLED', message: RENDER_CANCELLED_MESSAGE };
          active.reject(MermaidWorkerLibrary.errorOf(detail));
          this.discardWorker(detail);
        };
        pending.cleanup = () => signal.removeEventListener('abort', onAbort);
        signal.addEventListener('abort', onAbort, { once: true });
      }
      this.pending.set(id, pending);
      const request: MermaidWorkerRenderRequest = { id, source: text, config: options.config };
      try {
        worker.postMessage(request);
      } catch (error: unknown) {
        // structured clone 失败或端口已关闭：清理挂起项并按加载失败处理，避免泄漏与永久悬挂。
        this.pending.delete(id);
        const detail: MermaidWorkerError = {
          code: 'LOAD_FAILED',
          message: error instanceof Error ? error.message : 'Mermaid worker postMessage failed',
        };
        pending.reject(MermaidWorkerLibrary.errorOf(detail));
        this.discardWorker(detail);
      }
    });
  }

  /**
   * 惰性创建并绑定 Worker；已有则复用。
   * @returns Web Worker
   */
  private ensureWorker(): Worker {
    if (this.worker !== undefined) return this.worker;
    const worker = new Worker(new URL('./MermaidWorker.ts', import.meta.url), {
      type: 'module',
      name: 'attestkern-mermaid',
    });
    worker.onmessage = (event: MessageEvent<MermaidWorkerResponse>): void => {
      this.onMessage(event.data);
    };
    worker.onerror = (event: ErrorEvent): void => {
      this.failWorker(new Error(event.message || 'Mermaid worker execution failed'));
    };
    worker.onmessageerror = (): void => {
      this.failWorker(new Error('Mermaid worker message could not be deserialized'));
    };
    this.worker = worker;
    return worker;
  }

  /**
   * 结算 Worker 响应。
   * @param response Worker 响应
   * @returns 无
   */
  private onMessage(response: MermaidWorkerResponse): void {
    const pending = this.pending.get(response.id);
    if (pending === undefined) return;
    this.pending.delete(response.id);
    if (response.ok) {
      pending.resolve(response.svg);
      return;
    }
    pending.reject(MermaidWorkerLibrary.errorOf(response.error));
    if (response.error.code === 'LOAD_FAILED') {
      // 浏览器会在 Worker realm 的模块映射中缓存失败的 chunk 请求；不回收则重试永远打不出去。
      this.discardWorker(response.error);
    }
  }

  /**
   * Worker 异常：拒绝全部未决请求并终止该实例，下次 render 重新创建 Worker。
   * @param error 失败原因
   * @returns 无
   */
  private failWorker(error: Error): void {
    this.discardWorker({ code: 'LOAD_FAILED', message: error.message });
  }

  /**
   * 终止当前 Worker 并拒绝其余挂起请求；下一次 render 会重新创建 Worker 与新模块映射。
   * @param detail 失败信息
   * @returns 无
   */
  private discardWorker(detail: MermaidWorkerError): void {
    const failure = MermaidWorkerLibrary.errorOf(detail);
    for (const pending of this.pending.values()) pending.reject(failure);
    this.pending.clear();
    const worker = this.worker;
    if (worker !== undefined) {
      // 先摘掉回调再终止，避免旧 Worker 的迟到 error/message 事件影响重建后的新实例。
      worker.onmessage = null;
      worker.onerror = null;
      worker.onmessageerror = null;
      worker.terminate();
    }
    this.worker = undefined;
  }
}
