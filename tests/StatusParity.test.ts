/**
 * 状态词表的**单源一致性**门禁（2026-12-15）。
 *
 * 状态值此前有两条独立副本：DTO 里的联合类型、调用点里的字符串字面量。全项目实测
 * 365 处比较/赋值 + 29 处成员数组，加一个状态要改十几处，漏一处就是「状态机里存在
 * 但比较点不认」的静默缺陷。现在唯一出处是 `packages/contracts/src/Statuses.ts` 的
 * `*_VALUES` 值表 + `typeof` 派生类型 + 常量对象。本判据保证：
 *
 *  ① 值表 ↔ 常量对象一一对应（漏一个常量 = 调用方只能写回裸字符串）；
 *  ② DTO 字段引用派生类型、不再手抄联合（改值表时 DTO 自动跟上）；
 *  ③ 内核镜像的 `WORKFLOW_STEP_STATUS_VALUES` 与内核 .d.ts 逐值一致（内核升版就红）；
 *  ④ 生产代码里不再出现「锚定的状态比较/赋值/字面量对象」（`status === 'x'` /
 *     `row.status = 'x'` / `{ state: 'x' }`）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  AGENT_KIND,
  AGENT_KIND_VALUES,
  APPLY_OUTCOME,
  APPLY_OUTCOME_VALUES,
  APPROVAL_DECISION,
  APPROVAL_DECISION_VALUES,
  APPROVAL_PHASE,
  APPROVAL_PHASE_VALUES,
  APPROVAL_RESULT,
  APPROVAL_RESULT_VALUES,
  ATTACHMENT_KIND,
  ATTACHMENT_KIND_VALUES,
  ATTEMPT_PHASE,
  ATTEMPT_PHASE_VALUES,
  ATTEMPT_STATUS,
  ATTEMPT_STATUS_VALUES,
  AUDIT_STATUS,
  AUDIT_STATUS_VALUES,
  CHARGE_STATUS,
  CHARGE_STATUS_VALUES,
  CHAT_ATTACHMENT_KIND,
  CHAT_ATTACHMENT_KIND_VALUES,
  CHECK_ENV_STATUS,
  CHECK_ENV_STATUS_VALUES,
  COLLAB_ROLE,
  COLLAB_ROLE_VALUES,
  COLLAB_TASK_STATUS,
  COLLAB_TASK_STATUS_VALUES,
  COMPACTION_FAILURE,
  COMPACTION_FAILURE_VALUES,
  CONFORMAL_STATUS,
  CONFORMAL_STATUS_VALUES,
  CONNECTION_STATE,
  CONNECTION_STATE_VALUES,
  CONTEXT_SOURCE,
  CONTEXT_SOURCE_VALUES,
  DECISION_BASIS,
  DECISION_BASIS_VALUES,
  DECISION_CHECK_CODE,
  DECISION_CHECK_CODE_VALUES,
  DECISION_DISPOSITION,
  DECISION_DISPOSITION_VALUES,
  DECISION_EFFECT_CLASS,
  DECISION_EFFECT_CLASS_VALUES,
  DECISION_FAILURE,
  DECISION_FAILURE_VALUES,
  DECISION_RESULT,
  DECISION_RESULT_VALUES,
  DEPENDENCY_POLICY,
  DEPENDENCY_POLICY_VALUES,
  DESKTOP_LOCALE,
  DESKTOP_LOCALE_SETTING,
  DESKTOP_LOCALE_SETTING_VALUES,
  DESKTOP_LOCALE_VALUES,
  DIFF_LINE_KIND,
  DIFF_LINE_KIND_VALUES,
  DIFF_SIDE,
  DIFF_SIDE_VALUES,
  EVIDENCE_STATUS,
  EVIDENCE_STATUS_VALUES,
  FINDING_RESOLUTION,
  FINDING_RESOLUTION_VALUES,
  FINDING_SEVERITY,
  FINDING_SEVERITY_VALUES,
  FINDING_STATUS,
  FINDING_STATUS_VALUES,
  FLEET_ISOLATION,
  FLEET_ISOLATION_VALUES,
  FLEET_PATCH_FAILURE,
  FLEET_PATCH_FAILURE_VALUES,
  FLEET_STATUS,
  FLEET_STATUS_VALUES,
  FLEET_VERIFICATION,
  FLEET_VERIFICATION_VALUES,
  FS_NODE_KIND,
  FS_NODE_KIND_VALUES,
  GRAPH_NODE_STATUS,
  GRAPH_NODE_STATUS_VALUES,
  HANDOFF_SOURCE,
  HANDOFF_SOURCE_VALUES,
  HARNESS_STATE,
  HARNESS_STATE_VALUES,
  HEALTH_STATUS,
  HEALTH_STATUS_VALUES,
  IMPACT_REPORT_STATUS,
  IMPACT_REPORT_STATUS_VALUES,
  INTERJECT_ACTION,
  INTERJECT_ACTION_VALUES,
  KERNEL_HEALTH,
  KERNEL_HEALTH_VALUES,
  LOAD_STATE,
  LOAD_STATE_VALUES,
  ORDER_STATUS,
  ORDER_STATUS_VALUES,
  PANEL_SCOPE,
  PANEL_SCOPE_VALUES,
  PERMISSION_RULE_DECISION,
  PERMISSION_RULE_DECISION_VALUES,
  PROOF_CHECK_CODE,
  PROOF_CHECK_CODE_VALUES,
  PROOF_FAILURE,
  PROOF_FAILURE_VALUES,
  PROOF_STATE,
  PROOF_STATE_VALUES,
  PROOF_VERIFY_FAILURE,
  PROOF_VERIFY_FAILURE_VALUES,
  PROVIDER_CONFIG_STATUS,
  PROVIDER_CONFIG_STATUS_VALUES,
  PROVIDER_PROBE_SOURCE,
  PROVIDER_PROBE_SOURCE_VALUES,
  PR_CHECK_STATUS,
  PR_CHECK_STATUS_VALUES,
  PR_REVIEW_STATUS,
  PR_REVIEW_STATUS_VALUES,
  PULL_REQUEST_STATUS,
  PULL_REQUEST_STATUS_VALUES,
  REPAIR_SOURCE,
  REPAIR_SOURCE_VALUES,
  RETRIEVAL_MODE,
  RETRIEVAL_MODE_VALUES,
  REWRITER_MODE,
  REWRITER_MODE_VALUES,
  RISK_LEVEL,
  RISK_LEVEL_VALUES,
  SEARCH_HIT_KIND,
  SEARCH_HIT_KIND_VALUES,
  SESSION_DURATION_STATE,
  SESSION_DURATION_STATE_VALUES,
  SESSION_FAILURE,
  SESSION_FAILURE_VALUES,
  SIGNATURE_ALGORITHM,
  SIGNATURE_ALGORITHM_VALUES,
  SKILL_EDIT_MODE,
  SKILL_EDIT_MODE_VALUES,
  SKILL_SOURCE,
  SKILL_SOURCE_VALUES,
  SOURCE_TOOL_STATUS,
  SOURCE_TOOL_STATUS_VALUES,
  STATUS_KIND,
  STATUS_KIND_VALUES,
  STREAM_PHASE,
  STREAM_PHASE_VALUES,
  STRUCTURAL_STATUS,
  STRUCTURAL_STATUS_VALUES,
  TASK_DEPENDENCY_KIND,
  TASK_DEPENDENCY_KIND_VALUES,
  TASK_STATUS,
  TASK_STATUS_VALUES,
  THEME_MODE,
  THEME_MODE_VALUES,
  THEME_PREFERENCE,
  THEME_PREFERENCE_VALUES,
  TOAST_KIND,
  TOAST_KIND_VALUES,
  TODO_STATUS,
  TODO_STATUS_VALUES,
  TOGGLE_STATE,
  TOGGLE_STATE_VALUES,
  TOOL_STATUS,
  TOOL_STATUS_VALUES,
  UPDATE_STATE,
  UPDATE_STATE_VALUES,
  USAGE_STATUS,
  USAGE_STATUS_VALUES,
  VERDICT_STATUS,
  VERDICT_STATUS_VALUES,
  WEBHOOK_REPAIR_SOURCE,
  WEBHOOK_REPAIR_SOURCE_VALUES,
  WORKFLOW_STEP_STATUS,
  WORKFLOW_STEP_STATUS_VALUES,
} from '@attestkern/app-contracts';

const DELIVERY = join('packages', 'contracts', 'src', 'delivery');

/** 递归收集 .ts/.tsx（跳过 node_modules/dist）。 */
function collect(dir: string, out: string[] = []): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of entries) {
    if (name === 'node_modules' || name === 'dist') continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) collect(full, out);
    else if (/\.(?:ts|tsx)$/u.test(name)) out.push(full);
  }
  return out;
}

