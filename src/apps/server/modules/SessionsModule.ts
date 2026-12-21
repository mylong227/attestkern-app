import { RPC, SESSION_FAILURE } from '@attestkern/app-contracts';
import { AppText } from '../../i18n/AppText.ts';
import type { ServerModule, ServerModuleContext } from '../core/ServerModule.ts';
import type { SessionsModuleDependencies } from '../core/ModuleDependencies.ts';
import { unresolvedModuleDependencies } from '../core/ModuleDependencies.ts';
import { AppError } from '../runtime/AppError.ts';

/**
 * 会话存档模块：`sessions.*`（列表/改名/删除/分叉/归档/排序）。
 * 归入项目（`sessions.setWorkspace`）2026-11-20 从 surface 归位到本模块（同域）。
 */
export class SessionsModule implements ServerModule {
  public readonly name = 'sessions';
  public constructor(private readonly s: SessionsModuleDependencies) {}

  public register(ctx: ServerModuleContext): void {
    const s = this.s;
    ctx.rpc(RPC.sessions.list, async (params) => {
      const includeArchived = params['includeArchived'] !== false;
      // mock/演示会话默认不列出（本机 152 个里 144 个是 mock）；调试时显式传 includeMock:true。
      const includeMock = params['includeMock'] === true;
      // 工作区收敛（2026-10-06 第六十二轮真机 UI 跑测）：作用域解析收在 `SessionArchive.list` 里
      // （缺省 = 当前工作区；`'*'` = 全部），此处**只透传** params。
      const r = (await s.sessionArchive.list(
        includeArchived,
        params['workspace'],
        includeMock,
      )) as {
        dir: string;
        sessions: { sessionId: string; running?: boolean }[];
      };
      // 真实运行态：runTurn 进入/退出维护 activeTurns，前端不再靠 mtime 猜测。
      return {
        dir: r.dir,
        sessions: r.sessions.map((session) => ({
          ...session,
          running: s.runtimeState.isSessionRunning(session.sessionId),
        })),
      };
    });
    ctx.rpc(RPC.sessions.rename, async (params) =>
      s.sessionArchive.rename(String(params['sessionId'] ?? ''), String(params['title'] ?? '')),
    );
    ctx.rpc(RPC.sessions.delete, async (params) => {
      const id = String(params['sessionId'] ?? '');
      if (id.trim() === '') return s.sessionArchive.delete(id);
      if (!(await s.runtimeState.acquireSession(id))) return { ok: false, error: SESSION_FAILURE.running };
      try {
        s.runtimeState.guardSession(id);
        return s.sessionArchive.delete(id);
      } finally {
        s.runtimeState.releaseSession(id);
      }
    });
    ctx.rpc(RPC.sessions.fork, async (params) => {
      const id = String(params['sessionId'] ?? '');
      if (id.trim() === '') return s.sessionArchive.fork(id);
      if (!(await s.runtimeState.acquireSession(id))) return { ok: false, error: SESSION_FAILURE.running };
      try {
        s.runtimeState.guardSession(id);
        return s.sessionArchive.fork(id);
      } finally {
        s.runtimeState.releaseSession(id);
      }
    });
    // 归档 / 取消归档（只写侧车，不动事件流）：归档会话在 UI 里折叠到「已归档」组。
    ctx.rpc(RPC.sessions.archive, async (params) =>
      s.sessionArchive.setArchived(
        String(params['sessionId'] ?? ''),
        params['archived'] !== false,
      ),
    );
    // 置顶 / 取消置顶（2026-11-06 实用性打磨；只写侧车）：置顶会话浮到列表「置顶」组，
    // 侧车随存档目录走 ⇒ 跨设备共享同一份置顶（UI 偏好里唯一需要跟会话走的字段）。
    // 归入项目（2026-11-20 批次三从 surface.ts 按域归位）：只改存档首行
    // session_meta.workspace；目标目录先经 configStore 校验存在（fail-closed），
    // 运行中的会话由存档的 runningChecker 拒绝。
    ctx.rpc(RPC.sessions.setWorkspace, async (params) => {
      const sessionId = typeof params['sessionId'] === 'string' ? params['sessionId'] : '';
      if (sessionId.trim() === '') {
        return s.runtimeState.assignSessionWorkspace(sessionId, s.requireDirectory(''));
      }
      // 跨进程取得同一会话租约后才能改写归属（存档不能与 write-behind 或回退并发）。
      if (!(await s.runtimeState.acquireSession(sessionId))) {
        throw AppError.conflict(AppText.t('会话正在运行，暂不能修改归属（结束后再试）'));
      }
      try {
        s.runtimeState.guardSession(sessionId);
        const workspace = typeof params['workspace'] === 'string' ? params['workspace'] : '';
        return s.runtimeState.assignSessionWorkspace(sessionId, s.requireDirectory(workspace));
      } finally {
        s.runtimeState.releaseSession(sessionId);
      }
    });
    ctx.rpc(RPC.sessions.setPinned, async (params) =>
      s.sessionArchive.setPinned(
        String(params['sessionId'] ?? ''),
        params['pinned'] === true,
      ),
    );
    // 保存左栏拖拽排序（用户指定顺序；未登记的会话仍按 mtime 倒序排在其后）。
    ctx.rpc(RPC.sessions.reorder, async (params) => {
      const raw = params['ids'];
      const ids = Array.isArray(raw) ? raw.map((x) => String(x)) : [];
      return s.sessionArchive.reorder(ids);
    });
  }
}

/** 便捷注册入口（与 `new SessionsModule()` 等价）。 */
export function sessionsModule(): ServerModule {
  return sessionsModuleFor(unresolvedModuleDependencies<'sessions'>());
}

/** W7 explicit-dependency factory used by the composition root. */
export function sessionsModuleFor(deps: SessionsModuleDependencies): ServerModule {
  return new SessionsModule(deps);
}
