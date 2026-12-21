import {
  ATTEMPT_STATUS,
  CANDIDATE_STATUS,
  EVIDENCE_STATUS,
  FINDING_STATUS,
  ORDER_STATUS,
  TASK_STATUS,
} from '@attestkern/app-contracts';
import type { AttemptStatus, CandidateStatus, OrderStatus, TaskStatus } from '@attestkern/app-contracts';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { AppText } from '../../../i18n/AppText.ts';
import { AppError } from '../../runtime/AppError.ts';
import type { DeliveryOrder } from '../../../../types/delivery/DeliveryOrder.ts';
import type { DeliveryTask } from '../../../../types/delivery/DeliveryTask.ts';
import type { DeliveryAttempt } from '../../../../types/delivery/DeliveryAttempt.ts';
import type { DeliveryCandidate } from '../../../../types/delivery/DeliveryCandidate.ts';

type MutableOrder = { -readonly [K in keyof DeliveryOrder]: DeliveryOrder[K] };

/**
 * Delivery aggregate transition matrix. A transition is `from -> to`; staying
 * in the same state is a normal non-lifecycle update (evidence, timestamps...).
 */
const DELIVERY_ORDER_TRANSITIONS: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = {
  [ORDER_STATUS.draft]: [ORDER_STATUS.draft, ORDER_STATUS.running, ORDER_STATUS.needsAttention, ORDER_STATUS.archived],
  [ORDER_STATUS.running]: [ORDER_STATUS.running, ORDER_STATUS.paused, ORDER_STATUS.needsAttention, ORDER_STATUS.awaitingAcceptance, ORDER_STATUS.archived],
  [ORDER_STATUS.paused]: [ORDER_STATUS.paused, ORDER_STATUS.running, ORDER_STATUS.needsAttention, ORDER_STATUS.archived],
  [ORDER_STATUS.needsAttention]: [ORDER_STATUS.needsAttention, ORDER_STATUS.draft, ORDER_STATUS.running, ORDER_STATUS.awaitingAcceptance, ORDER_STATUS.archived],
  [ORDER_STATUS.awaitingAcceptance]: [ORDER_STATUS.awaitingAcceptance, ORDER_STATUS.draft, ORDER_STATUS.running, ORDER_STATUS.needsAttention, ORDER_STATUS.accepted, ORDER_STATUS.archived],
  // Accepted evidence is frozen. Only an explicit archive disposition may move the aggregate itself.
  [ORDER_STATUS.accepted]: [ORDER_STATUS.archived],
  [ORDER_STATUS.archived]: [],
};

const DELIVERY_TASK_TRANSITIONS: Readonly<Record<TaskStatus, readonly TaskStatus[]>> = {
  [TASK_STATUS.pending]: [TASK_STATUS.pending, TASK_STATUS.queued, TASK_STATUS.running, TASK_STATUS.blocked, TASK_STATUS.failed, TASK_STATUS.canceled, TASK_STATUS.interrupted],
  [TASK_STATUS.queued]: [TASK_STATUS.queued, TASK_STATUS.pending, TASK_STATUS.running, TASK_STATUS.blocked, TASK_STATUS.failed, TASK_STATUS.canceled, TASK_STATUS.interrupted],
  [TASK_STATUS.running]: [TASK_STATUS.running, TASK_STATUS.ready, TASK_STATUS.blocked, TASK_STATUS.failed, TASK_STATUS.canceled, TASK_STATUS.interrupted, TASK_STATUS.pending, TASK_STATUS.queued],
  [TASK_STATUS.blocked]: [TASK_STATUS.blocked, TASK_STATUS.pending, TASK_STATUS.queued, TASK_STATUS.running, TASK_STATUS.failed, TASK_STATUS.canceled, TASK_STATUS.interrupted],
  [TASK_STATUS.ready]: [TASK_STATUS.ready, TASK_STATUS.pending, TASK_STATUS.queued, TASK_STATUS.interrupted, TASK_STATUS.integrated],
  [TASK_STATUS.integrated]: [TASK_STATUS.integrated, TASK_STATUS.pending, TASK_STATUS.queued, TASK_STATUS.interrupted, TASK_STATUS.ready],
  [TASK_STATUS.failed]: [TASK_STATUS.failed, TASK_STATUS.pending, TASK_STATUS.queued, TASK_STATUS.blocked, TASK_STATUS.ready, TASK_STATUS.canceled, TASK_STATUS.interrupted],
  [TASK_STATUS.canceled]: [TASK_STATUS.canceled, TASK_STATUS.pending, TASK_STATUS.queued, TASK_STATUS.blocked, TASK_STATUS.failed, TASK_STATUS.interrupted],
  [TASK_STATUS.interrupted]: [TASK_STATUS.interrupted, TASK_STATUS.pending, TASK_STATUS.queued, TASK_STATUS.blocked, TASK_STATUS.running, TASK_STATUS.ready, TASK_STATUS.canceled, TASK_STATUS.failed],
};

