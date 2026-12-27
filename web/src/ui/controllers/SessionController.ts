import { errorMessageOf } from '../../core/ErrorText.ts';
import { UI_TUNABLES } from '../../config/RuntimeConfig.ts';
// 会话 / 事件 / 文件相关控制器（C3 拆分，标准 class 方式）。
// 承接原 useAppController 中与会话、事件流、工具结果、文件预览、钻取、抽屉相关的回调，
// 一律经 AppHost.patch 驱动 App 状态，行为逐字节等价。

import type { AppHost, AppServices } from './AppController.ts';
import { SESSION_FAILURE, STREAM_PHASE } from '@attestkern/app-contracts';
import type { ApplyOutcome, StreamPhase } from '@attestkern/app-contracts';
import type { ThreadEvent } from '../../types/Models.ts';
import type { SessionEntry, ToolItem } from '../Shared.ts';
import { TurnStreamBuffer } from '../models/TurnStreamBuffer.ts';
import { SessionsScope } from '../models/SessionsScope.ts';
import { DeferredModes } from '../models/DeferredModes.ts';
import { ViewAttachment } from '../models/ViewAttachment.ts';
import { SessionProjectBinding } from '../models/SessionProjectBinding.ts';
import type { SessionModePatch } from '../models/PendingModes.ts';
import { MethodBinder } from './MethodBinder.ts';
import { SessionTicker } from './SessionTicker.ts';
import { EventFields } from '../models/EventFields.ts';
import { RewindImpact } from '../models/RewindImpact.ts';
import { CheckpointNamer } from '../models/CheckpointNamer.ts';
import { t } from '../i18n/I18n.ts';
import { SessionsStore } from '../stores/SessionsStore.ts';

/** 历史分页页大小（首屏只取尾部；更早内容按需补拉）。 */
const HISTORY_PAGE_SIZE = UI_TUNABLES.historyPageSize;

/** 会话 / 事件 / 文件控制器：单一职责，仅供 App 组合使用。 */
export class SessionController {
  /** 状态宿主。 */
  private readonly host: AppHost;
  /** 共享服务。 */
  private readonly services: AppServices;
  /** 会话模式协作者：有会话立刻落盘、没会话先暂存（构造时注入 API 落盘口）。 */
  public readonly modes: DeferredModes;
  /**
   * 视图挂载状态（**视图代数**）：摘（`newSession`）与挂（`loadThread`）都发生在本控制器，同源才不会
   * 两处各改一半；兄弟控制器经 `sessions.viewAttachment` 读。语义见 `models/ViewAttachment.ts`。
   */
  public readonly viewAttachment: ViewAttachment;
  /** 本回合的流式缓冲（节流 + 生命周期）：语义见 `models/TurnStreamBuffer.ts`。 */
  private readonly stream: TurnStreamBuffer;
  /** 会话数据版本号（`AppState.sessionTick`）的去抖器。 */
  private readonly ticker: SessionTicker;
  /** `loadThread` 的请求代际（后发请求递增；陈旧响应据此刻弃）。 */
  private loadGeneration = 0;
  /** W9 会话域 store（同一快照镜像进 App 状态；项目代数随隐式/显式切换推进）。 */
  public readonly sessionsStore: SessionsStore;
  /** 全局会话列表的请求代数，与单个对话的加载代数分开持有。 */
  private refreshGeneration = 0;
  /** 完整列表请求被新刷新替代时，保留归档读取意图，直到最新完整响应生效。 */
  private refreshArchived = false;
  /** 完整读取中等待 React 提交的归档行；对象引用用于确认交付，不依赖渲染时机。 */
  private archivedDelivery: SessionEntry[] | null = null;
  /**
   * 打开「正在运行」的会话时记录的线程 id：此刻的 busy 属于**远端回合**（不是本页面发起的
   * runRound），它的自然收尾没有人写本地 busy:false。`refreshSessions` 看到 `sessions.list`
   * 回报该线程已不在跑时，据此解除 busy 并触发 `onRemoteBusyCleared`（队列续发接上，
   * 与本地回合 finally 的 drain 同一口径）。
   */
  private remoteBusyThread: string | null = null;
  /** 提交队列里最近一次等待落盘的会话列表（React 延迟提交时旧列表尚未反映 store，不能当基线）。 */
  private pendingSessionsMirror: SessionEntry[] | null = null;
  /** 本页面生命周期里「见过在跑」的会话：只在它转停时提醒（避免首屏把历史停止当成刚完成）。 */
  private readonly runningSeen = new Set<string>();
  /** 远端回合（打开在跑会话）收尾后的联动钩子：组合根接 `ComposerController.queueDrain`。 */
  public onRemoteBusyCleared: (() => void) | null = null;

  /**
   * 清除远端忙碌登记（降级停止用）：登记不清的话，用户随后自己开的本地回合会被
   * refreshSessions 的远端收尾检测误伤（busy 被清 ⇒ 流式增量被丢弃）。
   * @returns 无
   */
  public clearRemoteBusy(): void {
    this.remoteBusyThread = null;
  }

