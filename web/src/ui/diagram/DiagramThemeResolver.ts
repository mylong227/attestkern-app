import { paletteOf } from '../theme/Palette.ts';

/** 当前主题快照（给 Mermaid 与 srcdoc 使用；所有值来自受信 CSS token）。 */
export interface DiagramTheme {
  /** 主题缓存键：任一颜色/字体变化都会变。 */
  readonly key: string;
  /** 文档明暗模式；Mermaid base 主题据 darkMode 选择暗色变量派生。 */
  readonly mode: 'dark' | 'light';
  readonly background: string;
  readonly surface: string;
  readonly text: string;
  readonly muted: string;
  readonly line: string;
  readonly accent: string;
  readonly accentText: string;
  readonly fontFamily: string;
}

/** CSS token 读取面（测试注入，避免依赖真实浏览器）。 */
export interface DiagramTokenReader {
  /**
   * 读取一个 CSS 自定义属性。
   * @param name 属性名（如 --panel）
   * @returns 计算值；不可用返回空串
   */
  read(name: string): string;
}

/** 把当前主题 CSS token 解析成 Mermaid/srcdoc 可用的主题对象。 */
export class DiagramThemeResolver {
  /** 无 CSS token 可用时的中性字体兜底。 */
  private static readonly FALLBACK_FONT_FAMILY = 'sans-serif';

  /** @param tokens CSS token 读取器（构造注入） */
  public constructor(private readonly tokens: DiagramTokenReader) {}

  /**
   * 解析当前主题。颜色缺省回落到 Palette（唯一的 TS 侧颜色事实源，不写 hex）。
   * @returns 主题快照
   */
  public resolve(): DiagramTheme {
    const mode = DiagramThemeResolver.currentMode();
    const fallback = paletteOf(mode);
    const background = this.tokens.read('--panel') || fallback.panel;
    const surface = this.tokens.read('--panel-2') || fallback.panel2;
    const text = this.tokens.read('--text') || fallback.text;
    const muted = this.tokens.read('--dim') || fallback.dim;
    const line = this.tokens.read('--border') || fallback.border;
    const accent = this.tokens.read('--accent') || fallback.accent;
    const accentText = this.tokens.read('--ink-fg') || fallback.inkFg;
    const fontFamily = this.tokens.read('--font-sans') || DiagramThemeResolver.FALLBACK_FONT_FAMILY;
    return {
      key: [mode, background, surface, text, muted, line, accent, accentText, fontFamily].join('\u0000'),
      mode,
      background,
      surface,
      text,
      muted,
      line,
      accent,
      accentText,
      fontFamily,
    };
  }

  /**
   * 当前文档明暗模式。
   * @returns light 或 dark；无 DOM 的测试环境按 dark 处理
   */
  private static currentMode(): 'dark' | 'light' {
    if (typeof document === 'undefined') return 'dark';
    return document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
  }
}
