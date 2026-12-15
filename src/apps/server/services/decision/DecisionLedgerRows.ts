// 决策账本**行分类**（2026-11-21 P3 从 decisionLedgerService.ts 拆出）：
// 单行组装 + 最终去向判定表 + 依据分类——纯函数，无状态。

import type {
  AatRecord,
  AuditApprovalRecord,
  AuditContextTaintRecord,
  AuditDecisionRecord,
} from '../../../../host/kernel/util.ts';
import type { TurnSlice } from '../proof/ProofTurnSlicer.ts';
import {
  APPROVAL_RESULT,
  DECISION_BASIS,
  DECISION_DISPOSITION,
  DECISION_RESULT,
} from '@attestkern/app-contracts';
import type { DecisionBasis, DecisionDisposition, DecisionRow } from './DecisionTypes.ts';
import { turnOf } from './DecisionLedgerAccess.ts';

/**
 * 单条决策行。
 * @param record 原始决策记录。
 * @param aat AAT 投影。
 * @param eventIndex 原始事件下标。
 * @param slices 回合区间。
 * @param approvals 审批记录。
 * @param taint CTA 记录（可选）。
 * @param executed 是否有 tool_call。
 * @returns 行。
 */
export function rowOf(
  record: AuditDecisionRecord,
  aat: AatRecord,
  eventIndex: number,
  slices: readonly TurnSlice[],
  approvals: readonly AuditApprovalRecord[],
  taint: AuditContextTaintRecord | undefined,
  executed: boolean,
): DecisionRow {
  const slice = turnOf(eventIndex, slices);
  const disposition = dispositionOf(record, approvals, executed);
  const effectClass = record.conformal?.effectClass ?? taint?.effectClass;
  return {
    recordId: aat.recordId,
    turnIndex: slice?.turnIndex ?? 0,
    displayIndex: slice?.displayIndex ?? 0,
    at: record.at,
    toolName: record.toolName,
    result: record.result,
    disposition,
    basis: basisOf(record, approvals),
    ...(effectClass !== undefined ? { effectClass } : {}),
    ...(record.conformal !== undefined
      ? { riskScore: record.conformal.riskScore, threshold: record.conformal.threshold }
      : {}),
    ...(record.authorizationId !== undefined ? { authorizationId: record.authorizationId } : {}),
    ...(record.principal !== undefined ? { principal: record.principal } : {}),
  };
}

/**
 * 最终去向（判定表；不把 require_approval 一律当「未执行」）。
 * @param record 决策记录。
 * @param approvals 审批记录。
 * @param executed 是否有 tool_call。
 * @returns 去向。
 */
function dispositionOf(
  record: AuditDecisionRecord,
  approvals: readonly AuditApprovalRecord[],
  executed: boolean,
): DecisionDisposition {
  const conformal = record.conformal !== undefined;
  const approved = approvals.some((item) => item.result === APPROVAL_RESULT.approved || item.result === APPROVAL_RESULT.override);
  const rejected = approvals.some((item) => item.result === APPROVAL_RESULT.rejected || item.result === APPROVAL_RESULT.expired);
  switch (record.result) {
    case DECISION_RESULT.deny:
      return conformal ? DECISION_DISPOSITION.deniedAfterConformal : DECISION_DISPOSITION.denied;
    case DECISION_RESULT.unavailable:
      return DECISION_DISPOSITION.unavailable;
    case DECISION_RESULT.requireApproval:
      if (rejected) return conformal ? DECISION_DISPOSITION.deniedAfterConformal : DECISION_DISPOSITION.denied;
      if (!approved) return DECISION_DISPOSITION.escalatedPending;
      return executed ? DECISION_DISPOSITION.allowedByApproval : DECISION_DISPOSITION.approvedNotExecuted;
    case DECISION_RESULT.noRule:
      return record.defaultApplied === 'deny'
        ? DECISION_DISPOSITION.denied
        : executed
          ? DECISION_DISPOSITION.allowed
          : DECISION_DISPOSITION.escalatedPending;
    case DECISION_RESULT.allow:
      if (conformal) return DECISION_DISPOSITION.allowedByConformal;
      return approved ? DECISION_DISPOSITION.allowedByApproval : DECISION_DISPOSITION.allowed;
    default:
      return DECISION_DISPOSITION.unavailable;
  }
}

/**
 * 依据分类（共形 > 人工 > 规则 > 默认 > 未知）。
 * @param record 决策记录。
 * @param approvals 审批记录。
 * @returns 分类。
 */
function basisOf(
  record: AuditDecisionRecord,
  approvals: readonly AuditApprovalRecord[],
): DecisionBasis {
  if (record.conformal !== undefined) return DECISION_BASIS.conformal;
  if (
    approvals.some(
      (item) =>
        item.result === APPROVAL_RESULT.approved ||
        item.result === APPROVAL_RESULT.rejected ||
        item.result === APPROVAL_RESULT.override,
    )
  ) {
    return DECISION_BASIS.human;
  }
  if (record.result === 'unavailable') return DECISION_BASIS.unavailable;
  if (record.result === DECISION_RESULT.noRule) return DECISION_BASIS.default;
  if (record.result === 'deny' && /rule/iu.test(record.evaluatorId)) return DECISION_BASIS.rule;
  return DECISION_BASIS.unknown;
}