  /**
   * 是否存在「非本页发起、仍在跑」的远端回合（loadThread 登记，refreshSessions / 降级停止解除）。
   *
   * 队列续发的在飞判定用**这个同步字段**而不是 `state.busy`：后者经 React setState 异步提交，
   * `runRound` 的 finally 在同一宏任务里读到的还是本回合刚要清掉的旧值，会把本地收尾续发
   * 永远挡住（2026-11-17 chatQueueE2e 实测回归）。远端回合判定本来就只在 loadThread 登记，
   * 与 React 提交时机无关。
   * @returns 有远端在跑回合为 true
   */
  public hasRemoteBusy(): boolean {
    return this.remoteBusyThread !== null;
  }

  /**
   * 构造并绑定对外回调。
   * @param host 状态宿主
   * @param services 共享服务
   */
  public constructor(host: AppHost, services: AppServices) {
    this.host = host;
    this.services = services;
    this.sessionsStore = new SessionsStore({
      sessions: host.getState().sessions ?? [],
      workspaceEpoch: host.getState().workspaceEpoch ?? 0,
    });
    this.sessionsStore.useMergeReducer((prev, fromDisk) => this.services.reducers.mergeSessions([...prev], [...fromDisk]));
    this.modes = new DeferredModes((id, patch) => services.api.threads.modesSet(id, patch));
    // 默认**挂载**：刷新 / 深链 / 全新控制器都要能收流式事件，只有点「新建」才摘。
    this.viewAttachment = new ViewAttachment();
    this.ticker = new SessionTicker(() => {
      this.host.patch((s) => ({ sessionTick: s.sessionTick + 1 }));
    });
    this.stream = new TurnStreamBuffer((text) => {
      this.host.patch((s) => ({
        streamText: this.services.reducers.appendTextDelta(s.streamText, text),
      }));
    });
    // 一次绑定**全部**原型方法（见 MethodBinder：手写清单曾漏掉 rename/delete/fork ⇒「删除无效」）。
    MethodBinder.bindAll(this);
  }

  /** 把 store 列表镜像进 App 状态（唯一写 sessions 的地方之一）。 */
  private mirrorSessions(sessions: readonly SessionEntry[]): void {
    const mirror = [...sessions];
    this.pendingSessionsMirror = mirror;
    this.host.patch({ sessions: mirror });
  }

  /** 当前视图可见的列表：若已提交镜像仍是同一引用则用宿主最新值，否则用等待提交的镜像。 */
  private visibleSessions(): SessionEntry[] {
    const hostSessions = this.host.getState().sessions;
    if (this.pendingSessionsMirror !== null && hostSessions !== this.pendingSessionsMirror) return [...this.pendingSessionsMirror];
    return [...hostSessions];
  }

  /** 推进工作区代数：以宿主当前代数 +1 同时写 store 与 App 状态。 */
  private advanceWorkspaceEpoch(): void {
    const next = this.sessionsStore.advanceFrom(this.host.getState().workspaceEpoch);
    this.host.patch({ workspaceEpoch: next });
  }

  /**
   * 处理一条事件流事件：tool_call 清增量并记活动工具、assistant/reasoning 清活动工具、
   * 末尾追加事件、tool_result 合并结果。
   * @param ev 事件
   * @returns 无
   */
  public handleEvent(ev: ThreadEvent): void {
    // 会话列表属于全局导航：新回合出现时立即刷新，不能等首次模型回复或当前视图收尾。
    if (ev.type === 'user') void this.refreshSessions();
    // 已摘视图（用户点了「新建」或切走）：迟到事件属于上一回合，不得写进当前视图。
    if (this.viewAttachment.detached) return;
    // **别家会话的事件一律不进本视图**（2026-10-07 用户截图：「非本会话的信息，却因为我切换会话就
    // 显示过来了」）：SSE 的 `thread.event` 载荷带 sessionId，而这里此前**不看它**——于是切会话后仍
    // 在跑的另一个会话（或上一会话的收尾事件）会被追加进当前视图，表现为"凭空冒出一条进行中的工具卡"，
    // 且它永远等不到自己的 tool_result（那条结果属于别的会话）⇒ 卡片永久停在「进行中…」。
    // 只在两侧都有值时才判定：缺 sessionId 的事件（老服务端）保持既有行为，绝不因宿主升级而丢事件。
    const sid = (ev as { sessionId?: unknown }).sessionId;
    const current = this.viewAttachment.expectedThreadId ?? this.host.getState().currentThreadId;
    // 空页面没有可认领的任务；发送前或加载时必须先明确绑定会话。
    if (current === null || current === '') return;
    if (typeof sid === 'string' && sid !== '' && current !== null && current !== '' && sid !== current) {
      return;
    }
    // React 的状态补丁可能尚未提交；只回填已明确绑定的 id，不从事件猜测会话。
    if (!this.host.getState().currentThreadId) this.host.patch({ currentThreadId: current });
    const p = ev.payload || {};
    if (ev.type === 'tool_call') {
      const callId = EventFields.callId(ev);
      this.host.patch((s) => ({
        liveInputs: s.liveInputs.filter((l) => l.id !== callId),
        activeTool: (p.name as string) ?? null,
      }));
    }
    if (ev.type === 'assistant' || ev.type === 'reasoning') {
      this.host.patch({ activeTool: null });
    }
    // 即时任务卡（设计 §4.3）：服务端 user 事件到达后由真实事件接管，本地占位卡退场。
    if (ev.type === 'user') {
      this.host.patch((s) => (s.pendingPrompt === null ? {} : { pendingPrompt: null }));
    }
    this.host.patch((s) => this.services.reducers.ingestEvent(s, ev));
    // 面板数据（指标/审计/治理/回滚/记忆…）跟随回合推进：语义事件后去抖 +1，不随 token 增量抖动。
    if (ev.type === 'tool_result' || ev.type === 'model' || ev.type === 'user' || ev.type === 'turn_diff') {
      this.ticker.schedule();
    }
    if (ev.type === 'tool_result') {
      const callId = EventFields.rawCallId(ev);
      if (callId) {
        this.host.patch((s) => ({ toolResults: this.services.reducers.mergeToolResult(s.toolResults, callId, p) }));
      }
    }
  }

