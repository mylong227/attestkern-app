import { EVIDENCE_STATUS, PROCESS_REASON } from '@attestkern/app-contracts';
import { AppText } from '../../../i18n/AppText.ts';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { DeliveryCheck } from '../../../../types/delivery/DeliveryCheck.ts';
import type { DeliveryEvidence } from '../../../../types/delivery/DeliveryEvidence.ts';
import { DeliveryGit } from './DeliveryGit.ts';
import { DeliveryCapacity } from './DeliveryCapacity.ts';
import { DeliveryProcess } from './DeliveryProcess.ts';
import { DeliveryEnvironmentInspector } from './DeliveryEnvironmentInspector.ts';
import { AppError } from '../../runtime/AppError.ts';

/** Check evidence is usable only for the exact source snapshot it verified. */
export class VerificationService {
  public constructor(private readonly git: DeliveryGit, private readonly capacity: DeliveryCapacity, private readonly processRunner = new DeliveryProcess()) {}

  public async run(workspace: string, checks: readonly DeliveryCheck[], attemptId: string, temp: string, signal: AbortSignal, save: (evidence: DeliveryEvidence) => void, skipped: readonly DeliveryCheck[] = [], variables: Readonly<Record<string, string>> = {}): Promise<string> {
    return this.capacity.use(signal, async () => {
      const revision = await this.git.revision(workspace, signal);
      for (const check of skipped) this.record(workspace, check, attemptId, temp, revision, EVIDENCE_STATUS.skipped, null, AppText.t('未选择为本任务检查；候选集成时仍执行全部检查'), new Date().toISOString(), save);
      for (const [index, check] of checks.entries()) {
        signal.throwIfAborted();
        const startedAt = new Date().toISOString();
        const environment = await new DeliveryEnvironmentInspector(this.processRunner).inspect(check.command, workspace, join(temp, attemptId), signal, variables);
        const result = await this.processRunner.run(check.command, workspace, join(temp, attemptId), check.timeoutMs, signal, variables);
        const fresh = await this.git.revision(workspace) === revision;
        const status = result.reason === PROCESS_REASON.timedOut ? EVIDENCE_STATUS.timedOut : result.reason === PROCESS_REASON.canceled || signal.aborted ? EVIDENCE_STATUS.canceled : result.reason !== PROCESS_REASON.completed ? EVIDENCE_STATUS.failed : !fresh ? EVIDENCE_STATUS.stale : result.exitCode === 0 ? EVIDENCE_STATUS.passed : EVIDENCE_STATUS.failed;
        this.record(workspace, check, attemptId, temp, revision, status, result.exitCode, result.output, startedAt, save, result.reason, environment);
        if (status !== EVIDENCE_STATUS.passed) {
          for (const pending of checks.slice(index + 1)) this.record(workspace, pending, attemptId, temp, revision, EVIDENCE_STATUS.notRun, null, AppText.t('前置检查未通过，未执行后续检查'), new Date().toISOString(), save);
          throw new AppError({ code: 'conflict', effect: 'possible', message: AppText.t('验证未通过：') + check.name + '（' + status + '）' });
        }
      }
      return revision;
    });
  }

  private record(workspace: string, check: DeliveryCheck, attemptId: string, temp: string, revision: string, status: DeliveryEvidence['status'], exitCode: number | null, output: string, startedAt: string, save: (evidence: DeliveryEvidence) => void, reason = output, environment?: DeliveryEvidence['environment']): void {
    const id = randomUUID(); const logs = join(dirname(temp), 'evidence'); mkdirSync(logs, { recursive: true });
    writeFileSync(join(logs, id + '.log'), output, { encoding: 'utf8', mode: 0o600 });
    save({ id, name: check.name, attemptId, revision, command: check.command, cwd: workspace, node: process.version, executable: process.execPath, startedAt, endedAt: new Date().toISOString(), exitCode, status, reason: reason.slice(0, 4000), ...(environment === undefined ? {} : { environment }), output: output.slice(0, 16000), outputTruncated: output.length > 16000 });
  }
}
