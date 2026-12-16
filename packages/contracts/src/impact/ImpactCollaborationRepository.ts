/** 影响分析读取的只读协作仓库视图。 */
export interface ImpactCollaborationRepository {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly active: boolean;
}