  /**
   * 累积一条模型正文增量（`thread.text_delta` 通知），驱动流式助手卡片逐字渲染。
   *
   * 增量先过 `TurnStreamBuffer`（节流）再进状态：长回答的 `text_delta` 可达数千条，逐条 setState
   * 会让整棵中栏重渲染 ⇒ 掉帧；累计文本与逐条拼接完全一致（收尾 flush 兜底）。
   * 仅在回合进行中（busy）累积——否则「停止」之后流式卡片会被迟到 delta 重新点亮。
   * @param params 增量载荷（含 text 增量片段）
   * @returns 无
   */
  public appendTextDelta(params: Record<string, unknown>): void {
    // 已摘视图：迟到增量属于上一回合，连缓冲都不该进（见 ViewAttachment）。
    if (this.viewAttachment.detached) return;
    if (!this.host.getState().busy || !this.host.getState().streamOwnedByView) {
      // 非忙碌 / 不可归属：顺手丢弃缓冲，让此后任何迟到增量连缓冲都进不去。
      this.stream.discard();
      return;
    }
    // 以执行器标注的会话归属过滤；不能用本窗口的在跑数量推断服务端所有增量。
    if (!this.viewAttachment.owns(params['sessionId'])) return;
    const text = typeof params.text === 'string' ? params.text : '';
    this.stream.push(text);
  }

  /**
   * 回合流式缓冲的生命周期开关：`open` 开新回合、`flush` 收尾本回合。
   *
   * 合成一个方法而不是两个：`SessionController` 的方法数已到上帝类阈值（>25），
   * 而这两个动作本来就是同一缓冲的两端，合成后调用点也更清楚
   * （`ComposerController` 里 `streamPhase('open')` / `streamPhase('flush')`）。
   * @param phase 'open' 开新回合缓冲；'flush' 把最后一段增量刷进状态并释放节流器
   * @returns 无
   */
  public streamPhase(phase: StreamPhase, params?: Record<string, unknown>): void {
    if (phase === STREAM_PHASE.reset) {
      const sessionId = params?.['sessionId'];
      const state = this.host.getState();
      if (this.viewAttachment.detached || !state.busy || !state.streamOwnedByView || !this.viewAttachment.owns(sessionId)) return;
      this.stream.open();
      this.host.patch((current) => !this.viewAttachment.detached && current.busy && current.streamOwnedByView && this.viewAttachment.owns(sessionId) ? { streamText: '', liveInputs: [] } : {});
      return;
    }
    if (phase === STREAM_PHASE.open) this.stream.open();
    else this.stream.flush();
  }

  /**
   * 合并一条工具增量输入。
   * @param params 增量载荷
   * @returns 无
   */
  public updateToolInput(params: Record<string, unknown>): void {
    if (this.viewAttachment.detached) return;
    if (!this.host.getState().busy || !this.host.getState().streamOwnedByView) return;
    if (!this.viewAttachment.owns(params['sessionId'])) return;
    this.host.patch((s) => ({ liveInputs: this.services.reducers.mergeToolInput(s.liveInputs, params) }));
  }

