// 任务页状态派生（设计 §5.1 / §6）：把现有真实字段收口成「唯一状态胶囊 + 步骤统计」。
//
// 所有状态都从既有事实（events / busy / question / approval / pendingPrompt / stopPending /
// outcome / failure / loadError）派生，不发明后端状态、不猜进度。状态词与步骤统计只在这里产出，
// 页头、过程折叠、旁注共用同一份口径，避免多处数字漂移。

import { EventFields } from './EventFields.ts';
import type { ThreadEvent } from '../../types/Models.ts';
import type { PendingPrompt, TaskFailure, TaskOutcome } from '../Shared.ts';
import { formatDurationMs } from './DurationFormat.ts';
import { t } from '../i18n/I18n.ts';

/** 一轮过程统计（R4 / R5 口径）。 */
export interface ProcessStats {
  /** 命令类（shell/命令执行）工具调用次数。 */
  commands: number;
  /** 文件写入/编辑/删除类工具调用**成功**次数。 */
  updates: number;
  /** 失败步骤数（失败工具结果，排除用户中止）。 */
  failures: number;
  /** 思考步数。 */
  thinking: number;
  /** 过程步骤总数（思考 + 旁白 + 工具调用）。 */
  steps: number;
  /** 工具调用次数。 */
  tools: number;
  /** 用户提交轮数（user 事件数）。 */
  turns: number;
}

/** 页头状态阶段常量（状态词只在这里定义一次；门禁禁止比较/赋值里写裸状态字符串）。 */
export const TASK_PHASE = {
  NEW: 'new',
  DRAFT: 'draft',
  PREPARING: 'preparing',
  RUNNING: 'running',
  ANSWER: 'answer',
  APPROVAL: 'approval',
  STOPPING: 'stopping',
  COMPLETED: 'completed',
  STOPPED: 'stopped',
  CANCELED: 'canceled',
  INTERRUPTED: 'interrupted',
  FAILED: 'failed',
  UNKNOWN: 'unknown',
  LOAD_FAILED: 'load_failed',
} as const;

/** 页头状态阶段。 */
type TaskPhase = (typeof TASK_PHASE)[keyof typeof TASK_PHASE];

/** 即时任务卡（待受理提交）的阶段常量。 */
export const PENDING_PHASE = {
  SUBMITTING: 'submitting',
  FAILED: 'failed',
} as const;

/** 页头状态胶囊视图。 */
export interface TaskStatusView {
  phase: TaskPhase;
  /** 主状态文字（不含计时）。 */
  label: string;
  /** 胶囊语调。 */
  tone: 'idle' | 'run' | 'ok' | 'warn' | 'err';
  /** 计时/时长文字（空串不显示）。 */
  time: string;
  /** 失败步骤数（>0 时页头并列一枚 err 胶囊）。 */
  failures: number;
  /** 是否显示「对话 / 证据」视图 tabs（仅已提交第一轮后）。 */
  showTabs: boolean;
  /** 是否运行中（驱动呼吸点与进度线）。 */
  running: boolean;
}

/** 派生页头状态所需的最小事实集合。 */
export interface TaskStatusInput {
  /** 当前任务 id（null = 新任务态）。 */
  threadId: string | null;
  events: readonly ThreadEvent[];
  busy: boolean;
  question: boolean;
  approval: boolean;
  pendingPrompt: PendingPrompt | null;
  stopPending: boolean;
  outcome: TaskOutcome | null;
  failure: TaskFailure | null;
  loadError: string | null;
  /** 当前会话有效时长视图（毫秒；用于进行中 mm:ss 与完成后静态有效用时）。 */
  elapsedMs: number;
  /** 会话有效时长是否可见。 */
  elapsedVisible: boolean;
}

/** 命令类工具名判定。 */
function isCommandTool(name: string): boolean {
  const n = name.toLowerCase();
  return (
    n === 'shell' ||
    n === 'bash' ||
    n === 'shell_job' ||
    n === 'shell_interactive' ||
    n === 'run_command' ||
    n === 'command' ||
    n === 'exec' ||
    n === 'terminal'
  );
}

/** 写入/编辑/删除类工具名判定（R4「更新」口径）。 */
function isUpdateTool(name: string): boolean {
  const n = name.toLowerCase();
  return (
    n === 'write_file' ||
    n === 'write' ||
    n === 'edit' ||
    n === 'edit_file' ||
    n === 'apply_patch' ||
    n === 'patch' ||
    n === 'create_file' ||
    n === 'delete_file' ||
    n === 'move_file' ||
    n === 'rename_file'
  );
}

/** 工具结果是否由用户中止产生（R5：不计入步骤失败）。 */
function isAbortedResult(ev: ThreadEvent): boolean {
  const p = (ev.payload || {}) as Record<string, unknown>;
  if (p['aborted'] === true) return true;
  const status = typeof p['status'] === 'string' ? p['status'] : '';
  if (/^(aborted|canceled|cancelled)$/i.test(status)) return true;
  const text = typeof p['error'] === 'string' ? p['error'] : '';
  return /aborted|用户中断|已取消|已中止/i.test(text);
}

