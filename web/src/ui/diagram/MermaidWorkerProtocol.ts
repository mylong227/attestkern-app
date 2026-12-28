import type { SvgRenderOptions } from '@mermaid-js/mermaid-base';

/** 主线程 → Worker：单次 Mermaid 渲染请求（structured-clone 安全）。 */
export interface MermaidWorkerRenderRequest {
  readonly id: number;
  readonly source: string;
  readonly config: NonNullable<SvgRenderOptions['config']> | undefined;
}

/** Worker → 主线程：可序列化的错误信息（MermaidError 本身不可 structured clone）。 */
export interface MermaidWorkerError {
  readonly code?: string;
  readonly shortMessage?: string;
  readonly message: string;
}

/** Worker → 主线程：渲染响应。 */
export type MermaidWorkerResponse =
  | { readonly id: number; readonly ok: true; readonly svg: string }
  | { readonly id: number; readonly ok: false; readonly error: MermaidWorkerError };