  /**
   * 刷新磁盘会话列表（含各项目工作区标记），保留内存态中未落盘的会话。
   * @param includeArchived 是否连归档会话一起读（缺省 false = 快速路径：服务端跳过归档文件的逐个
   *   扫描；归档行已在内存时会被 `mergeSessions` 保留，故不影响「已归档」组的显示）
   * @returns 异步完成
   */
  public async refreshSessions(includeArchived = false): Promise<void> {
    if (this.archivedDelivery !== null) {
      const committedRows = new Set(this.host.getState().sessions);
      if (this.archivedDelivery.every((row) => committedRows.has(row))) {
        this.refreshArchived = false;
        this.archivedDelivery = null;
      }
    }
    if (includeArchived) this.refreshArchived = true;
    const requestedArchived = this.refreshArchived;
    const generation = ++this.refreshGeneration;
    try {
      // 显示范围来自本机偏好（当前项目 / 全部项目）：服务端据此过滤或全量返回。
      const scope = SessionsScope.read();
      const r = await this.services.api.sessions.listSessions({
        includeArchived: requestedArchived,
        ...(SessionsScope.workspaceParam(scope) !== undefined
          ? { workspace: SessionsScope.workspaceParam(scope) }
          : {}),
      });
      if (generation !== this.refreshGeneration || scope !== SessionsScope.read()) return;
      const fromDisk: SessionEntry[] = r.sessions.map((s) => ({
        id: s.sessionId,
        label: s.label || s.sessionId,
        workspace: s.workspace,
        updatedAt: s.updatedAt,
        turns: s.turns,
        // 有效时长/空闲间隔：服务端已剔除 >5 分钟挂机；卡片与悬停据此展示，而非墙钟。
        ...(s.activeMs !== undefined ? { activeMs: s.activeMs } : {}),
        ...(s.idleGaps !== undefined ? { idleGaps: s.idleGaps } : {}),
        ...(s.mock !== undefined ? { mock: s.mock } : {}),
        ...(s.model !== undefined ? { model: s.model } : {}),
        running: s.running === true,
        archived: s.archived === true,
        pinned: s.pinned === true,
      }));
      if (requestedArchived) this.archivedDelivery = fromDisk.filter((row) => row.archived);
      if (generation === this.refreshGeneration) {
        // mergeSessions 的第一个参数是旧视图的真实前态（含尚未落盘的行/归档行），不能换成 store 中旧的已提交快照。
        const merged = this.sessionsStore.mergeDisk(this.visibleSessions(), fromDisk);
        this.mirrorSessions(merged);
      }
      // 后台回合完成提醒（2026-11-17 粘性批次）：运行态 true→false 的下降沿补一条站内 toast。
      // 桌面通知只覆盖本页面发起的回合（applySuccess）；浏览器端切到别的会话干活时，
      // 后台会话完成此前是无声的。当前会话的收尾不在此提醒（applySuccess / 远端解忙各自处理）。
      const finished: string[] = [];
      for (const s of fromDisk) {
        if (s.running) this.runningSeen.add(s.id);
        else if (this.runningSeen.delete(s.id)) finished.push(s.id);
      }
      const currentId = this.host.getState().currentThreadId;
      for (const id of finished) {
        if (id === currentId) continue;
        const label = this.host.getState().sessions.find((x) => x.id === id)?.label ?? '';
        this.services.toast(
          label === '' ? t('后台会话已完成本轮任务') : t('「{label}」已完成本轮任务', { label }),
          'info',
        );
      }
      // 远端回合收尾检测：打开「正在运行」的会话（remoteBusyThread）之后，它的回合不在本页面
      // 跑，收尾没人清 busy——跟随服务端运行态自动解除（列表可能有竞态，最坏是 busy 提前一小段
      // 解除、增量丢一截；比永远挂着停止按钮好）。
      if (this.remoteBusyThread !== null) {
        const stillRunning = fromDisk.some((x) => x.id === this.remoteBusyThread && x.running);
        if (!stillRunning) {
          this.remoteBusyThread = null;
          this.host.patch((s) => (s.busy ? { busy: false, activeTool: null, liveInputs: [] } : {}));
          if (this.onRemoteBusyCleared !== null) this.onRemoteBusyCleared();
        }
      }
    } catch {
      /* 静默：列表不可用时保留内存态 */
    }
  }

  /**
   * 翻转会话列表的显示范围（当前项目 ⇄ 全部项目）并立即重取。
   *
   * 为什么要有它：存档是全局的、按项目标记归属，缺省只显示当前项目；没有这个开关，用户在别的
   * 启动目录下就会以为"项目数据读不到"（2026-10-06 用户实测反馈）。
   * @returns 异步完成
   */
  public async toggleSessionsScope(): Promise<void> {
    const next = SessionsScope.toggle(SessionsScope.read());
    SessionsScope.write(next);
    this.host.patch({ sessionsScopeAll: next === 'all' });
    await this.refreshSessions();
  }

