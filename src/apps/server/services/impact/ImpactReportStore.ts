import { AppText } from '../../../i18n/AppText.ts';
import { IMPACT_WARNING_CODE } from '@attestkern/app-contracts';
import type { ImpactDismissal, ImpactReport, ImpactReportView, ImpactWarning } from '@attestkern/app-contracts';
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FileLock } from '../../../../host/kernel/util.ts';
import { DIGEST_ALGORITHM, DIGEST_ENCODING } from '../DigestAlgorithm.ts';
import { ImpactPolicy } from './ImpactPolicy.ts';
import { ImpactReportValidator } from './ImpactReportValidator.ts';
import { ImpactPathOverlap } from './ImpactPathOverlap.ts';
import { AppError } from '../../runtime/AppError.ts';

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
 *  - `requests.jsonl` 记录 requestId/semanticKey → impactId 的幂等索引（与报告写入同一临界区）；
 *  - `dismissals.jsonl` 追加式豁免记录。
 * 损坏文件一律保留原字节：`get` fail-closed 报错，`list` 跳过并回报告警。
 */
export class ImpactReportStore {
  private readonly reportsDir: string;
  private readonly readDirectories: readonly string[];
  private readonly requestsFile: string;
  private readonly dismissalsFile: string;
  private readonly lock: FileLock;
  private closed = false;