/**
 * 抹掉注释（判据只认代码）。
 *
 * 逐字符扫描而不是正则：注释里常出现 `status === 'pass'` 的**反例说明**，若按行抹除，
 * 块注释中的空行会让后续行号错位（曾导致报错指到无关行）。
 * @param source 源文本
 * @returns 等长文本，注释字符替换为空格（保留换行）
 */
function stripComments(source: string): string {
  const chars = [...source];
  let i = 0;
  while (i < chars.length) {
    if (chars[i] === '/' && chars[i + 1] === '/') {
      while (i < chars.length && chars[i] !== '\n') {
        chars[i] = ' ';
        i += 1;
      }
      continue;
    }
    if (chars[i] === '/' && chars[i + 1] === '*') {
      while (i < chars.length && !(chars[i] === '*' && chars[i + 1] === '/')) {
        if (chars[i] !== '\n') chars[i] = ' ';
        i += 1;
      }
      chars[i] = ' ';
      chars[i + 1] = ' ';
      i += 2;
      continue;
    }
    i += 1;
  }
  return chars.join('');
}

/** 值表 ↔ 常量对象：取值集合必须一致（键名可驼峰化，值不许增删）。 */
function assertConstMatches(label: string, values: readonly string[], constants: Record<string, string>): void {
  assert.deepEqual(
    [...Object.values(constants)].sort(),
    [...values].sort(),
    `${label}：常量对象取值与值表不一致（漏声明或多声明）`,
  );
}

