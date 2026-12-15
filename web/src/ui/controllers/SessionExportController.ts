// 会话导出 / 分享控制器（P2-8 从 AppController 拆出，2026-12-14）。
// 职责单一：把当前会话 / 轨迹整理为 Markdown 并触发浏览器下载、复制会话深链。
// AppController 保留薄转发（行为与旧版逐字节等价），宿主注入状态读取与 toast 出口。

import { errorMessageOf } from '../../core/ErrorText.ts';
import { ClipboardCopier } from '../models/ClipboardCopier.ts';
import { SessionTranscript } from '../models/SessionTranscript.ts';
import { TraceTranscript } from '../models/TraceTranscript.ts';
import type { TraceRow } from '../models/TraceFilter.ts';
import type { ThreadEvent } from '../../types/Models.ts';
import type { SessionEntry } from '../Shared.ts';
import { t } from '../i18n/I18n.ts';
import type { ToastKind } from '@attestkern/app-contracts';

/** 导出宿主：AppController 注入的最小依赖面。 */
export interface ExportHost {
  /** 当前会话事件流。 */
  readonly events: readonly ThreadEvent[];
  /** 会话列表（取当前会话标题用）。 */
  readonly sessions: readonly SessionEntry[];
  /** 当前会话 id。 */
  readonly currentThreadId: string | null;
  /** 历史是否还有更多（导出标注 partial）。 */
  readonly historyHasMore: boolean;
  /** 用户提示出口。 */
  readonly toast: (message: string, kind?: ToastKind) => void;
}

/** 会话导出与深链分享（唯一职责：导出/复制，不承载流路由或状态机）。 */
export class SessionExportController {
  public constructor(private readonly host: ExportHost) {}

  /**
   * 复制当前会话的深链（不带一次性 token；同机同浏览器凭 cookie 可直接打开）。
   * @returns 无
   */
  public copySessionLink(): void {
    const threadId = this.host.currentThreadId;
    if (threadId === null || threadId === '') {
      this.host.toast(t('还没有可分享的会话'), 'info');
      return;
    }
    const base = typeof location === 'undefined' ? '' : location.href.split('#')[0] ?? '';
    const link = base + '#thread=' + encodeURIComponent(threadId);
    void ClipboardCopier.copy(link).then((ok) => {
      this.host.toast(ok ? t('已复制会话链接') : t('复制失败，请检查剪贴板权限'), ok ? 'ok' : 'err');
    });
  }

  /**
   * 把当前已加载的会话导出为 Markdown 文件（浏览器下载；不写服务端）。
   * @returns 无
   */
  public exportSession(): void {
    if (this.host.events.length === 0) {
      this.host.toast(t('当前会话还没有可导出的内容'), 'info');
      return;
    }
    const entry = this.host.sessions.find((session) => session.id === this.host.currentThreadId);
    const title = entry !== undefined ? entry.label : '';
    const now = Date.now();
    const body = SessionTranscript.markdown(this.host.events, {
      title,
      now,
      partial: this.host.historyHasMore,
    });
    this.downloadText(SessionTranscript.filename(title, now), body, 'text/markdown;charset=utf-8');
    this.host.toast(t('已导出会话 Markdown'));
  }

  /**
   * 导出工具轨迹：把 TraceView 当前筛选后的行整理成 Markdown 下载。
   * @param rows 筛选后的轨迹行
   * @param options 标题 / 筛选标注
   * @returns 无
   */
  public exportTrace(
    rows: readonly TraceRow[],
    options: { readonly title?: string; readonly filtered?: boolean; readonly filterLabel?: string } = {},
  ): void {
    if (rows.length === 0) {
      this.host.toast(t('当前轨迹没有可导出的行'), 'info');
      return;
    }
    const now = Date.now();
    const body = TraceTranscript.markdown(rows, { ...options, now });
    this.downloadText(TraceTranscript.filename(options.title ?? '', now), body, 'text/markdown;charset=utf-8');
    this.host.toast(t('已导出轨迹 Markdown'));
  }

  /**
   * 浏览器下载一段文本（Blob + 匿名 anchor + 回收 URL）。
   * @param filename 下载文件名
   * @param body 文本内容
   * @param mime MIME 类型
   * @returns 无
   */
  private downloadText(filename: string, body: string, mime: string): void {
    try {
      const blob = new Blob([body], { type: mime });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
    } catch (cause) {
      this.host.toast(t('导出失败：{msg}', { msg: errorMessageOf(cause) }), 'err');
    }
  }
}