  public constructor(public readonly directory: string, legacyDirectory?: string) {
    mkdirSync(join(directory, 'reports'), { recursive: true });
    this.readDirectories = legacyDirectory === undefined ? [directory] : [directory, legacyDirectory];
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

  /** 按 requestId 查已有报告（跨重启幂等；索引与报告不一致时 fail-closed）。 */
  public findByRequestId(requestId: string, repo: string, orderId?: string, planVersion?: number): ImpactReport | undefined {
    const report = this.indexedReport(repo, (record) => record.requestId === requestId);
    if (report !== undefined && (report.orderId !== orderId || report.planVersion !== planVersion)) {
      throw AppError.conflict(AppText.t('影响请求绑定不一致'));
    }
    return report;
  }

  /** 两种去重入口都需要校验完整记录。旧目录中的其他仓库不占用本仓库的请求标识。 */
  private indexedReport(repo: string, matches: (record: RequestRecord) => boolean): ImpactReport | undefined {
    for (const directory of this.readDirectories) {
      for (const record of this.readRequests(join(directory, 'requests.jsonl'))) {
        if (!matches(record)) continue;
        const result = this.load(record.impactId, directory);
        const report = result.report;
        if (report === undefined) {
          throw result.corrupt === undefined
            ? AppError.notFound(AppText.t('影响报告不存在'))
            : new AppError({ code: 'internal', effect: 'none', message: result.corrupt });
        }
        if (report.requestId !== record.requestId || ImpactReportStore.semanticKey(report) !== record.semanticKey) {
          throw new AppError({
            code: 'internal',
            effect: 'none',
            message: AppText.t('影响请求索引不一致'),
          });
        }
        if (ImpactPathOverlap.same(report.repo, repo)) return report;
        if (directory === this.directory) {
          throw new AppError({
            code: 'internal',
            effect: 'none',
            message: AppText.t('影响请求索引不一致'),
          });
        }
      }
    }
    return undefined;
  }

  /** 在互斥区内按 requestId/语义键去重后写入新报告；索引失败时回滚刚写入的报告文件。 */
  public async createOrGet(report: ImpactReport): Promise<{ report: ImpactReport; deduplicated: boolean }> {
    this.ensureOpen();
    return this.serialized(() => {
      const existingByRequest = this.findByRequestId(report.requestId, report.repo, report.orderId, report.planVersion);
      if (existingByRequest !== undefined) return { report: existingByRequest, deduplicated: true };
      const semanticKey = ImpactReportStore.semanticKey(report);
      const existingBySemantic = this.indexedReport(report.repo, (record) => record.semanticKey === semanticKey);
      if (existingBySemantic !== undefined) return { report: existingBySemantic, deduplicated: true };
      return { report: this.write(report), deduplicated: false };
    });
  }

  /** 写入新报告（不可覆盖，串行化）并登记请求索引。 */
  public async create(report: ImpactReport): Promise<ImpactReport> {
    this.ensureOpen();
    return this.serialized(() => this.write(report));
  }

  /** 读取完整视图：损坏/未知 schema/结构非法抛错（原字节保留）。 */
  public view(
    id: string,
    repo: string,
    staleOf: (report: ImpactReport) => Pick<ImpactReportView, 'stale' | 'staleReason' | 'currentHead'>,
  ): ImpactReportView {
    for (const directory of this.readDirectories) {
      const result = this.load(id, directory);
      if (result.corrupt !== undefined) {
        throw new AppError({ code: 'internal', effect: 'none', message: result.corrupt });
      }
      if (result.report === undefined) continue;
      if (!ImpactPathOverlap.same(result.report.repo, repo)) break;
      return {
        report: result.report,
        ...staleOf(result.report),
        dismissals: this.dismissalsOf(result.report),
      };
    }
    throw AppError.notFound(AppText.t('影响报告不存在'));
  }

  /** 列出全部有效报告摘要；损坏文件跳过并返回告警。 */
  public list(repo: string): { reports: ImpactReport[]; warnings: ImpactWarning[] } {
    this.ensureOpen();
    const reports: ImpactReport[] = [];
    const warnings: ImpactWarning[] = [];
    let corrupt = 0;
    const seen = new Set<string>();
    for (const directory of this.readDirectories) {
      const reportsDir = join(directory, 'reports');
      if (!existsSync(reportsDir)) continue;
      for (const name of readdirSync(reportsDir).sort()) {
        if (!name.endsWith('.json') || seen.has(name)) continue;
        seen.add(name);
        const { report } = this.load(name.slice(0, -'.json'.length), directory);
        if (report === undefined) corrupt++;
        else if (ImpactPathOverlap.same(report.repo, repo)) reports.push(report);
      }
    }
    if (corrupt > 0) warnings.push({ code: IMPACT_WARNING_CODE.corruptReport, count: corrupt });
    return { reports, warnings };
  }

  /** 追加豁免记录（同报告+问题重复豁免返回既有记录）。 */
  public async dismiss(input: {
    report: ImpactReport;
    findingId: string;
    reason: string;
    actorId: string;
  }): Promise<{ dismissal: ImpactDismissal; dismissals: ImpactDismissal[] }> {
    this.ensureOpen();
    return this.serialized(() => {
      const dismissals = this.dismissalsOf(input.report);
      const existing = dismissals.find((item) => item.findingId === input.findingId);
      if (existing !== undefined) {
        return { dismissal: existing, dismissals };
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
      return { dismissal, dismissals: [...dismissals, dismissal] };
    });
  }

  public close(): void {
    if (this.closed) return;
    this.closed = true;
    this.lock.release();
  }

  private write(report: ImpactReport): ImpactReport {
    this.lock.assertHeld();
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
        throw AppError.conflict(AppText.t('影响报告已存在，不可覆盖：') + complete.id);
      }
      throw error;
    }
    try {
      this.appendRequest({
        requestId: complete.requestId,
        impactId: complete.id,
        semanticKey: ImpactReportStore.semanticKey(complete),
      });
    } catch (error) {
      try {
        unlinkSync(file);
      } catch {
        /* 回滚失败时保留已写报告，由索引缺失暴露不一致而非覆盖 */
      }
      throw error;
    }
    return complete;
  }

