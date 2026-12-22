import { STATUS } from '@attestkern/app-contracts';
import { realpathSync, statSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import type { SessionEvent } from '../../../../host/kernel/contracts.ts';
import { FleetLaneParser } from './FleetLaneParser.ts';
import type { FleetNode, FleetSnapshot } from './FleetSnapshot.ts';

/** 编队台账依赖（全部实时取值器：工作区可切换、事件流随会话增长）。 */
export interface FleetRegistryDeps {
  /** 父会话事件流纯读入口（`Agent.eventsOf`）。 */
  readonly events: (threadId: string) => Promise<readonly SessionEvent[]>;
  /** 当前生效工作区根（patch 工件目录在其下）。 */
  readonly workspaceRoot: () => string;
  /**
   * `callId → 子会话 id`（alpha.21）：来自内核编排器的共享父子树。
   *
   * 运行中的车道在 `tool_result` 落盘前没有子会话 id；有这个查询口就能立刻显示，
   * 缺省 undefined = 退回事件流解析（旧行为）。
   */
  readonly childOfCall?: ((callId: string) => string | undefined) | undefined;
}

/**
 * 编队台账（`fleet.list` RPC 后端）：把「当前父会话派生了哪些子代理」聚合为一份只读快照。
 *
 * ## 数据源（零内核改动）
 *
 * 1. **父事件流**：`FleetLaneParser` 解析 tool_call / tool_result 得到车道与诚实标记；
 * 2. **patch 工件目录**：`<workspaceRoot>/.attestkern/subagent-patches/<childId>.patch`，
 *    `statSync` 取真实字节数——文本里说的 patchPath 必须落到磁盘才算「可取回」；
 * 3. **子会话存档**：由调用方（模块层）经 `sessionTraceExists` 补充 `traceAvailable`，
 *    本类不重复实现存在性判定。
 *
 * 只读保证：不写事件、不改工作区、任何解析失败都降级为字段缺省。
 */
export class FleetRegistry {
  /** 静态解析器（无状态）。 */
  private static readonly PARSER = FleetLaneParser;

  /** 依赖（事件流与工作区根）。 */
  private readonly deps: FleetRegistryDeps;

  /**
   * @param deps 事件流与工作区根取值器
   */
  public constructor(deps: FleetRegistryDeps) {
    this.deps = deps;
  }

  /**
   * 采集某父会话的编队快照。
   * @param threadId 父会话 id（空串返回空快照，与 `context.usage` 口径一致）。
   * @param traceExists 子会话轨迹存在性判定（模块层注入；缺省不给轨迹信息）。
   * @returns 编队快照（事件流不可读时为空快照，不抛错）。
   */
  public async snapshotOf(
    threadId: string,
    traceExists?: (sessionId: string) => Promise<boolean>,
  ): Promise<FleetSnapshot> {
    if (threadId === '') {
      return FleetRegistry.empty(threadId);
    }
    let events: readonly SessionEvent[];
    try {
      events = await this.deps.events(threadId);
    } catch (error) {
      return FleetRegistry.empty(threadId, `事件流不可读：${FleetRegistry.messageOf(error)}`);
    }
    if (!Array.isArray(events)) {
      return FleetRegistry.empty(threadId, '事件流不可读：格式无效');
    }
    let parsed: readonly FleetNode[];
    try {
      parsed = FleetRegistry.PARSER.parse(events, threadId);
    } catch {
      return FleetRegistry.empty(threadId, '事件流无法解析');
    }
    const nodes: FleetNode[] = [];
    for (const node of parsed) {
      const withPatch = this.attachPatchBytes(this.attachLiveChild(node));
      nodes.push(await this.attachTraceAvailability(withPatch, traceExists));
    }
    const runningCount = nodes.filter((node) => node.status === STATUS.running || node.status === STATUS.queued)
      .length;
    return {
      parentSessionId: threadId,
      nodes,
      runningCount,
      collectedAt: new Date().toISOString(),
    };
  }

  /**
   * 给运行中的车道补子会话 id（alpha.21：内核父子树在子代理启动时即登记）。
   *
   * 只在事件流还没有 `childSessionId` 且车道带 `callId` 时查询；查不到原样返回，
   * 绝不猜测、也不把未登记读成「没有子会话」。
   * @param node 解析出的车道
   * @returns 可能补上 childSessionId 的车道
   */
  private attachLiveChild(node: FleetNode): FleetNode {
    if (node.childSessionId !== undefined || node.callId === undefined) return node;
    try {
      const child = this.deps.childOfCall?.(node.callId);
      return typeof child === 'string' && child !== '' ? { ...node, childSessionId: child } : node;
    } catch {
      return node;
    }
  }

  /** Only a confirmed boolean from a live trace probe may be shown; probe failure stays unknown. */
  private async attachTraceAvailability(
    node: FleetNode,
    traceExists: ((sessionId: string) => Promise<boolean>) | undefined,
  ): Promise<FleetNode> {
    if (traceExists === undefined || node.childSessionId === undefined) return node;
    try {
      const available = await traceExists(node.childSessionId);
      return typeof available === 'boolean' ? { ...node, traceAvailable: available } : node;
    } catch {
      return node;
    }
  }

  /**
   * 给车道补 patch 字节数（磁盘 stat；文件不在 = patch 不可取回，路径不删——诚实展示）。
   * @param node 待补车道。
   * @returns 带 patchBytes 的车道（无 patchPath 或 stat 失败时原样返回）。
   */
  private attachPatchBytes(node: FleetNode): FleetNode {
    if (node.patchPath === undefined) return node;
    // 结果文本来自模型可见的工具输出：只允许读内核约定的 patch 目录，拒绝绝对路径 /
    // `..` 穿越；否则一次伪造的 tool_result 就能让服务端 stat 工作区外的文件。
    const normalized = node.patchPath.replaceAll('\\', '/');
    if (!normalized.startsWith('.attestkern/subagent-patches/') || normalized.split('/').includes('..')) {
      return node;
    }
    let root: string;
    try {
      root = this.deps.workspaceRoot();
    } catch {
      return node;
    }
    if (typeof root !== 'string' || root === '') return node;
    try {
      // 与 FleetPatchReader 同一套 realpath 守卫：补丁目录内的符号链接若指向外部，
      // 不能让 stat 跟随出去（即使这里只读字节数，也要与真正读内容的路径策略一致）。
      const realRoot = realpathSync(root);
      const realTarget = realpathSync(resolve(root, normalized));
      const rel = relative(realRoot, realTarget).replaceAll('\\', '/');
      if (rel === '' || rel.startsWith('../') || rel === '..' || !rel.startsWith('.attestkern/subagent-patches/')) {
        return node;
      }
      const stat = statSync(realTarget, { throwIfNoEntry: false });
      if (stat === undefined || !stat.isFile()) return node;
      return { ...node, patchBytes: stat.size };
    } catch {
      return node;
    }
  }

  /**
   * 空快照（会话不存在 / 事件流不可读 / 未选会话）。
   * @param threadId 会话 id。
   * @param error 快照级错误（可选；有值时 UI 必须显示错误）。
   * @returns 零车道快照。
   */
  private static empty(threadId: string, error?: string): FleetSnapshot {
    return {
      parentSessionId: threadId,
      nodes: [],
      runningCount: 0,
      collectedAt: new Date().toISOString(),
      ...(error !== undefined ? { error } : {}),
    };
  }

  /**
   * 提取错误消息。
   * @param error 任意抛出值。
   * @returns Error 取 message，其余 String() 化。
   */
  private static messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
