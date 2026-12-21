import type { OperationView } from '@attestkern/app-contracts';
import type { OperationRecord } from '../operations/OperationsRepository.ts';
import { log } from '../../../host/kernel/util.ts';
import { NOTIFY_EVENTS } from '@attestkern/app-contracts';

/** 操作 outbox 发布器所需的最小仓储端口。 */
export interface OpenOutboxPort {
  pendingOutbox(limit?: number): Array<{
    readonly seq: number; readonly eventType: string; readonly aggregateType: string;
    readonly aggregateId: string; readonly workspaceId?: string | undefined;
  }>;
  markOutboxPublished(seq: number): void;
  markOutboxFailed(seq: number, error: string): void;
  find(id: string): OperationRecord | undefined;
  toView(operation: OperationRecord): OperationView;
}

/**
 * 打开操作的 outbox 发布器：状态与事件已在同一事务提交；这里只从事务记录向 SSE/WS 推送。
 * 发布成功才标 published；断开连接或发布抛错则保留 pending，启动时补发，绝不回滚业务事实。
 */
export class OpenOutboxPublisher {
  private readonly workspaceId: () => string;

  public constructor(
    private readonly repository: OpenOutboxPort,
    private readonly notify: (event: string, params: Record<string, unknown>) => void,
    workspaceId?: () => string,
  ) { this.workspaceId = workspaceId ?? (() => ''); }

  /** 按 seq 顺序发布当前所有待发事件；单条失败后停止以保持同聚合事件顺序。 */
  public flush(limit = 500): number {
    let published = 0;
    for (const entry of this.repository.pendingOutbox(limit)) {
      if (entry.aggregateType !== 'operation') continue;
      if (entry.workspaceId !== this.workspaceId()) {
        // 非本工作区（含无工作区的遗留行）不在这个实例发布，也不改变其状态。
        continue;
      }
      const operation = this.repository.find(entry.aggregateId);
      if (operation === undefined) {
        this.repository.markOutboxFailed(entry.seq, 'operation_missing');
        continue;
      }
      const view = this.repository.toView(operation);
      const eventName = this.eventName(entry.eventType);
      if (eventName === undefined) {
        this.repository.markOutboxFailed(entry.seq, 'unsupported_event_type');
        continue;
      }
      try {
        this.notify(eventName, {
          operation: { ...view },
          operationId: view.id,
          version: view.version,
          outboxSeq: entry.seq,
        });
        this.repository.markOutboxPublished(entry.seq);
        published += 1;
      } catch (error) {
        this.repository.markOutboxFailed(entry.seq, error instanceof Error ? error.message.slice(0, 100) : 'notify_failed');
        log.warn('outbox.publish.failed', { eventType: entry.eventType, outboxSeq: entry.seq });
        break;
      }
    }
    return published;
  }

  /** 操作内部事件类型到已注册通知名；状态迁移后缀与 SSE 名称不同，不能直接外发。 */
  private eventName(type: string): string | undefined {
    const suffix = type.startsWith('operation.') ? type.slice('operation.'.length) : type;
    const mapped = suffix === 'waiting_input' ? 'running'
      : suffix === 'interrupted' || suffix === 'needs_reconciliation' || suffix === 'recovered' ? 'recovered'
        : suffix;
    const candidate = `operation.${mapped}`;
    return NOTIFY_EVENTS.some((event) => event === candidate) ? candidate : undefined;
  }
}
