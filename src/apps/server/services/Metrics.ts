import type { SessionEvent } from '../../../host/kernel/contracts.ts';
import { QuantileSketch } from '../../../host/kernel/util.ts';

/** 指标快照。 */
export interface MetricsSnapshot {
  readonly eventsByType: Record<string, number>;
  readonly sessions: number;
  readonly turns: TurnStats;
  readonly toolCalls: Record<string, { calls: number; durationMs: number }>;
  readonly tokens: Record<
    string,
    { calls: number; prompt: number; completion: number; total: number }
  >;
  readonly cost: Record<string, { input: number; output: number; currency: string }>;
  /** 因不在受控枚举或超出该维度容量而折叠到 other 的指标发生次数（诊断用）。 */
  readonly foldedLabels?: number;
  /** 当前活跃会话计数窗口已过期的次数。 */
  readonly expiredSessions?: number;
  /** 超过会话容量上界而按最久未活跃淘汰的次数。 */
  readonly evictedSessions?: number;
}

/** 回合耗时统计（分位数为 GK 草图近似值，误差 ≤ 2%）。 */
interface TurnStats {
  readonly count: number;
  readonly sumMs: number;
  readonly minMs: number;
  readonly maxMs: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly p99Ms: number;
}

/** Metrics 可调资源上限；非法值回落默认值，防止把坏配置带进运行期。 */
export interface MetricsOptions {
  /** 会话活跃窗口（毫秒）。 */
  readonly sessionWindowMs?: number;
  /** 同时保留的活跃会话数量上界（含首次出现和最近一次事件）。 */
  readonly maxSessions?: number;
  /** 事件类型标签数量上界（含 other）。 */
  readonly maxEventTypes?: number;
  /** 工具名标签数量上界（含 other）。 */
  readonly maxTools?: number;
  /** 模型名标签数量上界（含 other；tokens 与 cost 共用模型准入）。 */
  readonly maxModels?: number;
  /** 单调时钟注入（测试）；缺省 Date.now。 */
  readonly now?: () => number;
}

interface LabelDecision {
  readonly label: string;
  readonly folded: boolean;
}

/**
 * 单维标签准入策略：只有受控白名单内的标签可保留原值，且命名标签数量有硬上界。
 * 其余（未知值、超容量）统一折叠为 other；other 自身显式传入不计 folded。
 */
class MetricLabelPolicy {
  private static readonly OTHER = 'other';
  private static readonly EVENT_TYPES: ReadonlySet<string> = new Set([
    'user', 'assistant', 'reasoning', 'tool_call', 'tool_result', 'system', 'todo', 'plan', 'question',
    'turn_diff', 'model', 'rollback', 'session_meta', 'audit', 'calibration_units', 'turn_interrupted',
    'turn_resumed', 'effect',
  ]);
  private static readonly MODEL_NAMES: ReadonlySet<string> = new Set([
    'deepseek-chat', 'deepseek-reasoner', 'deepseek-v4-flash', 'deepseek-v4-pro',
    'deepseek-v4-flash-vision-exp', 'kimi-k2.6', 'kimi-k2.7-code', 'kimi-k3',
    'glm-4.5', 'glm-4.5-air', 'glm-4.5-flash', 'glm-4-plus',
    'qwen-max', 'qwen-plus', 'qwen-turbo', 'qwen3-coder-plus',
    'gpt-4o', 'gpt-4o-mini', 'gpt-4.1', 'o3',
    'claude-sonnet', 'claude-opus', 'claude-sonnet-4-20250514', 'claude-opus-4-20250514',
    'claude-3-5-haiku-20241022', 'gemini-pro', 'gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.5-flash-lite',
  ]);
  private static readonly TOOL_NAMES: ReadonlySet<string> = new Set([
    'read_file', 'list_dir', 'glob', 'grep', 'write_file', 'edit', 'apply_patch', 'patch_candidates',
    'workflow_memory', 'shell', 'shell_job', 'shell_interactive', 'run_code', 'delegate', 'subagent',
    'get_variable', 'browser_screenshot', 'browser_act', 'rollback', 'checkpoint', 'remember', 'recall',
    'scratchpad', 'memory_search', 'memory', 'todo_write', 'todo_read', 'capability_metadata', 'plan_read',
    'plan_write', 'plan_present', 'ask_user', 'tool_search', 'spill_read', 'budget_status', 'sketch_write',
    'view_image', 'view_media', 'web_search', 'web_fetch', 'policy_eval', 'review_diff', 'agent_identity',
    'run_goal', 'run_workflow', 'run_plan', 'lsp_go_to_definition', 'lsp_find_references', 'lsp_hover',
    'lsp_status', 'lsp_diagnostics', 'lsp_document_symbols', 'lsp_code_action', 'lsp_workspace_symbols',
    'edit_file', 'search', 'powershell', 'list_directory',
  ]);

