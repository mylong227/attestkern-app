import type { HealthStatus } from '@attestkern/app-contracts';
import type { ResolvedRuntimeLimits, RuntimeLimitsConfig } from '../../../host/kernel/contracts.ts';
import type { AppServer } from '../core/AppServer.ts';
import type { HttpBridgeTransport } from './HttpBridgeTransport.ts';
import type { Metrics } from '../services/Metrics.ts';

/** HTTP transport options (same public shape as HttpServerOptions). */
export interface HttpServerOptions {
  readonly app: AppServer;
  readonly bridge: HttpBridgeTransport;
  readonly webDir: string;
  readonly metrics?: Metrics;
  readonly workspaceRoot?: () => string;
  readonly host?: string | undefined;
  readonly authToken?: string | undefined;
  readonly bootstrapTicket?: string | undefined;
  readonly enterprise?: boolean | undefined;
  readonly preview?: boolean | undefined;
  readonly limits?: RuntimeLimitsConfig | undefined;
}

/** Health probe response body; lifecycle fields are additive. */
export interface HealthStatusBody {
  readonly status: HealthStatus;
  readonly uptimeSeconds: number;
  readonly pid: number;
  readonly runtimeRole: 'owner' | 'read-only';
  readonly workspaceOwner: boolean;
  readonly previewPort?: number;
  readonly checks: Readonly<Record<string, boolean>>;
  readonly lifecycle?: ReturnType<AppServer['lifecycle']['snapshot']>;
}

/** Resolved limits used by the component handlers. */
export type HttpLimits = ResolvedRuntimeLimits;
