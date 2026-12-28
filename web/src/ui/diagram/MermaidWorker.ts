// 专用 Worker：在独立线程/上下文中执行 Mermaid 解析、布局与 SVG 生成；主线程只负责主题配置与展示。
import { isDiagramLoadFailure, MermaidBundleLoader } from './MermaidBundleLoader.ts';
import type { MermaidRenderApi } from './MermaidBundleLoader.ts';
import type {
  MermaidWorkerError,
  MermaidWorkerRenderRequest,
  MermaidWorkerResponse,
} from './MermaidWorkerProtocol.ts';

/** Worker 作用域最小面（避免为 DOM/WebWorker 双 lib 引入全局类型冲突）。 */
interface WorkerScope {
  onmessage: ((event: MessageEvent<MermaidWorkerRenderRequest>) => void) | null;
  postMessage(message: MermaidWorkerResponse): void;
}

/** 图型加载器在 Worker 生命周期内单例复用，图型包仍按需懒加载。 */
const loader = new MermaidBundleLoader();
const scope = self as unknown as WorkerScope;

/**
 * 取错误的可序列化字段（优先 MermaidError.code/shortMessage）。
 * @param error 抛出值
 * @param forcedCode 可选强制错误码（如 LOAD_FAILED）
 * @returns Worker 可传回的错误对象
 */
function errorPayload(error: unknown, forcedCode?: string): MermaidWorkerError {
  const record = typeof error === 'object' && error !== null
    ? (error as { code?: unknown; shortMessage?: unknown; message?: unknown })
    : undefined;
  const code = forcedCode ?? (typeof record?.code === 'string' ? record.code : '');
  const shortMessage = typeof record?.shortMessage === 'string' ? record.shortMessage : '';
  const message = typeof record?.message === 'string'
    ? record.message
    : error instanceof Error
      ? error.message
      : String(error);
  return {
    ...(code === '' ? {} : { code }),
    ...(shortMessage === '' ? {} : { shortMessage }),
    message,
  };
}

/**
 * 处理一条渲染请求；加载 base 与图型失败归一为 LOAD_FAILED。
 * @param request 渲染请求
 * @returns 无（结果通过 postMessage 返回）
 */
async function handleRequest(request: MermaidWorkerRenderRequest): Promise<void> {
  let api: MermaidRenderApi;
  try {
    api = await loader.load();
  } catch (error: unknown) {
    scope.postMessage({ id: request.id, ok: false, error: errorPayload(error, 'LOAD_FAILED') });
    return;
  }
  try {
    const result = await api.render(`attestkern-worker-${String(request.id)}`, request.source, {
      config: request.config,
    });
    scope.postMessage({ id: request.id, ok: true, svg: result.svg });
  } catch (error: unknown) {
    // 图型分块加载失败：统一报 LOAD_FAILED，主线程据此回收 Worker，重试才会重新发起模块请求。
    const code = isDiagramLoadFailure(error) ? 'LOAD_FAILED' : undefined;
    scope.postMessage({ id: request.id, ok: false, error: errorPayload(error, code) });
  }
}

scope.onmessage = (event): void => {
  void handleRequest(event.data);
};
