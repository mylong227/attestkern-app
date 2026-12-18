import { AppText } from '../../../i18n/AppText.ts';
import { isAbsolute } from 'node:path';
import type { DeliveryOrder } from '../../../../types/delivery/DeliveryOrder.ts';
import { DeliveryInput } from './DeliveryInput.ts';
import { validateTaskContract } from '@attestkern/app-contracts/task';
import { AppError } from '../../runtime/AppError.ts';
import {
  CANDIDATE_STATUS_VALUES,
  CHECK_ENV_STATUS_VALUES,
  DEPENDENCY_POLICY_VALUES,
  EVIDENCE_STATUS_VALUES,
  FINDING_SEVERITY_VALUES,
  ORDER_STATUS_VALUES,
  PROCESS_REASON_VALUES,
  USAGE_STATUS_VALUES,
} from '@attestkern/app-contracts';
import type {
  CandidateStatus,
  CheckEnvStatus,
  DependencyPolicy,
  EvidenceStatus,
  FindingSeverity,
  OrderStatus,
  ProcessReason,
  UsageStatus,
} from '@attestkern/app-contracts';

/** Persisted state is an untrusted boundary; malformed records are preserved and rejected. */
export class DeliveryStoredState {
  private constructor() {}
  public static parse(value: unknown): { schema: 1; sequence: number; orders: DeliveryOrder[] } {
    const root = DeliveryInput.record(value);
    this.assert(root['schema'] === 1 && this.integer(root['sequence'], 0) && Array.isArray(root['orders']));
    const orders = root['orders'] as unknown[];
    const ids = new Set<string>();
    for (const value of orders) {
      const order = DeliveryInput.record(value);
      const id = DeliveryInput.text(order['id'], AppText.t('交付单标识'), 100);
      this.assert(/^[a-zA-Z0-9_-]+$/.test(id) && !ids.has(id)); ids.add(id);
      this.assert(isAbsolute(DeliveryInput.text(order['repo'], AppText.t('仓库'), 4096)) && this.hash(order['base']));
      this.assert(this.integer(order['planVersion'], 1) && this.integer(order['version'], 1));
      for (const key of ['requestId', 'title', 'goal', 'createdAt', 'updatedAt']) DeliveryInput.text(order[key], key);
      if (order['contract'] !== undefined) {
        try {
          validateTaskContract(order['contract']);
        } catch {
          this.assert(false);
        }
      }
      DeliveryInput.strings(order['acceptance'], AppText.t('验收项')); DeliveryInput.checks(order['checks']); DeliveryInput.concurrency(order['concurrency']);
      this.assert(ORDER_STATUS_VALUES.includes(String(order['status']) as OrderStatus));
      this.assert(order['workspacesDiscarded'] === undefined || typeof order['workspacesDiscarded'] === 'boolean');
      this.tasks(order['tasks']);
      if (order['target'] !== undefined) { const target = DeliveryInput.record(order['target']); this.assert(typeof target['ref'] === 'string' && target['ref'].startsWith('refs/heads/') && this.hash(target['commit'])); }
      this.assert(order['dependencyPolicy'] === undefined || DEPENDENCY_POLICY_VALUES.includes(String(order['dependencyPolicy']) as DependencyPolicy));
      if (order['pendingPlan'] !== undefined) {
        const draft = DeliveryInput.record(order['pendingPlan']);
        this.assert(draft['sourceVersion'] === order['planVersion'] && draft['version'] === Number(order['planVersion']) + 1); this.tasks(draft['tasks']);
        DeliveryInput.strings(draft['acceptance'], AppText.t('验收项')); DeliveryInput.strings(draft['affectedTaskIds'], AppText.t('受影响任务')); DeliveryInput.text(draft['createdAt'], AppText.t('草稿时间'));
      }
      this.assert(Array.isArray(order['plans']));
      const versions = new Set<number>();
      for (const raw of order['plans'] as unknown[]) {
        const plan = DeliveryInput.record(raw); const version = plan['version'];
        if (plan['acceptance'] !== undefined) DeliveryInput.strings(plan['acceptance'], AppText.t('验收项'));
        this.assert(this.integer(version, 1) && Number(version) < Number(order['planVersion']) && !versions.has(Number(version))); versions.add(Number(version)); this.tasks(plan['tasks']);
      }
      if (order['candidate'] !== undefined) this.candidate(order['candidate']);
      if (order['candidateHistory'] !== undefined) { this.assert(Array.isArray(order['candidateHistory'])); for (const candidate of order['candidateHistory'] as unknown[]) this.candidate(candidate); }
    }
    return value as { schema: 1; sequence: number; orders: DeliveryOrder[] };
  }
  private static tasks(value: unknown): void {
    this.assert(Array.isArray(value));
    const rows = value as unknown[];
    if (rows.length > 0) DeliveryInput.tasks(rows);
    for (const raw of rows) {
      const task = DeliveryInput.record(raw);
      this.assert(['pending', 'queued', 'running', 'ready', 'integrated', 'failed', 'canceled', 'interrupted', 'blocked'].includes(String(task['status'])) && Array.isArray(task['attempts']));
      for (const rawAttempt of task['attempts'] as unknown[]) {
        const attempt = DeliveryInput.record(rawAttempt);
        for (const key of ['id', 'sessionId', 'model', 'startedAt']) DeliveryInput.text(attempt[key], key, 300);
        this.assert(['running', 'ready', 'failed', 'canceled', 'interrupted'].includes(String(attempt['status'])) && ['preparing', 'implementing', 'verifying', 'reviewing', 'finished'].includes(String(attempt['phase'])));
        const inputs = DeliveryInput.record(attempt['inputs']); this.assert(Object.values(inputs).every((input) => this.hash(input)));
        for (const key of ['revision', 'artifact', 'reviewRevision']) this.assert(attempt[key] === undefined || this.hash(attempt[key]));
        this.evidence(attempt['evidence']); this.findings(attempt['findings']);
        for (const key of ['usage', 'reviewUsage']) if (attempt[key] !== undefined) this.usage(attempt[key]);
        if (attempt['reviewModel'] !== undefined) DeliveryInput.text(attempt['reviewModel'], AppText.t('评审模型'), 300);
        if (attempt['environment'] !== undefined) this.executionEnvironment(attempt['environment']);
      }
    }
  }
  private static evidence(value: unknown): void {
    this.assert(Array.isArray(value));
    for (const raw of value as unknown[]) {
      const item = DeliveryInput.record(raw);
      this.assert(typeof item['id'] === 'string' && /^[a-f0-9-]{36}$/.test(item['id']) && this.hash(item['revision']));
      for (const key of ['name', 'attemptId', 'command', 'cwd', 'node', 'executable', 'startedAt', 'endedAt']) DeliveryInput.text(item[key], key, 16000);
      this.assert(typeof item['output'] === 'string' && typeof item['outputTruncated'] === 'boolean' && (item['exitCode'] === null || Number.isInteger(item['exitCode'])) && EVIDENCE_STATUS_VALUES.includes(String(item['status']) as EvidenceStatus));
      if (item['reason'] !== undefined) DeliveryInput.text(item['reason'], AppText.t('执行说明'), 4000);
      if (item['environment'] !== undefined) { const environment = DeliveryInput.record(item['environment']); const runtime = DeliveryInput.record(environment['runtime']); DeliveryInput.text(runtime['executable'], AppText.t('运行时路径'), 4096); DeliveryInput.text(runtime['version'], AppText.t('运行时版本'), 300); this.assert(['host', 'command'].includes(String(runtime['source']))); const manager = DeliveryInput.record(environment['packageManager']); DeliveryInput.text(manager['name'], AppText.t('包管理器'), 100); this.assert(CHECK_ENV_STATUS_VALUES.includes(String(manager['status']) as CheckEnvStatus)); }
    }
  }
  private static findings(value: unknown): void {
    this.assert(Array.isArray(value));
    for (const raw of value as unknown[]) {
      const item = DeliveryInput.record(raw);
      for (const key of ['id', 'path', 'message', 'evidence']) DeliveryInput.text(item[key], key, 4000);
      this.assert(this.hash(item['revision']) && this.integer(item['line'], 1) && FINDING_SEVERITY_VALUES.includes(String(item['severity']) as FindingSeverity) && ['open', 'dismissed', 'accepted'].includes(String(item['status'])));
    }
  }
  private static candidate(value: unknown): void {
    const candidate = DeliveryInput.record(value);
    DeliveryInput.text(candidate['workspace'], AppText.t('候选工作树'), 4096); DeliveryInput.text(candidate['branch'], AppText.t('候选分支'), 200);
    this.assert(candidate['commit'] === '' || this.hash(candidate['commit'])); this.evidence(candidate['evidence']); this.findings(candidate['findings']);
    this.assert(candidate['status'] === undefined || CANDIDATE_STATUS_VALUES.includes(String(candidate['status']) as CandidateStatus));
    if (candidate['environment'] !== undefined) this.executionEnvironment(candidate['environment']);
    if (candidate['acceptance'] !== undefined) DeliveryInput.strings(candidate['acceptance'], AppText.t('验收项'));
    if (candidate['planVersion'] !== undefined) this.assert(this.integer(candidate['planVersion'], 1));
    if (candidate['base'] !== undefined) this.assert(this.hash(candidate['base']));
    if (candidate['observedHead'] !== undefined) this.assert(this.hash(candidate['observedHead']));
    if (candidate['reviewUsage'] !== undefined) this.usage(candidate['reviewUsage']);
    if (candidate['reviewModel'] !== undefined) DeliveryInput.text(candidate['reviewModel'], AppText.t('评审模型'), 300);
  }
  private static executionEnvironment(value: unknown): void {
    const environment = DeliveryInput.record(value);
    this.assert(isAbsolute(DeliveryInput.text(environment['temporaryDirectory'], AppText.t('临时目录'), 4096)) && this.integer(environment['port'], 1) && Number(environment['port']) <= 65535 && DEPENDENCY_POLICY_VALUES.includes(String(environment['dependencyPolicy']) as DependencyPolicy));
    const variables = DeliveryInput.record(environment['variables']); this.assert(Object.values(variables).every((item) => typeof item === 'string'));
    if (environment['preparation'] !== undefined) {
      const preparation = DeliveryInput.record(environment['preparation']); DeliveryInput.text(preparation['command'], AppText.t('验证命令'), 4000);
      this.assert(preparation['exitCode'] === null || Number.isSafeInteger(preparation['exitCode']));
      this.assert(typeof preparation['output'] === 'string' && preparation['output'].length <= 16000);
      this.assert(preparation['reason'] === undefined || PROCESS_REASON_VALUES.includes(String(preparation['reason']) as ProcessReason));
    }
  }

  private static usage(value: unknown): void {
    const usage = DeliveryInput.record(value); this.assert(USAGE_STATUS_VALUES.includes(String(usage['status']) as UsageStatus));
    for (const key of ['inputTokens', 'outputTokens', 'estimatedInputTokens', 'estimatedOutputTokens']) this.assert(usage[key] === undefined || (typeof usage[key] === 'number' && Number.isFinite(usage[key]) && Number(usage[key]) >= 0));
  }
  private static hash(value: unknown): boolean { return typeof value === 'string' && /^[a-f0-9]{40,64}$/.test(value); }
  private static integer(value: unknown, min: number): boolean { return Number.isSafeInteger(value) && Number(value) >= min; }
  private static assert(condition: boolean): void { if (!condition) throw AppError.internal(AppText.t('交付台账损坏或版本不支持，已保留原文件'), 'none'); }
}
