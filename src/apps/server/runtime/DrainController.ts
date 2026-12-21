export const DRAIN_STATUS = {
  completed: 'completed', failed: 'failed', timedOut: 'timed-out', skipped: 'skipped',
} as const;

/** 一个关闭阶段：必须能在预算内取消或完成，不得自行申请新的总预算。 */
export interface DrainStep {
  readonly name: string;
  /** 失败或超时时是否导致整个 drain 失败（如存储关闭）。 */
  readonly required?: boolean;
  run(signal: AbortSignal): void | Promise<void>;
}

/** 单个阶段的可见结果。 */
interface DrainStepResult {
  readonly name: string;
  readonly status: (typeof DRAIN_STATUS)[keyof typeof DRAIN_STATUS];
  readonly durationMs: number;
  /** 脱敏后的失败原因（不含异常正文，避免泄露路径或凭据）。 */
  readonly failure?: string;
}

/** 一次 drain 的总结果。 */
export interface DrainReport {
  readonly ok: boolean;
  readonly budgetMs: number;
  readonly elapsedMs: number;
  readonly timedOut: boolean;
  readonly steps: readonly DrainStepResult[];
}

export interface DrainControllerOptions {
  readonly steps: readonly DrainStep[];
  /** 所有阶段共享的总预算（毫秒），缺省或非法值回落 8000。 */
  readonly budgetMs?: number;
  readonly now?: () => number;
}

/**
 * 有界关闭编排器：固定阶段顺序 + 单一总预算。
 * 不直接做 I/O：每一步由注入的步骤执行；单个步骤超时后只中止其 signal 并继续后续阶段，
 * 所有阶段使用同一 deadline，这里不会为某一步重新计时。
 */
export class DrainController {
  private static readonly DEFAULT_BUDGET_MS = 8_000;
  private readonly steps: readonly DrainStep[];
  private readonly budgetMs: number;
  private readonly now: () => number;
  private inFlight: Promise<DrainReport> | undefined;

  public constructor(options: DrainControllerOptions) {
    this.steps = options.steps;
    this.budgetMs =
      options.budgetMs !== undefined && Number.isFinite(options.budgetMs) && options.budgetMs > 0
        ? Math.floor(options.budgetMs)
        : DrainController.DEFAULT_BUDGET_MS;
    this.now = options.now ?? Date.now;
  }

  public get running(): boolean {
    return this.inFlight !== undefined;
  }

  /** 执行全部阶段；重复调用复用同一个 Promise（关闭只发生一次）。 */
  public run(): Promise<DrainReport> {
    if (this.inFlight === undefined) this.inFlight = this.perform();
    return this.inFlight;
  }

  private async perform(): Promise<DrainReport> {
    const startedAt = this.now();
    const deadline = startedAt + this.budgetMs;
    const results: DrainStepResult[] = [];
    let timedOut = false;
    for (const step of this.steps) {
      const stepStartedAt = this.now();
      const remaining = deadline - stepStartedAt;
      if (remaining <= 0) {
        timedOut = true;
        results.push({ name: step.name, status: DRAIN_STATUS.skipped, durationMs: 0 });
        continue;
      }
      const controller = new AbortController();
      const outcome = await this.runBounded(step, controller, remaining);
      if (outcome === DRAIN_STATUS.timedOut) {
        timedOut = true;
        controller.abort(new Error('drain_budget_exhausted'));
      }
      results.push({
        name: step.name,
        status: outcome,
        durationMs: Math.max(0, this.now() - stepStartedAt),
        ...(outcome === DRAIN_STATUS.failed ? { failure: 'step_failed' } : {}),
      });
    }
    const elapsedMs = Math.max(0, this.now() - startedAt);
    const requiredFailed = this.steps.some((step, index) => {
      const status = results[index]?.status;
      return step.required === true && status !== DRAIN_STATUS.completed;
    });
    return {
      ok: !timedOut && !requiredFailed,
      budgetMs: this.budgetMs,
      elapsedMs,
      timedOut,
      steps: results,
    };
  }

  private async runBounded(
    step: DrainStep,
    controller: AbortController,
    timeoutMs: number,
  ): Promise<(typeof DRAIN_STATUS)['completed' | 'failed'] | typeof DRAIN_STATUS.timedOut> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<typeof DRAIN_STATUS.timedOut>((resolve) => {
      timer = setTimeout(() => resolve(DRAIN_STATUS.timedOut), timeoutMs);
    });
    const work = Promise.resolve()
      .then(() => {
        const started = step.run(controller.signal);
        // A timed-out/failed late rejection is consumed; it must not become an unhandled rejection.
        if (started instanceof Promise) started.catch(() => undefined);
        return started;
      })
      .then(
        (): typeof DRAIN_STATUS.completed => DRAIN_STATUS.completed,
        (): typeof DRAIN_STATUS.failed => DRAIN_STATUS.failed,
      );
    try {
      return await Promise.race([work, timeout]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
}