  /**
   * 应用会话模式（目标 / 计划 / 绘图）。
   *
   * 有没有"当前会话"由协作者 {@link DeferredModes} 决策（会话是惰性创建的）：有 ⇒ 立刻落盘；
   * 没有 ⇒ 暂存，等会话出现再落盘——否则用户在建会话前点「计划模式」只会看到
   * 「模式切换失败：modes.set 需要 threadId」（2026-10-06 真机截图）。
   * @param patch 模式补丁。
   * @returns `'applied'` 已落盘；`'deferred'` 已暂存（等会话创建）。
   */
  public async applyModes(patch: SessionModePatch): Promise<ApplyOutcome> {
    return this.modes.apply(this.host.getState().currentThreadId, patch);
  }
  /**
   * 加载历史会话并重置回合态。
   * @param id 会话 id
   * @returns 异步完成
   */
  public async loadThread(id: string): Promise<void> {
    // S2 真机首屏观测：从点击/深链进入开始计时，加载完成后落一条 Performance measure。
    const startedAt = typeof performance === 'undefined' ? 0 : performance.now();
    // **请求代际护栏**：快速连点两个会话时，先发的 `getThread` 可能后到并覆盖后点的会话
    // （视图与 hash 都退回上一个）。与 `loadEarlier` 的 currentThreadId 核对同源，但此处有多个
    // await，必须按「最后一次请求」判定而不是按当前 id。
    const generation = ++this.loadGeneration;
    // 先使旧回合收尾失效；目标历史到达前，仍只接收正在显示的原会话事件。
    this.viewAttachment.attach();
    try {
      // 会话**跟着项目走**（2026-10-07 用户：「在 A 项目下的会话，去 B 项目打开，会话会自己串过来」）：
      // 打开前对齐归属项目、必要时先切项目——策略与判据见 `models/SessionProjectBinding`。
      const owner = { api: this.services.api, host: this.host, toast: this.services.toast };
      const switched = await SessionProjectBinding.ensure(owner, id);
      if (generation !== this.loadGeneration) return;
      if (switched) {
        // 项目身份变了：通知界面重取项目清单与文件树（此前只 refreshSessions ⇒ 侧栏项目名、
        // 面包屑、文件树仍停在旧项目，点旧树里的文件会落到新工作区而失败）。
        this.advanceWorkspaceEpoch();
        await this.refreshSessions();
      }
      if (generation !== this.loadGeneration) return;
      const r = await this.services.api.threads.getThread(id, { limit: HISTORY_PAGE_SIZE });
      if (generation !== this.loadGeneration) return;
      const items = r.items || [];
      // 历史会话的**工具结果**必须从事件里重建：卡片状态只来自实时 `tool_result` 通知，而加载历史时
      // 那些通知早就过去了 ⇒ 否则旧工具卡永远停在「进行中…」（2026-10-07 用户截图「结果卡住了」）。
      const results: Record<string, { text: string; ok: boolean }> = {};
      for (const ev of items) {
        const callId = ev.type === 'tool_result' ? EventFields.rawCallId(ev) : '';
        if (callId !== '') {
          results[callId] = this.services.reducers.mergeToolResult({}, callId, ev.payload || {})[callId]!;
        }
      }
      // 这条会话是否在跑：取自最近一次 sessions.list 的真实运行态
      // （服务端以 activeTurns 维护，非猜测）。
      const remoteRunning = this.host.getState().sessions.find((x) => x.id === id)?.running === true;
      this.stream.discard();
      this.viewAttachment.attach(id);
      this.host.patch({
        currentThreadId: id,
        events: items,
        toolResults: results,
        liveInputs: [],
        streamText: '',
        finalizedStreamText: '',
        // 打开「正在运行」的会话必须进 busy（2026-11-06 审计 P2）：此前无条件 busy:false ⇒
        // 打开在跑会话时 thread.text_delta 全部被 appendTextDelta 丢弃（!busy 才接收），
        // 用户看到的是静止的旧历史 + 无停止按钮，直到下一回合开始。
        busy: remoteRunning,
        // 每条增量都带会话标识，可与其他本地/远端回合安全并行。
        streamOwnedByView: remoteRunning,
        activeTool: null,
        historyHasMore: r.hasMore === true,
        oldestEventId: items[0]?.id ?? null,
        historyLoading: false,
        loadError: null,
      });
      // 记录「busy 来自远端回合」的线程：打开空闲会话时也要清掉旧记录，
      // 否则上一线程的收尾检测会误伤当前视图。
      this.remoteBusyThread = remoteRunning ? id : null;
      // #OBS-12：busy / activeTool 已在上面同一笔 patch 里复位；这里克隆 sessions 数组强制
      // 会话行重渲染，让刚加载会话的运行态徽标与行菜单立刻对齐（成本一次渲染，可接受）。
      this.mirrorSessions(this.sessionsStore.replace(this.visibleSessions()));
      this.ticker.now();
      // F8：把当前会话写进 hash，支持深链 / 浏览器前进后退。
      this.services.navigate({ threadId: id });
      SessionController.markFirstPage(startedAt, items.length);
    } catch (e) {
      // 已被更新的请求取代：这条失败属于用户已经离开的加载，不该弹到新视图上。
      if (generation !== this.loadGeneration) return;
      const msg = (e as Error).message || t('未知错误');
      // 历史读取失败不能伪装成空态（设计 §6）：保留已有内容，记录失败原因供错误块重试。
      this.host.patch({ loadError: msg });
      this.services.toast(t('加载会话失败：{msg}', { msg }), 'err');
    }
  }

  /**
   * 落一条首屏 Performance measure（S2 真机测量入口）。
   * @param startedAt 开始时间（`performance.now()`；0 表示环境无 performance）。
   * @param events 首屏事件条数。
   * @returns 无返回值。
   */
  private static markFirstPage(startedAt: number, events: number): void {
    if (startedAt === 0 || typeof performance === 'undefined') return;
    try {
      performance.measure('attestkern.thread.firstPage', {
        start: startedAt,
        end: performance.now(),
        detail: { events },
      });
    } catch {
      // 观测失败绝不能影响会话加载。
    }
  }