const DELIVERY_ATTEMPT_TRANSITIONS: Readonly<Record<AttemptStatus, readonly AttemptStatus[]>> = {
  [ATTEMPT_STATUS.running]: [ATTEMPT_STATUS.running, ATTEMPT_STATUS.ready, ATTEMPT_STATUS.failed, ATTEMPT_STATUS.canceled, ATTEMPT_STATUS.interrupted],
  [ATTEMPT_STATUS.ready]: [ATTEMPT_STATUS.ready],
  // Review findings can be resolved after a failed review; the same attempt then closes as ready.
  [ATTEMPT_STATUS.failed]: [ATTEMPT_STATUS.failed, ATTEMPT_STATUS.ready],
  [ATTEMPT_STATUS.canceled]: [ATTEMPT_STATUS.canceled],
  [ATTEMPT_STATUS.interrupted]: [ATTEMPT_STATUS.interrupted],
};

const DELIVERY_CANDIDATE_TRANSITIONS: Readonly<Record<CandidateStatus, readonly CandidateStatus[]>> = {
  [CANDIDATE_STATUS.running]: [CANDIDATE_STATUS.running, CANDIDATE_STATUS.awaitingAcceptance, CANDIDATE_STATUS.failed, CANDIDATE_STATUS.interrupted],
  [CANDIDATE_STATUS.failed]: [CANDIDATE_STATUS.failed, CANDIDATE_STATUS.awaitingAcceptance],
  [CANDIDATE_STATUS.interrupted]: [CANDIDATE_STATUS.interrupted, CANDIDATE_STATUS.awaitingAcceptance],
  [CANDIDATE_STATUS.awaitingAcceptance]: [CANDIDATE_STATUS.awaitingAcceptance, CANDIDATE_STATUS.accepted],
  [CANDIDATE_STATUS.accepted]: [CANDIDATE_STATUS.accepted],
};

/** Shared delivery invariants. No UI state or I/O is owned here. */
export class DeliveryOrderState {
  private constructor() {}

  public static assertMutable(order: DeliveryOrder): void {
    if (order.status === ORDER_STATUS.accepted || order.status === ORDER_STATUS.archived) {
      throw AppError.conflict(AppText.t('已验收或归档的交付单不可修改'));
    }
  }

  /** Apply a legacy mutation callback against a draft, validate the full diff, then commit to memory. */
  public static applyChange(order: DeliveryOrder, change: (order: DeliveryOrder) => void): DeliveryOrder {
    const before = structuredClone(order);
    const draft = structuredClone(order);
    change(draft);
    this.assertValidChange(before, draft);
    const target = order as unknown as Record<string, unknown>;
    for (const key of Object.keys(target)) if (!Object.prototype.hasOwnProperty.call(draft, key)) delete target[key];
    Object.assign(target, draft);
    return order;
  }

