import type { SvgRenderOptions } from '@mermaid-js/mermaid-base';
import { DiagramThemeResolver, type DiagramTheme } from './DiagramThemeResolver.ts';
import type { MermaidLibrary, MermaidRenderApi } from './MermaidBundleLoader.ts';

/** 渲染失败原因（机读码，UI 负责翻译文案）。 */
export type DiagramFailureReason =
  | 'empty'
  | 'too_large'
  | 'load_failed'
  | 'unsupported_diagram'
  | 'cancelled'
  | 'truncated'
  | 'render_failed';

/** 渲染输入（只含源文本；标题由组件用于 iframe title，不参与解析）。 */
export interface DiagramRenderInput {
  readonly source: string;
  /** 组件卸载/视图切换时可中止仍在排队的过期渲染。 */
  readonly signal?: AbortSignal | undefined;
}

/** 渲染结果（判别联合）。失败时 detail 为底层单行错误摘要，不做本地化。 */
export type DiagramRenderResult =
  | { readonly ok: true; readonly svg: string; readonly theme: DiagramTheme }
  | { readonly ok: false; readonly reason: DiagramFailureReason; readonly detail: string };

/** 供组件/测试依赖的最小渲染器接口。 */
export interface DiagramRenderer {
  /**
   * 渲染草图源文本。
   * @param input 源文本
   * @returns 成功 SVG + 主题，或失败原因 + 原始详情
   */
  render(input: DiagramRenderInput): Promise<DiagramRenderResult>;
}

/** 渲染器配置（由 UI_TUNABLES 构造，禁止在类内写数字）。 */
export interface MermaidRendererOptions {
  readonly maxSourceChars: number;
  readonly cacheEntries: number;
  readonly cacheChars: number;
}

/** Mermaid 渲染器：限长 → 缓存 → 串行队列 → 调 Mermaid（DOM-less v13）。 */
export class MermaidRenderer implements DiagramRenderer {
  private readonly library: MermaidLibrary;
  private readonly themes: DiagramThemeResolver;
  private readonly options: MermaidRendererOptions;
  /** key = themeKey \0 source；value = 成功 SVG。 */
  private readonly cache = new Map<string, string>();
  private cacheChars = 0;
  /** 串行队尾；永远 resolve（错误已由任务转成结果）。 */
  private tail: Promise<void> = Promise.resolve();
  /** 本次页面运行的渲染序号（只用于唯一 SVG id）。 */
  private sequence = 0;

  /**
   * @param library Mermaid 加载面（构造注入）
   * @param themes 主题解析器（构造注入）
   * @param options 限长/缓存配置（唯一来源 UI_TUNABLES）
   */
  public constructor(
    library: MermaidLibrary,
    themes: DiagramThemeResolver,
    options: MermaidRendererOptions,
  ) {
    this.library = library;
    this.themes = themes;
    this.options = options;
  }

  /**
   * 渲染 Mermaid 源文本；任何解析/加载/限制错误都转成失败结果，不向组件抛异常。
   * @param input 源文本
   * @returns 成功 SVG + 主题，或失败原因 + 原始详情
   */
  public async render(input: DiagramRenderInput): Promise<DiagramRenderResult> {
    if (MermaidRenderer.isAborted(input.signal)) {
      return MermaidRenderer.failure('cancelled', '');
    }
    if (input.source.trim() === '') {
      return { ok: false, reason: 'empty', detail: '' };
    }
    if (input.source.length > this.options.maxSourceChars) {
      return { ok: false, reason: 'too_large', detail: '' };
    }
    const theme = this.themes.resolve();
    const cacheKey = `${theme.key}\u0000${input.source}`;
    const hit = this.readCache(cacheKey);
    if (hit !== undefined) return { ok: true, svg: hit, theme };

    return this.enqueue(async () => {
      if (MermaidRenderer.isAborted(input.signal)) {
        return MermaidRenderer.failure('cancelled', '');
      }
      const raced = this.readCache(cacheKey);
      if (raced !== undefined) return { ok: true, svg: raced, theme };
      let api: MermaidRenderApi;
      try {
        api = await this.library.load();
      } catch (error: unknown) {
        return MermaidRenderer.failure('load_failed', MermaidRenderer.detailOf(error));
      }
      if (MermaidRenderer.isAborted(input.signal)) {
        return MermaidRenderer.failure('cancelled', '');
      }
      const renderId = `attestkern-diagram-${String(++this.sequence)}`;
      try {
        const result = await api.render(renderId, input.source, {
          config: this.buildConfig(theme),
        }, input.signal);
        if (MermaidRenderer.isAborted(input.signal)) {
          return MermaidRenderer.failure('cancelled', '');
        }
        this.writeCache(cacheKey, result.svg);
        return { ok: true, svg: result.svg, theme };
      } catch (error: unknown) {
        return MermaidRenderer.failure(MermaidRenderer.reasonOf(error), MermaidRenderer.detailOf(error));
      }
    });
  }

