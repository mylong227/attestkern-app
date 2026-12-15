import { t } from '../../i18n/I18n.ts';
import { DeliveryId } from './DeliveryId.ts';
import type { DeliveryTaskDraft } from './DeliveryTaskDraft.ts';
import type { DeliveryApi } from '../../../core/api/DeliveryApi.ts';
import type { DeliveryOrder } from '@attestkern/app-contracts/delivery/DeliveryOrder.ts';
import type { DeliveryCenterState } from './DeliveryCenterState.ts';
import type { FindingResolution } from '@attestkern/app-contracts';

/** One frontend state owner. Detached scopes and stale requests cannot commit. */
export class TaskCenterController {
  private state: DeliveryCenterState = { snapshot: null, order: null, loading: true, operation: null, error: null, planDraft: '[]', planDirty: false, planBaseVersion: 0, goal: '', commands: '', acceptance: '', concurrency: 2, dependencyPolicy: 'manual', criteriaDraft: '', inspection: null, report: null };
  private readonly listeners = new Set<() => void>();
  private mounted = false;
  private generation = 0;
  private selection = 0;
  private selectedId: string | null = null;
  private refreshGeneration = 0;
  private inFlight: Promise<void> | undefined;
  private requestId = DeliveryId.create();
  public constructor(private readonly api: DeliveryApi) {}
  public readonly snapshot = (): DeliveryCenterState => this.state;
  public readonly subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  public mount(): () => void {
    this.mounted = true;
    this.generation++;
    this.inFlight = undefined;
    const unsubscribe = this.api.subscribe((repo) => { if (repo === this.state.snapshot?.repo) void this.refresh(); });
    void this.refresh();
    const timer = setInterval(() => { void this.refresh(); }, 5000);
    return () => { this.mounted = false; this.generation++; this.selection++; clearInterval(timer); unsubscribe(); };
  }
  public draft(change: Partial<Pick<DeliveryCenterState, 'goal' | 'commands' | 'acceptance' | 'concurrency' | 'dependencyPolicy'>>): void { this.requestId = DeliveryId.create(); this.patch(change); }
  public criteriaDraft(value: string): void { this.patch({ criteriaDraft: value, planDirty: true }); }
  public planDraft(value: string): void { this.patch({ planDraft: value, planDirty: true }); }

  public refresh(): Promise<void> {
    if (this.inFlight !== undefined) return this.inFlight;
    const generation = this.generation;
    const refresh = ++this.refreshGeneration;
    const operation = (async () => {
      try {
        const snapshot = await this.api.list();
        if (!this.current(generation) || refresh !== this.refreshGeneration) return;
        if (this.state.snapshot !== null && snapshot.repo !== this.state.snapshot.repo) { this.selectedId = null; this.selection++; this.patch({ order: null, inspection: null, report: null, planDirty: false }); }
        this.patch({ snapshot, loading: false, error: null });
        const id = this.selectedId;
        if (id !== null) {
          const selection = this.selection;
          const order = await this.api.get(snapshot.repo, id);
          if (this.current(generation) && selection === this.selection) this.order(order);
        }
      } catch (error) { if (this.current(generation)) this.patch({ loading: false, error: this.message(error) }); }
    })();
    this.inFlight = operation;
    void operation.finally(() => { if (this.inFlight === operation) this.inFlight = undefined; });
    return operation;
  }

  public async select(id: string): Promise<void> {
    const repo = this.state.snapshot?.repo;
    if (repo === undefined) return;
    this.selectedId = id;
    const selection = ++this.selection;
    const generation = this.generation;
    this.patch({ order: null, inspection: null, report: null, planDirty: false });
    try {
      const order = await this.api.get(repo, id);
      if (this.current(generation) && selection === this.selection) this.order(order, true);
    } catch (error) { if (this.current(generation) && selection === this.selection) this.patch({ error: this.message(error) }); }
  }