const FAMILIES: readonly (readonly [string, readonly string[], Record<string, string>])[] = [
  ['AGENT_KIND', AGENT_KIND_VALUES, AGENT_KIND],
  ['APPLY_OUTCOME', APPLY_OUTCOME_VALUES, APPLY_OUTCOME],
  ['APPROVAL_DECISION', APPROVAL_DECISION_VALUES, APPROVAL_DECISION],
  ['APPROVAL_PHASE', APPROVAL_PHASE_VALUES, APPROVAL_PHASE],
  ['APPROVAL_RESULT', APPROVAL_RESULT_VALUES, APPROVAL_RESULT],
  ['ATTACHMENT_KIND', ATTACHMENT_KIND_VALUES, ATTACHMENT_KIND],
  ['ATTEMPT_PHASE', ATTEMPT_PHASE_VALUES, ATTEMPT_PHASE],
  ['ATTEMPT_STATUS', ATTEMPT_STATUS_VALUES, ATTEMPT_STATUS],
  ['AUDIT_STATUS', AUDIT_STATUS_VALUES, AUDIT_STATUS],
  ['CHARGE_STATUS', CHARGE_STATUS_VALUES, CHARGE_STATUS],
  ['IMPACT_REPORT_STATUS', IMPACT_REPORT_STATUS_VALUES, IMPACT_REPORT_STATUS],
  ['CHAT_ATTACHMENT_KIND', CHAT_ATTACHMENT_KIND_VALUES, CHAT_ATTACHMENT_KIND],
  ['CHECK_ENV_STATUS', CHECK_ENV_STATUS_VALUES, CHECK_ENV_STATUS],
  ['COLLAB_ROLE', COLLAB_ROLE_VALUES, COLLAB_ROLE],
  ['COLLAB_TASK_STATUS', COLLAB_TASK_STATUS_VALUES, COLLAB_TASK_STATUS],
  ['COMPACTION_FAILURE', COMPACTION_FAILURE_VALUES, COMPACTION_FAILURE],
  ['CONFORMAL_STATUS', CONFORMAL_STATUS_VALUES, CONFORMAL_STATUS],
  ['CONNECTION_STATE', CONNECTION_STATE_VALUES, CONNECTION_STATE],
  ['CONTEXT_SOURCE', CONTEXT_SOURCE_VALUES, CONTEXT_SOURCE],
  ['DECISION_BASIS', DECISION_BASIS_VALUES, DECISION_BASIS],
  ['DECISION_CHECK_CODE', DECISION_CHECK_CODE_VALUES, DECISION_CHECK_CODE],
  ['DECISION_DISPOSITION', DECISION_DISPOSITION_VALUES, DECISION_DISPOSITION],
  ['DECISION_EFFECT_CLASS', DECISION_EFFECT_CLASS_VALUES, DECISION_EFFECT_CLASS],
  ['DECISION_FAILURE', DECISION_FAILURE_VALUES, DECISION_FAILURE],
  ['DECISION_RESULT', DECISION_RESULT_VALUES, DECISION_RESULT],
  ['DEPENDENCY_POLICY', DEPENDENCY_POLICY_VALUES, DEPENDENCY_POLICY],
  ['DESKTOP_LOCALE_SETTING', DESKTOP_LOCALE_SETTING_VALUES, DESKTOP_LOCALE_SETTING],
  ['DESKTOP_LOCALE', DESKTOP_LOCALE_VALUES, DESKTOP_LOCALE],
  ['DIFF_LINE_KIND', DIFF_LINE_KIND_VALUES, DIFF_LINE_KIND],
  ['DIFF_SIDE', DIFF_SIDE_VALUES, DIFF_SIDE],
  ['EVIDENCE_STATUS', EVIDENCE_STATUS_VALUES, EVIDENCE_STATUS],
  ['FINDING_RESOLUTION', FINDING_RESOLUTION_VALUES, FINDING_RESOLUTION],
  ['FINDING_SEVERITY', FINDING_SEVERITY_VALUES, FINDING_SEVERITY],
  ['FINDING_STATUS', FINDING_STATUS_VALUES, FINDING_STATUS],
  ['FLEET_ISOLATION', FLEET_ISOLATION_VALUES, FLEET_ISOLATION],
  ['FLEET_PATCH_FAILURE', FLEET_PATCH_FAILURE_VALUES, FLEET_PATCH_FAILURE],
  ['FLEET_STATUS', FLEET_STATUS_VALUES, FLEET_STATUS],
  ['FLEET_VERIFICATION', FLEET_VERIFICATION_VALUES, FLEET_VERIFICATION],
  ['FS_NODE_KIND', FS_NODE_KIND_VALUES, FS_NODE_KIND],
  ['GRAPH_NODE_STATUS', GRAPH_NODE_STATUS_VALUES, GRAPH_NODE_STATUS],
  ['HANDOFF_SOURCE', HANDOFF_SOURCE_VALUES, HANDOFF_SOURCE],
  ['HARNESS_STATE', HARNESS_STATE_VALUES, HARNESS_STATE],
  ['HEALTH_STATUS', HEALTH_STATUS_VALUES, HEALTH_STATUS],
  ['INTERJECT_ACTION', INTERJECT_ACTION_VALUES, INTERJECT_ACTION],
  ['KERNEL_HEALTH', KERNEL_HEALTH_VALUES, KERNEL_HEALTH],
  ['LOAD_STATE', LOAD_STATE_VALUES, LOAD_STATE],
  ['ORDER_STATUS', ORDER_STATUS_VALUES, ORDER_STATUS],
  ['PANEL_SCOPE', PANEL_SCOPE_VALUES, PANEL_SCOPE],
  ['PERMISSION_RULE_DECISION', PERMISSION_RULE_DECISION_VALUES, PERMISSION_RULE_DECISION],
  ['PROOF_CHECK_CODE', PROOF_CHECK_CODE_VALUES, PROOF_CHECK_CODE],
  ['PROOF_FAILURE', PROOF_FAILURE_VALUES, PROOF_FAILURE],
  ['PROOF_STATE', PROOF_STATE_VALUES, PROOF_STATE],
  ['PROOF_VERIFY_FAILURE', PROOF_VERIFY_FAILURE_VALUES, PROOF_VERIFY_FAILURE],
  ['PROVIDER_CONFIG_STATUS', PROVIDER_CONFIG_STATUS_VALUES, PROVIDER_CONFIG_STATUS],
  ['PROVIDER_PROBE_SOURCE', PROVIDER_PROBE_SOURCE_VALUES, PROVIDER_PROBE_SOURCE],
  ['PR_CHECK_STATUS', PR_CHECK_STATUS_VALUES, PR_CHECK_STATUS],
  ['PR_REVIEW_STATUS', PR_REVIEW_STATUS_VALUES, PR_REVIEW_STATUS],
  ['PULL_REQUEST_STATUS', PULL_REQUEST_STATUS_VALUES, PULL_REQUEST_STATUS],
  ['REPAIR_SOURCE', REPAIR_SOURCE_VALUES, REPAIR_SOURCE],
  ['RETRIEVAL_MODE', RETRIEVAL_MODE_VALUES, RETRIEVAL_MODE],
  ['REWRITER_MODE', REWRITER_MODE_VALUES, REWRITER_MODE],
  ['RISK_LEVEL', RISK_LEVEL_VALUES, RISK_LEVEL],
  ['SEARCH_HIT_KIND', SEARCH_HIT_KIND_VALUES, SEARCH_HIT_KIND],
  ['SESSION_DURATION_STATE', SESSION_DURATION_STATE_VALUES, SESSION_DURATION_STATE],
  ['SESSION_FAILURE', SESSION_FAILURE_VALUES, SESSION_FAILURE],
  ['SIGNATURE_ALGORITHM', SIGNATURE_ALGORITHM_VALUES, SIGNATURE_ALGORITHM],
  ['SKILL_EDIT_MODE', SKILL_EDIT_MODE_VALUES, SKILL_EDIT_MODE],
  ['SKILL_SOURCE', SKILL_SOURCE_VALUES, SKILL_SOURCE],
  ['SOURCE_TOOL_STATUS', SOURCE_TOOL_STATUS_VALUES, SOURCE_TOOL_STATUS],
  ['STATUS_KIND', STATUS_KIND_VALUES, STATUS_KIND],
  ['STREAM_PHASE', STREAM_PHASE_VALUES, STREAM_PHASE],
  ['STRUCTURAL_STATUS', STRUCTURAL_STATUS_VALUES, STRUCTURAL_STATUS],
  ['TASK_DEPENDENCY_KIND', TASK_DEPENDENCY_KIND_VALUES, TASK_DEPENDENCY_KIND],
  ['TASK_STATUS', TASK_STATUS_VALUES, TASK_STATUS],
  ['THEME_MODE', THEME_MODE_VALUES, THEME_MODE],
  ['THEME_PREFERENCE', THEME_PREFERENCE_VALUES, THEME_PREFERENCE],
  ['TOAST_KIND', TOAST_KIND_VALUES, TOAST_KIND],
  ['TODO_STATUS', TODO_STATUS_VALUES, TODO_STATUS],
  ['TOGGLE_STATE', TOGGLE_STATE_VALUES, TOGGLE_STATE],
  ['TOOL_STATUS', TOOL_STATUS_VALUES, TOOL_STATUS],
  ['UPDATE_STATE', UPDATE_STATE_VALUES, UPDATE_STATE],
  ['USAGE_STATUS', USAGE_STATUS_VALUES, USAGE_STATUS],
  ['VERDICT_STATUS', VERDICT_STATUS_VALUES, VERDICT_STATUS],
  ['WEBHOOK_REPAIR_SOURCE', WEBHOOK_REPAIR_SOURCE_VALUES, WEBHOOK_REPAIR_SOURCE],
  ['WORKFLOW_STEP_STATUS', WORKFLOW_STEP_STATUS_VALUES, WORKFLOW_STEP_STATUS],
];

