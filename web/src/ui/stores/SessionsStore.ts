import type { SessionEntry } from '../Shared.ts';
import { StorePublisher } from './StorePublisher.ts';

/** 会话域快照：会话列表与项目代数。 */
export interface SessionsSnapshot {
  readonly sessions: readonly SessionEntry[];
  /** 工作区切换代数：只有项目身份真的变了才递增。 */
  readonly workspaceEpoch: number;
}

/** 会话条目局部更新（置顶 / 归档 / 运行时）。 */
export type SessionPatch = Partial<Pick<SessionEntry, 'pinned' | 'archived' | 'running' | 'label'>>;

/**
 * 会话列表域 store（W9）：合并磁盘快照、删除、局部更新、重排、乐观回滚都有显式命令。
 * 快照不可变（新数组），`subscribe` 可直接交给 `useSyncExternalStore`；
 * 现有 App 状态仍接收同一结果的镜像，保证旧视图和测试不改即工作。
 */
export class SessionsStore {
  private readonly publisher: StorePublisher<SessionsSnapshot>;
  private mergeFromDiskFn?: (prev: readonly SessionEntry[], fromDisk: readonly SessionEntry[]) => SessionEntry[];

  public constructor(initial: SessionsSnapshot = { sessions: [], workspaceEpoch: 0 }) {
    this.publisher = new StorePublisher<SessionsSnapshot>(Object.freeze({
      sessions: Object.freeze([...initial.sessions]),
      workspaceEpoch: initial.workspaceEpoch,
    }));
  }

  public getSnapshot = (): SessionsSnapshot => this.publisher.getSnapshot();

  public subscribe = (listener: () => void): (() => void) => this.publisher.subscribe(listener);

  /** 由旧归约器提供合并策略（组合根注入），避免域 store 依赖 UI 控制器。 */
  public useMergeReducer(reducer: (prev: readonly SessionEntry[], fromDisk: readonly SessionEntry[]) => SessionEntry[]): void {
    this.mergeFromDiskFn = reducer;
  }

  /**
   * 写入新的列表快照（保留原 workspaceEpoch，除非显式给出）。
   * @returns 新列表（同一引用来自快照）
   */
  public replace(sessions: readonly SessionEntry[]): readonly SessionEntry[] {
    const current = this.getSnapshot();
    const frozen = Object.freeze([...sessions]);
    this.publisher.publish(Object.freeze({ ...current, sessions: frozen }));
    return frozen;
  }

  /**
   * 列表刷新结果与现有视图合并：保留仍在内存的归档行；磁盘响应为准。
   * @param prev 当前视图列表（可来自宿主镜像）
   * @param fromDisk 本次列表 RPC 映射后的行
   */
  public mergeDisk(prev: readonly SessionEntry[], fromDisk: readonly SessionEntry[]): readonly SessionEntry[] {
    const merged = this.mergeFromDiskFn !== undefined
      ? this.mergeFromDiskFn(prev, fromDisk)
      : [...prev.filter((row) => row.archived === true && !fromDisk.some((fresh) => fresh.id === row.id)), ...fromDisk];
    return this.replace(merged);
  }

  /** 删除本地一行（删除成功后立即摘除，避免 mergeSessions 把已删会话当未落盘项留下）。 */
  public remove(id: string): readonly SessionEntry[] {
    return this.replace(this.getSnapshot().sessions.filter((row) => row.id !== id));
  }

  /** 局部更新一条（置顶 / 取消置顶等乐观更新）；id 不在列表中时保持原快照引用。 */
  public patch(id: string, patch: SessionPatch): readonly SessionEntry[] {
    const current = this.getSnapshot();
    if (!current.sessions.some((row) => row.id === id)) return current.sessions;
    return this.replace(current.sessions.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  }

  /** 整体替换成新顺序（拖拽排序乐观落本地）。 */
  public reorder(ordered: readonly SessionEntry[]): readonly SessionEntry[] {
    return this.replace(ordered);
  }

  /** 项目身份切换：代数 +1（隐式打开别家项目会话、显式切项目同一出口）。 */
  public bumpWorkspaceEpoch(): number {
    const current = this.getSnapshot();
    const next = current.workspaceEpoch + 1;
    this.publisher.publish(Object.freeze({ ...current, workspaceEpoch: next }));
    return next;
  }

  /** 从宿主镜像同步列表（兼容直接写宿主状态的旧视图/测试，不推进代数）。 */
  public mirror(sessions: readonly SessionEntry[], workspaceEpoch: number): void {
    this.publisher.publish(Object.freeze({ sessions: Object.freeze([...sessions]), workspaceEpoch }));
  }

  /** 以宿主镜像推进代数（兼容旧测试 host 未初始化 workspaceEpoch 的情况：undefined 视作 0）。 */
  public advanceFrom(hostEpoch: number | undefined): number {
    const current = this.getSnapshot();
    const fromHost = (hostEpoch ?? 0) + 1;
    const next = Math.max(current.workspaceEpoch + 1, fromHost);
    this.publisher.publish(Object.freeze({ ...current, workspaceEpoch: next }));
    return next;
  }
}
