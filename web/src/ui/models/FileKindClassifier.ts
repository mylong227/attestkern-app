// 文件类型判定：决定文件预览走「语法高亮 / markdown / Mermaid / SVG / 位图 / 纯文本」哪条分支。
// 纯静态逻辑、零 React 依赖，便于在 node 环境直接单测。

import { languageOfPath } from './FileLanguageMap.ts';

/** 右栏文件预览类型（唯一判定口径）。 */
export type FilePreviewKind = 'code' | 'markdown' | 'mermaid' | 'svg' | 'image' | 'plain';

/** 需要语法高亮的语言集合（json 也算代码类）。 */
const CODE_LANGS: ReadonlySet<string> = new Set([
  'js',
  'jsx',
  'ts',
  'tsx',
  'css',
  'html',
  'sh',
  'py',
  'rs',
  'go',
  'sql',
  'java',
  'json',
]);

/** Markdown 语言标识集合。 */
const MD_LANGS: ReadonlySet<string> = new Set(['md', 'markdown']);

/** Mermaid 语言标识集合（包含 Highlight.langOf 的输出与用户直接传入的语言 id）。 */
const MERMAID_LANGS: ReadonlySet<string> = new Set(['mermaid', 'mmd']);

/** SVG 语言标识集合。 */
const SVG_LANGS: ReadonlySet<string> = new Set(['svg']);

/** 位图扩展名（不含 SVG：SVG 走文本 + 沙箱渲染）。 */
const RASTER_EXTENSIONS: readonly string[] = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.avif', '.ico'];

/** 文件种类分类器。 */
export class FileKindClassifier {
  /** 是否代码类（走语法高亮）。未知语言一律否（fail-closed 到纯文本，不出错）。 */
  public static isCode(lang: string | undefined): boolean {
    return typeof lang === 'string' && CODE_LANGS.has(lang.toLowerCase());
  }

  /** 是否 markdown（走渲染器）。 */
  public static isMarkdown(lang: string | undefined): boolean {
    return typeof lang === 'string' && MD_LANGS.has(lang.toLowerCase());
  }

  /**
   * 是否是可在浏览器里预览的网页（HTML 文件）。
   *
   * 入参既接受语言 id（`html`）也接受路径（`site/index.html`）——文件视图的 `lang` 由
   * `langOf(path)` 推断，两条调用路径必须给出同一结论，故在同一个判定里都认。
   * @param langOrPath 语言 id 或文件路径
   * @returns HTML/HTM/XHTML 时为 true
   */
  public static isWebPage(langOrPath: string | undefined): boolean {
    if (typeof langOrPath !== 'string' || langOrPath === '') return false;
    const text = langOrPath.toLowerCase();
    return text === 'html' || text === 'htm' || text === 'xhtml' || /\.(?:html?|xhtml)$/u.test(text);
  }

  /**
   * 是否为 Mermaid 草图（接受语言 id 或文件路径）。
   * @param langOrPath 语言 id / 文件路径
   * @returns 命中返回 true
   */
  public static isMermaid(langOrPath: string | undefined): boolean {
    const text = FileKindClassifier.normalize(langOrPath);
    return MERMAID_LANGS.has(text) || text.endsWith('.mmd');
  }

  /**
   * 是否为 SVG 草图（接受语言 id 或文件路径）。
   * @param langOrPath 语言 id / 文件路径
   * @returns 命中返回 true
   */
  public static isSvg(langOrPath: string | undefined): boolean {
    const text = FileKindClassifier.normalize(langOrPath);
    return SVG_LANGS.has(text) || text.endsWith('.svg');
  }

  /**
   * 是否为可直接用 <img> 展示的位图（不含 SVG）。
   * @param langOrPath 语言 id / 文件路径
   * @returns 命中返回 true
   */
  public static isRasterImage(langOrPath: string | undefined): boolean {
    const text = FileKindClassifier.normalize(langOrPath);
    return RASTER_EXTENSIONS.some((extension) => text.endsWith(extension));
  }

  /**
   * 预览类型唯一判定：先识别专用渲染类型，再回退原有代码/Markdown/纯文本分类。
   * @param langOrPath 语言 id / 文件路径
   * @returns 预览类型
   */
  public static previewKindOf(langOrPath: string | undefined): FilePreviewKind {
    if (FileKindClassifier.isMermaid(langOrPath)) return 'mermaid';
    if (FileKindClassifier.isSvg(langOrPath)) return 'svg';
    if (FileKindClassifier.isRasterImage(langOrPath)) return 'image';
    const text = FileKindClassifier.normalize(langOrPath);
    const pathLanguage = languageOfPath(text);
    if (FileKindClassifier.isCode(text) || FileKindClassifier.isCode(pathLanguage)) return 'code';
    if (FileKindClassifier.isMarkdown(text) || FileKindClassifier.isMarkdown(pathLanguage)) return 'markdown';
    return 'plain';
  }

  /** 明确分类：三选一，未知归 plain。 */
  public static classify(lang: string | undefined): 'code' | 'markdown' | 'plain' {
    if (FileKindClassifier.isCode(lang)) return 'code';
    if (FileKindClassifier.isMarkdown(lang)) return 'markdown';
    return 'plain';
  }

  /**
   * 归一化输入：非字符串/空串安全返回空串；只做 trim + 小写，不把文件路径按 URL 规则截断。
   * @param langOrPath 原始输入
   * @returns 归一化文本
   */
  private static normalize(langOrPath: string | undefined): string {
    if (typeof langOrPath !== 'string') return '';
    return langOrPath.trim().toLowerCase();
  }
}