  /**
   * 把任务排到串行队尾；前一个任务失败不影响后一个。
   * @param task 实际渲染任务
   * @returns 任务结果
   */
  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.tail.then(task);
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /**
   * 读取并刷新 LRU 顺序。
   * @param key 缓存键
   * @returns 命中的 SVG；无命中 undefined
   */
  private readCache(key: string): string | undefined {
    const hit = this.cache.get(key);
    if (hit === undefined) return undefined;
    this.cache.delete(key);
    this.cache.set(key, hit);
    return hit;
  }

  /**
   * 写入有界 LRU 缓存；超过条数或总字符数时淘汰最旧项。
   * @param key 缓存键
   * @param svg 成功 SVG
   * @returns 无
   */
  private writeCache(key: string, svg: string): void {
    const size = key.length + svg.length;
    if (size > this.options.cacheChars) return;
    const previous = this.cache.get(key);
    if (previous !== undefined) {
      this.cacheChars -= key.length + previous.length;
      this.cache.delete(key);
    }
    this.cache.set(key, svg);
    this.cacheChars += size;
    while (
      this.cache.size > this.options.cacheEntries ||
      this.cacheChars > this.options.cacheChars
    ) {
      const oldest = this.cache.keys().next();
      if (oldest.done === true) break;
      const value = this.cache.get(oldest.value) ?? '';
      this.cacheChars -= oldest.value.length + value.length;
      this.cache.delete(oldest.value);
    }
  }

  /**
   * 生成单次渲染的 Mermaid 配置（主题 + 安全 + 资源上限）。
   * @param theme 当前主题
   * @returns Mermaid InitializeConfig（v13 per-call config）
   */
  private buildConfig(theme: DiagramTheme): NonNullable<SvgRenderOptions['config']> {
    return {
      theme: 'base',
      fontFamily: theme.fontFamily,
      themeVariables: {
        darkMode: theme.mode === 'dark',
        background: theme.background,
        primaryColor: theme.surface,
        primaryTextColor: theme.text,
        primaryBorderColor: theme.line,
        lineColor: theme.line,
        textColor: theme.text,
        mainBkg: theme.surface,
        nodeBorder: theme.line,
        secondaryColor: theme.surface,
        tertiaryColor: theme.background,
        clusterBkg: theme.surface,
        clusterBorder: theme.line,
        edgeLabelBackground: theme.background,
        actorBkg: theme.surface,
        actorBorder: theme.line,
        actorTextColor: theme.text,
        actorLineColor: theme.line,
        signalColor: theme.accent,
        signalTextColor: theme.text,
        labelBoxBkgColor: theme.surface,
        labelBoxBorderColor: theme.line,
        labelTextColor: theme.text,
        loopTextColor: theme.text,
        noteBkgColor: theme.surface,
        noteBorderColor: theme.line,
        noteTextColor: theme.text,
        activationBkgColor: theme.surface,
        activationBorderColor: theme.line,
        sequenceNumberColor: theme.accentText,
      },
      securityLevel: 'stricter',
      imageLabels: false,
      startOnLoad: false,
      suppressErrorRendering: true,
      limits: { maxSourceLength: this.options.maxSourceChars },
    };
  }

  /**
   * 构造失败结果。
   * @param reason 机读原因
   * @param detail 底层错误摘要
   * @returns 失败结果
   */
  private static failure(reason: DiagramFailureReason, detail: string): DiagramRenderResult {
    return { ok: false, reason, detail };
  }

  /**
   * 判断渲染请求是否已取消（经方法读取，避免 TypeScript 把属性窄化后拒绝后续重查）。
   * @param signal 取消信号（可选）
   * @returns 已取消返回 true
   */
  private static isAborted(signal: AbortSignal | undefined): boolean {
    return signal?.aborted === true;
  }

  /**
   * 把 MermaidError（或任意异常）映射成机读原因。
   * @param error 抛出值
   * @returns 机读原因
   */
  private static reasonOf(error: unknown): DiagramFailureReason {
    const code = MermaidRenderer.codeOf(error);
    if (code === 'UNSUPPORTED_DIAGRAM') return 'unsupported_diagram';
    if (code === 'LIMIT') return 'too_large';
    if (code === 'LOAD_FAILED') return 'load_failed';
    if (code === 'CANCELLED') return 'cancelled';
    return 'render_failed';
  }

  /**
   * 取底层错误码；不是 MermaidError 形状时返回空串。
   * @param error 抛出值
   * @returns 错误码或空串
   */
  private static codeOf(error: unknown): string {
    if (typeof error !== 'object' || error === null) return '';
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' ? code : '';
  }

  /**
   * 取适合 UI 的单行错误摘要（v13 MermaidError.shortMessage 优先）。
   * @param error 抛出值
   * @returns 单行文本
   */
  private static detailOf(error: unknown): string {
    if (typeof error === 'object' && error !== null) {
      const shortMessage = (error as { shortMessage?: unknown }).shortMessage;
      if (typeof shortMessage === 'string' && shortMessage !== '') return shortMessage;
    }
    if (error instanceof Error) return error.message;
    return String(error);
  }
}
