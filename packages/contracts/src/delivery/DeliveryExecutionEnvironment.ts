import type { DeliveryProcessResult } from './DeliveryProcessResult.ts';
import type { DependencyPolicy } from '../Vocabulary.ts';
export interface DeliveryExecutionEnvironment {
  readonly temporaryDirectory: string;
  readonly port: number;
  readonly dependencyPolicy: DependencyPolicy;
  readonly variables: Readonly<Record<string, string>>;
  preparation?: { command: string; exitCode: number | null; reason?: DeliveryProcessResult['reason']; output: string };
}