  /** Persist-boundary validation; callers must roll back when this throws. */
  public static assertValidChange(before: DeliveryOrder, after: DeliveryOrder): void {
    if (before.status === ORDER_STATUS.archived) {
      if (isDeepStrictEqual(before, after)) return;
      throw AppError.conflict('已归档交付单不可修改（归档终态不可变）');
    }
    if (before.id !== after.id || before.repo !== after.repo || before.requestId !== after.requestId || before.createdAt !== after.createdAt) {
      throw AppError.conflict('交付单身份字段不可修改');
    }
    if (before.version !== after.version || before.updatedAt !== after.updatedAt) {
      throw AppError.conflict('交付单版本和时间由仓储命令维护，回调不可修改');
    }
    if (before.status === ORDER_STATUS.accepted) {
      if (after.status !== ORDER_STATUS.archived) throw AppError.conflict('已验收交付单不可修改，仅允许显式归档');
      const expected = structuredClone(before) as DeliveryOrder as MutableOrder;
      expected.status = ORDER_STATUS.archived;
      if (before.workspacesDiscarded === true) expected.workspacesDiscarded = true;
      else if (after.workspacesDiscarded !== undefined) expected.workspacesDiscarded = after.workspacesDiscarded;
      if (!isDeepStrictEqual(after, expected)) throw AppError.conflict('已验收交付单证据不可修改，仅允许归档状态与工作区清理标记');
      return;
    }
    this.assertOrderTransition(before.status, after.status);
    this.assertTasks(before, after);
    this.assertCandidates(before, after);
    this.assertHistory(before, after);
    if (before.acceptedCommit !== after.acceptedCommit && after.status !== ORDER_STATUS.accepted) {
      throw AppError.conflict('仅验收状态迁移可以写入 acceptedCommit');
    }
    if (after.status === ORDER_STATUS.accepted && after.acceptedCommit === undefined) {
      throw AppError.conflict('验收迁移必须绑定 acceptedCommit');
    }
    if (after.status === ORDER_STATUS.accepted) {
      if (before.status !== ORDER_STATUS.awaitingAcceptance || after.acceptedCommit !== before.candidate?.commit) {
        throw AppError.conflict('验收必须绑定当前已评审候选提交');
      }
    }
  }

  private static assertOrderTransition(before: OrderStatus, after: OrderStatus): void {
    if (!DELIVERY_ORDER_TRANSITIONS[before].includes(after)) {
      throw AppError.conflict(`非法交付单状态迁移：${before} -> ${after}`);
    }
  }

  private static assertTasks(before: DeliveryOrder, after: DeliveryOrder): void {
    const replanned = after.planVersion > before.planVersion;
    const afterById = new Map(after.tasks.map((task) => [task.id, task]));
    for (const old of before.tasks) {
      const next = afterById.get(old.id);
      if (next === undefined) {
        if (!replanned) throw AppError.conflict(`任务 ${old.id} 不可从当前计划删除`);
        continue;
      }
      afterById.delete(old.id);
      // Replanning replaces a task specification with a fresh pending record.
      if (replanned && next.status === TASK_STATUS.pending && next.attempts.length === 0) continue;
      if (!DELIVERY_TASK_TRANSITIONS[old.status].includes(next.status)) {
        throw AppError.conflict(`非法任务状态迁移（${old.id}）：${old.status} -> ${next.status}`);
      }
      this.assertAttempts(old, next);
    }
    for (const created of afterById.values()) {
      if (created.status !== TASK_STATUS.pending || created.attempts.length > 0) {
        throw AppError.conflict(`新增任务 ${created.id} 必须从 pending 且无执行记录开始`);
      }
    }
  }