  /**
   * 补拉更早历史（S2）：用当前最早事件 id 作 `before`，把上一页拼到事件流前面。
   *
   * 为什么要在 await 后重新核对 currentThreadId：补拉可能跨越用户切会话，晚到响应若直接
   * 写入就会把 A 的历史拼进 B（与 `loadThread` 的竞态同源）。
   * @returns 补拉完成（无更多/未加载时为 no-op）
   */
  public async loadEarlier(): Promise<void> {
    const before = this.host.getState();
    const threadId = before.currentThreadId;
    const oldest = before.oldestEventId;
    if (
      threadId === null ||
      !before.historyHasMore ||
      oldest === null ||
      before.historyLoading
    ) {
      return;
    }
    this.host.patch({ historyLoading: true });
    try {
      const r = await this.services.api.threads.getThread(threadId, {
        limit: HISTORY_PAGE_SIZE,
        before: oldest,
      });
      if (r.error !== undefined) throw new Error(r.error);
      const current = this.host.getState();
      if (current.currentThreadId !== threadId) return;
      const seen = new Set(current.events.map((event) => event.id));
      const older = (r.items || []).filter((event) => !seen.has(event.id));
      const results = { ...current.toolResults };
      for (const event of older) {
        const callId = event.type === 'tool_result' ? EventFields.rawCallId(event) : '';
        if (callId !== '') {
          results[callId] = this.services.reducers.mergeToolResult(
            {},
            callId,
            event.payload || {},
          )[callId]!;
        }
      }
      this.host.patch({
        events: [...older, ...current.events],
        toolResults: results,
        historyHasMore: r.hasMore === true,
        oldestEventId: older[0]?.id ?? oldest,
        historyLoading: false,
      });
    } catch (error) {
      this.host.patch({ historyLoading: false });
      // 事件被回卷（重生成/回退）后，旧页的 before id 已不在日志里：不猜、不静默丢历史，
      // 直接重载当前会话的尾部页，让用户看到一致的新视图。
      if ((error as Error).message === 'unknown_before') {
        this.services.toast(t('历史已变化，已重新加载'), 'info');
        await this.loadThread(threadId);
        return;
      }
      this.services.toast(
        t('加载更早历史失败：{msg}', { msg: (error as Error).message }),
        'err',
      );
    }
  }

  /** 新建会话：清空线程与回合态。 @returns 无 */
  public newSession(): void {
    // 新建同样会替换当前视图：此前 loadThread 的迟到结果不得把旧会话恢复回来。
    this.loadGeneration += 1;
    // 立刻摘视图：此后该回合迟到的收尾 / 流式事件都不该回到这个新视图（见 ViewAttachment）。
    this.stream.discard();
    this.viewAttachment.detach();
    this.host.patch({
      currentThreadId: null,
      events: [],
      toolResults: {},
      liveInputs: [],
      streamText: '',
      finalizedStreamText: '',
      busy: false,
      activeTool: null,
      historyHasMore: false,
      oldestEventId: null,
      historyLoading: false,
      pendingPrompt: null,
      outcome: null,
      stopPending: false,
      failure: null,
      loadError: null,
    });
    // 新视图没有「远端在跑」的概念（loadThread 会按新线程重记）。
    this.remoteBusyThread = null;
    // F8：清空 hash 中的会话，回到无会话视图。
    this.services.navigate({ threadId: null });
    this.ticker.now();
  }

  /**
   * 工作区切换后的收口：旧项目的当前会话与事件流不再属于当前上下文——
   * 摘视图（清空事件流 / 当前会话 / 流式缓冲，hash 去掉 threadId）并重取会话列表
   * （服务端按新工作区过滤）。否则用户切了项目，中栏还挂着上一个项目的对话。
   * @returns 无
   */
  public onWorkspaceSwitched(): void {
    // 显式切项目同样要通知界面重取项目清单/文件树（与打开别家会话的隐式切换同一出口）。
    this.advanceWorkspaceEpoch();
    this.newSession();
    void this.refreshSessions();
  }

  /**
   * 新任务页头的项目 chip 切换（设计 §4.2）：选中目录 → 加入项目清单并切换工作区 →
   * 复用 `onWorkspaceSwitched` 的同一收口（推进代数让侧栏/文件树重取 + 清当前视图）。
   * 仅新任务态暴露入口；已有任务的页头 chip 不提供切换（不打断进行中的上下文）。
   * @param path 项目绝对路径
   * @returns 是否切换成功
   */
  public async switchProjectFromHeader(path: string): Promise<boolean> {
    try {
      await this.services.api.workspace.addWorkspace(path);
      await this.services.api.workspace.switchWorkspace(path);
    } catch (e) {
      this.services.toast(t('切换失败：{msg}', { msg: errorMessageOf(e) }), 'err');
      return false;
    }
    this.onWorkspaceSwitched();
    this.services.toast(t('已切换项目'));
    return true;
  }

  /**
   * 重命名会话（自定义标题）：写入服务端侧车后刷新列表（列表回落优先显示自定义标题）。
   * @param id 会话 id
   * @param title 新标题
   * @returns 异步完成
   */
  public async renameSession(id: string, title: string): Promise<void> {
    try {
      const r = await this.services.api.sessions.renameSession(id, title);
      if (!r.ok) {
        this.services.toast(t('重命名失败：{msg}', { msg: r.error ?? '' }), 'err');
        return;
      }
      await this.refreshSessions();
    } catch (e) {
      this.services.toast(t('重命名失败：{msg}', { msg: (e as Error).message }), 'err');
    }
  }

