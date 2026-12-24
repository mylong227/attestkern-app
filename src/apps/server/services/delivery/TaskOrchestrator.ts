import { STATUS, WORKFLOW_STEP_STATUS } from '@attestkern/app-contracts';
import { AppText } from '../../../i18n/AppText.ts';
import { AppError } from '../../runtime/AppError.ts';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { WorkflowRunner, WorkflowRunLog } from '../../../../host/kernel/autonomy.ts';
import type { SubagentPortsShape } from '../../../../host/kernel/contracts.ts';
import type { DeliveryOrder } from '../../../../types/delivery/DeliveryOrder.ts';
import type { DeliveryOrderStore } from './DeliveryOrderStore.ts';
import { TaskWorkspaceManager } from './TaskWorkspaceManager.ts';
import { TaskExecutionService } from './TaskExecutionService.ts';
import type { DeliveryRuntimeFactory } from './DeliveryRuntimeFactory.ts';

/** Adapts delivery business state to the existing DAG runner. */
export class TaskOrchestrator {
  private readonly active = new Map<string, { controller: AbortController; completion: Promise<void> }>();
  public constructor(
    private readonly repository: DeliveryOrderStore,
    private readonly workspaces: TaskWorkspaceManager,
    private readonly execution: TaskExecutionService,
    private readonly ports: () => Promise<SubagentPortsShape>,
    private readonly factory: () => DeliveryRuntimeFactory,
    private readonly changed: (order: DeliveryOrder) => void,
  ) {}

  public isActive(id: string): boolean { return this.active.has(id); }

  public async start(id: string): Promise<void> {
    if (this.isActive(id)) {
      this.changed(this.repository.change(id, (order) => { if (order.status === STATUS.paused) order.status = STATUS.running; }));
      return;
    }
    const order = this.repository.get(id);
    if (order.tasks.length === 0 || order.status === STATUS.accepted || order.status === STATUS.archived) throw AppError.conflict(AppText.t('该交付单不能启动'));
    const controller = new AbortController();
    const factory = this.factory();
    const ports = { ...(await this.ports()) };
    this.changed(this.repository.change(id, (record) => {
      record.status = STATUS.running;
      for (const task of record.tasks) if (task.status === STATUS.canceled || task.status === STATUS.blocked) { task.status = STATUS.pending; delete task.reason; }
      for (const task of record.tasks) {
        if (task.status === STATUS.ready || task.status === STATUS.integrated) continue;
        const waiting = task.dependsOn.filter((dependency) => !['ready', 'integrated'].includes(record.tasks.find((row) => row.id === dependency)?.status ?? ''));
        task.status = waiting.length > 0 ? 'blocked' : 'queued';
        task.reason = waiting.length > 0 ? AppText.t('等待上游成果：') + waiting.map((dependency) => record.tasks.find((row) => row.id === dependency)?.title ?? dependency).join('、') : AppText.t('等待执行资源，每单并发上限：') + record.concurrency;
      }
    }));
    const completion = this.run(id, controller.signal, factory, ports).finally(() => { this.active.delete(id); });
    this.active.set(id, { controller, completion });
    // Errors are materialized by run(); keep no unhandled background rejection.
    void completion.catch(() => {});
  }

  public pause(id: string): void {
    if (!this.isActive(id)) throw AppError.conflict(AppText.t('交付单当前未运行'));
    this.changed(this.repository.change(id, (order) => { order.status = STATUS.paused; }));
  }

  public async stop(id: string): Promise<void> {
    const active = this.active.get(id);
    if (active === undefined) return;
    active.controller.abort('user');
    await active.completion;
  }

  public abortAll(): void { for (const active of this.active.values()) active.controller.abort('shutdown'); }
  public async close(): Promise<void> { this.abortAll(); await Promise.allSettled([...this.active.values()].map((item) => item.completion)); }

  private async run(id: string, signal: AbortSignal, factory: DeliveryRuntimeFactory, capturedPorts: SubagentPortsShape): Promise<void> {
    try {
      let order = this.repository.get(id);
      const directory = join(this.repository.directory, order.id);
      mkdirSync(directory, { recursive: true });
      for (const task of order.tasks) {
        const binding = await this.workspaces.ensure(order, task.id, signal);
        this.changed(this.repository.change(id, (record) => { Object.assign(record.tasks.find((row) => row.id === task.id)!, binding); }));
      }
      order = this.repository.get(id);
      const ports = { ...capturedPorts, workspaceRoot: directory };
      const def = { name: order.title, steps: order.tasks.map((task) => ({ id: task.id, prompt: task.prompt, dependsOn: task.dependsOn, timeoutMs: 20 * 60 * 1000 })) };
      const runId = 'delivery_' + randomUUID().replaceAll('-', '');
      const runner = new WorkflowRunner(ports, {
        maxConcurrency: order.concurrency, signal, persist: true, runId,
        bindStep: (step) => {
          const workspace = this.repository.get(id).tasks.find((task) => task.id === step.id)?.workspace;
          if (workspace === undefined) throw AppError.conflict(AppText.t('缺少任务工作区'));
          return {
            workspaceRoot: workspace,
            // alpha.66 起，恢复带写入可能的步骤前必须由宿主核对上次结果。交付任务的失败证据已落账，
            // 修复轮明确授权在保留工作区上重试（本次 run 已重置为待执行），因此这里返回 retry。
            reconcile: async (): Promise<'retry'> => 'retry',
            execute: (prompt, stepSignal) => this.execution.run(id, step.id, prompt, stepSignal, factory),
          };
        },
        onNodeUpdate: (update) => {
          if (update.status !== STATUS.skipped) return;
          this.changed(this.repository.change(id, (record) => {
            const task = record.tasks.find((row) => row.id === update.id);
            if (task !== undefined && !([STATUS.ready, STATUS.integrated, STATUS.canceled] as readonly string[]).includes(task.status)) {
              task.status = STATUS.blocked; task.reason = AppText.t('等待上游成果或恢复执行');
            }
          }));
        },
      });
      let resume = false;
      if (order.workflowRunId !== undefined) {
        const previous = new WorkflowRunLog(directory).read(order.workflowRunId);
        resume = [...previous.statuses].every(([taskId, status]) => status !== WORKFLOW_STEP_STATUS.done || ([STATUS.ready, STATUS.integrated] as readonly string[]).includes(order.tasks.find((task) => task.id === taskId)?.status ?? ''));
      }
      if (resume && order.workflowRunId !== undefined) await runner.resume(order.workflowRunId, def);
      else {
        this.changed(this.repository.change(id, (record) => { record.workflowRunId = runId; }));
        await runner.run(def);
      }
    } catch (error) {
      this.changed(this.repository.change(id, (order) => {
        for (const task of order.tasks) if (task.status === STATUS.pending || task.status === STATUS.queued || task.status === STATUS.running) {
          task.status = signal.aborted ? 'interrupted' : 'failed';
          task.reason = error instanceof Error ? error.message : String(error);
        }
      }));
    } finally {
      this.changed(this.repository.change(id, (order) => { if (order.status !== STATUS.accepted && order.status !== STATUS.archived) order.status = STATUS.needsAttention; }));
    }
  }
}