  public plannedTasks(): DeliveryTaskDraft[] {
    const value: unknown = JSON.parse(this.state.planDraft);
    return Array.isArray(value) ? value as DeliveryTaskDraft[] : [];
  }
  public addTask(): void { const rows = this.plannedTasks(); if (rows.length >= 5) return; this.planDraft(JSON.stringify([...rows, { id: 'task_' + DeliveryId.create().slice(0, 8), title: '', prompt: '', acceptance: [], dependsOn: [], checkNames: [] }], null, 2)); }
  public removeTask(id: string): void { this.planDraft(JSON.stringify(this.plannedTasks().filter((row) => row.id !== id).map((row) => ({ ...row, dependsOn: row.dependsOn.filter((item) => item !== id) })), null, 2)); }
  public editTask(id: string, change: Partial<DeliveryTaskDraft>): void { this.planDraft(JSON.stringify(this.plannedTasks().map((row) => row.id === id ? { ...row, ...change } : row), null, 2)); }

  public async create(): Promise<void> {
    await this.act('创建', async (commit) => {
      const repo = this.repo();
      const commands = this.state.commands.split('\n').map((line) => line.trim()).filter(Boolean);
      if (this.state.goal.trim() === '' || commands.length === 0) throw new Error(t('请填写目标和至少一项验证命令'));
      const order = await this.api.create({ repo, requestId: this.requestId, goal: this.state.goal, acceptance: this.state.acceptance.split('\n').filter(Boolean), checks: commands.map((command, index) => ({ name: '检查 ' + (index + 1), command, timeoutMs: 120000 })), concurrency: this.state.concurrency, dependencyPolicy: this.state.dependencyPolicy });
      this.requestId = DeliveryId.create();
      commit(order, true);
    });
  }

  public async propose(): Promise<void> { await this.act('生成计划', async (commit) => {
    const repo = this.repo(); const id = this.id();
    if (this.state.planDirty) commit(await this.api.plan(repo, id, JSON.parse(this.state.planDraft) as Record<string, unknown>[], this.state.planBaseVersion, this.state.criteriaDraft.split('\n').filter(Boolean)), true);
    commit(await this.api.propose(repo, id), true);
  }); }
  public async savePlan(): Promise<void> { await this.act('保存计划', async (commit) => { const tasks: Record<string, unknown>[] = JSON.parse(this.state.planDraft) as Record<string, unknown>[]; commit(await this.api.plan(this.repo(), this.id(), tasks, this.state.planBaseVersion, this.state.criteriaDraft.split('\n').filter(Boolean)), true); }); }
  public async proposeAcceptance(): Promise<void> { await this.act('生成验收建议', async (commit) => { const acceptance = await this.api.criteria(this.repo(), this.id(), this.state.criteriaDraft.split('\n').filter(Boolean)); commit({ criteriaDraft: acceptance.join('\n'), planDirty: true }); }); }
  public async applyDraft(): Promise<void> { await this.act('应用下一版计划', async (commit) => { commit(await this.api.applyDraft(this.repo(), this.id()), true); }); }
  public async updateBase(): Promise<void> { await this.act('更新目标基准', async (commit) => { if (this.state.planDirty) throw new Error(t('请先保存当前草稿')); commit(await this.api.updateBase(this.repo(), this.id()), true); }); }
  public async start(): Promise<void> { await this.act('启动', async (commit) => { const order = this.state.order; if (order === null || this.state.planDirty) throw new Error(t('请先保存并确认计划')); commit(await this.api.start(this.repo(), order.id, order.planVersion)); }); }
  public async pause(): Promise<void> { await this.act('暂停调度', async (commit) => { commit(await this.api.pause(this.repo(), this.id())); }); }
  public async stop(): Promise<void> {
    const generation = this.generation;
    const selection = this.selection;
    try { const order = await this.api.stop(this.repo(), this.id()); if (this.current(generation) && selection === this.selection) this.order(order); }
    catch (error) { if (this.current(generation)) this.patch({ error: this.message(error) }); }
  }
  public async cancel(taskId: string): Promise<void> { await this.act('取消任务', async (commit) => { commit(await this.api.cancelTask(this.repo(), this.id(), taskId)); }); }
  public async integrate(): Promise<void> { await this.act('集成与整体验证', async (commit) => { commit(await this.api.integrate(this.repo(), this.id())); }); }
  public async accept(): Promise<void> { await this.act('验收', async (commit) => { const candidateCommit = this.state.order?.candidate?.commit; if (!candidateCommit) throw new Error(t('缺少候选版本')); commit(await this.api.accept(this.repo(), this.id(), candidateCommit)); }); }
  public async inspect(taskId: string): Promise<void> { await this.act('读取改动', async (commit) => { commit({ inspection: await this.api.inspect(this.repo(), this.id(), taskId) }); }); }
  public async report(): Promise<void> { await this.act('导出记录', async (commit) => { commit({ report: await this.api.report(this.repo(), this.id()) }); }); }
  public async archive(discard: boolean): Promise<void> { await this.act('归档', async (commit) => { commit(await this.api.archive(this.repo(), this.id(), discard)); }); }
  public async resolve(taskId: string, findingId: string, resolution: FindingResolution, reason: string): Promise<void> { await this.act('处理评审问题', async (commit) => { commit(await this.api.resolveFinding(this.repo(), this.id(), taskId, findingId, resolution, reason)); }); }