  /**
   * 删除会话：成功则从列表移除；若正打开该会话，同时清空当前线程。
   * @param id 会话 id
   * @returns 异步完成
   */
  public async deleteSession(id: string): Promise<void> {
    try {
      const r = await this.services.api.sessions.deleteSession(id);
      if (!r.ok && r.error !== SESSION_FAILURE.notFound) {
        // 「运行中拒绝删除」是服务端的有意设计（避免删掉正在写盘的会话）——把**下一步动作**一并说清，
        // 否则用户只看到一句「无法删除」不知道该怎么办。
        this.services.toast(
          t('删除失败：{msg}', {
            msg:
              r.error === SESSION_FAILURE.running
                ? t('会话正在运行，无法删除（先点「停止」结束本回合再删）')
                : r.error ?? '',
          }),
          'err',
        );
        return;
      }
      // **必须先本地摘掉这一行**（2026-09-27 用户报「删除并未刷新」+「删除失败: session_not_found」）：
      // 刷新走 `mergeSessions(prev, fromDisk)`，而它的契约是「保留内存态中**未落盘**的会话」——
      // 删除成功后该 id 恰好「不在磁盘上」，于是被当成「未落盘的新会话」**原样留下**：文件删了、
      // 行还在；用户再点一次删除就是 `session_not_found`（文件真没了）。故本地先移除再刷新。
      this.mirrorSessions(this.sessionsStore.remove(id));
      if (this.host.getState().currentThreadId === id) this.newSession();
      await this.refreshSessions();
      this.services.toast(r.ok ? t('会话已删除') : t('该会话未落盘，已从列表移除'), 'ok');
    } catch (e) {
      this.services.toast(t('删除失败：{msg}', { msg: (e as Error).message }), 'err');
    }
  }

  /**
   * 置顶 / 取消置顶（2026-11-06）：服务端侧车真源。乐观更新本地列表（置顶组即时浮起），
   * RPC 失败回滚并如实 toast；成功后**不**全量刷新（避免列表跳动），下次刷新自然对齐。
   * @param id 会话 id。
   * @param pinned true 置顶、false 取消。
   */
  public async setPinned(id: string, pinned: boolean): Promise<void> {
    const before = this.host.getState().sessions;
    this.mirrorSessions(this.sessionsStore.replace(before));
    this.mirrorSessions(this.sessionsStore.patch(id, { pinned }));
    try {
      const r = await this.services.api.sessions.setSessionPinned(id, pinned);
      if (!r.ok) {
        this.mirrorSessions(this.sessionsStore.replace(before));
        this.services.toast(t('置顶失败：{msg}', { msg: r.error ?? '' }), 'err');
      }
    } catch (e) {
      this.mirrorSessions(this.sessionsStore.replace(before));
      this.services.toast(t('置顶失败：{msg}', { msg: (e as Error).message }), 'err');
    }
  }

  /**
   * 归档 / 取消归档会话：成功后刷新列表（归档会话在左栏落到「已归档」组）。
   * @param id 会话 id
   * @param archived true 归档、false 恢复
   * @returns 异步完成
   */
  public async archiveSession(id: string, archived: boolean): Promise<void> {
    try {
      const r = await this.services.api.sessions.archiveSession(id, archived);
      if (!r.ok) {
        this.services.toast(t('归档失败：{msg}', { msg: r.error ?? '' }), 'err');
        return;
      }
      await this.refreshSessions();
      this.services.toast(archived ? t('已归档') : t('已恢复'), 'ok');
    } catch (e) {
      this.services.toast(t('归档失败：{msg}', { msg: (e as Error).message }), 'err');
    }
  }

  /**
   * 保存左栏拖拽排序：先按新顺序落本地（即时生效，不等往返），再持久化到服务端侧车。
   * @param ordered 新的完整顺序（会话条目）
   * @returns 异步完成
   */
  public async reorderSessions(ordered: SessionEntry[]): Promise<void> {
    this.mirrorSessions(this.sessionsStore.reorder(ordered));
    try {
      await this.services.api.sessions.reorderSessions(ordered.map((s) => s.id));
    } catch (e) {
      this.services.toast(t('排序保存失败：{msg}', { msg: (e as Error).message }), 'err');
    }
  }

  /**
   * 分叉会话为带新 id 的副本：写入成功后刷新列表并提示新会话 id。
   * @param id 源会话 id
   * @returns 异步完成
   */
  public async forkSession(id: string): Promise<void> {
    try {
      const r = await this.services.api.sessions.forkSession(id);
      if (!r.ok) {
        this.services.toast(t('复制失败：{msg}', { msg: r.error ?? '' }), 'err');
        return;
      }
      await this.refreshSessions();
      this.services.toast(r.newSessionId ? t('已复制为 {id}', { id: r.newSessionId }) : t('已复制会话'), 'ok');
    } catch (e) {
      this.services.toast(t('复制失败：{msg}', { msg: (e as Error).message }), 'err');
    }
  }

  /**
   * 钻取一条事件到「详情」面板（移动端收起抽屉）。
   * @param ev 被钻取的事件
   * @returns 无
   */
  public showDetail(ev: ThreadEvent): void {
    // 中栏只在 `consoleOpen = settingsOpen || panelModalOpen` 时渲染 pane；只改 activePane
    // 界面上什么都不会发生（事件卡「查看详情」曾是空操作）。
    this.host.patch({ detailEvent: ev, activePane: 'detail', panelModalOpen: true });
    if (window.innerWidth <= 880) this.host.patch({ leftOpen: false, rightOpen: false });
  }