  private readonly namedLimit: number;
  private readonly admitted = new Set<string>();

  private constructor(
    private readonly known: ReadonlySet<string>,
    private readonly shape: RegExp | undefined,
    maxLabels: number,
  ) {
    // other 始终预留一个槽位，保证 map（含 other）不超过 maxLabels。
    this.namedLimit = Math.max(0, maxLabels - 1);
  }

  public static eventTypes(maxLabels: number): MetricLabelPolicy {
    return new MetricLabelPolicy(MetricLabelPolicy.EVENT_TYPES, undefined, maxLabels);
  }

  public static models(maxLabels: number): MetricLabelPolicy {
    return new MetricLabelPolicy(MetricLabelPolicy.MODEL_NAMES, /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/u, maxLabels);
  }

  public static tools(maxLabels: number): MetricLabelPolicy {
    return new MetricLabelPolicy(MetricLabelPolicy.TOOL_NAMES, /^[a-z][a-z0-9_]{0,47}$/u, maxLabels);
  }

  public classify(raw: unknown): LabelDecision {
    if (raw === MetricLabelPolicy.OTHER) return { label: MetricLabelPolicy.OTHER, folded: false };
    if (typeof raw !== 'string') return { label: MetricLabelPolicy.OTHER, folded: true };
    const wellFormed = this.shape === undefined || this.shape.test(raw);
    if (wellFormed && this.known.has(raw)) {
      if (this.admitted.has(raw)) return { label: raw, folded: false };
      if (this.admitted.size < this.namedLimit) {
        this.admitted.add(raw);
        return { label: raw, folded: false };
      }
    }
    return { label: MetricLabelPolicy.OTHER, folded: true };
  }
}

interface TokenAccumulator {
  readonly calls: number;
  readonly prompt: number;
  readonly completion: number;
  readonly total: number;
}

interface ToolAccumulator {
  readonly calls: number;
  readonly durationMs: number;
}

interface CostAccumulator {
  readonly input: number;
  readonly output: number;
  readonly currency: string;
}

interface HistogramFamilySample {
  readonly suffix: string;
  readonly labels?: readonly (readonly [string, string])[];
  readonly value: number;
}

interface PrometheusFamily {
  readonly name: string;
  readonly help: string;
  readonly type: 'counter' | 'gauge' | 'summary' | 'histogram';
  readonly samples: readonly HistogramFamilySample[];
}

/**
 * 指标：事件计数 + 会话数 + 性能/成本可观测（无第三方依赖，标签与集合均有硬上界）。
 * 会话按最近活跃时间窗口与 maxSessions 有界淘汰；标签只保留受控枚举且每维有容量上限。
 */
export class Metrics {
  private static readonly DEFAULT_SESSION_WINDOW_MS = 60 * 60_000;
  private static readonly DEFAULT_MAX_SESSIONS = 1024;
  private static readonly DEFAULT_MAX_EVENT_TYPES = 32;
  private static readonly DEFAULT_MAX_TOOLS = 80;
  private static readonly DEFAULT_MAX_MODELS = 64;
  /** 固定桶回合耗时直方图（毫秒上界；最后再加一个 +Inf 桶）。 */
  private static readonly TURN_BUCKET_BOUNDS_MS: readonly number[] = [
    5, 10, 25, 50, 100, 250, 500, 1_000, 2_500, 5_000, 10_000, 30_000, 60_000, 300_000, 1_800_000,
  ];