/** 步骤失败判定（与 ThinkingTrail / 旁注 / 收束行共用）。 */
function isStepFailure(ev: ThreadEvent): boolean {
  return ev.type === 'tool_result' && EventFields.toolFailed(ev) && !isAbortedResult(ev);
}

/**
 * 毫秒 → mm:ss（唯一实时运行计时的格式）。
 * @param ms 毫秒
 * @returns 形如 `04:36`
 */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const mm = Math.floor(total / 60);
  const ss = total % 60;
  return String(mm).padStart(2, '0') + ':' + String(ss).padStart(2, '0');
}

/** 任务状态派生（纯函数集合）。 */
export class TaskState {
  /**
   * 新任务首屏判定（设计 §4.2 / §6）——**唯一口径**。
   * 中栏首屏（StreamView）与右栏旁注占位（App → WorkbenchHome）必须共用这一份，
   * 否则两栏对「新任务态」的判断会漂移（一侧挂首屏、另一侧还挂着上次的收据）。
   * @param input 状态事实（liveInputs 传长度、streaming 传文本）
   * @returns 是否处于新任务首屏态
   */
  public static isNewTaskView(input: {
    threadId: string | null;
    events: readonly ThreadEvent[];
    busy: boolean;
    liveInputs: number;
    streaming: string;
    pendingPrompt: PendingPrompt | null;
    failure: TaskFailure | null;
    outcome: TaskOutcome | null;
  }): boolean {
    return (
      input.threadId === null &&
      input.events.length === 0 &&
      input.liveInputs === 0 &&
      input.streaming === '' &&
      input.busy !== true &&
      input.pendingPrompt === null &&
      input.failure === null &&
      input.outcome === null
    );
  }

  /**
   * 一轮过程统计（折叠摘要 / 展开头 / 旁注累计唯一来源）。
   * @param events 本轮过程事件
   * @returns 统计
   */
  public static processStats(events: readonly ThreadEvent[]): ProcessStats {
    const callNames = new Map<string, string>();
    const failedCalls = new Set<string>();
    let commands = 0;
    let thinking = 0;
    let steps = 0;
    let tools = 0;
    let turns = 0;
    for (const ev of events) {
      if (ev.type === 'user') {
        turns += 1;
      } else if (ev.type === 'reasoning') {
        thinking += 1;
        steps += 1;
      } else if (ev.type === 'assistant') {
        steps += 1;
      } else if (ev.type === 'tool_call') {
        steps += 1;
        tools += 1;
        const id = EventFields.callId(ev);
        const name = EventFields.toolName(ev) || 'tool';
        callNames.set(id, name);
        if (isCommandTool(name)) commands += 1;
      } else if (ev.type === 'tool_result') {
        if (isStepFailure(ev)) {
          const id = EventFields.rawCallId(ev);
          if (id !== '') failedCalls.add(id);
        }
      }
    }
    let updates = 0;
    for (const [id, name] of callNames) {
      if (isUpdateTool(name) && !failedCalls.has(id)) updates += 1;
    }
    let failures = 0;
    for (const ev of events) {
      if (isStepFailure(ev)) failures += 1;
    }
    return { commands, updates, failures, thinking, steps, tools, turns };
  }

  /**
   * 单个动作的失败步骤数（与 processStats.failures 同源）。
   * @param events 事件
   * @returns 失败数
   */
  public static failureCount(events: readonly ThreadEvent[]): number {
    let n = 0;
    for (const ev of events) {
      if (isStepFailure(ev)) n += 1;
    }
    return n;
  }

  /**
   * 折叠摘要条目（R4 唯一规范格式：`过程 · N 命令 · N 更新 · N 个步骤失败`）。
   * 零值项整项省略；失败项带 err 标记供独立可点条目渲染。
   * @param stats 过程统计
   * @returns 摘要片段（首项为「过程」）
   */
  public static summaryParts(
    stats: ProcessStats,
  ): ReadonlyArray<{ readonly key: string; readonly text: string; readonly fail?: boolean }> {
    const parts: Array<{ key: string; text: string; fail?: boolean }> = [
      { key: 'head', text: t('过程') },
    ];
    // R4：折叠摘要**不含思考步数**（展开后的头部才显示「N 思考」），也不含时长。
    if (stats.commands > 0) parts.push({ key: 'commands', text: t('{n} 命令', { n: stats.commands }) });
    if (stats.updates > 0) parts.push({ key: 'updates', text: t('{n} 更新', { n: stats.updates }) });
    if (stats.failures > 0) {
      parts.push({
        key: 'failures',
        text: t('{n} 个步骤失败', { n: stats.failures }),
        fail: true,
      });
    }
    return parts;
  }

