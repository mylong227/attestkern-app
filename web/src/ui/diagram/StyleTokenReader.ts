import type { DiagramTokenReader } from './DiagramThemeResolver.ts';

/** 从 <html> 的计算样式读取 token 的生产实现。 */
export class StyleTokenReader implements DiagramTokenReader {
  /**
   * 读取一个 CSS 自定义属性。
   * @param name 属性名
   * @returns 计算值或空串
   */
  public read(name: string): string {
    if (typeof document === 'undefined') return '';
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }
}