  private static assertAttempts(before: DeliveryTask, after: DeliveryTask): void {
    if (before.attempts.length !== after.attempts.length) {
      const appended = after.attempts.slice(before.attempts.length);
      if (after.attempts.length > before.attempts.length + 1
        || ([TASK_STATUS.failed, TASK_STATUS.canceled, TASK_STATUS.interrupted] as readonly TaskStatus[]).includes(after.status)) {
        throw AppError.conflict(`任务 ${before.id} 执行记录只能追加一次运行记录`);
      }
      for (let index = 0; index < before.attempts.length; index += 1) {
        if (before.attempts[index]!.id !== after.attempts[index]!.id) throw AppError.conflict(`任务 ${before.id} 执行记录不可删除或重排`);
      }
      for (const attempt of appended) {
        if (attempt.status !== ATTEMPT_STATUS.running || after.status !== TASK_STATUS.running) {
          throw AppError.conflict(`任务 ${before.id} 新执行记录必须以 running 开始`);
        }
      }
    }
    if (after.attempts.length < before.attempts.length) throw AppError.conflict(`任务 ${before.id} 历史执行记录不可删除`);
    const retained = before.attempts.length;
    for (let index = 0; index < retained; index += 1) {
      const previous = before.attempts[index]!;
      const current = after.attempts[index]!;
      if (previous.id !== current.id) throw AppError.conflict(`任务 ${before.id} 执行记录不可删除或重排`);
      if (!DELIVERY_ATTEMPT_TRANSITIONS[previous.status].includes(current.status)) {
        throw AppError.conflict(`非法执行记录状态迁移（${previous.id}）：${previous.status} -> ${current.status}`);
      }
    }
  }

  private static assertCandidates(before: DeliveryOrder, after: DeliveryOrder): void {
    const previous = before.candidate, next = after.candidate;
    if (previous === undefined) {
      if (next !== undefined && this.candidateStatus(next) !== CANDIDATE_STATUS.running) {
        throw AppError.conflict('新集成候选必须从 running 开始');
      }
      return;
    }
    if (next === undefined) return;
    if (next.id !== previous.id) {
      if (this.candidateStatus(next) !== CANDIDATE_STATUS.running || next.commit !== '') {
        throw AppError.conflict('重试集成必须创建新的 running 候选');
      }
      return;
    }
    const from = previous.status, to = this.candidateStatus(next);
    if (from === undefined || to === undefined) return;
    if (!DELIVERY_CANDIDATE_TRANSITIONS[from].includes(to)) {
      throw AppError.conflict(`非法集成候选状态迁移：${from} -> ${to}`);
    }
    if (to === CANDIDATE_STATUS.accepted && after.status !== ORDER_STATUS.accepted) {
      throw AppError.conflict('候选仅可随交付单验收进入 accepted');
    }
  }

  private static candidateStatus(candidate: DeliveryCandidate): CandidateStatus | undefined {
    if (candidate.status !== undefined) return candidate.status;
    return candidate.commit === '' ? CANDIDATE_STATUS.running : undefined;
  }

  private static assertHistory(before: DeliveryOrder, after: DeliveryOrder): void {
    const previousCandidateHistory = before.candidateHistory ?? [];
    const nextCandidateHistory = after.candidateHistory ?? [];
    if (nextCandidateHistory.length < previousCandidateHistory.length) throw AppError.conflict('候选历史不可删除');
    for (let index = 0; index < previousCandidateHistory.length; index += 1) {
      if (!isDeepStrictEqual(previousCandidateHistory[index], nextCandidateHistory[index])) throw AppError.conflict('候选历史不可改写');
    }
    if (before.candidate !== undefined && (after.candidate === undefined || after.candidate.id !== before.candidate.id)) {
      const archived = nextCandidateHistory.at(-1);
      const expected = structuredClone(before.candidate) as DeliveryCandidate;
      if (before.candidate.status === CANDIDATE_STATUS.interrupted && archived !== undefined && archived.status === CANDIDATE_STATUS.interrupted) {
        // Recovery may pin the observed remote head on the interrupted candidate before archiving it.
        if (archived.observedHead !== undefined) expected.observedHead = archived.observedHead;
        else delete expected.observedHead;
      }
      if (nextCandidateHistory.length !== previousCandidateHistory.length + 1 || !isDeepStrictEqual(archived, expected)) {
        throw AppError.conflict('替换或移除候选时必须把原候选完整归档到历史');
      }
    } else if (nextCandidateHistory.length > previousCandidateHistory.length + 1) {
      throw AppError.conflict('候选历史每次只能归档一个候选');
    }
    if (after.status === ORDER_STATUS.accepted && after.candidate?.status !== CANDIDATE_STATUS.accepted) {
      throw AppError.conflict('验收时必须冻结当前候选为 accepted');
    }
    if (after.plans.length < before.plans.length) throw AppError.conflict('计划历史不可删除');
    for (let index = 0; index < before.plans.length; index += 1) {
      if (!isDeepStrictEqual(before.plans[index], after.plans[index])) throw AppError.conflict('已归档计划不可改写');
    }
  }

