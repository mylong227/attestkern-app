// sessions 域 API（W4 域拆分，2026-11-21）：方法自 ApiClient 原样迁移，宿主从 ApiClient 换成 transport 注入。
// this.rpc 字面量形态保留（apiClientParity 判据按字面量提取，提取源已同步改为 core/api/ 目录）。
import { RPC } from '@attestkern/app-contracts';
import type { ApiTransport } from './RpcTransport.ts';

/** sessions 域的 RPC 面。 */
export class SessionsApi {
  /** 共享传输（ApiClient 本体：统一 JSON-RPC 入口 + 错误分类 + 鉴权头）。 */
  private readonly rpc: ApiTransport;

  /** @param rpc 共享传输。 */
  public constructor(rpc: ApiTransport) {
    this.rpc = rpc;
  }

  /**
   * 全部会话存档列表（含工作区标记），供按项目收纳。running = 服务端真实运行态。
   * @param opts `includeArchived=false` 时服务端**跳过归档文件的逐个扫描**（快速路径）
   * @returns 存档目录与有序会话列表
   */
  public listSessions(opts?: {
    includeArchived?: boolean;
    /** 是否包含 mock/演示会话（缺省 false：服务端默认过滤，避免淹没真实会话）。 */
    includeMock?: boolean;
    /** 工作区作用域：`'*'` = 全部项目；缺省＝服务端按当前项目过滤。 */
    workspace?: string;
  }): Promise<{
    dir: string;
    sessions: {
      sessionId: string;
      workspace?: string;
      label: string;
      turns: number;
      updatedAt: string;
      /** 有效时长（ms，已剔除 >5 分钟挂机间隔）。 */
      activeMs?: number;
      /** 被剔除的空闲间隔个数。 */
      idleGaps?: number;
      mock?: boolean;
      model?: string;
      running?: boolean;
      archived?: boolean;
      /** 是否已置顶（服务端侧车 `sessions.pinned.json`；跨设备共享）。 */
      pinned?: boolean;
    }[];
  }> {
    return this.rpc(RPC.sessions.list, {
      includeArchived: opts?.includeArchived !== false,
      ...(opts?.includeMock === true ? { includeMock: true } : {}),
      // `workspace` 只在显式给出时下发：`'*'` = 全部项目（跨项目视图），缺省＝服务端按当前项目过滤。
      ...(opts?.workspace !== undefined ? { workspace: opts.workspace } : {}),
    });
  }
  /**
   * 归档 / 取消归档会话（只写侧车，不动事件流）。
   * @param sessionId 会话 id
   * @param archived true 归档、false 恢复
   * @returns `{ ok }`；会话不存在时 `{ ok:false, error:'session_not_found' }`
   */
  public archiveSession(
    sessionId: string,
    archived: boolean,
  ): Promise<{ ok: boolean; error?: string }> {
    return this.rpc(RPC.sessions.archive, { sessionId, archived });
  }

  /**
   * 置顶 / 取消置顶（`sessions.setPinned`）：只写服务端侧车（随存档目录走 ⇒ 跨设备共享）。
   * @param sessionId 会话 id
   * @param pinned true 置顶、false 取消
   * @returns `{ ok }`；id 形态非法时 `{ ok:false, error:'bad_session_id' }`
   */
  public setSessionPinned(
    sessionId: string,
    pinned: boolean,
  ): Promise<{ ok: boolean; error?: string }> {
    return this.rpc(RPC.sessions.setPinned, { sessionId, pinned });
  }

  /**
   * 保存左栏拖拽排序（用户指定顺序；未登记的会话仍按时间倒序排在其后）。
   * @param ids 有序会话 id 列表
   * @returns `{ ok }`；id 形态非法时 `{ ok:false, error:'bad_session_id' }`
   */
  public reorderSessions(ids: string[]): Promise<{ ok: boolean; error?: string }> {
    return this.rpc(RPC.sessions.reorder, { ids });
  }
  /** 重命名会话（自定义标题，空串清除）；服务端写入侧车，列表回落首条用户消息。 */
  public renameSession(sessionId: string, title: string): Promise<{ ok: boolean; error?: string }> {
    return this.rpc(RPC.sessions.rename, { sessionId, title });
  }
  /** 删除会话存档；运行中的会话被服务端拒绝。 */
  public deleteSession(sessionId: string): Promise<{ ok: boolean; error?: string }> {
    return this.rpc(RPC.sessions.delete, { sessionId });
  }
  /** 分叉会话为带新 id 的副本；返回新会话 id。 */
  public forkSession(sessionId: string): Promise<{ ok: boolean; newSessionId?: string; error?: string }> {
    return this.rpc(RPC.sessions.fork, { sessionId });
  }
  /**
   * 把一条会话**归入指定项目**（侧栏右键「归入当前项目」）：服务端只改存档首行
   * `session_meta.payload.workspace`（归一值），历史事件逐字不动。
   * @param sessionId 会话 id
   * @param workspace 目标项目路径（服务端会校验目录存在）
   * @returns `{ ok, workspace }`：生效后的归一工作区路径
   */
  public setSessionWorkspace(
    sessionId: string,
    workspace: string,
  ): Promise<{ ok: boolean; workspace?: string }> {
    return this.rpc(RPC.sessions.setWorkspace, { sessionId, workspace });
  }
  /** 列出某会话的全部检查点（label/时间/事件数/是否含文件快照）。 */
  public listCheckpoints(sessionId: string): Promise<{
    sessionId: string;
    checkpoints: { label: string; ts: string; eventCount: number; hasFileSnapshot: boolean }[];
  }> {
    return this.rpc(RPC.checkpoint.list, { sessionId });
  }
  /** 为当前会话创建一个检查点（对话 + 工作区文件快照）。 */
  public createCheckpoint(
    sessionId: string,
    label: string,
  ): Promise<{ ok: boolean; checkpoint: { label: string; ts: string; eventCount: number; hasFileSnapshot: boolean } }> {
    return this.rpc(RPC.checkpoint.create, { sessionId, label });
  }
  /** 回滚到指定检查点（不传 label 回滚到最近一个）；对话与代码一并还原。 */
  public rollbackCheckpoint(
    sessionId: string,
    label?: string,
  ): Promise<{ ok: boolean; checkpoint: { label: string; ts: string; eventCount: number; hasFileSnapshot: boolean } }> {
    return this.rpc(RPC.checkpoint.rollback, { sessionId, label });
  }
}
