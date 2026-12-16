import { AppText } from '../../../i18n/AppText.ts';
import { IMPACT_WARNING_CODE } from '@attestkern/app-contracts';
import type { ImpactDismissal, ImpactReport, ImpactReportView, ImpactWarning } from '@attestkern/app-contracts';
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FileLock } from '../../../../host/kernel/util.ts';
import { DIGEST_ALGORITHM, DIGEST_ENCODING } from '../DigestAlgorithm.ts';

interface RequestRecord {
  readonly requestId: string;
  readonly impactId: string;
  readonly semanticKey: string;
}

interface ReportReadResult {
  readonly report?: ImpactReport;
  readonly corrupt?: string;
}

/**
 * 影响报告的不可变存储：
 *  - `reports/<id>.json` 独占写入（wx），内容带 `contentHash`；
 *  - `requests.jsonl` 记录 requestId/semanticKey → impactId 的幂等索引；
 *  - `dismissals.jsonl` 追加式豁免记录。
 * 损坏文件一律保留原字节：`get` fail-closed 报错，`list` 跳过并回报告警。
 */
export class ImpactReportStore {
  private readonly reportsDir: string;
  private readonly requestsFile: string;
  private readonly dismissalsFile: string;
  private readonly lock: FileLock;
  private closed = false;

  public constructor(public readonly directory: string) {
    mkdirSync(join(directory, 'reports'), { recursive: true });
    this.reportsDir = join(directory, 'reports');
    this.requestsFile = join(directory, 'requests.jsonl');
    this.dismissalsFile = join(directory, 'dismissals.jsonl');
    this.lock = new FileLock(join(directory, 'impact.lock'), { leaseMs: 30000, waitMs: 0 });
  }

  /** 生成新的报告标识（供测试/分析器共用）。 */
  public static nextId(): string {
    return 'imp_' + randomUUID();
  }

  /** 计算报告内容哈希（排除 `contentHash` 字段本身）。 */
  public static hashOf(report: ImpactReport): string {
    const { contentHash: _contentHash, ...rest } = report;
    void _contentHash;
    return createHash(DIGEST_ALGORITHM.sha256).update(JSON.stringify(rest)).digest(DIGEST_ENCODING.hex);
  }

  /** 语义键：repo + base + head + 绑定订单/计划版本 + 策略版本。 */
  public static semanticKey(input: {
    readonly repo: string;
    readonly base: string;
    readonly head: string;
    readonly orderId?: string;
    readonly planVersion?: number;
    readonly policyVersion: number;
  }): string {
    return JSON.stringify([
      input.repo,
      input.base,
      input.head,
      input.orderId ?? '',
      input.planVersion ?? null,
      input.policyVersion,
    ]);
  }

  /** 按 requestId 查已有报告（跨重启幂等）。 */
  public findByRequestId(requestId: string): ImpactReport | undefined {
    const record = this.readRequests().find((item) => item.requestId === requestId);
    if (record === undefined) return undefined;
    const result = this.load(record.impactId);
    if (result.report === undefined) throw new Error(result.corrupt ?? AppText.t('影响报告不存在'));
    return result.report;
  }

  /** 按语义键查已有报告（相同语义快照去重）。 */
  public findBySemanticKey(semanticKey: string): ImpactReport | undefined {
    const record = this.readRequests().find((item) => item.semanticKey === semanticKey);
    if (record === undefined) return undefined;
    const result = this.load(record.impactId);
    if (result.report === undefined) throw new Error(result.corrupt ?? AppText.t('影响报告不存在'));
    return result.report;
  }

  /** 写入新报告（不可覆盖）并登记请求索引。 */
  public create(report: ImpactReport): ImpactReport {
    this.ensureOpen();
    const complete: ImpactReport = { ...report, contentHash: ImpactReportStore.hashOf(report) };
    const file = join(this.reportsDir, complete.id + '.json');
    try {
      const fd = openSync(file, 'wx');
      try {
        writeFileSync(fd, JSON.stringify(complete, null, 2), { encoding: 'utf8' });
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new Error(AppText.t('影响报告已存在，不可覆盖：') + complete.id);
      }
      throw error;
    }
    this.appendRequest({
      requestId: complete.requestId,
      impactId: complete.id,
      semanticKey: ImpactReportStore.semanticKey(complete),
    });
    return complete;
  }