  /**
   * 页头唯一状态胶囊（设计 §5.1 / §6）。
   * @param input 状态事实
   * @returns 状态视图
   */
  public static deriveStatus(input: TaskStatusInput): TaskStatusView {
    const stats = TaskState.processStats(input.events);
    const failures = stats.failures;
    const hasTask =
      input.threadId !== null ||
      input.events.length > 0 ||
      input.pendingPrompt !== null ||
      input.busy ||
      input.outcome !== null;
    if (!hasTask) {
      return {
        phase: TASK_PHASE.NEW,
        label: t('新任务'),
        tone: 'idle',
        time: '',
        failures: 0,
        showTabs: false,
        running: false,
      };
    }
    const elapsed = input.elapsedVisible ? input.elapsedMs : 0;
    const effective = elapsed > 0 ? t('有效用时 {duration}', { duration: formatDurationMs(elapsed) }) : '';
    if (input.stopPending) {
      return {
        phase: TASK_PHASE.STOPPING,
        label: t('正在停止'),
        tone: 'warn',
        time: '',
        failures,
        showTabs: true,
        running: false,
      };
    }
    if (input.busy || input.pendingPrompt?.phase === PENDING_PHASE.SUBMITTING) {
      if (input.question) {
        return {
          phase: TASK_PHASE.ANSWER,
          label: t('等你回答'),
          tone: 'warn',
          time: '',
          failures,
          showTabs: true,
          running: true,
        };
      }
      if (input.approval) {
        return {
          phase: TASK_PHASE.APPROVAL,
          label: t('等你批准'),
          tone: 'warn',
          time: '',
          failures,
          showTabs: true,
          running: true,
        };
      }
      const preparing =
        input.pendingPrompt?.phase === PENDING_PHASE.SUBMITTING ||
        (input.events.length === 0 && input.elapsedMs <= 0);
      if (preparing) {
        return {
          phase: TASK_PHASE.PREPARING,
          label: t('准备中'),
          tone: 'run',
          time: input.elapsedMs > 0 ? formatClock(input.elapsedMs) : '',
          failures: 0,
          showTabs: true,
          running: true,
        };
      }
      return {
        phase: TASK_PHASE.RUNNING,
        label: t('进行中'),
        tone: 'run',
        time: elapsed > 0 ? formatClock(elapsed) : '',
        failures,
        showTabs: true,
        running: true,
      };
    }
    // 结果未知先于失败：停止超时 / needs_reconciliation 会同时带 failure(unknown) 与 outcome。
    if (input.outcome === 'unknown' || input.failure?.unknown === true) {
      return {
        phase: TASK_PHASE.UNKNOWN,
        label: t('结果未知'),
        tone: 'warn',
        time: '',
        failures,
        showTabs: input.threadId !== null || input.events.length > 0,
        running: false,
      };
    }
    // 已取消 / 已中断（§6.1 服务端状态专名）先于失败分支：二者同时带 failure 与 outcome，
    // 胶囊要用专名（已取消 · 尚未开始 / 已中断 · 可重试），失败块仍由 failure 对象驱动。
    if (input.outcome === 'canceled') {
      return {
        phase: TASK_PHASE.CANCELED,
        label: t('已取消 · 尚未开始'),
        tone: 'idle',
        time: '',
        failures,
        showTabs: input.threadId !== null || input.events.length > 0,
        running: false,
      };
    }
    if (input.outcome === 'interrupted') {
      return {
        phase: TASK_PHASE.INTERRUPTED,
        label: t('已中断 · 可重试'),
        tone: 'warn',
        time: effective,
        failures,
        showTabs: true,
        running: false,
      };
    }
    if (input.failure !== null) {
      if (input.failure.scope === 'submit') {
        return {
          phase: TASK_PHASE.FAILED,
          label: t('未开始 · 发送失败'),
          tone: 'err',
          time: '',
          failures,
          showTabs: false,
          running: false,
        };
      }
      if (!input.failure.retryable) {
        return {
          phase: TASK_PHASE.FAILED,
          label: t('运行失败'),
          tone: 'err',
          time: effective,
          failures,
          showTabs: true,
          running: false,
        };
      }
      return {
        phase: TASK_PHASE.FAILED,
        label: t('运行失败 · 可重试'),
        tone: 'err',
        time: effective,
        failures,
        showTabs: true,
        running: false,
      };
    }
    if (input.loadError !== null) {
      return {
        phase: TASK_PHASE.LOAD_FAILED,
        label: t('读取失败'),
        tone: 'err',
        time: '',
        failures,
        showTabs: input.events.length > 0,
        running: false,
      };
    }
    if (input.outcome === 'stopped') {
      return {
        phase: TASK_PHASE.STOPPED,
        label: t('已停止'),
        tone: 'idle',
        time: effective,
        failures,
        showTabs: true,
        running: false,
      };
    }
    if (input.outcome === 'failed') {
      return {
        phase: TASK_PHASE.FAILED,
        label: t('运行失败'),
        tone: 'err',
        time: effective,
        failures,
        showTabs: true,
        running: false,
      };
    }
    return {
      phase: TASK_PHASE.COMPLETED,
      label: t('已完成'),
      tone: 'ok',
      time: effective,
      failures,
      showTabs: true,
      running: false,
    };
  }
}
