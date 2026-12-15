import type { CollaborationTaskStatus } from '../Statuses.ts';
export interface CollaborationTask {
  id: string;
  repositoryId: string;
  title: string;
  prompt: string;
  acceptance: string[];
  dependencies: { taskId: string; kind: 'commit' | 'contract' | 'order' }[];
  contract: string;
  budgetMicros?: number;
  status: CollaborationTaskStatus;
  childId?: string;
  workspace?: string;
  branch?: string;
  commit?: string;
  error?: string;
  consumed: Record<string, string>;
}
