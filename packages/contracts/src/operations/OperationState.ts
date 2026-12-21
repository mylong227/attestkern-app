/** 持久化操作状态（与 StorageKit operation 表 CHECK 约束一致）。 */
export const OPERATION_STATE_VALUES = [
  'queued',
  'running',
  'waiting_input',
  'canceling',
  'succeeded',
  'failed',
  'canceled',
  'interrupted',
  'needs_reconciliation',
] as const;

export type OperationState = (typeof OPERATION_STATE_VALUES)[number];

export const OPERATION_STATES = {
  queued: 'queued',
  running: 'running',
  waitingInput: 'waiting_input',
  canceling: 'canceling',
  succeeded: 'succeeded',
  failed: 'failed',
  canceled: 'canceled',
  interrupted: 'interrupted',
  needsReconciliation: 'needs_reconciliation',
} as const satisfies Record<string, OperationState>;

/** 显式状态迁移表；终态不可重新打开。 */
export const OPERATION_TRANSITIONS: Readonly<Record<OperationState, readonly OperationState[]>> = {
  queued: [
    'running',
    'canceling',
    'canceled',
    'interrupted'
  ],
  running: [
    'waiting_input',
    'canceling',
    'succeeded',
    'failed',
    'canceled',
    'interrupted',
    'needs_reconciliation'
  ],
  waiting_input: [
    'running',
    'canceling',
    'interrupted',
    'failed',
    'canceled',
    'needs_reconciliation'
  ],
  canceling: [
    'canceled',
    'succeeded',
    'failed',
    'interrupted',
    'needs_reconciliation'
  ],
  succeeded: [],
  failed: [],
  canceled: [],
  interrupted: [],
  needs_reconciliation: [
    'succeeded',
    'failed',
    'canceled',
    'interrupted'
  ],
};

export const OPERATION_TERMINAL_STATES: readonly OperationState[] = [
  'succeeded',
  'failed',
  'canceled',
  'interrupted',
];

export const OPERATION_KIND_TURN = 'turn';

/** 对客户端公开的操作摘要（不包含大日志或凭据材料）。 */
export interface OperationView {
  readonly id: string;
  readonly kind: string;
  readonly state: OperationState;
  readonly sessionId?: string;
  readonly targetType?: string;
  readonly targetId?: string;
  readonly version: number;
  readonly progress?: Record<string, unknown>;
  readonly result?: unknown;
  /** 目录中的稳定错误码；operationId 是关联键，不从 error.code 反推终态。 */
  readonly error?: {
    readonly code: string;
    readonly message: string;
    readonly retryable?: boolean;
    readonly effect?: 'none' | 'possible' | 'committed';
  };
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly ownerEpoch: number;
}

/** 单调事件游标；`seq` 在单个操作内严格递增。 */
export interface OperationEventView {
  readonly id: string;
  readonly seq: number;
  readonly time: string;
  readonly type: string;
  readonly data: Record<string, unknown>;
}