test('状态常量对象与值表一一对应（每个族都要有可直接引用的常量）', () => {
  for (const [label, values, constants] of FAMILIES) assertConstMatches(label, values, constants);
});

/**
 * DTO 字段必须引用派生类型，不得手抄联合。
 *
 * 只锚定「`字段: TypeName;`」这一形态：手抄联合会被下一条断言拦下
 * （`status: 'a' | 'b';` 不匹配 `status: SomeType;`）。
 */
const DTO_FIELDS: readonly (readonly [string, string, string])[] = [
  ['DeliveryOrder.ts', 'status', 'OrderStatus'],
  ['CollaborationOrder.ts', 'status', 'OrderStatus'],
  ['DeliveryTask.ts', 'status', 'TaskStatus'],
  ['CollaborationTask.ts', 'status', 'CollaborationTaskStatus'],
  ['DeliveryAttempt.ts', 'status', 'AttemptStatus'],
  ['DeliveryAttempt.ts', 'phase', 'AttemptPhase'],
  ['DeliveryEvidence.ts', 'status', 'EvidenceStatus'],
  ['DeliveryFinding.ts', 'status', 'FindingStatus'],
  ['DeliveryUsage.ts', 'status', 'UsageStatus'],
  ['CollaborationCharge.ts', 'status', 'ChargeStatus'],
  ['CollaborationPullRequest.ts', 'status', 'PullRequestStatus'],
  ['DeliveryCheckEnvironment.ts', 'status', 'CheckEnvStatus'],
];

