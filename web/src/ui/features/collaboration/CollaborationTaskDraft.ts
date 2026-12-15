import type { TaskDependencyKind } from '@attestkern/app-contracts';

export interface CollaborationTaskDraft {
  id: string;
  repositoryId: string;
  title: string;
  prompt: string;
  acceptance: string;
  contract: string;
  budget: string;
  dependencies: { taskId: string; kind: TaskDependencyKind }[];
}
