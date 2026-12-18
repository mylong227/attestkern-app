import {
  COLLAB_TASK_STATUS_VALUES,
  IMPACT_AFFECTED_MATCH_VALUES,
  IMPACT_AFFECTED_SOURCE_VALUES,
  IMPACT_CATEGORY_VALUES,
  IMPACT_FILE_CHANGE_VALUES,
  IMPACT_FINDING_CODE_VALUES,
  IMPACT_REPORT_STATUS_VALUES,
  IMPACT_WARNING_CODE_VALUES,
  RISK_LEVEL_VALUES,
  TASK_DEPENDENCY_KIND_VALUES,
  TASK_STATUS_VALUES,
} from '@attestkern/app-contracts';
import type { ImpactReport } from '@attestkern/app-contracts';
import { AppText } from '../../../i18n/AppText.ts';
import { AppError } from '../../runtime/AppError.ts';

/**
 * 持久化影响报告的结构与取值校验（不可信文件边界）。
 *
 * 只校验结构与词表取值；`contentHash` 与内容一致性由 `ImpactReportStore` 计算核对。
 */
export class ImpactReportValidator {
  private static readonly REPORT_ID = /^imp_[a-f0-9-]{36}$/u;
  private static readonly HASH_REF = /^[a-f0-9]{40,64}$/u;
  private static readonly HASH_HEX = /^[a-f0-9]{64}$/u;
  private static readonly STATUS_VALUES = new Set<string>([...TASK_STATUS_VALUES, ...COLLAB_TASK_STATUS_VALUES]);

  public static validate(value: unknown, expectedId: string): ImpactReport {
    const report = this.record(value, expectedId);
    if (report['schema'] !== 1) this.fail(expectedId);
    const id = this.text(report['id'], expectedId);
    if (!this.REPORT_ID.test(id) || id !== expectedId) this.fail(expectedId);
    this.text(report['repo'], expectedId);
    this.ref(report['base'], expectedId);
    this.ref(report['head'], expectedId);
    if (report['orderId'] !== undefined) this.text(report['orderId'], expectedId);
    if (report['planVersion'] !== undefined) this.integer(report['planVersion'], expectedId, 1);
    this.integer(report['policyVersion'], expectedId, 1);
    this.text(report['requestId'], expectedId);
    this.choice(report['status'], IMPACT_REPORT_STATUS_VALUES, expectedId);
    this.choice(report['riskLevel'], RISK_LEVEL_VALUES, expectedId);
    const createdAt = this.text(report['createdAt'], expectedId);
    if (!Number.isFinite(Date.parse(createdAt))) this.fail(expectedId);
    this.integer(report['durationMs'], expectedId, 0);
    this.summary(report['summary'], expectedId);
    this.files(report['files'], expectedId);
    this.findings(report['findings'], expectedId);
    this.affected(report['affected'], expectedId);
    this.warnings(report['warnings'], expectedId);
    const contentHash = this.text(report['contentHash'], expectedId);
    if (!this.HASH_HEX.test(contentHash)) this.fail(expectedId);
    return value as ImpactReport;
  }

  private static summary(value: unknown, id: string): void {
    const summary = this.record(value, id);
    for (const key of ['changedFiles', 'affectedOrders', 'affectedTasks', 'findings'] as const) {
      this.integer(summary[key], id, 0);
    }
    const categories = this.record(summary['filesByCategory'], id);
    for (const [key, count] of Object.entries(categories)) {
      this.choice(key, IMPACT_CATEGORY_VALUES, id);
      this.integer(count, id, 0);
    }
  }

  private static files(value: unknown, id: string): void {
    const rows = this.array(value, id);
    for (const raw of rows) {
      const file = this.record(raw, id);
      this.text(file['path'], id);
      this.choice(file['change'], IMPACT_FILE_CHANGE_VALUES, id);
      this.choice(file['category'], IMPACT_CATEGORY_VALUES, id);
      if (file['oldPath'] !== undefined) this.text(file['oldPath'], id);
    }
  }

  private static findings(value: unknown, id: string): void {
    const rows = this.array(value, id);
    for (const raw of rows) {
      const finding = this.record(raw, id);
      this.text(finding['id'], id);
      this.choice(finding['code'], IMPACT_FINDING_CODE_VALUES, id);
      this.choice(finding['category'], IMPACT_CATEGORY_VALUES, id);
      this.choice(finding['riskLevel'], RISK_LEVEL_VALUES, id);
      this.strings(finding['paths'], id);
      for (const key of ['repositoryIds', 'taskIds', 'orderIds'] as const) {
        if (finding[key] !== undefined) this.strings(finding[key], id);
      }
      if (finding['count'] !== undefined) this.integer(finding['count'], id, 0);
    }
  }

  private static affected(value: unknown, id: string): void {
    const rows = this.array(value, id);
    for (const raw of rows) {
      const row = this.record(raw, id);
      this.choice(row['source'], IMPACT_AFFECTED_SOURCE_VALUES, id);
      this.text(row['orderId'], id);
      this.text(row['taskId'], id);
      for (const key of ['repositoryId', 'repositoryName'] as const) {
        if (row[key] !== undefined) this.text(row[key], id);
      }
      if (row['dependencyKind'] !== undefined) this.choice(row['dependencyKind'], TASK_DEPENDENCY_KIND_VALUES, id);
      if (typeof row['status'] !== 'string' || !this.STATUS_VALUES.has(row['status'])) this.fail(id);
      this.choice(row['match'], IMPACT_AFFECTED_MATCH_VALUES, id);
      if (row['paths'] !== undefined) this.strings(row['paths'], id);
      if (row['commit'] !== undefined) this.ref(row['commit'], id);
    }
  }

  private static warnings(value: unknown, id: string): void {
    const rows = this.array(value, id);
    for (const raw of rows) {
      const warning = this.record(raw, id);
      this.choice(warning['code'], IMPACT_WARNING_CODE_VALUES, id);
      if (warning['value'] !== undefined) this.text(warning['value'], id);
      if (warning['count'] !== undefined) this.integer(warning['count'], id, 0);
    }
  }

  private static record(value: unknown, id: string): Record<string, unknown> {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) this.fail(id);
    return value as Record<string, unknown>;
  }

  private static array(value: unknown, id: string): readonly unknown[] {
    if (!Array.isArray(value)) this.fail(id);
    return value as readonly unknown[];
  }

  private static text(value: unknown, id: string): string {
    if (typeof value !== 'string' || value.trim() === '') this.fail(id);
    return value;
  }

  private static ref(value: unknown, id: string): string {
    if (typeof value !== 'string' || !this.HASH_REF.test(value)) this.fail(id);
    return value;
  }

  private static choice(value: unknown, values: readonly string[], id: string): void {
    if (typeof value !== 'string' || !values.includes(value)) this.fail(id);
  }

  private static integer(value: unknown, id: string, min: number): number {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min) this.fail(id);
    return value;
  }

  private static strings(value: unknown, id: string): readonly string[] {
    const rows = this.array(value, id);
    return rows.map((item) => this.text(item, id));
  }

  private static fail(id: string): never {
    throw new AppError({
      code: 'internal',
      effect: 'none',
      message: AppText.t('影响报告格式不支持，保留原文件：') + id,
    });
  }
}