  /** 读取完整视图：损坏/未知 schema 抛错（原字节保留）。 */
  public view(
    id: string,
    staleOf: (report: ImpactReport) => Pick<ImpactReportView, 'stale' | 'staleReason' | 'currentHead'>,
  ): ImpactReportView {
    const result = this.load(id);
    if (result.report === undefined) {
      throw new Error(result.corrupt ?? AppText.t('影响报告不存在'));
    }
    return {
      report: result.report,
      ...staleOf(result.report),
      dismissals: this.dismissalsOf(result.report.id),
    };
  }

  /** 列出全部有效报告摘要；损坏文件跳过并返回告警。 */
  public list(): { reports: ImpactReport[]; warnings: ImpactWarning[] } {
    this.ensureOpen();
    const reports: ImpactReport[] = [];
    const warnings: ImpactWarning[] = [];
    let corrupt = 0;
    let names: string[];
    try {
      names = readdirSync(this.reportsDir).filter((name) => name.endsWith('.json')).sort();
    } catch {
      return { reports, warnings };
    }
    for (const name of names) {
      const id = name.slice(0, -'.json'.length);
      const result = this.load(id);
      if (result.report === undefined) {
        corrupt++;
        continue;
      }
      reports.push(result.report);
    }
    if (corrupt > 0) warnings.push({ code: IMPACT_WARNING_CODE.corruptReport, count: corrupt });
    return { reports, warnings };
  }

  /** 追加豁免记录（同报告+问题重复豁免返回既有记录）。 */
  public dismiss(input: {
    report: ImpactReport;
    findingId: string;
    reason: string;
    actorId: string;
  }): { dismissal: ImpactDismissal; dismissals: ImpactDismissal[] } {
    this.ensureOpen();
    return this.serialized(() => {
      const existing = this.dismissalsOf(input.report.id).find((item) => item.findingId === input.findingId);
      if (existing !== undefined) {
        return { dismissal: existing, dismissals: this.dismissalsOf(input.report.id) };
      }
      const dismissal: ImpactDismissal = {
        reportId: input.report.id,
        reportHash: input.report.contentHash,
        findingId: input.findingId,
        reason: input.reason,
        actorId: input.actorId,
        createdAt: new Date().toISOString(),
      };
      appendFileSync(this.dismissalsFile, JSON.stringify(dismissal) + '\n', { encoding: 'utf8', mode: 0o600 });
      return { dismissal, dismissals: this.dismissalsOf(input.report.id) };
    });
  }

  public close(): void {
    if (this.closed) return;
    this.closed = true;
    this.lock.release();
  }

  private load(id: string): ReportReadResult {
    if (!/^imp_[a-f0-9-]{36}$/u.test(id)) return { corrupt: AppText.t('影响报告标识非法') };
    const file = join(this.reportsDir, id + '.json');
    if (!existsSync(file)) return { corrupt: AppText.t('影响报告不存在：') + id };
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    } catch {
      return { corrupt: AppText.t('影响报告损坏，保留原文件：') + id };
    }
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      return { corrupt: AppText.t('影响报告格式不支持，保留原文件：') + id };
    }
    const report = raw as Partial<ImpactReport>;
    if (report.schema !== 1 || typeof report.contentHash !== 'string') {
      return { corrupt: AppText.t('影响报告格式不支持，保留原文件：') + id };
    }
    if (ImpactReportStore.hashOf(report as ImpactReport) !== report.contentHash) {
      return { corrupt: AppText.t('影响报告校验失败，保留原文件：') + id };
    }
    return { report: report as ImpactReport };
  }

  private readRequests(): RequestRecord[] {
    if (!existsSync(this.requestsFile)) return [];
    try {
      return readFileSync(this.requestsFile, 'utf8')
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line !== '')
        .map((line) => JSON.parse(line) as RequestRecord);
    } catch {
      return [];
    }
  }

  private appendRequest(record: RequestRecord): void {
    appendFileSync(this.requestsFile, JSON.stringify(record) + '\n', { encoding: 'utf8', mode: 0o600 });
  }

  private dismissalsOf(reportId: string): ImpactDismissal[] {
    if (!existsSync(this.dismissalsFile)) return [];
    try {
      return readFileSync(this.dismissalsFile, 'utf8')
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line !== '')
        .map((line) => JSON.parse(line) as ImpactDismissal)
        .filter((item) => item.reportId === reportId);
    } catch {
      return [];
    }
  }

  private ensureOpen(): void {
    if (this.closed) throw new Error(AppText.t('影响分析服务正在关闭'));
  }

  private serialized<T>(action: () => T): T {
    if (!this.lock.tryAcquire()) {
      throw new Error(AppText.t('影响分析报告存储正被另一进程占用'));
    }
    try {
      this.lock.assertHeld();
      return action();
    } finally {
      this.lock.release();
    }
  }
}