  private load(id: string, directory: string): ReportReadResult {
    if (!/^imp_[a-f0-9-]{36}$/u.test(id)) return { corrupt: AppText.t('影响报告标识非法') };
    const file = join(directory, 'reports', id + '.json');
    if (!existsSync(file)) return {};
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    } catch {
      return { corrupt: AppText.t('影响报告损坏，保留原文件：') + id };
    }
    let report: ImpactReport;
    try {
      report = ImpactReportValidator.validate(raw, id);
    } catch (error) {
      return { corrupt: error instanceof Error ? error.message : AppText.t('影响报告格式不支持，保留原文件：') + id };
    }
    if (ImpactReportStore.hashOf(report) !== report.contentHash) {
      return { corrupt: AppText.t('影响报告校验失败，保留原文件：') + id };
    }
    return { report };
  }

  private readRequests(file: string): RequestRecord[] {
    if (!existsSync(file)) return [];
    let text: string;
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      throw new AppError({
        code: 'internal',
        effect: 'none',
        message: AppText.t('影响请求索引损坏'),
      });
    }
    const records: RequestRecord[] = [];
    for (const raw of text.split('\n')) {
      const line = raw.trim();
      if (line === '') continue;
      let value: unknown;
      try {
        value = JSON.parse(line) as unknown;
      } catch {
        throw new AppError({
          code: 'internal',
          effect: 'none',
          message: AppText.t('影响请求索引损坏'),
        });
      }
      if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        throw new AppError({
          code: 'internal',
          effect: 'none',
          message: AppText.t('影响请求索引损坏'),
        });
      }
      const record = value as Record<string, unknown>;
      if (typeof record['requestId'] !== 'string' || typeof record['impactId'] !== 'string' || typeof record['semanticKey'] !== 'string') {
        throw new AppError({
          code: 'internal',
          effect: 'none',
          message: AppText.t('影响请求索引损坏'),
        });
      }
      records.push({ requestId: record['requestId'], impactId: record['impactId'], semanticKey: record['semanticKey'] });
    }
    return records;
  }

  private appendRequest(record: RequestRecord): void {
    appendFileSync(this.requestsFile, JSON.stringify(record) + '\n', { encoding: 'utf8', mode: 0o600 });
  }

  private dismissalsOf(report: ImpactReport): ImpactDismissal[] {
    return this.readDirectories.flatMap((directory) => {
      // 新报告只查本项目。旧报告还要合并升级后写入新目录的豁免。
      if (directory !== this.directory && !existsSync(join(directory, 'reports', report.id + '.json'))) return [];
      const file = join(directory, 'dismissals.jsonl');
      if (!existsSync(file)) return [];
      try {
        const records = readFileSync(file, 'utf8')
          .split('\n')
          .filter((line) => line.trim() !== '')
          .map((line) => JSON.parse(line) as unknown);
        return records
          .map((item) => ImpactReportStore.dismissalOf(item))
          .filter((item) => item.reportId === report.id && item.reportHash === report.contentHash);
      } catch {
        throw new AppError({
          code: 'internal',
          effect: 'none',
          message: AppText.t('影响报告豁免记录损坏'),
        });
      }
    });
  }

  /** Reject malformed persisted dismissal records instead of dropping or mistaking them for fresh evidence. */
  private static dismissalOf(raw: unknown): ImpactDismissal {
    const corrupt = (): AppError =>
      new AppError({ code: 'internal', effect: 'none', message: AppText.t('影响报告豁免记录损坏') });
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw corrupt();
    const record = raw as Record<string, unknown>;
    const fields = ['reportId', 'reportHash', 'findingId', 'reason', 'actorId', 'createdAt'] as const;
    for (const field of fields) {
      if (typeof record[field] !== 'string' || record[field].trim() === '') throw corrupt();
    }
    const dismissal = record as unknown as ImpactDismissal;
    if (!/^imp_[a-f0-9-]{36}$/u.test(dismissal.reportId) || !/^[a-f0-9]{64}$/u.test(dismissal.reportHash)) {
      throw corrupt();
    }
    if (!Number.isFinite(Date.parse(dismissal.createdAt))) throw corrupt();
    return dismissal;
  }

  private ensureOpen(): void {
    if (this.closed) throw AppError.unavailable(AppText.t('影响分析服务正在关闭'));
  }

  /**
   * 临界区写入：锁竞争时在 `impactLockWaitMs` 内有界异步等待（不阻塞事件循环），超时显式报错。
   * 切项目/并发请求可能同时写报告与豁免；不静默重试写盘，只等待锁，拿到后按原语义执行一次。
   */
  private async serialized<T>(action: () => T): Promise<T> {
    const deadline = Date.now() + ImpactPolicy.LOCK_WAIT_MS;
    while (!this.lock.tryAcquire()) {
      if (Date.now() >= deadline) {
        throw AppError.unavailable(AppText.t('影响分析报告存储正被另一进程占用，请稍后重试'));
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 25 + Math.floor(Math.random() * 25)));
      this.ensureOpen();
    }
    try {
      this.lock.assertHeld();
      this.ensureOpen();
      return action();
    } finally {
      this.lock.release();
    }
  }
}
