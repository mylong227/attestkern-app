import type { ImpactApi } from '../../../core/api/ImpactApi.ts';
import { DeliveryId } from '../delivery/DeliveryId.ts';
import type { ImpactViewState } from './ImpactViewState.ts';

/** 影响面板状态控制器：请求代际/选择代际守卫，项目切换或卸载后迟到响应不写入。 */
export class ImpactController {
  private state: ImpactViewState = { reports: [], selectedId: null, view: null, loading: true, busy: false, error: null, warnings: [] };
  private readonly listeners = new Set<() => void>();
  private generation = 0;
  private selection = 0;
  private operation = 0;
  private listRequest = 0;
  private mounted = false;
  private inflight: Promise<void> | undefined;

  public constructor(private readonly api: ImpactApi) {}

  public readonly snapshot = (): ImpactViewState => this.state;
  public readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  public mount(): () => void {
    this.mounted = true;
    this.generation++;
    this.operation++;
    this.inflight = undefined;
    this.patch({ busy: false, loading: true, error: null });
    void this.startList(this.generation);
    return () => {
      this.mounted = false;
      this.generation++;
      this.selection++;
      this.operation++;
      this.listRequest++;
    };
  }

  public refresh(): Promise<void> {
    if (!this.mounted) return Promise.resolve();
    if (this.inflight !== undefined) return this.inflight;
    return this.startList(this.generation);
  }

  public async select(id: string): Promise<void> {
    if (!this.mounted) return;
    const generation = this.generation;
    const selection = ++this.selection;
    this.patch({ selectedId: id, view: null, error: null });
    await this.load(id, generation, selection);
  }

  public async analyze(input: { base: string; head?: string; orderId?: string }): Promise<boolean> {
    if (!this.mounted || this.state.busy) return false;
    const generation = this.generation;
    const selection = this.selection;
    const operation = ++this.operation;
    this.patch({ busy: true, error: null });
    try {
      const result = await this.api.analyze({
        requestId: DeliveryId.create(),
        base: input.base.trim(),
        ...(input.head === undefined || input.head.trim() === '' ? {} : { head: input.head.trim() }),
        ...(input.orderId === undefined || input.orderId.trim() === '' ? {} : { orderId: input.orderId.trim() }),
      });
      if (!this.current(generation)) return false;
      // 详情和列表独立刷新，列表返回时不能再发起一次旧选择的详情请求。
      const detail = selection === this.selection ? this.select(result.report.id) : undefined;
      if (this.operation === operation) this.patch({ busy: false });
      await Promise.all([detail, this.startList(generation, true)]);
      return true;
    } catch (error) {
      if (this.current(generation) && this.operation === operation) {
        this.patch({ busy: false, ...(selection === this.selection ? { error: this.message(error) } : {}) });
      }
      return false;
    }
  }

  public async dismiss(findingId: string, reason: string): Promise<boolean> {
    const view = this.state.view;
    if (!this.mounted || this.state.busy || view === null || view.report.id !== this.state.selectedId) return false;
    const generation = this.generation;
    const selection = this.selection;
    const operation = ++this.operation;
    this.patch({ busy: true, error: null });
    try {
      const result = await this.api.dismiss({
        repo: view.report.repo,
        id: view.report.id,
        findingId,
        reason,
        reportHash: view.report.contentHash,
      });
      if (!this.current(generation)) return true;
      if (this.operation === operation) this.patch({ busy: false });
      if (selection === this.selection && this.state.view?.report.id === view.report.id) {
        this.patch({ view: { ...view, dismissals: result.dismissals } });
      }
      return true;
    } catch (error) {
      if (this.current(generation) && this.operation === operation) {
        this.patch({ busy: false, ...(selection === this.selection ? { error: this.message(error) } : {}) });
      }
      return false;
    }
  }

  private startList(generation: number, preserveSelection = false): Promise<void> {
    const request = ++this.listRequest;
    const selection = this.selection;
    const operation = (async () => {
      try {
        const result = await this.api.list({});
        if (!this.current(generation) || request !== this.listRequest) return;
        const list = { reports: result.reports, warnings: result.warnings, loading: false };
        if (preserveSelection || selection !== this.selection) {
          this.patch(list);
          return;
        }
        const selectedId = this.state.selectedId !== null && result.reports.some((item) => item.id === this.state.selectedId)
          ? this.state.selectedId
          : result.reports[0]?.id ?? null;
        const view = this.state.view?.report.id === selectedId ? this.state.view : null;
        this.patch({ ...list, error: null, selectedId, view });
        if (selectedId !== null && view === null) await this.load(selectedId, generation, selection);
      } catch (error) {
        if (this.current(generation) && request === this.listRequest) {
          this.patch({ loading: false, ...(selection === this.selection ? { error: this.message(error) } : {}) });
        }
      }
    })();
    this.inflight = operation;
    void operation.finally(() => { if (this.inflight === operation) this.inflight = undefined; });
    return operation;
  }

  private async load(id: string, generation: number, selection: number): Promise<void> {
    try {
      const view = await this.api.get({ id });
      if (this.current(generation) && selection === this.selection && this.state.selectedId === id && view.report.id === id) {
        this.patch({ view, error: null });
      }
    } catch (error) {
      if (this.current(generation) && selection === this.selection && this.state.selectedId === id) {
        this.patch({ view: null, error: this.message(error) });
      }
    }
  }

  private current(generation: number): boolean {
    return this.mounted && generation === this.generation;
  }

  private patch(change: Partial<ImpactViewState>): void {
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) listener();
  }

  private message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
