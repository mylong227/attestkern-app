import * as React from 'react';
import { icon } from '../../kit/Icon.tsx';
import { t } from '../../i18n/I18n.ts';
import { DiagramDocument } from '../../diagram/DiagramDocument.ts';
import { DiagramRuntime } from '../../diagram/DiagramRuntime.ts';
import type { DiagramTheme } from '../../diagram/DiagramThemeResolver.ts';
import type {
  DiagramFailureReason,
  DiagramRenderer,
  DiagramRenderResult,
} from '../../diagram/MermaidRenderer.ts';
import './diagram.css';

/** 预览组件入参。 */
export interface DiagramPaneProps {
  /** Mermaid 源文本。 */
  readonly source: string;
  /** 文件标题/路径（iframe title；调用方用 key 重置组件）。 */
  readonly title: string;
  /** 测试/嵌入可注入；缺省用组合根单例。 */
  readonly renderer?: DiagramRenderer;
  /** 文件读取已被截断；此时不调用渲染器，避免把不完整源文本当成完整草图。 */
  readonly truncated?: boolean;
}

type ViewMode = 'preview' | 'source';

type RenderState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly svg: string; readonly theme: DiagramTheme }
  | { readonly kind: 'error'; readonly reason: DiagramFailureReason; readonly detail: string };

/** 错误详情展示截断（纯展示上限，命名常量）。 */
const DETAIL_MAX_CHARS = 240;

/**
 * 按失败原因生成用户文案（文案键全部走 i18n）。
 * @param reason 机读原因
 * @returns 可显示文案
 */
function failureTextOf(reason: DiagramFailureReason): string {
  switch (reason) {
    case 'empty':
      return t('草图为空');
    case 'too_large':
      return t('草图源码超过渲染上限，请查看源码');
    case 'load_failed':
      return t('草图渲染组件加载失败，请重试或查看源码');
    case 'unsupported_diagram':
      return t('暂不支持该草图类型，请查看源码');
    case 'cancelled':
      return t('草图渲染已取消');
    case 'truncated':
      return t('文件已截断，无法完整渲染草图，请查看源码');
    case 'render_failed':
      return t('草图渲染失败');
  }
}

/**
 * 截断技术详情（只影响显示，不改源文本）。
 * @param detail 原始单行摘要
 * @returns 展示文本
 */
function detailTextOf(detail: string): string {
  return detail.length > DETAIL_MAX_CHARS ? detail.slice(0, DETAIL_MAX_CHARS) + '…' : detail;
}

/**
 * 草图预览面板：Mermaid 出图 / 源码切换 / 加载与错误态 / 主题跟随。
 * @param props 源文本、标题与可选渲染器
 * @returns 面板元素
 */
export function DiagramPane(props: DiagramPaneProps): ReactElement {
  const renderer = props.renderer ?? DiagramRuntime.defaultRenderer();
  const [mode, setMode] = React.useState<ViewMode>('preview');
  const [retryToken, setRetryToken] = React.useState(0);
  const [themeRevision, setThemeRevision] = React.useState(0);
  const [state, setState] = React.useState<RenderState>(() =>
    (props.truncated === true
      ? { kind: 'error', reason: 'truncated', detail: '' }
      : { kind: 'loading' }),
  );

  React.useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return undefined;
    const observer = new MutationObserver(() => setThemeRevision((value) => value + 1));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-scheme'],
    });
    return () => observer.disconnect();
  }, []);

  React.useEffect(() => {
    if (props.truncated === true) {
      setState({ kind: 'error', reason: 'truncated', detail: '' });
      return undefined;
    }
    let cancelled = false;
    const controller = new AbortController();
    setState({ kind: 'loading' });
    void renderer.render({ source: props.source, signal: controller.signal }).then((result: DiagramRenderResult) => {
      if (cancelled) return;
      setState(
        result.ok
          ? { kind: 'ready', svg: result.svg, theme: result.theme }
          : { kind: 'error', reason: result.reason, detail: result.detail },
      );
    }, () => {
      // 渲染实现承诺不 reject；仍兜底到可读错误态，避免注入实现违约时出现未处理 rejection。
      if (cancelled) return;
      setState({ kind: 'error', reason: 'render_failed', detail: '' });
    });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [renderer, props.source, props.truncated, themeRevision, retryToken]);

  return (
    <div className="diagram-pane">
      <div className="diagram-toolbar">
        <button
          type="button"
          aria-pressed={mode === 'preview'}
          onClick={() => setMode('preview')}
        >
          {t('预览')}
        </button>
        <button
          type="button"
          aria-pressed={mode === 'source'}
          onClick={() => setMode('source')}
        >
          {t('源码')}
        </button>
      </div>
      <div className="diagram-surface">
        {mode === 'source' ? (
          <pre className="diagram-source" spellCheck={false}>{props.source}</pre>
        ) : state.kind === 'loading' ? (
          <div className="diagram-status" role="status" aria-busy="true">{t('正在渲染草图…')}</div>
        ) : state.kind === 'error' ? (
          <div className="diagram-error" role="alert">
            <div className="diagram-error-title">
              {icon('alert', { size: 14 })} {failureTextOf(state.reason)}
            </div>
            {state.detail === '' ? null : (
              <pre className="diagram-error-detail">{detailTextOf(state.detail)}</pre>
            )}
            <div className="diagram-error-actions">
              <button type="button" onClick={() => setMode('source')}>{t('查看源码')}</button>
              {state.reason === 'truncated' ? null : (
                <button type="button" onClick={() => setRetryToken((value) => value + 1)}>{t('重试')}</button>
              )}
            </div>
          </div>
        ) : (
          <iframe
            className="diagram-frame"
            title={t('草图预览：{title}', { title: props.title })}
            sandbox=""
            referrerPolicy="no-referrer"
            srcDoc={DiagramDocument.forSvg(state.svg, state.theme)}
          />
        )}
      </div>
    </div>
  );
}
