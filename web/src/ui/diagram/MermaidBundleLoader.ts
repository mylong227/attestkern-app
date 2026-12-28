import type { FirstPartyDiagramLoader, SvgRenderOptions } from '@mermaid-js/mermaid-base';

/** 渲染器实际使用的最小 Mermaid API。 */
export interface MermaidRenderApi {
  /**
   * 渲染一张图。
   * @param id 根 SVG id（唯一）
   * @param text Mermaid 源文本
   * @param options 单次渲染配置（含 config/limits）
   * @param signal 可选取消信号；Worker 客户端会据此终止在途渲染，原生 Mermaid API 忽略此参数
   * @returns 至少包含 svg 字符串
   */
  render(
    id: string,
    text: string,
    options: SvgRenderOptions,
    signal?: AbortSignal,
  ): Promise<{ readonly svg: string }>;
}

/** 渲染器依赖的库加载面（测试可注入 fake）。 */
export interface MermaidLibrary {
  /**
   * 加载并登记图型。
   * @returns 可渲染的最小 API；失败时 reject
   */
  load(): Promise<MermaidRenderApi>;
}

const DIAGRAM_LOAD_FAILURE_NAME = 'MermaidDiagramLoadError';
const DIAGRAM_LOAD_FAILURE_MESSAGE_PREFIX = 'Mermaid diagram chunk failed to load';

/**
 * 把图型分块加载失败包装成可识别的错误；Mermaid 会将其包成 INTERNAL，但保留 cause 与 message。
 * @param id 图型 id
 * @param importer 动态 import 函数
 * @returns 失败时带统一标记的加载函数
 */
function taggedDiagramLoader(
  id: string,
  importer: () => Promise<{ readonly default: unknown }>,
): () => Promise<unknown> {
  return async () => {
    try {
      return (await importer()).default;
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : String(error);
      const failure = new Error(`${DIAGRAM_LOAD_FAILURE_MESSAGE_PREFIX} (${id}): ${detail}`);
      failure.name = DIAGRAM_LOAD_FAILURE_NAME;
      throw failure;
    }
  };
}

/**
 * 判断异常链中是否包含图型分块加载失败（用于让主线程回收被浏览器模块缓存污染的 Worker）。
 * @param error 抛出值
 * @returns 属于分块加载失败返回 true
 */
export function isDiagramLoadFailure(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current = error;
  while (typeof current === 'object' && current !== null && !seen.has(current)) {
    seen.add(current);
    const record = current as { readonly name?: unknown; readonly message?: unknown; readonly cause?: unknown };
    if (record.name === DIAGRAM_LOAD_FAILURE_NAME) return true;
    if (
      typeof record.message === 'string' &&
      record.message.startsWith(DIAGRAM_LOAD_FAILURE_MESSAGE_PREFIX)
    ) return true;
    current = record.cause;
  }
  return false;
}

/** 需支持的图型：flowchart/sequence/state/class/er；新增图型只加一行并安装对应包。 */
const DIAGRAM_LOADERS: readonly FirstPartyDiagramLoader[] = [
  {
    id: 'flowchart',
    loader: taggedDiagramLoader('flowchart', () => import('@mermaid-js/diagram-flowchart')),
  },
  {
    id: 'sequence',
    loader: taggedDiagramLoader('sequence', () => import('@mermaid-js/diagram-sequence')),
  },
  {
    id: 'state',
    loader: taggedDiagramLoader('state', () => import('@mermaid-js/diagram-state')),
  },
  {
    id: 'class',
    loader: taggedDiagramLoader('class', () => import('@mermaid-js/diagram-class')),
  },
  {
    id: 'er',
    loader: taggedDiagramLoader('er', () => import('@mermaid-js/diagram-er')),
  },
];

/** 动态加载 Mermaid base 并登记懒加载图型；base 加载失败后可重试。 */
export class MermaidBundleLoader implements MermaidLibrary {
  private pending: Promise<MermaidRenderApi> | undefined;

  /** @returns 已完成 registerPlugins 的最小渲染 API */
  public async load(): Promise<MermaidRenderApi> {
    if (this.pending === undefined) {
      this.pending = this.create().catch((error: unknown) => {
        this.pending = undefined;
        throw error;
      });
    }
    return this.pending;
  }

  /** @returns 第一次加载完成的 API；registerPlugins 只登记 loader，具体图型首次渲染才下载 */
  private async create(): Promise<MermaidRenderApi> {
    const module = await import('@mermaid-js/mermaid-base');
    const api = module.default;
    await api.registerPlugins(DIAGRAM_LOADERS);
    return api as unknown as MermaidRenderApi;
  }
}