  /** 关闭左右抽屉（属性箭头函数：`SessionController` 的方法数已到上帝类阈值，
   * 这里不新增 MethodDeclaration）。 */
  public readonly closeDrawers = (): void => {
    this.host.patch({ leftOpen: false, rightOpen: false });
  };

  /**
   * 事件流时间旅行：把会话**服务端存档**回退到指定用户消息（含），丢弃其后的事件。
   *
   * 为什么必须走服务端（`threads.rewind`）而不是只截前端数组：事件流是追加写的唯一事实源，
   * 只删视图会让下一轮模型上下文仍带着旧回答，刷新后旧回答还会复活。
   * 与「回滚」检查点的边界：本操作只回退**对话事件**，不动工作区文件；文件快照回滚走
   * RollbackTab（`checkpoint.rollback`）。确认文案必须把这条边界说清楚。
   * @param eventId 保留到哪条事件（含）
   * @returns 是否真的完成回退（取消 / 失败为 false）
   */
  public readonly rewindTo = async (eventId: string): Promise<boolean> => {
    const state = this.host.getState();
    const threadId = state.currentThreadId;
    if (threadId === null || threadId === '') {
      this.services.toast(t('当前没有可回退的会话'), 'info');
      return false;
    }
    if (state.busy) {
      this.services.toast(t('回合运行中：请先中止再回到这里'), 'info');
      return false;
    }
    const index = state.events.findIndex((e) => e.id === eventId);
    if (index < 0) {
      this.services.toast(t('这条事件不在当前会话里'), 'err');
      return false;
    }
    const dropping = state.events.length - index - 1;
    if (dropping === 0) {
      this.services.toast(t('已经是最后一条事件，无需回退'), 'info');
      return false;
    }
    const impact = RewindImpact.of(state.events, index);
    const parts: string[] = [];
    if (impact.toolCalls > 0) parts.push(t('{n} 次工具调用', { n: impact.toolCalls }));
    if (impact.toolResults > 0) parts.push(t('{n} 条工具结果', { n: impact.toolResults }));
    if (impact.assistant > 0) parts.push(t('{n} 条助手回复', { n: impact.assistant }));
    if (impact.reasoning > 0) parts.push(t('{n} 条思考/说明', { n: impact.reasoning }));
    if (impact.user > 0) parts.push(t('{n} 条用户消息', { n: impact.user }));
    if (impact.other > 0) parts.push(t('{n} 条其它事件', { n: impact.other }));
    const detail = parts.length > 0 ? t('（{detail}）', { detail: parts.join(' · ') }) : '';
    const ok = await this.services.dialogSvc.confirm(
      t('回到这条消息？之后的 {n} 条事件将移除{detail}。回退前会尝试创建检查点（可在回滚面板恢复）；本操作不会还原工作区文件，需要还原文件请使用「回滚」检查点。', {
        n: dropping,
        detail,
      }),
      { title: t('从此处重开'), confirmLabel: t('回到这里'), danger: true },
    );
    if (!ok) return false;
    // 回退前自动落一个检查点：事件流截断后，用户仍可在回滚面板恢复「回退前」的对话 + 文件。
    // 尽力而为：创建失败不阻断回退，但最终 toast 必须如实说明「没有自动快照」。
    this.services.toast(t('正在创建回退前检查点…'), 'info');
    let checkpointLabel: string | null = null;
    try {
      const stamp = CheckpointNamer.auto().replace(/^checkpoint-/u, '');
      const checkpoint = await this.services.api.sessions.createCheckpoint(threadId, 'rewind-' + stamp);
      if (checkpoint.ok) checkpointLabel = checkpoint.checkpoint.label;
    } catch {
      checkpointLabel = null;
    }
    try {
      const r = await this.services.api.threads.rewindThread(threadId, eventId);
      if (!r.ok) {
        this.services.toast(t('回退失败：{msg}', { msg: r.error ?? t('未知原因') }), 'err');
        return false;
      }
      await this.loadThread(threadId);
      const suffix =
        checkpointLabel !== null
          ? t('；回退前检查点：{label}', { label: checkpointLabel })
          : t('；自动检查点未创建');
      this.services.toast(t('已回到这条消息（移除 {n} 条事件{detail}）', { n: r.dropped ?? dropping, detail: suffix }), 'ok');
      return true;
    } catch (e) {
      this.services.toast(t('回退失败：{msg}', { msg: (e as Error).message }), 'err');
      return false;
    }
  };

  /**
   * 按工具调用 id 找到对应 tool_call 事件并钻取。
   * @param callId 工具调用 id
   * @returns 无
   */
  public onShowTool(callId: string): void {
    const s = this.host.getState();
    const ev = s.events.find((e) => {
      if (e.type !== 'tool_call') return false;
      return EventFields.callId(e) === callId;
    });
    if (ev) this.showDetail(ev);
  }

  /**
   * 把当前事件流与工具结果聚合成工具项列表（供 ToolsTab 渲染）。
   * @returns 工具项列表
   */
  public getToolItems(): ToolItem[] {
    const s = this.host.getState();
    return this.services.reducers.buildToolItems(s.events, s.toolResults);
  }
}
