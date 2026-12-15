import { t } from '../../i18n/I18n.ts';
import type { DeliveryApi } from '../../../core/api/DeliveryApi.ts';
import type { ControlApi } from '../../../core/api/ControlApi.ts';
import type { QuestionAnswerSubmission } from '../../../types/Models.ts';
import type { DeliveryPendingActions } from './DeliveryPendingActions.ts';
import type { ApprovalDecision } from '@attestkern/app-contracts';

/** Reuses the existing question/approval owner and verifies live delivery ownership. */
export class DeliveryAttentionService {
  public constructor(private readonly delivery: DeliveryApi, private readonly control: ControlApi) {}
  public async load(repo: string): Promise<DeliveryPendingActions> {
    const [snapshot, approvals, questions] = await Promise.all([this.delivery.list(repo), this.control.pendingApprovals(), this.control.pendingQuestions()]);
    const bindings = snapshot.sessionBindings ?? [];
    const owns = (sessionId: string | null | undefined): boolean => sessionId !== undefined && sessionId !== null && bindings.some((binding) => binding.sessionId === sessionId);
    return { bindings, approvals: approvals.filter((request) => owns(request.threadId)), questions: questions.filter((request) => owns(request.threadId ?? request.sessionId)) };
  }
  public async approve(repo: string, requestId: string, decision: ApprovalDecision): Promise<void> {
    const pending = await this.load(repo);
    if (!pending.approvals.some((request) => request.requestId === requestId)) throw new Error(t('审批已结束或不属于当前项目任务'));
    await this.control.respondApproval(requestId, decision);
  }
  public async answer(repo: string, requestId: string, answers: readonly QuestionAnswerSubmission[]): Promise<void> {
    const pending = await this.load(repo);
    if (!pending.questions.some((request) => request.requestId === requestId)) throw new Error(t('提问已结束或不属于当前项目任务'));
    const result = await this.control.respondQuestion(requestId, answers);
    if (!result.ok) throw new Error(result.error ?? t('回答未被接受，请检查后重新提交'));
  }
}
