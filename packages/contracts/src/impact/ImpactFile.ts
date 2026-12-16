import type { ImpactCategory, ImpactFileChange } from '../Vocabulary.ts';

/** 提交范围内的单个文件影响条目（只含路径与结构化元数据，不含文件正文）。 */
export interface ImpactFile {
  readonly path: string;
  readonly change: ImpactFileChange;
  readonly category: ImpactCategory;
  readonly oldPath?: string;
}
