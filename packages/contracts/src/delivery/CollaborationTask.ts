import type { CollaborationTaskStatus } from '../Statuses.ts';
import type { TaskDependencyKind } from '../Vocabulary.ts';
export interface CollaborationTask {
  id: string;
  repositoryId: string;
  title: string;
  prompt: string;
  acceptance: string[];
  dependencies: { taskId: string; kind: TaskDependencyKind }[];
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
