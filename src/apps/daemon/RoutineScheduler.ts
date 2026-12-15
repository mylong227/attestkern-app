import type { ModelAdapterId } from '../../host/kernel/contracts.ts';

/** 兼容既有应用导入路径；调度实现已下沉到内核 runtime 域。 */
export { RoutineScheduler } from '../../host/kernel/runtime.ts';
export type {
  Routine,
  RoutineSchedule,
} from '../../host/kernel/runtime.ts';

/** 应用侧保留模型适配器联合类型，避免把内核 string 宽化传播到 CLI。 */
export type RoutineModelAdapter = ModelAdapterId;