test('DTO 字段引用值表派生类型（改值表时 DTO 自动跟上）', () => {
  const offenders: string[] = [];
  for (const [file, field, typeName] of DTO_FIELDS) {
    const code = stripComments(readFileSync(join(DELIVERY, file), 'utf8'));
    // 字段可能内联在对象类型里（`{ … status: CheckEnvStatus }`），右边界接受 `;` 或 `}`。
    if (!new RegExp(`${field}:\\s*${typeName}\\s*[;}]`, 'u').test(code)) {
      offenders.push(`${file} → ${field} 必须声明为 ${typeName}`);
    }
    if (new RegExp(`${field}:\\s*'[a-z_]+'`, 'u').test(code)) {
      offenders.push(`${file} → ${field} 仍在手抄字面量联合`);
    }
  }
  assert.deepEqual(offenders, [], '交付/协作 DTO 的状态字段必须引用 Statuses.ts 的派生类型');
});

test('内核镜像：WORKFLOW_STEP_STATUS_VALUES 与内核 .d.ts 逐值一致', () => {
  const dts = readFileSync(
    join('node_modules', '@attestkern', 'kernel', 'dist', 'contracts', 'ports', 'autonomy', 'workflowStepStatus.d.ts'),
    'utf8',
  );
  const match = /WORKFLOW_STEP_STATUSES:\s*readonly \[([^\]]*)\]/u.exec(dts);
  assert.ok(match !== null, '内核 workflowStepStatus.d.ts 里找不到 WORKFLOW_STEP_STATUSES（内核改版需同步本判据）');
  // TS 7 的声明生成器可能输出单引号或双引号元组，两种形态都按同一个值表解析。
  const kernelValues = [...match[1]!.matchAll(/["']([a-z_]+)["']/gu)].map((item) => item[1]!);
  assert.deepEqual(
    [...WORKFLOW_STEP_STATUS_VALUES].sort(),
    [...kernelValues].sort(),
    '应用镜像的内核步骤终态与内核值表不一致',
  );
});

/**
 * 状态字面量残留扫描。
 *
 * 只锚定「明确的比较/赋值/字面量对象」形态，避免把 DTO 声明、字典键、mock 夹具误报：
 *   · `status === 'x'` / `status !== 'x'`（含 `row.status` 与裸标识符）
 *   · `row.status = 'x'`
 *   · `{ status: 'x' }`（返回体/推送体里的状态赋值）
 */
test('生产代码不得再写状态比较/赋值/字面量的裸字符串（必须用 *_STATUS 常量）', () => {
  const values = new Set<string>(FAMILIES.flatMap(([, family]) => [...family]));
  const offenders: string[] = [];
  const roots = [join('src', 'apps'), 'src\\host', join('web', 'src'), join('packages', 'contracts', 'src'), join('desktop', 'src')];
  const skip = /Statuses\.ts$|[\\/]test[\\/]|\.test\.|[\\/]dist[\\/]|node_modules/u;
  for (const root of roots) {
    for (const file of collect(root)) {
      if (skip.test(file)) continue;
      const code = stripComments(readFileSync(file, 'utf8'));
      const patterns: readonly RegExp[] = [
        /\.(?:status|state|phase|verdict)\s*(?:===|!==|=)\s*'([a-z_]+)'/gu,
        /(?:^|[^.\w$])(?:status|state|phase|verdict)\s*(?:===|!==)\s*'([a-z_]+)'/gu,
        /(?:status|state|phase|verdict)\s*:\s*'([a-z_]+)'/gu,
      ];
      for (const pattern of patterns) {
        let match: RegExpExecArray | null;
        while ((match = pattern.exec(code)) !== null) {
          if (values.has(match[1]!)) offenders.push(`${file} → '${match[1]!}'`);
        }
      }
    }
  }
  assert.deepEqual(offenders, [], '状态比较/赋值必须用 ORDER_STATUS/TASK_STATUS/… 常量，不得写裸字符串');
});
