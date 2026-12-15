import type { ApprovalRequest, QuestionRequest } from '../../../types/Models.ts';
import type { DeliverySessionBinding } from '@attestkern/app-contracts/delivery/DeliverySessionBinding.ts';

export interface DeliveryPendingActions {
  approvals: ApprovalRequest[];
  questions: QuestionRequest[];
  bindings: readonly DeliverySessionBinding[];
}
