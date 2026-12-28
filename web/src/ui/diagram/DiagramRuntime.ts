import { UI_TUNABLES } from '../../config/RuntimeConfig.ts';
import { DiagramThemeResolver } from './DiagramThemeResolver.ts';
import { MermaidRenderer } from './MermaidRenderer.ts';
import { MermaidWorkerLibrary } from './MermaidWorkerLibrary.ts';
import { StyleTokenReader } from './StyleTokenReader.ts';

/** 组合根：整个页面共享一个默认渲染器（首次取用时构造，不在组件 effect 内 new）。 */
export class DiagramRuntime {
  private static instance: MermaidRenderer | undefined;

  private constructor() {}

  /**
   * 取得默认渲染器单例。
   * @returns MermaidRenderer 实例
   */
  public static defaultRenderer(): MermaidRenderer {
    if (DiagramRuntime.instance === undefined) {
      DiagramRuntime.instance = new MermaidRenderer(
        new MermaidWorkerLibrary(),
        new DiagramThemeResolver(new StyleTokenReader()),
        {
          maxSourceChars: UI_TUNABLES.diagramMaxSourceChars,
          cacheEntries: UI_TUNABLES.diagramCacheEntries,
          cacheChars: UI_TUNABLES.diagramCacheChars,
        },
      );
    }
    return DiagramRuntime.instance;
  }
}
