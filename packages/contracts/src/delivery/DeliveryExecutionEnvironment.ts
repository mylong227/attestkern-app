import type { DeliveryProcessResult } from './DeliveryProcessResult.ts';
export interface DeliveryExecutionEnvironment {
  readonly temporaryDirectory: string;
  readonly port: number;
  readonly dependencyPolicy: 'manual' | 'lockfile';
  readonly variables: Readonly<Record<string, string>>;
  preparation?: { command: string; exitCode: number | null; reason?: DeliveryProcessResult['reason']; output: string };
}
