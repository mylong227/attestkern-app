/**
 * 任务契约（交付中心 / 自动化 / 普通回合共用的最小形状）。
 *
 * 目的不是替代现有交付单，而是把“目标、验收、约束、预算、证据、回滚”从散落的提示词/
 * 表单字段收敛成可校验对象。边界校验在入口做一次，执行层与评审层都消费同一份契约。
 */

/** 任务预算（上限；缺省由应用配置补）。 */
export interface TaskBudget {
  /** 最大回合数。 */
  readonly maxSteps?: number;
  /** 最大工具调用数。 */
  readonly maxToolCalls?: number;
  /** 最大输出 token。 */
  readonly maxOutputTokens?: number;
  /** 墙钟上限（毫秒）。 */
  readonly timeoutMs?: number;
}

/** 证据条目（验收/评审只认这些字段）。 */
export interface TaskEvidence {
  /** 产生证据的命令或动作。 */
  readonly command: string;
  /** 退出码；非命令证据可为空。 */
  readonly exitCode?: number;
  /** 输出摘要（有界文本）。 */
  readonly output?: string;
  /** 文件/产物哈希（可选）。 */
  readonly sha256?: string;
}

/** 任务契约。 */
export interface TaskContract {
  /** 一句话目标。 */
  readonly goal: string;
  /** ≥1 条可执行验收判据。 */
  readonly acceptance: readonly string[];
  /** 允许修改的路径（相对工作区）；空数组表示未限制。 */
  readonly allowedPaths?: readonly string[];
  /** 禁止修改的路径。 */
  readonly forbiddenPaths?: readonly string[];
  /** 预算。 */
  readonly budget?: TaskBudget;
  /** 证据（执行中累积）。 */
  readonly evidence?: readonly TaskEvidence[];
  /** 失败时是否保留工作树/检查点。 */
  readonly keepOnFailure?: boolean;
}

/** 契约校验错误（带字段路径，便于 UI 定位）。 */
export class TaskContractError extends Error {
  /** 字段路径。 */
  public readonly field: string;

  /**
   * @param field 字段路径
   * @param message 可读原因
   */
  public constructor(field: string, message: string) {
    super(`${field}: ${message}`);
    this.field = field;
    this.name = 'TaskContractError';
  }
}

/**
 * 校验任务契约（fail-closed；只校验结构与边界，不判断业务可行性）。
 * @param value 未知输入
 * @returns 收窄后的契约（新对象）
 * @throws TaskContractError 结构非法时
 */
export function validateTaskContract(value: unknown): TaskContract {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TaskContractError('task', '必须是对象');
  }
  const raw = value as Record<string, unknown>;
  const goal = typeof raw['goal'] === 'string' ? raw['goal'].trim() : '';
  if (goal === '' || goal.length > 2000) {
    throw new TaskContractError('goal', '必须为 1–2000 字符');
  }
  const acceptance = raw['acceptance'];
  if (!Array.isArray(acceptance) || acceptance.length === 0 || acceptance.length > 50) {
    throw new TaskContractError('acceptance', '必须为 1–50 条可执行判据');
  }
  const criteria = acceptance.map((item, index) => {
    if (typeof item !== 'string' || item.trim() === '' || item.length > 2000) {
      throw new TaskContractError(`acceptance[${String(index)}]`, '必须为 1–2000 字符');
    }
    return item.trim();
  });
  const paths = (name: 'allowedPaths' | 'forbiddenPaths'): readonly string[] | undefined => {
    const input = raw[name];
    if (input === undefined) return undefined;
    if (!Array.isArray(input) || input.length > 200) {
      throw new TaskContractError(name, '必须为 ≤200 条的路径数组');
    }
    return input.map((item, index) => {
      if (typeof item !== 'string' || item.trim() === '' || item.length > 500) {
        throw new TaskContractError(`${name}[${String(index)}]`, '必须为 1–500 字符');
      }
      if (item.startsWith('/') || /^[a-zA-Z]:[\\/]/u.test(item) || item.split(/[\\/]/u).includes('..')) {
        throw new TaskContractError(`${name}[${String(index)}]`, '必须是工作区相对路径');
      }
      return item.replace(/\\/gu, '/');
    });
  };
  const budgetInput = raw['budget'];
  let budget: TaskBudget | undefined;
  if (budgetInput !== undefined) {
    if (budgetInput === null || typeof budgetInput !== 'object' || Array.isArray(budgetInput)) {
      throw new TaskContractError('budget', '必须是对象');
    }
    const b = budgetInput as Record<string, unknown>;
    const positive = (key: keyof TaskBudget): number | undefined => {
      const input = b[key];
      if (input === undefined) return undefined;
      if (typeof input !== 'number' || !Number.isFinite(input) || input <= 0) {
        throw new TaskContractError(`budget.${key}`, '必须是正数');
      }
      return Math.floor(input);
    };
    const normalized: {
      maxSteps?: number;
      maxToolCalls?: number;
      maxOutputTokens?: number;
      timeoutMs?: number;
    } = {};
    const maxSteps = positive('maxSteps');
    if (maxSteps !== undefined) normalized.maxSteps = maxSteps;
    const maxToolCalls = positive('maxToolCalls');
    if (maxToolCalls !== undefined) normalized.maxToolCalls = maxToolCalls;
    const maxOutputTokens = positive('maxOutputTokens');
    if (maxOutputTokens !== undefined) normalized.maxOutputTokens = maxOutputTokens;
    const timeoutMs = positive('timeoutMs');
    if (timeoutMs !== undefined) normalized.timeoutMs = timeoutMs;
    budget = normalized;
  }
  const evidenceInput = raw['evidence'];
  let evidence: readonly TaskEvidence[] | undefined;
  if (evidenceInput !== undefined) {
    if (!Array.isArray(evidenceInput)) {
      throw new TaskContractError('evidence', '必须是数组');
    }
    evidence = evidenceInput.map((item, index) => {
      if (item === null || typeof item !== 'object' || Array.isArray(item)) {
        throw new TaskContractError(`evidence[${String(index)}]`, '必须是对象');
      }
      const row = item as Record<string, unknown>;
      const command = typeof row['command'] === 'string' ? row['command'].trim() : '';
      if (command === '') {
        throw new TaskContractError(`evidence[${String(index)}].command`, '必须非空');
      }
      return {
        command,
        ...(typeof row['exitCode'] === 'number' && Number.isInteger(row['exitCode'])
          ? { exitCode: row['exitCode'] }
          : {}),
        ...(typeof row['output'] === 'string' ? { output: row['output'].slice(0, 16000) } : {}),
        ...(typeof row['sha256'] === 'string' && /^[a-f0-9]{64}$/u.test(row['sha256'])
          ? { sha256: row['sha256'] }
          : {}),
      };
    });
  }
  return {
    goal,
    acceptance: criteria,
    ...(paths('allowedPaths') !== undefined ? { allowedPaths: paths('allowedPaths')! } : {}),
    ...(paths('forbiddenPaths') !== undefined
      ? { forbiddenPaths: paths('forbiddenPaths')! }
      : {}),
    ...(budget !== undefined ? { budget } : {}),
    ...(evidence !== undefined ? { evidence } : {}),
    ...(typeof raw['keepOnFailure'] === 'boolean'
      ? { keepOnFailure: raw['keepOnFailure'] }
      : {}),
  };
}