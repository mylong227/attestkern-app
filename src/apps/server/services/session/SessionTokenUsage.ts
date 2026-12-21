/** Validated token measurement; missing prompt/completion parts remain zero for legacy events. */
export class SessionTokenUsage {
  public static readonly ZERO = Object.freeze(new SessionTokenUsage(0, 0, 0));

  private constructor(
    public readonly prompt: number,
    public readonly completion: number,
    public readonly total: number,
  ) {}

  /** Parse token counts without coercing strings or accepting negative/non-finite values; missing sides remain zero for legacy events. */
  public static fromUsage(value: unknown): SessionTokenUsage | undefined {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
    const usage = value as Record<string, unknown>;
    return SessionTokenUsage.fromParts(
      usage['promptTokens'] === undefined ? 0 : usage['promptTokens'],
      usage['completionTokens'] === undefined ? 0 : usage['completionTokens'],
    );
  }

  /** Construct a measurement only when both sides and their sum are non-negative finite numbers. */
  public static fromParts(prompt: unknown, completion: unknown): SessionTokenUsage | undefined {
    if (!SessionTokenUsage.isAmount(prompt) || !SessionTokenUsage.isAmount(completion)) return undefined;
    const total = prompt + completion;
    return Number.isFinite(total) ? new SessionTokenUsage(prompt, completion, total) : undefined;
  }

  /** Checked addition; an overflowing contribution leaves the previous accumulation intact. */
  public static add(left: number, right: number): number | undefined {
    if (!SessionTokenUsage.isAmount(left) || !SessionTokenUsage.isAmount(right)) return undefined;
    const sum = left + right;
    return Number.isFinite(sum) ? sum : undefined;
  }

  public plus(other: SessionTokenUsage): SessionTokenUsage | undefined {
    const prompt = SessionTokenUsage.add(this.prompt, other.prompt);
    const completion = SessionTokenUsage.add(this.completion, other.completion);
    const total = SessionTokenUsage.add(this.total, other.total);
    if (prompt === undefined || completion === undefined || total === undefined) return undefined;
    return new SessionTokenUsage(prompt, completion, total);
  }

  private static isAmount(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0;
  }
}