  public static task(order: DeliveryOrder, id: string): DeliveryTask {
    const task = order.tasks.find((row) => row.id === id);
    if (task === undefined) throw AppError.notFound(AppText.t('任务不存在'));
    return task;
  }

  public static attempt(order: DeliveryOrder, taskId: string, attemptId: string): DeliveryAttempt {
    const attempt = this.task(order, taskId).attempts.find((row) => row.id === attemptId);
    if (attempt === undefined) throw AppError.notFound(AppText.t('执行记录不存在'));
    return attempt;
  }

  public static inputsMatch(order: DeliveryOrder, task: DeliveryTask): boolean {
    const attempt = task.attempts.at(-1);
    return task.dependsOn.every((id) => {
      const upstream = this.task(order, id);
      const artifact = upstream.attempts.at(-1)?.artifact;
      return ([TASK_STATUS.ready, TASK_STATUS.integrated] as readonly string[]).includes(upstream.status) && artifact !== undefined && attempt?.inputs[id] === artifact;
    });
  }

  /** Compatibility helper used by legacy lifecycle code; writes a valid `needsAttention` transition. */
  public static invalidate(order: DeliveryOrder, id: string, reason: string, includeSelf = true): void {
    const affected = new Set(includeSelf ? [id] : []);
    const upstream = new Set([id]);
    for (let changed = true; changed;) {
      changed = false;
      for (const task of order.tasks) if (!upstream.has(task.id) && task.dependsOn.some((dependency) => upstream.has(dependency))) { upstream.add(task.id); affected.add(task.id); changed = true; }
    }
    for (const task of order.tasks) if (affected.has(task.id)) {
      task.status = TASK_STATUS.interrupted; task.reason = reason;
      const attempt = task.attempts.at(-1);
      if (attempt !== undefined) attempt.evidence = attempt.evidence.map((item) => ({ ...item, status: EVIDENCE_STATUS.stale }));
    }
    if (affected.size > 0) {
      this.archiveCandidate(order);
      if (order.status !== ORDER_STATUS.running && order.status !== ORDER_STATUS.paused && order.status !== ORDER_STATUS.archived && order.status !== ORDER_STATUS.accepted) order.status = ORDER_STATUS.needsAttention;
    }
  }

  public static archiveCandidate(order: DeliveryOrder): void {
    if (order.candidate === undefined) return;
    order.candidateHistory ??= [];
    order.candidateHistory.push(structuredClone(order.candidate));
    delete order.candidate;
  }

  public static verified(attempt: DeliveryAttempt, revision: string, requiredChecks: number): boolean {
    return attempt.reviewRevision === revision &&
      attempt.findings.every((finding) => finding.status !== FINDING_STATUS.open) &&
      attempt.evidence.filter((item) => item.status !== EVIDENCE_STATUS.skipped).length === requiredChecks &&
      attempt.evidence.every((item) => item.status === EVIDENCE_STATUS.skipped || (item.status === EVIDENCE_STATUS.passed && item.revision === revision));
  }

  /** Stable, secret-free command intent digest. Missing intent means the aggregate+key identity. */
  public static intentDigest(intent?: unknown): string {
    return createHash('sha256').update(JSON.stringify(this.canonical(intent ?? 'command'))).digest('hex');
  }

  private static canonical(value: unknown): unknown {
    if (Array.isArray(value)) return value.map((item) => this.canonical(item));
    if (value !== null && typeof value === 'object') {
      const record = value as Record<string, unknown>;
      return Object.fromEntries(Object.keys(record).sort().map((key) => [key, this.canonical(record[key])]));
    }
    return value;
  }
}
