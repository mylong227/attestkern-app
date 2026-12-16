/** 影响分析读取的只读协作任务视图。 */
export interface ImpactCollaborationTask {
  readonly id: string;
  readonly repositoryId: string;
  readonly title: string;
  readonly contract: string;
  readonly status: string;
  readonly dependencies: readonly { readonly taskId: string; readonly kind: string }[];
}