  /** 受控事件类型计数（未知值/超容量合并到 other）。 */
  private readonly eventsByType = new Map<string, number>();
  /** 会话活跃窗口：记录会话 -> 最近事件时间；Map 大小不超过 maxSessions，最久未活跃在前。 */
  private readonly sessions = new Map<string, number>();
  private readonly sessionWindowMs: number;
  private readonly maxSessions: number;
  private readonly now: () => number;
  private expiredSessions = 0;
  private evictedSessions = 0;
  private foldedLabels = 0;
  private readonly eventLabels: MetricLabelPolicy;
  private readonly toolLabels: MetricLabelPolicy;
  private readonly modelLabels: MetricLabelPolicy;

  private turnCount = 0;
  private turnSumMs = 0;
  private turnMinMs = Infinity;
  private turnMaxMs = -Infinity;
  private readonly turnQuantiles = new QuantileSketch(0.01);
  /** 固定桶计数（非累计；最后一项为 +Inf 桶）。 */
  private readonly turnBucketCounts: number[] = [
    ...Metrics.TURN_BUCKET_BOUNDS_MS.map(() => 0),
    0,
  ];
  private readonly toolCalls = new Map<string, ToolAccumulator>();
  private readonly tokens = new Map<string, TokenAccumulator>();
  private readonly cost = new Map<string, CostAccumulator>();

  public constructor(options: MetricsOptions = {}) {
    this.sessionWindowMs = Metrics.positiveNumber(options.sessionWindowMs, Metrics.DEFAULT_SESSION_WINDOW_MS);
    this.maxSessions = Metrics.capacity(options.maxSessions, Metrics.DEFAULT_MAX_SESSIONS);
    this.now = options.now ?? Date.now;
    this.eventLabels = MetricLabelPolicy.eventTypes(
      Metrics.capacity(options.maxEventTypes, Metrics.DEFAULT_MAX_EVENT_TYPES),
    );
    this.toolLabels = MetricLabelPolicy.tools(Metrics.capacity(options.maxTools, Metrics.DEFAULT_MAX_TOOLS));
    this.modelLabels = MetricLabelPolicy.models(Metrics.capacity(options.maxModels, Metrics.DEFAULT_MAX_MODELS));
  }

