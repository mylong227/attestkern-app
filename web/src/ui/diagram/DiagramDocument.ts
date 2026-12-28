import type { DiagramTheme } from './DiagramThemeResolver.ts';

/** 把受信主题 + Mermaid SVG 组装为沙箱 iframe 的 srcdoc。 */
export class DiagramDocument {
  /** iframe 内文档内容安全策略：禁止脚本/网络/对象/表单，只允许内联样式与 data 图/字体。 */
  private static readonly CSP =
    "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:";

  private constructor() {}

  /**
   * 生成草图 iframe 文档。
   * @param svg Mermaid（或可信渲染器）生成的 SVG 字符串
   * @param theme 当前主题快照
   * @returns 可赋给 iframe srcDoc 的完整 HTML
   */
  public static forSvg(svg: string, theme: DiagramTheme): string {
    return [
      '<!doctype html><html><head><meta charset="utf-8">',
      `<meta http-equiv="Content-Security-Policy" content="${DiagramDocument.CSP}">`,
      '<meta name="referrer" content="no-referrer">',
      `<style>${DiagramDocument.styleOf(theme)}</style>`,
      '</head><body>',
      svg,
      '</body></html>',
    ].join('');
  }

  /**
   * 生成主题样式。颜色/字体只来自受信 token，不来自草图内容。
   * @param theme 主题快照
   * @returns CSS 文本
   */
  private static styleOf(theme: DiagramTheme): string {
    return [
      'html,body{margin:0;height:100%;}',
      `body{display:flex;align-items:flex-start;justify-content:center;overflow:auto;padding:12px;box-sizing:border-box;background:${theme.background};color:${theme.text};font-family:${theme.fontFamily};}`,
      'svg{max-width:100%;height:auto;display:block;}',
    ].join('');
  }
}
