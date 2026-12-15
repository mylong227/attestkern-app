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
  APPROVAL_PHASE,
  APPROVAL_PHASE_VALUES,
  APPROVAL_RESULT,
  APPROVAL_RESULT_VALUES,
  ATTEMPT_PHASE,
  ATTEMPT_PHASE_VALUES,
  ATTEMPT_STATUS,
  ATTEMPT_STATUS_VALUES,
  AUDIT_STATUS,
  AUDIT_STATUS_VALUES,
  CHARGE_STATUS,
  CHARGE_STATUS_VALUES,
  CHECK_ENV_STATUS,
  CHECK_ENV_STATUS_VALUES,
  COLLAB_TASK_STATUS,
  COLLAB_TASK_STATUS_VALUES,
  CONFORMAL_STATUS,
  CONFORMAL_STATUS_VALUES,
  CONNECTION_STATE,
  CONNECTION_STATE_VALUES,
  DECISION_RESULT,
  DECISION_RESULT_VALUES,
  EVIDENCE_STATUS,
  EVIDENCE_STATUS_VALUES,
  FINDING_STATUS,
  FINDING_STATUS_VALUES,
  FLEET_STATUS,
  FLEET_STATUS_VALUES,
  GRAPH_NODE_STATUS,
  GRAPH_NODE_STATUS_VALUES,
  HARNESS_STATE,
  HARNESS_STATE_VALUES,
  HEALTH_STATUS,
  HEALTH_STATUS_VALUES,
  KERNEL_HEALTH,
  KERNEL_HEALTH_VALUES,
  LOAD_STATE,
  LOAD_STATE_VALUES,
  ORDER_STATUS,
  ORDER_STATUS_VALUES,
  PR_CHECK_STATUS,
  PR_CHECK_STATUS_VALUES,
  PR_REVIEW_STATUS,
  PR_REVIEW_STATUS_VALUES,
  PULL_REQUEST_STATUS,
  PULL_REQUEST_STATUS_VALUES,
  SESSION_DURATION_STATE,
  SESSION_DURATION_STATE_VALUES,
  SOURCE_TOOL_STATUS,
  SOURCE_TOOL_STATUS_VALUES,
  STREAM_PHASE,
  STREAM_PHASE_VALUES,
  STRUCTURAL_STATUS,
  STRUCTURAL_STATUS_VALUES,
  TASK_STATUS,
  TASK_STATUS_VALUES,
  TODO_STATUS,
  TODO_STATUS_VALUES,
  TOOL_STATUS,
  TOOL_STATUS_VALUES,
  UPDATE_STATE,
  UPDATE_STATE_VALUES,
  USAGE_STATUS,
  USAGE_STATUS_VALUES,
  VERDICT_STATUS,
  VERDICT_STATUS_VALUES,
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
  ['ORDER_STATUS', ORDER_STATUS_VALUES, ORDER_STATUS],
  ['TASK_STATUS', TASK_STATUS_VALUES, TASK_STATUS],
  ['COLLAB_TASK_STATUS', COLLAB_TASK_STATUS_VALUES, COLLAB_TASK_STATUS],
  ['ATTEMPT_STATUS', ATTEMPT_STATUS_VALUES, ATTEMPT_STATUS],
  ['ATTEMPT_PHASE', ATTEMPT_PHASE_VALUES, ATTEMPT_PHASE],
  ['EVIDENCE_STATUS', EVIDENCE_STATUS_VALUES, EVIDENCE_STATUS],
  ['FINDING_STATUS', FINDING_STATUS_VALUES, FINDING_STATUS],
  ['USAGE_STATUS', USAGE_STATUS_VALUES, USAGE_STATUS],
  ['CHARGE_STATUS', CHARGE_STATUS_VALUES, CHARGE_STATUS],
  ['PULL_REQUEST_STATUS', PULL_REQUEST_STATUS_VALUES, PULL_REQUEST_STATUS],
  ['CHECK_ENV_STATUS', CHECK_ENV_STATUS_VALUES, CHECK_ENV_STATUS],
  ['DECISION_RESULT', DECISION_RESULT_VALUES, DECISION_RESULT],
  ['GRAPH_NODE_STATUS', GRAPH_NODE_STATUS_VALUES, GRAPH_NODE_STATUS],
  ['TOOL_STATUS', TOOL_STATUS_VALUES, TOOL_STATUS],
  ['AUDIT_STATUS', AUDIT_STATUS_VALUES, AUDIT_STATUS],
  ['LOAD_STATE', LOAD_STATE_VALUES, LOAD_STATE],
  ['VERDICT_STATUS', VERDICT_STATUS_VALUES, VERDICT_STATUS],
  ['STRUCTURAL_STATUS', STRUCTURAL_STATUS_VALUES, STRUCTURAL_STATUS],
  ['CONFORMAL_STATUS', CONFORMAL_STATUS_VALUES, CONFORMAL_STATUS],
  ['KERNEL_HEALTH', KERNEL_HEALTH_VALUES, KERNEL_HEALTH],
  ['HEALTH_STATUS', HEALTH_STATUS_VALUES, HEALTH_STATUS],
  ['UPDATE_STATE', UPDATE_STATE_VALUES, UPDATE_STATE],
  ['CONNECTION_STATE', CONNECTION_STATE_VALUES, CONNECTION_STATE],
  ['STREAM_PHASE', STREAM_PHASE_VALUES, STREAM_PHASE],
  ['FLEET_STATUS', FLEET_STATUS_VALUES, FLEET_STATUS],
  ['HARNESS_STATE', HARNESS_STATE_VALUES, HARNESS_STATE],
  ['APPROVAL_PHASE', APPROVAL_PHASE_VALUES, APPROVAL_PHASE],
  ['APPROVAL_RESULT', APPROVAL_RESULT_VALUES, APPROVAL_RESULT],
  ['PR_CHECK_STATUS', PR_CHECK_STATUS_VALUES, PR_CHECK_STATUS],
  ['PR_REVIEW_STATUS', PR_REVIEW_STATUS_VALUES, PR_REVIEW_STATUS],
  ['TODO_STATUS', TODO_STATUS_VALUES, TODO_STATUS],
  ['SESSION_DURATION_STATE', SESSION_DURATION_STATE_VALUES, SESSION_DURATION_STATE],
  ['SOURCE_TOOL_STATUS', SOURCE_TOOL_STATUS_VALUES, SOURCE_TOOL_STATUS],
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
  const kernelValues = [...match[1]!.matchAll(/"([a-z_]+)"/gu)].map((item) => item[1]!);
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