  /**
   * 记录事件；model 事件顺带记录一次 token 用量与模型调用（同一次发生只计一次调用和一次折叠）。
   * @param event 会话事件（type + sessionId + payload）。
   */
  public recordEvent(event: SessionEvent): void {
    this.recordEventType(event.type);
    this.touchSession(event.sessionId);
    if (event.type !== 'model') return;
    const payload = event.payload as
      | {
          usage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number } | null;
          model?: string;
        }
      | null
      | undefined;
    const usage = payload?.usage;
    if (usage === undefined || usage === null || typeof usage !== 'object') return;
    const model = payload?.model ?? 'unknown';
    const label = this.resolveLabel(this.modelLabels, model);
    const prompt = usage.promptTokens ?? 0;
    const completion = usage.completionTokens ?? 0;
    // 用量与调用次数分开累计：recordTokens 不改变 calls，这里一次发生只加一次 calls。
    if (Metrics.isMeasurement(prompt) && Metrics.isMeasurement(completion)) {
      this.addTokens(label, prompt, completion);
    }
    this.addModelCall(label);
  }

  /** 原始事件类型准入；未知类型或超容量折叠为 other，并按一次事件记录一次折叠。 */
  public recordEventType(type: string): void {
    const { label, folded } = this.eventLabels.classify(type);
    if (folded) this.foldedLabels += 1;
    this.eventsByType.set(label, (this.eventsByType.get(label) ?? 0) + 1);
  }

  public recordTurn(latencyMs: number): void {
    if (!Metrics.isMeasurement(latencyMs) || !Number.isFinite(this.turnSumMs + latencyMs)) return;
    this.turnCount += 1;
    this.turnSumMs += latencyMs;
    this.turnQuantiles.insert(latencyMs);
    if (latencyMs < this.turnMinMs) this.turnMinMs = latencyMs;
    if (latencyMs > this.turnMaxMs) this.turnMaxMs = latencyMs;
    let bucket = Metrics.TURN_BUCKET_BOUNDS_MS.findIndex((bound) => latencyMs <= bound);
    if (bucket < 0) bucket = Metrics.TURN_BUCKET_BOUNDS_MS.length;
    this.turnBucketCounts[bucket] = (this.turnBucketCounts[bucket] ?? 0) + 1;
  }

  public recordToolCall(tool: string, durationMs: number): void {
    if (!Metrics.isMeasurement(durationMs)) return;
    const key = this.resolveLabel(this.toolLabels, tool);
    const prev = this.toolCalls.get(key) ?? { calls: 0, durationMs: 0 };
    const total = prev.durationMs + durationMs;
    if (!Number.isFinite(total)) return;
    this.toolCalls.set(key, { calls: prev.calls + 1, durationMs: total });
  }

  public recordTokens(model: string, prompt: number, completion: number): void {
    if (!Metrics.isMeasurement(prompt) || !Metrics.isMeasurement(completion)) return;
    const key = this.resolveLabel(this.modelLabels, model);
    this.addTokens(key, prompt, completion);
  }

  public recordModelCall(model: string): void {
    const key = this.resolveLabel(this.modelLabels, model);
    this.addModelCall(key);
  }

  public recordCost(model: string, inputCost: number, outputCost: number): void {
    if (!Metrics.isMeasurement(inputCost) || !Metrics.isMeasurement(outputCost)) return;
    const key = this.resolveLabel(this.modelLabels, model);
    const prev = this.cost.get(key) ?? { input: 0, output: 0, currency: 'USD' };
    const input = prev.input + inputCost, output = prev.output + outputCost;
    if (!Number.isFinite(input) || !Number.isFinite(output) || !Number.isFinite(input + output)) return;
    this.cost.set(key, { input, output, currency: 'USD' });
  }

  public snapshot(): MetricsSnapshot {
    this.expireSessions(this.now());
    const turns: TurnStats = {
      count: this.turnCount,
      sumMs: this.turnSumMs,
      minMs: this.turnCount > 0 ? this.turnMinMs : 0,
      maxMs: this.turnCount > 0 ? this.turnMaxMs : 0,
      p50Ms: this.turnCount > 0 ? this.turnQuantiles.quantile(0.5) : 0,
      p95Ms: this.turnCount > 0 ? this.turnQuantiles.quantile(0.95) : 0,
      p99Ms: this.turnCount > 0 ? this.turnQuantiles.quantile(0.99) : 0,
    };
    return {
      eventsByType: Object.fromEntries(this.eventsByType),
      sessions: this.sessions.size,
      turns,
      toolCalls: Object.fromEntries(this.toolCalls),
      tokens: Object.fromEntries(this.tokens),
      cost: Object.fromEntries(this.cost),
      foldedLabels: this.foldedLabels,
      expiredSessions: this.expiredSessions,
      evictedSessions: this.evictedSessions,
    };
  }

  /**
   * 渲染 Prometheus 文本格式（0.0.4）：
   * - 每个 metric family 只输出一组 HELP/TYPE（此前按标签重复输出不合规）；
   * - 回合耗时按 summary 约定输出 quantile + _sum + _count，同时保留旧的
   *   `attestkern_turn_duration_quantile_seconds` gauge 名以兼容既有看板；
   * - 额外输出固定桶直方图 `attestkern_turn_latency_seconds`（有界计数数组）。
   * 所有标签值来自受控枚举或 other，并做 Prometheus 转义。
   */
  public toPrometheus(): string {
    this.expireSessions(this.now());
    const families: PrometheusFamily[] = [];
    const quantiles: readonly number[] = [0.5, 0.95, 0.99];
    const summarySamples: HistogramFamilySample[] = quantiles.map((q) => ({
      suffix: '',
      labels: [['quantile', String(q)]],
      value: this.turnCount > 0 ? this.turnQuantiles.quantile(q) / 1000 : 0,
    }));
    summarySamples.push(
      { suffix: '_sum', value: this.turnCount > 0 ? this.turnSumMs / 1000 : 0 },
      { suffix: '_count', value: this.turnCount },
    );
    families.push({
      name: 'attestkern_turn_duration_seconds',
      help: 'Turn latency in seconds',
      type: 'summary',
      samples: summarySamples,
    });
    families.push({
      name: 'attestkern_turn_duration_quantile_seconds',
      help: 'Turn latency quantiles in seconds',
      type: 'gauge',
      samples: quantiles.map((q) => ({
        suffix: '',
        labels: [['quantile', String(q)]],
        value: this.turnCount > 0 ? this.turnQuantiles.quantile(q) / 1000 : 0,
      })),
    });
    const bucketSamples: HistogramFamilySample[] = [];
    let cumulative = 0;
    Metrics.TURN_BUCKET_BOUNDS_MS.forEach((boundMs, index) => {
      cumulative += this.turnBucketCounts[index] ?? 0;
      bucketSamples.push({ suffix: '_bucket', labels: [['le', String(boundMs / 1000)]], value: cumulative });
    });
    cumulative += this.turnBucketCounts[Metrics.TURN_BUCKET_BOUNDS_MS.length] ?? 0;
    bucketSamples.push(
      { suffix: '_bucket', labels: [['le', '+Inf']], value: this.turnCount },
      { suffix: '_sum', value: this.turnCount > 0 ? this.turnSumMs / 1000 : 0 },
      { suffix: '_count', value: this.turnCount },
    );
    families.push({
      name: 'attestkern_turn_latency_seconds',
      help: 'Turn latency histogram in seconds',
      type: 'histogram',
      samples: bucketSamples,
    });
    families.push({
      name: 'attestkern_tool_calls_total',
      help: 'Tool call count',
      type: 'counter',
      samples: this.sortedEntries(this.toolCalls).map(([tool, { calls }]) => ({
        suffix: '',
        labels: [['tool', tool]],
        value: calls,
      })),
    });
    families.push({
      name: 'attestkern_tool_duration_seconds',
      help: 'Tool duration in seconds',
      type: 'counter',
      samples: this.sortedEntries(this.toolCalls).map(([tool, { durationMs }]) => ({
        suffix: '',
        labels: [['tool', tool]],
        value: durationMs / 1000,
      })),
    });
    families.push({
      name: 'attestkern_tokens_total',
      help: 'Token usage',
      type: 'counter',
      samples: this.sortedEntries(this.tokens).flatMap(([model, { prompt, completion }]) => [
        { suffix: '', labels: [['model', model], ['kind', 'prompt']], value: prompt },
        { suffix: '', labels: [['model', model], ['kind', 'completion']], value: completion },
      ]),
    });
    families.push({
      name: 'attestkern_cost_total',
      help: 'Cost in USD',
      type: 'counter',
      samples: this.sortedEntries(this.cost).map(([model, { input, output }]) => ({
        suffix: '',
        labels: [['model', model]],
        value: input + output,
      })),
    });
    families.push({
      name: 'attestkern_events_total',
      help: 'Events by type',
      type: 'counter',
      samples: this.sortedEntries(this.eventsByType).map(([type, count]) => ({
        suffix: '',
        labels: [['type', type]],
        value: count,
      })),
    });
    families.push({
      name: 'attestkern_sessions',
      help: 'Active sessions',
      type: 'gauge',
      samples: [{ suffix: '', value: this.sessions.size }],
    });
    families.push(
      {
        name: 'attestkern_folded_labels_total',
        help: 'Metric label occurrences folded to other',
        type: 'counter',
        samples: [{ suffix: '', value: this.foldedLabels }],
      },
      {
        name: 'attestkern_expired_sessions_total',
        help: 'Active session windows that expired',
        type: 'counter',
        samples: [{ suffix: '', value: this.expiredSessions }],
      },
      {
        name: 'attestkern_evicted_sessions_total',
        help: 'Sessions evicted by the capacity bound',
        type: 'counter',
        samples: [{ suffix: '', value: this.evictedSessions }],
      },
    );
    return Metrics.renderPrometheus(families);
  }

  private resolveLabel(policy: MetricLabelPolicy, raw: unknown): string {
    const decision = policy.classify(raw);
    if (decision.folded) this.foldedLabels += 1;
    return decision.label;
  }

  private addTokens(key: string, prompt: number, completion: number): void {
    const prev = this.tokens.get(key) ?? { calls: 0, prompt: 0, completion: 0, total: 0 };
    const promptTotal = prev.prompt + prompt, completionTotal = prev.completion + completion;
    const total = prev.total + prompt + completion;
    if (![promptTotal, completionTotal, total].every(Number.isFinite)) return;
    this.tokens.set(key, {
      calls: prev.calls,
      prompt: promptTotal,
      completion: completionTotal,
      total,
    });
  }

  private addModelCall(key: string): void {
    const prev = this.tokens.get(key) ?? { calls: 0, prompt: 0, completion: 0, total: 0 };
    this.tokens.set(key, {
      calls: prev.calls + 1,
      prompt: prev.prompt,
      completion: prev.completion,
      total: prev.total,
    });
  }

  private expireSessions(now: number): void {
    for (const [id, at] of this.sessions) {
      if (now - at > this.sessionWindowMs) {
        this.sessions.delete(id);
        this.expiredSessions += 1;
      }
    }
  }

  private touchSession(sessionId: string): void {
    const now = this.now();
    this.expireSessions(now);
    if (this.sessions.has(sessionId)) {
      // 以最近一次事件刷新 Map 顺序，最久未活跃始终在迭代首端。
      this.sessions.delete(sessionId);
    } else {
      while (this.sessions.size >= this.maxSessions) {
        const oldest = this.sessions.keys().next().value as string | undefined;
        if (oldest === undefined) break;
        this.sessions.delete(oldest);
        this.evictedSessions += 1;
      }
    }
    this.sessions.set(sessionId, now);
  }

  private sortedEntries<T>(map: ReadonlyMap<string, T>): readonly (readonly [string, T])[] {
    return [...map.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  }

  private static renderPrometheus(families: readonly PrometheusFamily[]): string {
    const lines: string[] = [];
    for (const family of families) {
      lines.push(`# HELP ${family.name} ${family.help}`);
      lines.push(`# TYPE ${family.name} ${family.type}`);
      for (const sample of family.samples) {
        lines.push(
          `${family.name}${sample.suffix}${Metrics.formatLabels(sample.labels)} ${Metrics.formatValue(sample.value)}`,
        );
      }
    }
    return `${lines.join('\n')}\n`;
  }

  private static formatLabels(labels: readonly (readonly [string, string])[] | undefined): string {
    if (labels === undefined || labels.length === 0) return '';
    const parts = labels.map(
      ([name, value]) =>
        `${name}="${value.replace(/\\/gu, '\\\\').replace(/\n/gu, '\\n').replace(/"/gu, '\\"')}"`,
    );
    return `{${parts.join(',')}}`;
  }

  private static formatValue(value: number): string {
    if (!Number.isFinite(value)) return '0';
    return Object.is(value, -0) ? '0' : String(value);
  }

  private static positiveNumber(value: number | undefined, fallback: number): number {
    return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
  }

  /** Measurements are non-negative finite numbers; invalid samples do not alter counters or label cardinality. */
  private static isMeasurement(value: number): boolean {
    return Number.isFinite(value) && value >= 0;
  }

  private static capacity(value: number | undefined, fallback: number): number {
    return value !== undefined && Number.isFinite(value) && value >= 1 ? Math.floor(value) : fallback;
  }
}