  private async act(name: string, action: (commit: (value: DeliveryOrder | Partial<DeliveryCenterState>, forcePlan?: boolean) => void) => Promise<void>): Promise<void> {
    if (this.state.operation !== null) return;
    const generation = this.generation;
    let selection = this.selection;
    this.patch({ operation: name, error: null });
    try { await action((value, forcePlan) => {
      if (!this.current(generation) || selection !== this.selection) return;
      this.refreshGeneration++; this.inFlight = undefined;
      if ('id' in value) { if (this.state.order?.id !== value.id) { this.selection++; selection = this.selection; this.selectedId = value.id; } this.order(value, forcePlan); }
      else this.patch(value);
    }); if (this.current(generation)) await this.refresh(); }
    catch (error) { if (this.current(generation) && selection === this.selection) this.patch({ error: this.message(error) }); }
    finally { if (this.current(generation)) this.patch({ operation: null }); }
  }
  private order(order: DeliveryOrder, forcePlan = false): void {
    if (!this.mounted || order.repo !== this.state.snapshot?.repo) return;
    if (this.state.order?.id === order.id && this.state.order.version > order.version) return;
    const replace = forcePlan || this.state.order?.id !== order.id || !this.state.planDirty;
    const specs = (order.pendingPlan?.tasks ?? order.tasks).map(({ id, title, prompt, acceptance, dependsOn, checkNames, outputs }) => ({ id, title, prompt, acceptance, dependsOn, checkNames, outputs: outputs ?? [] }));
    this.patch({ order, ...(replace ? { planDraft: JSON.stringify(specs, null, 2), criteriaDraft: (order.pendingPlan?.acceptance ?? order.acceptance).join('\n'), planDirty: false, planBaseVersion: order.planVersion } : {}) });
  }
  private repo(): string { const repo = this.state.snapshot?.repo; if (repo === undefined) throw new Error(t('项目尚未准备')); return repo; }
  private id(): string { const id = this.state.order?.id; if (id === undefined) throw new Error(t('请选择交付单')); return id; }
  private current(generation: number): boolean { return this.mounted && generation === this.generation; }
  private message(error: unknown): string { return error instanceof Error ? error.message : String(error); }
  private patch(change: Partial<DeliveryCenterState>): void { if (!this.mounted) return; this.state = { ...this.state, ...change }; for (const listener of this.listeners) listener(); }
}
