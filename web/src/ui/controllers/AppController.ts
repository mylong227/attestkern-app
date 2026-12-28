// 应用根组件的「容器」层（C3 拆分，标准 class 方式）：集中持有全部状态、副作用与回调，
// 供纯视图 App（class 组件）消费。本类为门面 / 组合根——装配 OO 服务层
// （ApiClient / EventStream / ToastService / AppReducers），按职责拆出子控制器
// （SessionController / ComposerController / GraphController），自身只负责生命周期接线、
// SSE 路由、主题 / 面板 / 抽屉 / 布局 / 审批、context value 与命令集。
// 行为与旧版 useAppController 内联实现逐字节等价。

import { CONNECTION_STATE, NOTIFY } from '@attestkern/app-contracts';
import type { ApprovalDecision, ConnectionState, ThemeMode } from '@attestkern/app-contracts';
import { errorMessageOf } from '../../core/ErrorText.ts';
import { ApiClient } from '../../core/ApiClient.ts';
import type { AppRoute } from '../models/Router.ts';
import { EventStream } from '../../core/EventStream.ts';
import { dismissAuthBanner } from '../AuthRequiredBanner.ts';
import { RouteBinding } from './RouteBinding.ts';
import { LayoutController } from './LayoutController.ts';
import { MethodBinder } from './MethodBinder.ts';
import { ToastService } from '../../core/ToastService.ts';
import type { ToastKind } from '../../core/ToastService.ts';
import { DialogService } from '../../core/DialogService.ts';
import type { DialogState } from '../../core/DialogService.ts';
import type { AppContextValue } from '../Context.ts';
import type {
  ApprovalRequest,
  GraphDone,
  GraphProgress,
  GraphRunState,
  QuestionAnswerSubmission,
  QuestionRequest,
  SseEnvelope,
  ThreadEvent,
} from '../../types/Models.ts';
import type { CommandItem } from '../components/CommandPalette.tsx';
import type { SettingsTabKey } from '../models/SettingsModel.ts';
import type { ThemePreference } from '../models/ThemePreference.ts';
import type { ThemeScheme } from '../theme/Palette.ts';
import type { Locale } from '../i18n/I18n.ts';
import { KeyboardShortcuts } from '../models/KeyboardShortcuts.ts';
import type { BrowserView, FileView, LiveInput, SessionEntry, ToolResultView, ToastState } from '../Shared.ts';
import type { PendingPrompt, TaskFailure, TaskOutcome } from '../Shared.ts';
import type { ComposerSeed } from '../Shared.ts';
import { AppReducers } from './AppReducers.ts';
import { OperationStore } from '../../core/OperationStore.ts';
import { ConnectionStore } from '../stores/ConnectionStore.ts';
import { ApprovalStore, QuestionStore } from '../stores/ApprovalStore.ts';
import { routeStreamMessage } from './StreamEventRouter.ts';
import { formatProfilePluginToast } from '../Notify.ts';
import { desktopBridge, notifyDesktop } from '../../core/desktop/DesktopBridge.ts';
import { SessionController } from './SessionController.ts';
import { SessionExportController } from './SessionExportController.ts';
import { ComposerController } from './ComposerController.ts';
import { GraphController } from './GraphController.ts';
import { FileController } from './FileController.ts';
import { BrowserController } from './BrowserController.ts';
import { SettingsController } from './SettingsController.ts';
import { ShortcutActions } from './ShortcutActions.ts';
import type { ChatMode } from '../models/ChatModePreference.ts';
import type { QueuedMessage } from '../models/ChatMessageQueue.ts';
import { ModelPricing } from '../models/ModelPricing.ts';
import { setLocalizer } from '../../core/Localize.ts';
import { ensureMarkdownLibs } from '../Markdown.ts';
import { EFFORTS_BY_MODEL, MODEL_OPTIONS, PROVIDER_LABEL } from '../models/StorageKeys.ts';
import type { TraceRow } from '../models/TraceFilter.ts';
import { t } from '../i18n/I18n.ts';
import { DOM_EVENT } from '../../core/DomEvents.ts';

/** 应用根组件的全部 UI 状态（原 useAppController 的各 useState 合集）。 */
export interface AppState {
  /** SSE 是否已连接（`streamState === 'open'`；历史消费者只认这个布尔量）。 */
  connected: boolean;
  /**
   * SSE 连接三态（驱动顶栏徽标文案与配色）。
   *
   * `connecting` 覆盖「首次连接中」与「断线自动重连中」——两者都不该显示成红色的「断开」。
   */
  streamState: ConnectionState;
  adapter: string;
  activePane: string;
  /** 设置页是否打开（2026-10-26 起嵌入中栏控制台，不再是模态）。 */
  settingsOpen: boolean;
  /** 控制台的面板态是否打开（与 settingsOpen 互斥，二者共用中栏）。 */
  panelModalOpen: boolean;
  /** 设置页当前分栏（打开时定位，关闭后保留上次选择）。 */
  settingsTab: SettingsTabKey;
  model: string;
  modelOptions: string[];
  providerLabel: string;
  reasoning: string;
  reasoningOptions: string[] | undefined;
  /** 每模型推理档位表（model.catalog 下发；undefined = 旧服务端，回落 reasoningOptions）。 */
  effortsByModel: Record<string, string[]> | undefined;
  permission: string;
  events: ThreadEvent[];
  toolResults: Record<string, ToolResultView>;
  liveInputs: LiveInput[];
  sessions: SessionEntry[];
  currentThreadId: string | null;
  /**
   * 会话数据版本号：切换会话或回合推进（tool_result / assistant / turn.end 等）后 +1。
   *
   * 为什么单独一个计数：面板（指标 / 审计 / 治理 / 回滚 / 记忆…）各自在 effect 里拉数据，
   * 它们需要「当前会话 + 本回合有新数据」作为重新拉取的信号。直接依赖 events 数组会让
   * 每个 token 增量都触发全部面板重拉（请求风暴）；这里按 300ms 去抖，只表达「数据可能变了」。
   */
  sessionTick: number;
  /**
   * 工作区切换代数：**只有项目身份真的变了**才 +1（打开别家项目的会话会隐式 `workspace.switch`）。
   *
   * 与 `sessionTick` 的区别：后者随每个语义事件都变，拿它重取项目清单等于每回合打一串
   * `workspace.list`；这里只表达「当前项目换了」这一个稀疏事实，供侧栏重取项目名与文件树。
   */
  workspaceEpoch: number;
  /**
   * 配置身份代数：影响当前模型/配额档位的配置保存、厂商配置变更或模型切换后 +1。
   *
   * 与 `workspaceEpoch` 一样是稀疏事实：只用于让依赖模型档案的派生视图重取，
   * 不随回合事件推进。
   */
  configEpoch: number;
  detailEvent: ThreadEvent | null;
  approval: ApprovalRequest | null;
  /**
   * 待作答的提问（服务端 `question.request` 上行；null 表示当前没有）。
   *
   * 与 `approval` 同构：都是「服务端停下来等人回答」的状态，只是提问要收的是结构化作答。
   */
  question: QuestionRequest | null;
  fileView: FileView | null;
  /**
   * 代码查看器已打开的文件标签集合（`openFile` 追加、`closeOpenFile` 移除；
   * 合并 / 关闭规则见 `models/FileTabs.ts`）。`fileView` 永远指向其中激活的一个（或 null）。
   */
  openFiles: FileView[];
  /** 右栏「网页」标签状态（内置浏览器：地址 / 重载 / 失败原因）。 */
  browser: BrowserView;
  /** 解析后的实际主题（落在 `<html data-theme>` 上的值）。 */
  theme: ThemeMode;
  /**
   * 主题偏好（`system` / `dark` / `light`）。
   *
   * 与 `theme` 分开：`theme` 是"现在渲染成什么"，偏好是"用户希望怎么决定"。
   * 偏好为 `system` 时 `theme` 会随系统主题实时变化（见 LayoutController.watchSystem）。
   */
  themePref: ThemePreference;
  /**
   * 主题色方案（靛墨 / 苔青 / 绛紫 / 琥珀 / 玫红；落在 `<html data-scheme>` 上）。
   * 与明暗正交：每套方案在 palette.ts 的 SCHEMES 里都带 dark / light 两份签名色。
   */
  scheme: ThemeScheme;
  /** 界面语言（zh=中文 / en=English；本机偏好恢复与切换见 LayoutController / i18n）。 */
  locale: Locale;
  leftOpen: boolean;
  rightOpen: boolean;
  /**
   * 右栏（代码查看器）在**桌面端**是否收起（窄屏不走它，走 `rightOpen` 抽屉）。
   * 本机偏好持久化在 localStorage `attestkern-right-collapsed`（见 LayoutController）。
   */
  rightCollapsed: boolean;
  /**
   * 专注模式：临时隐藏左右两栏，只留中栏（快捷键 Ctrl/Cmd+Shift+F）。
   * 与 `leftOpen` / `rightCollapsed` 分开记：退出时恢复到进入前的真实布局，而不是“全开”。
   */
  focusMode: boolean;
  memoryReloadKey: number;
  profilesReloadKey: number;
  graphRuns: Record<string, GraphRunState>;
  /**
   * 当前视图是否在生成（驱动输入区「运行中」、停止按钮、增量接收）。
   *
   * 2026-11-29 起是**视图口径**而非全局口径：别的会话在跑不再把这里置 true——并行回合各自
   * 记账（见 `ComposerController.runs`），这里只回答「我这一屏的那个回合还在不在跑」。
   */
  busy: boolean;
  /**
   * 流式增量是否归当前视图独享（并行会话改造，2026-11-29）。
   *
   * `thread.text_delta` / `thread.tool_input` 的载荷**不带 sessionId**（内核回调只有 text），
   * 所以只在「全应用恰好一个回合在跑，且它属于当前视图」时才把增量写进流式缓冲；两个回合
   * 重叠期间两者都丢弃（最终正文仍由回合结果/存档补齐），避免把别的会话的字混进来。
   */
  streamOwnedByView: boolean;
  activeTool: string | null;
  toastState: ToastState;
  paletteOpen: boolean;
  /** 快捷键速查浮层（「?」键开合，2026-11-17 粘性批次）。 */
  shortcutsOpen: boolean;
  /** 会话列表是否显示**全部项目**（默认只显示当前项目；一键切换，见 SessionController.toggleSessionsScope）。 */
  sessionsScopeAll: boolean;
  /** 应用内对话框状态（替代 window.confirm / window.prompt）。 */
  dialog: DialogState;
  /** 本回合已累积的流式正文（`thread.text_delta` 增量拼接）。 */
  streamText: string;
  /**
   * 聊天模式（2026-10-31）：`queue`=任务中发送排队 / `steer`=插话或开新任务。
   * 设置「常规」页可改；首帧取 localStorage 缓存，挂载后以服务端配置回灌。
   */
  chatMode: ChatMode;
  /** 队列模式的待发消息快照（队列坞渲染用；真相在 ComposerController 的队列里）。 */
  queuedMessages: QueuedMessage[];
  /** 队列是否因用户点「停止」而暂停（暂停时不会自动续发）。 */
  queuePaused: boolean;
  /** 已被 assistant 事件收口的流式文本（用于避免最终卡片重复播渐进揭示动画）。 */
  finalizedStreamText: string;
  /** 输入框回填指令（F4「编辑重发」：把末条用户消息填回底部输入框；null 表示无待回填内容）。 */
  composerSeed: ComposerSeed | null;
  /** 即时任务卡（提交后、服务端 user 事件到达前的本地快照；设计 §4.3）。 */
  pendingPrompt: PendingPrompt | null;
  /** 任务结果形态（设计 §6.2 outcome；null = 尚无结果/未判定）。 */
  outcome: TaskOutcome | null;
  /** 用户已点停止、取消尚未确认（设计 §6.2 stopPending）。 */
  stopPending: boolean;
  /** 任务内持久失败回执（设计 §6.2 failure）。 */
  failure: TaskFailure | null;
  /** 历史会话读取失败原因（null = 正常；设计 §6「历史读取失败」）。 */
  loadError: string | null;
  /** 当前会话是否还有更早事件可补拉（`threads.get` 分页）。 */
  historyHasMore: boolean;
  /** 当前已加载的最早事件 id（下一页 `before`）。 */
  oldestEventId: string | null;
  /** 正在补拉更早历史（按钮禁用/文案用）。 */
  historyLoading: boolean;
  leftWidth: number;
  rightWidth: number;
}

/** 视图（App class 组件）向控制器暴露的状态写入接口。 */
export interface AppHost {
  /** 以局部补丁或函数式 updater 更新状态（等价 React setState）。 */
  patch(state: Partial<AppState> | ((prev: AppState) => Partial<AppState>)): void;
  /** 读取当前完整状态（供控制器同步读取 currentThreadId / approval 等）。 */
  getState(): AppState;
}

/** 控制器共享的服务与纯归约器集合（组合根注入）。 */
export interface AppServices {
  api: ApiClient;
  /** 持久化操作订阅（页面刷新后可按快照恢复；测试可注入替身）。 */
  operations?: OperationStore | undefined;
  /** W9 连接域 store（SSE 三态；未注入时组合根创建本地实例）。 */
  connections?: ConnectionStore | undefined;
  /** W9 审批单槽域 store。 */
  approvals?: ApprovalStore | undefined;
  /** W9 提问单槽域 store。 */
  questions?: QuestionStore | undefined;
  stream: EventStream;
  toastSvc: ToastService;
  /** 应用内对话框服务（confirm / prompt）。 */
  dialogSvc: DialogService;
  reducers: AppReducers;
  /** 统一 toast 出口（AppController.showToast 的引用，供子控制器调用）。 */
  toast: (message: string, kind?: ToastKind) => void;
  /**
   * 路由导航：把局部路由补丁（pane / threadId）合并进当前路由并写入 hash，
   * 由 hashchange 订阅者统一收口状态（深链 / 浏览器前进后退由此驱动）。
   * @param partial 路由局部补丁；省略的字段沿用当前路由，threadId 传 null 表示清空。
   * @returns 无
   */
  navigate: (partial: Partial<AppRoute>) => void;
}

/** 应用根状态容器：门面 + 组合根，驱动 App 的渲染所需全部状态与回调。 */
export class AppController {
  /** 操作流恢复入口：只接受完整领域快照，不读取旧请求闭包。 */
  private readonly operations: OperationStore | undefined;
  /** W9 连接域 store：快照和既有 AppState 镜像同步更新。 */
  private readonly connections: ConnectionStore;
  /** W9 审批 / 提问单槽 store。 */
  private readonly approvals: ApprovalStore;
  private readonly questions: QuestionStore;
  /** 状态宿主（App class 组件）。 */
  private readonly host: AppHost;
  /** 共享服务与纯归约器集合（组合根注入）。 */
  private readonly services: AppServices;
  /** memory.changed 的去抖定时器（null = 无挂起刷新）。 */
  private memoryReloadTimer: ReturnType<typeof setTimeout> | null = null;
  /** 按职责拆出的子控制器与协作件（会话 / 输入框 / graph / 快捷键解析与执行）。 */
  private readonly children: {
    sessions: SessionController;
    composer: ComposerController;
    graph: GraphController;
    /** 文件预览 / 代码查看器控制器（打开 / 切换 / 关闭文件标签）。 */
    files: FileController;
    /** 右栏网页标签控制器（地址导航 / 重载 / 关闭）。 */
    browser: BrowserController;
    /** 布局 / 主题偏好控制器（主题切换、面板开合、宽度持久化）。 */
    layout: LayoutController;
    /** 设置与界面语言控制器（设置页开合 / 分栏定位 / locale 落盘）。 */
    settings: SettingsController;
    /** 全局快捷键解析器（无状态）。 */
    keyBindings: KeyboardShortcuts;
    /** 快捷键动作执行器（回调由组合根注入）。 */
    shortcuts: ShortcutActions;
  };
  /** 命令面板命令集（构造时一次性计算）。 */
  public commands: CommandItem[];
  /** 全局快捷键监听句柄（卸载时移除）。 */
  private keyHandler: ((e: KeyboardEvent) => void) | null = null;
  /** 桌面通知/深链订阅（卸载时取消）。 */
  private desktopUnsubscribes: Array<() => void> = [];
  /** 上一次「未处理 rejection」toast 的时刻（节流用）。 */
  private lastRejectionToastAt = 0;
  /** toast 控制器内自增序号（不读尚未提交的 React 状态，避免同 tick 撞号）。 */
  private toastSeq = 0;
  /** 已弹出的 toast 定时器（卸载时统一清理）。 */
  private readonly toastTimers = new Set<number>();
  /** 启动归档补扫定时器（卸载时清理）。 */
  private startupRefreshTimer: number | null = null;
  /**
   * 「断开」宽限期（毫秒）：SSE 抖动先显示「重连中」，超过该时长仍未重连上才判「断开」。
   *
   * 取值 4s 的依据：EventSource 的自动重连间隔由服务端的 `retry: 1000` 指定（1s），正常抖动
   * 一两秒内就能恢复；4s 足够覆盖，又不会把真正的断线藏太久。
   */
  private static readonly STREAM_DISCONNECT_GRACE_MS = 4_000;
  /** 宽限定时器句柄（null = 当前没有待判定的断线）。 */
  private streamGraceTimer: ReturnType<typeof setTimeout> | null = null;
  /** 本连接是否经历过断线（重连成功后补读当前会话，覆盖服务端重启导致的重放历史丢失）。 */
  private streamDropped = false;
  /** 哈希路由绑定（F8：深链 / 浏览器前进后退，逻辑在 RouteBinding 内，避免越过上帝类红线）。 */
  private readonly routeBinding: RouteBinding;

  /**
   * 当前路由只读快照（2026-11-10 控制室引入：面板内部视图 `view` 由 ControlTab 经它读取）。
   * @returns 当前路由（pane / threadId / 可选 view）。
   */
  public route(): AppRoute {
    return this.routeBinding.current();
  }

  /**
   * 路由导航（2026-11-10 控制室引入：面板内部 view 切换写 hash 的公开通道）。
   * @param partial 路由局部补丁（pane / threadId / view）。
   * @returns 无
   */
  public navigateRoute(partial: Partial<AppRoute>): void {
    this.routeBinding.navigate(partial);
  }

  /** 会话子控制器（只读暴露给视图层）。 */
  public get sessions(): SessionController {
    return this.children.sessions;
  }

  /** 输入框 / 发送子控制器（只读暴露给视图层）。 */
  public get composer(): ComposerController {
    return this.children.composer;
  }

  /** graph 运行态子控制器（只读暴露给视图层）。 */
  public get graph(): GraphController {
    return this.children.graph;
  }

  /** 文件预览 / 代码查看器子控制器（只读暴露给视图层）。 */
  public get files(): FileController {
    return this.children.files;
  }

  /** 右栏网页标签子控制器（只读暴露给视图层）。 */
  public get browser(): BrowserController {
    return this.children.browser;
  }

  /** 布局 / 主题偏好控制器（只读暴露给视图层）。 */
  public get layout(): LayoutController {
    return this.children.layout;
  }

  /** 共享 API 客户端（供 StreamView 等直接调用）。 */
  public get api(): ApiClient {
    return this.services.api;
  }

  /**
   * 装配服务层与子控制器。
   * @param host 视图（App class 组件）实现的状态宿主
   */
  public constructor(host: AppHost) {
    this.host = host;
    // 从既有状态续号：重挂后不回退到 1，避免与尚未被替换的历史 toast 序号撞号。
    this.toastSeq = host.getState().toastState.seq;
    const api = new ApiClient();
    this.services = {
      api,
      stream: new EventStream(),
      toastSvc: new ToastService(),
      dialogSvc: new DialogService(),
      reducers: new AppReducers(),
      toast: (message: string, kind?: ToastKind) => this.showToast(message, kind),
      navigate: (partial: Partial<AppRoute>) => this.routeBinding.navigate(partial),
      operations: new OperationStore(api.operations),
      connections: new ConnectionStore(),
      approvals: new ApprovalStore(),
      questions: new QuestionStore(),
    };
    this.connections = this.services.connections ?? new ConnectionStore();
    this.approvals = this.services.approvals ?? new ApprovalStore();
    this.questions = this.services.questions ?? new QuestionStore();
    const sessions = new SessionController(this.host, this.services);
    const graph = new GraphController(this.host, this.services);
    const composer = new ComposerController(this.host, this.services, sessions);
    this.operations = this.services.operations;
    if (this.operations !== undefined) {
      this.operations.onTerminal((operation) => {
        // 迟到终态只补当前视图仍所属的会话；用户已切走时不把旧会话拽回视图。
        const attachment = this.children.sessions.viewAttachment;
        const viewed = attachment.detached
          ? null
          : attachment.expectedThreadId ?? this.host.getState().currentThreadId;
        // A terminal notification also wakes the composer's waiter and its queue.
        // Reloading that same session here would bump the view epoch and orphan the
        // drained round before its completion can be applied. Only refresh history
        // when this page has no local turn for the session (e.g. another tab/process).
        if (operation.sessionId !== undefined && operation.sessionId === viewed
            && !this.children.composer.hasActiveRunFor(operation.sessionId)) {
          void this.children.sessions.loadThread(operation.sessionId);
        }
        void this.children.sessions.refreshSessions();
      });
    }
    // 远端回合收尾联动：打开「正在运行」的会话后，其回合不在本页面跑，自然收尾时由
    // SessionController 在 refreshSessions 里解除 busy，这里接上队列续发（与本地回合
    // finally 的 drain 同一口径）。
    sessions.onRemoteBusyCleared = () => composer.queueDrain();
    // 流式归属由 SessionController 按执行器提供的 sessionId 校验。
    const browser = new BrowserController(this.host, this.services);
    // 打开 HTML 时默认直接进网页预览（文件标签仍保留源码视图，点标签可切回）。
    const files = new FileController(this.host, this.services, (path) =>
      browser.previewFile(path),
    );
    const layout = new LayoutController(this.host);
    // 设置控制器要吃 layout（语言即时生效走它）与 services.api（落盘到用户级配置）。
    const settings = new SettingsController(this.host, { layout, api: this.services.api });
    this.children = {
      sessions,
      composer,
      graph,
      files,
      browser,
      layout,
      settings,
      keyBindings: new KeyboardShortcuts(),
      shortcuts: new ShortcutActions({
        togglePalette: () => this.host.patch((s) => ({ paletteOpen: !s.paletteOpen })),
        newSession: () => this.explicitNewSession(),
        toggleLeft: () => this.children.layout.toggleLeft(),
        toggleRight: () => this.children.layout.toggleRight(),
        toggleFocus: () => this.children.layout.toggleFocus(),
        toggleTheme: () => this.children.layout.toggleTheme(),
      }),
    };
    this.commands = this.buildCommands();
    // 全局未处理 rejection 的用户可见出口（main.ts 派发 `attestkern:unhandled-rejection`）：
    // 节流到 10s 一条，防连环失败刷屏；只报首条原因，全量在控制台。
    this.lastRejectionToastAt = 0;
    const onUnhandledRejection = (ev: Event): void => {
      const message = (ev as CustomEvent<string>).detail ?? '';
      const now = Date.now();
      if (now - this.lastRejectionToastAt < 10_000) return;
      this.lastRejectionToastAt = now;
      this.showToast(t('内部错误：{msg}', { msg: message }), 'err');
    };
    window.addEventListener(DOM_EVENT.unhandledRejection, onUnhandledRejection);
    // 登记卸载：全局监听器不随组件销毁，重挂会叠加多份（每次 rejection 弹多条 toast）。
    this.desktopUnsubscribes.push(() =>
      window.removeEventListener(DOM_EVENT.unhandledRejection, onUnhandledRejection),
    );
    // F8：路由绑定在组合根装配（需 children.sessions 作为打开会话回调）。
    // 四个状态字段必须是**实时 getter**：对象字面量里的 `this` 指向注入对象本身（没有 host），
    // 且在构造期取值会被快照成空数组 / null，导致导出永远拿不到当前会话。
    const stateHost = this.host;
    this.exporter = new SessionExportController({
      get events() { return stateHost.getState().events; },
      get sessions() { return stateHost.getState().sessions; },
      get currentThreadId() { return stateHost.getState().currentThreadId; },
      get historyHasMore() { return stateHost.getState().historyHasMore; },
      toast: (message, kind) => this.showToast(message, kind),
    });
    this.routeBinding = new RouteBinding(this.host, (id: string) => void this.children.sessions.loadThread(id));
    // 绑定对外回调，保证作为 props 传递给子组件时 this 正确。
    // 2026-09-27：改为**按原型全量绑定**——手写清单曾漏掉 SessionController 的
    // rename/delete/fork（用户报「删除无效」，实为 this 丢失后的静默 unhandledRejection）。
    // 见 MethodBinder。
    MethodBinder.bindAll(this);
  }

  /** 挂载：绑定 toast / 对话框服务、拉取目录/配置、初始化主题、连接 SSE、刷新会话。 @returns 无 */
  public mount(): void {
    // core 层文案接缝注入（2026-11-20 批次二 A1-2）：ApiClient/DialogService 经 localize.L
    // 出口本地化——core 不再 import ui/i18n，方向恢复单向；任何 RPC 都晚于本注入。
    setLocalizer(t);
    this.services.toastSvc.bind((message: string, kind?: ToastKind) => this.showToast(message, kind));
    this.services.dialogSvc.bind((state: DialogState) => this.host.patch({ dialog: state }));
    // markdown 惰性库预热（批次六 B2）：chunk 与首屏并行下载，未就绪窗口内走 legacy 渲染。
    void ensureMarkdownLibs();
    this.refreshModelCatalog();
    this.refreshModelPricing();
    this.children.layout.initTheme();
    // 标签页标题也随语言走（index.html 里的静态 <title> 是中文，这里接管为 t() 文案）。
    document.title = t('AttestKernel 工作台');
    this.services.api
      .config.getConfig()
      .then((c) => {
        this.host.patch((s) => ({
          adapter: (c.modelAdapter || 'mock') + (c.model ? ' · ' + c.model : ''),
          model: c.model ? c.model : s.model,
          reasoning: c.reasoning ? c.reasoning : s.reasoning,
          permission: c.approval ? c.approval : s.permission,
        }));
        // 界面语言以**服务端配置为准**回灌（localStorage 只做首帧快速恢复的缓存）：
        // 配置真源是用户级 attestkern.json，跨设备/跨浏览器以它对齐。
        this.children.settings.applyConfigLocale(c.locale);
        // 聊天模式同一口径：配置里有值才回灌（缺失时保留首帧的本地缓存，不覆盖成缺省）。
        if (c.chatMode !== undefined) this.children.composer.chatQueue.setMode(c.chatMode, false);
      })
      .catch(() => {
        /* 启动时 config.get 失败保持静默（口径与 refreshSessions 一致）：服务端不可达时
           连接横幅（connectStream）已是全局反馈，此处再弹 toast 属于重复打扰；回灌失败的
           结果是首帧本地缓存生效，语义仍正确。 */
      });
    this.connectStream();
    // 启动装载两拍（2026-11-20 批次四 4.4）：第一拍走快速路径（跳过归档逐个扫描，侧栏立即
    // 出列表）；归档补扫延后一拍——此后日常刷新走快速路径，而归档行已在内存 ⇒ `mergeSessions`
    // 会一直保留它们（「已归档」组不会因为快速刷新而消失）。
    void this.children.sessions.refreshSessions(false);
    this.startupRefreshTimer = window.setTimeout(() => {
      this.startupRefreshTimer = null;
      void this.children.sessions.refreshSessions(true);
    }, 1000);
    // F8：应用初始深链（面板 + 会话）并订阅浏览器前进 / 后退。
    this.routeBinding.start();
    // 桌面端：点击原生通知/深链后聚焦到对应会话（浏览器下 desktopBridge() 为 null，自动 no-op）。
    const bridge = desktopBridge();
    if (bridge !== null) {
      this.desktopUnsubscribes.push(
        bridge.onNotificationClick((sessionId) => {
          if (sessionId !== undefined && sessionId !== '') {
            this.services.navigate({ threadId: sessionId });
          }
        }),
      );
      this.desktopUnsubscribes.push(
        bridge.onDeepLink((url) => {
          try {
            const parsed = new URL(url);
            const threadId =
              parsed.searchParams.get('session') ?? parsed.searchParams.get('threadId');
            if (threadId !== null && threadId !== '') this.services.navigate({ threadId });
          } catch {
            // 非法深链忽略；主进程已做协议/目录校验。
          }
        }),
      );
      // 全局「快速提问」（2026-11-10）：主进程已唤起窗口，这里只把焦点送回输入框。
      if (bridge.onQuickCapture !== undefined) {
        this.desktopUnsubscribes.push(
          bridge.onQuickCapture(() => {
            this.focusComposer();
          }),
        );
      }
    }
  }

  /** 卸载：关闭 SSE 流、移除全局快捷键与路由订阅。 @returns 无 */
  public unmount(): void {
    this.services.stream.close();
    this.clearStreamGrace();
    if (this.startupRefreshTimer !== null) {
      window.clearTimeout(this.startupRefreshTimer);
      this.startupRefreshTimer = null;
    }
    for (const timer of this.toastTimers) window.clearTimeout(timer);
    this.toastTimers.clear();
    this.children.graph.dispose();
    this.children.composer.dispose();
    if (this.memoryReloadTimer !== null) {
      clearTimeout(this.memoryReloadTimer);
      this.memoryReloadTimer = null;
    }
    if (this.keyHandler) window.removeEventListener('keydown', this.keyHandler);
    for (const unsubscribe of this.desktopUnsubscribes) unsubscribe();
    this.desktopUnsubscribes = [];
    this.routeBinding.stop();
  }

  /** 清掉「断开」宽限定时器（重连成功 / 卸载时调用）。 @returns 无返回值 */
  private clearStreamGrace(): void {
    if (this.streamGraceTimer !== null) {
      clearTimeout(this.streamGraceTimer);
      this.streamGraceTimer = null;
    }
  }

  /**
   * 路由一条 SSE 消息到对应子控制器（纯分发表已抽至 StreamEventRouter）。
   * @param msg SSE 信封。
   * @returns 无
   */
  private routeStreamMessage(msg: SseEnvelope): void {
    routeStreamMessage(msg, {
      deliveryChanged: (params) => this.services.api.delivery.notify(params),
      sessionsChanged: () => void this.children.sessions.refreshSessions(),
      threadEvent: (event) => this.children.sessions.handleEvent(event),
      approvalRequest: (params) => this.onApprovalRequest(params),
      questionRequest: (params) => this.onQuestionRequest(params),
      memoryChanged: () => this.onMemoryChanged(),
      profilesReload: () => this.host.patch((s) => ({ profilesReloadKey: s.profilesReloadKey + 1 })),
      profileApplied: (params) => {
        this.host.patch((s) => ({ profilesReloadKey: s.profilesReloadKey + 1 }));
        this.applyProfilePluginToast(NOTIFY.profile.applied, params);
      },
      profilePluginToast: (method, params) => this.applyProfilePluginToast(method, params),
      toolInput: (params) => this.children.sessions.updateToolInput(params),
      streamReset: (params) => this.children.sessions.streamPhase('reset', params),
      textDelta: (params) => this.children.sessions.appendTextDelta(params),
      graphProgress: (params) => this.children.graph.applyGraphProgress(params as unknown as GraphProgress),
      graphDone: (params) => this.children.graph.applyGraphDone(params as unknown as GraphDone),
      operationChanged: (params) => this.operations?.receive(params),
    });
  }

  /**
   * 审批卡到达：单槽 UI 不变量（见 restorePendingCards）——槽位被占用时**不覆盖**（服务端
   * 可同时挂起多条审批），后到请求在服务端挂起表排队；这里只补一条应用内提示让排队可见。
   * @param params 通知载荷
   * @returns 无返回值
   */
  private onApprovalRequest(params: Record<string, unknown>): void {
    const incoming = params as unknown as ApprovalRequest;
    // 宿主镜像可能由旧测试/旧组件直接设置：以可见状态为前态，store 执行单槽纪律。
    const queued = this.host.getState().approval !== null;
    if (queued) this.approvals.restore(this.host.getState().approval ?? undefined);
    this.approvals.arrive(incoming);
    if (!queued) this.host.patch({ approval: incoming });
    if (queued) {
      this.services.toast(t('已有一条审批在等待：新请求已排队，处理完当前卡片后自动接续'), 'info');
    }
    notifyDesktop({
      title: t('需要你的确认'),
      body: t('有一个工具调用等待审批，请回到 AttestKernel 处理。'),
      ...(typeof params['threadId'] === 'string' ? { sessionId: params['threadId'] } : {}),
    });
  }

  /**
   * 提问卡到达：与 approval.request 同一单槽纪律（占用时不覆盖，服务端挂起表为真源）。
   * @param params 通知载荷
   * @returns 无返回值
   */
  private onQuestionRequest(params: Record<string, unknown>): void {
    const incoming = params as unknown as QuestionRequest;
    const queuedQuestion = this.host.getState().question !== null;
    if (queuedQuestion) {
      this.questions.restore(this.host.getState().question ?? undefined);
      this.questions.arrive(incoming);
    }
    else {
      this.questions.restore(incoming);
      this.host.patch({ question: incoming });
    }
    if (queuedQuestion) {
      this.services.toast(t('已有一个提问在等待：新提问已排队，回答完当前后自动接续'), 'info');
    }
    notifyDesktop({
      title: t('需要你的回答'),
      body: t('Agent 正在等待你的回答。'),
      ...(typeof params['threadId'] === 'string' ? { sessionId: params['threadId'] } : {}),
    });
  }

  /**
   * 记忆重载信号：300ms 去抖（2026-11-20 批次四 4.2）——蒸馏类连续写 N 条记忆会产生
   * N 次通知，面板每次重拉都是全量 list，去抖合并为一个刷新信号。
   * @returns 无返回值
   */
  private onMemoryChanged(): void {
    if (this.memoryReloadTimer !== null) clearTimeout(this.memoryReloadTimer);
    this.memoryReloadTimer = setTimeout(() => {
      this.memoryReloadTimer = null;
      this.host.patch((s) => ({ memoryReloadKey: s.memoryReloadKey + 1 }));
    }, 300);
  }

  /** 连接 SSE 并把各消息方法路由到对应子控制器。 @returns 无 */
  public connectStream(): void {
    const stream = this.services.stream;
    // 连接态三态（2026-09-27 用户报「显示区域会出现显示断开」）：
    //   open       = 已连接（绿）
    //   connecting = 重连中（黄）——EventSource 的瞬时抖动（含每秒自动重连）都会先落到这里
    //   closed     = 断开（红）——只有在 `STREAM_DISCONNECT_GRACE_MS` 内一直没重连上才认定
    // 为什么要去抖：原先 `onClose` 一触发就把徽标刷成红色的「断开」，而 EventSource 本就是**自动重连**
    // 的（服务端正常情况下也不主动关流）⇒ 任何一次瞬时抖动都会让徽标闪一下红，用户看到的就是
    // 「显示断开」的假故障。宽限期内重连成功则完全无感。
    stream.onOpen = () => {
      this.clearStreamGrace();
      this.connections.opened();
      this.host.patch({ connected: true, streamState: 'open' });
      if (this.streamDropped) {
        this.streamDropped = false;
        void this.operations?.resync();
        const currentThreadId = this.host.getState().currentThreadId;
        // 服务端重启会清空 SSE 重放历史；仅靠 lastEventId 仍有缺口，重连后强制补读当前会话。
        if (currentThreadId) void this.children.sessions.loadThread(currentThreadId);
      }
      // 完成通知是实时信号；重连后补读事实态，恢复断线期间已结束的后台任务。
      void this.children.sessions.refreshSessions();
      // 宽限期自愈成功：横幅里的「需要授权」已不成立，收起（无横幅时无害）。
      dismissAuthBanner();
      // 断连/刷新恢复（2026-11-01）：approval.request / question.request 是 live-only 通知
      // （不进 SSE 重放历史），刷新或重连后的新连接收不到「正在等待」这件事；服务端有 10s
      // 断连宽限期，宽限期内复联 ⇒ 挂起仍在 ⇒ 这里拉得到并重建卡片。已有卡片时不覆盖。
      this.restorePendingCards();
    };
    stream.onClose = () => {
      this.streamDropped = true;
      this.connections.interrupted();
      this.host.patch({ connected: true, streamState: CONNECTION_STATE.connecting });
      this.clearStreamGrace();
      this.streamGraceTimer = setTimeout(() => {
        this.streamGraceTimer = null;
        this.connections.closed();
        this.host.patch({ connected: false, streamState: 'closed' });
        // 宽限期满仍连不上：close 后显式重建。EventSource 的自动重连会复用旧连接配置；
        // 这里是唯一确定性自愈入口，401 横幅换取新 Cookie 后由同一入口重建 SSE。
        this.connections.reconnecting();
        this.services.stream.reconnect();
      }, AppController.STREAM_DISCONNECT_GRACE_MS);
    };
    stream.onMessage = (msg: SseEnvelope) => this.routeStreamMessage(msg);
    stream.connect();
    // 就地换令牌（2026-11-08 审计）：401 横幅提交新令牌后派发 attestkern:token-updated——这里用
    // 新令牌重建 SSE 流。订阅随 desktopUnsubscribes 统一卸载（unmount 幂等）。
    const onTokenUpdated = (): void => this.services.stream.reconnect();
    window.addEventListener(DOM_EVENT.tokenUpdated, onTokenUpdated);
    this.desktopUnsubscribes.push(() => window.removeEventListener(DOM_EVENT.tokenUpdated, onTokenUpdated));
    this.keyHandler = (e: KeyboardEvent) => {
      // 「?」速查（2026-11-17 粘性批次）：非输入焦点按 ? 开合快捷键速查浮层。
      // ? 是 Shift+/，不需要 ctrl/meta；输入焦点内让给正文（问号照打）。
      if (e.key === '?' && !e.ctrlKey && !e.metaKey && !AppController.isEditableTarget(e.target)) {
        e.preventDefault();
        this.host.patch((s) => ({ shortcutsOpen: !s.shortcutsOpen }));
        return;
      }
      const action = this.children.keyBindings.resolve(e);
      if (!action) return;
      e.preventDefault();
      this.children.shortcuts.run(action);
    };
    window.addEventListener('keydown', this.keyHandler);
  }

  /**
   * 判定事件目标是否是可编辑元素（输入框 / 文本域 / 可编辑宿主）：
   * 裸键快捷键（如「?」）只在非输入焦点时接管，避免劫持正文输入。
   * @param target 事件目标
   * @returns 可编辑为 true
   */
  private static isEditableTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    return (
      target.tagName === 'INPUT' ||
      target.tagName === 'TEXTAREA' ||
      target.tagName === 'SELECT' ||
      target.isContentEditable
    );
  }

  /**
   * 恢复挂起卡片（2026-11-06 审计 P2 修）：服务端可同时挂起**多条**审批/提问（多线程并行回合
   * 是受支持形态），此前重连只恢复 list[0]、其余被静默丢弃到断连宽限期结束。现在把「恢复」
   * 收口成一个方法：重连时拉一次；之后**每次收卡成功**（作答/到期/审批决定）都再拉一次——
   * 单槽 UI 不变，但下一条挂起会被接续重建，不再滞留。
   * @returns 无
   */
  private restorePendingCards(): void {
    this.services.api
      .control.pendingApprovals()
      .then((list) => {
        const first = list[0];
        if (first !== undefined) {
          this.approvals.restore(first);
          this.host.patch((s) => (s.approval ? {} : { approval: first }));
        }
      })
      .catch(() => {
        // 恢复失败不再静默（2026-11-08 审计）：用户看到的是「重连成功但没有卡片」，而服务端
        // 明明挂着待办——如实提示，用户可刷新或稍后重试；下一次 onOpen 会再拉一次。
        this.services.toast(t('挂起审批恢复失败，可刷新页面重试'), 'err');
      });
    this.services.api
      .control.pendingQuestions()
      .then((list) => {
        const first = list[0];
        if (first !== undefined) {
          const { threadId, ...rest } = first;
          const request = { ...rest, sessionId: threadId ?? null } as QuestionRequest;
          this.questions.restore(request);
          this.host.patch((s) =>
            s.question ? {} : { question: request },
          );
        }
      })
      .catch(() => {
        this.services.toast(t('挂起提问恢复失败，可刷新页面重试'), 'err');
      });
  }

  /**
   * 设置页保存成功后回写壳层状态。
   *
   * 为什么必须有：设置页（SettingsModel）与输入区控件（权限 chip / 模型名 / 推理强度）
   * 读的是两份状态——前者是服务端配置快照，后者是 App 根状态（只在启动 mount 时用
   * config.get 回灌一次）。设置页改完不回写，输入区会一直显示旧值；用户看到「设置页已改、
   * chip 没变」，就会判定为「切换了也不生效」（2026-12-13 实报）。
   * @param patch 本次成功落盘的配置补丁（只消费展示相关字段）
   * @returns 无
   */
  public applyConfigPatch(patch: Record<string, unknown>): void {
    const next: Partial<Pick<AppState, 'permission' | 'model' | 'reasoning'>> = {};
    if (typeof patch['approval'] === 'string') next.permission = patch['approval'];
    if (typeof patch['model'] === 'string') next.model = patch['model'];
    if (typeof patch['reasoning'] === 'string') next.reasoning = patch['reasoning'];
    if (Object.keys(next).length > 0) this.host.patch(next);
    // 任何设置保存都可能改变端点/档位识别来源；保存成功只推进一次配置代数。
    this.bumpConfigEpoch();
    // 厂商 / 模型变化后，可选模型与档位表也要按新厂商重取（否则下拉仍是旧清单）。
    if (typeof patch['modelAdapter'] === 'string' || typeof patch['model'] === 'string') {
      this.refreshModelCatalog();
    }
  }

  /** 推进配置身份代数：模型身份或配额来源保存成功后通知派生视图重取。 @returns 无 */
  private bumpConfigEpoch(): void {
    this.host.patch((s) => ({ configEpoch: (s.configEpoch ?? 0) + 1 }));
  }

  /** 拉取当前厂商可用模型清单并写入状态 / 持久化（含推理强度档位）。 @returns 无 */
  public refreshModelCatalog(): void {
    this.services.api
      .config.modelCatalog()
      .then((cat) => {
        const active = cat.active;
        if (active) {
          this.host.patch({
            modelOptions: active.models,
            providerLabel: active.label,
            reasoningOptions: active.reasoningEffort,
            effortsByModel: active.effortsByModel,
          });
          try {
            localStorage.setItem(MODEL_OPTIONS, JSON.stringify(active.models));
            localStorage.setItem(PROVIDER_LABEL, active.label);
            localStorage.setItem(EFFORTS_BY_MODEL, JSON.stringify(active.effortsByModel ?? {}));
          } catch {
            /* 忽略 */
          }
          this.host.patch((s) => (s.model ? s : { model: active.model || s.model }));
        }
      })
      .catch((e: unknown) => {
        // 模型清单读取失败不再静默（2026-11-17 全面 review）：失败后下拉只能停留 localStorage
        // 缓存或为空，用户看着「没有可选模型」却不知道为什么。与挂起恢复失败同一口径：如实提示。
        const msg = errorMessageOf(e);
        this.services.toast(t('模型清单读取失败：{msg}', { msg }), 'err');
      });
  }

  /** 拉取服务端价表喂给 ModelPricing（#9；失败静默——内置表兜底，成本估算不中断）。 @returns 无 */
  public refreshModelPricing(): void {
    this.services.api
      .config.modelPricing()
      .then((table) => {
        ModelPricing.setServerTable(table);
      })
      .catch(() => {
        // 价表下发失败不打扰用户：内置参考价表兜底（≈ 口径不变），下一次刷新会话时重试。
      });
  }

  /**
   * 打开右侧某面板（F8：同步写入 hash，支持深链 / 前进后退）。
   * @param key 面板标识
   * @returns 无
   */
  public openPane(key: string): void {
    // 2026-10-19：功能面板显示在中栏控制台；openPane 的调用方（AddMenu 链接 / 设置里的跳转）
    // 需要同时打开控制台，否则只是改了 activePane、界面上什么都不会发生。
    // 控制台与设置共用同一块中栏：打开面板/文件都要退出设置态，否则 active 仍指向设置页。
    this.host.patch({ panelModalOpen: key !== 'file', activePane: key, settingsOpen: false });
    this.routeBinding.navigate({ pane: key });
  }

  /**
   * 设置子控制器（设置页开合 / 分栏定位 / 界面语言）。
   *
   * 为什么搬出去（2026-10-17）：本类在 HEAD 时是 **25 个成员**——恰好顶在 `CODE_STANDARD`
   * 上帝类判据的线上（成员 > 25 即违规，且参与增量门禁）；设置这一组一次加了 5 个成员就把它
   * 推过了线。合并方法名去凑数只是把复杂度藏进参数，所以按"成员真正的主语"归位：
   * 设置页与界面语言与「连接 SSE / 路由 / 审批」这些本职无关。
   * @returns 设置子控制器
   */
  public get settings(): SettingsController {
    return this.children.settings;
  }

  /** 关闭命令面板。 @returns 无 */
  public closePalette(): void {
    this.host.patch({ paletteOpen: false });
  }

  /** 关闭快捷键速查浮层。 @returns 无 */
  public closeShortcuts(): void {
    this.host.patch({ shortcutsOpen: false });
  }

  /**
   * 显式新建任务（左栏「新建任务」/ Ctrl+N / 命令面板）：设计 §4.1 A1——
   * 清空视图后把焦点送进输入框；路由恢复、项目切换、删除当前会话等被动新任务态
   * 仍走 `sessions.newSession()`，不抢焦点（避免移动端弹键盘）。
   * @returns 无
   */
  public explicitNewSession(): void {
    this.children.sessions.newSession();
    this.focusComposer();
  }

  /**
   * 把焦点送回输入框：关闭压在中间的控制台 / 命令面板，等 DOM 更新后聚焦 textarea。
   *
   * 桌面端的全局「快速提问」快捷键与标题条按钮都走这里；浏览器里也可由调用方复用。
   * 用两帧 requestAnimationFrame 而不是同步查询：关闭控制台会让输入区重新挂载，
   * 同步查询拿到的可能是即将卸载的旧节点。
   * @returns 无
   */
  public focusComposer(): void {
    this.host.patch({ settingsOpen: false, panelModalOpen: false, paletteOpen: false });
    const focus = (): void => {
      const input = document.querySelector<HTMLTextAreaElement>('.composer textarea');
      if (input === null) return;
      input.focus();
      const end = input.value.length;
      input.setSelectionRange(end, end);
      input.scrollIntoView({ block: 'nearest' });
    };
    if (typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => window.requestAnimationFrame(focus));
      return;
    }
    focus();
  }

  /** 会话导出 / 深链分享（P2-8 拆分：实现在 SessionExportController，本类只接线）。 */
  private readonly exporter: SessionExportController;

  /**
   * 复制当前会话的深链（转发 SessionExportController）。
   * @returns 无
   */
  public copySessionLink(): void {
    this.exporter.copySessionLink();
  }

  /**
   * 导出当前会话 Markdown（转发 SessionExportController）。
   * @returns 无
   */
  public exportSession(): void {
    this.exporter.exportSession();
  }

  /**
   * 导出轨迹 Markdown（转发 SessionExportController）。
   * @param rows 筛选后的轨迹行
   * @param options 标题 / 筛选标注
   * @returns 无
   */
  public exportTrace(
    rows: readonly TraceRow[],
    options: { readonly title?: string; readonly filtered?: boolean; readonly filterLabel?: string } = {},
  ): void {
    this.exporter.exportTrace(rows, options);
  }

  /**
   * 响应审批（允许 / 拒绝），可选「总是允许」时写回 autoApprove。
   * @param decision 决策
   * @param always 是否记忆为始终允许
   * @returns 异步完成
   */
  public async respondApproval(decision: ApprovalDecision, always: boolean): Promise<void> {
    const req = this.host.getState().approval ?? this.approvals.getSnapshot().current;
    if (!req) return;
    this.approvals.restore(req);
    if (!this.approvals.beginSubmit(req.requestId)) return;
    try {
      if (always) {
        await this.services.api.config.updateConfig({ autoApprove: true });
        decision = 'allow';
      }
      await this.services.api.control.respondApproval(req.requestId, decision);
      // **成功后才收卡片**：与 answerQuestion 同一纪律。先收卡片再发 RPC 会在失败时
      // 丢掉挂起（回合永久等待），而用户只看到一行 toast。
      this.approvals.settled(req.requestId);
      this.host.patch({ approval: null });
      this.restorePendingCards(); // 处理完一条，接续重建下一条挂起（如有）
    } catch (e) {
      this.approvals.submitFailed();
      this.services.toast(t('审批响应失败：{msg}', { msg: (e as Error).message }), 'err');
    }
  }

  /**
   * 提交提问作答：把作答送回等待中的 `ask_user`（`question.respond`）。
   *
   * 三种结果分开对待（**都不能乐观关闭卡片**，那正是用户以为「提交了」而回合还在等的成因）：
   * - RPC 抛错 ⇒ 没送到，保留卡片让用户重试；
   * - `{ ok: false, error: 'unknown_request' }` ⇒ 这次提问已经结束（超时/已被断连收尾/已作答过），
   *   卡片收掉并如实说明，避免留下一个点了永远报错的死卡；
   * - 其它 `{ ok: false }` ⇒ 送到了但被服务端校验拒绝（题 id / 选项标签 / 单选多选 / 长度），
   *   挂起仍保留，用户可以改正后重提。
   * @param answers 逐题作答（`selected` 必须是该题提供过的选项标签）
   * @returns 无
   */
  public async answerQuestion(answers: QuestionAnswerSubmission[]): Promise<void> {
    const request = this.host.getState().question ?? this.questions.getSnapshot().current;
    if (!request) return;
    this.questions.restore(request);
    if (!this.questions.beginSubmit(request.requestId)) return;
    try {
      const ack = await this.services.api.control.respondQuestion(request.requestId, answers);
      if (!ack.ok) {
        if (ack.error === 'unknown_request') {
          this.questions.settled(request.requestId);
          this.host.patch({ question: null });
          this.showToast(t('这次提问已经结束（超时或已作答），作答未送达'), 'err');
          return;
        }
        this.showToast(t('作答未被接受：{msg}', { msg: ack.error ?? t('未知原因') }), 'err');
        this.questions.submitFailed();
        return;
      }
      this.questions.settled(request.requestId);
      this.host.patch({ question: null });
      this.restorePendingCards(); // 同上：接续下一条挂起提问
      this.showToast(t('回答已提交'), 'ok');
    } catch (e) {
      this.questions.submitFailed();
      this.showToast(t('作答提交失败：{msg}', { msg: (e as Error).message }), 'err');
    }
  }

  /**
   * 提问等待到期（客户端倒计时归零）：服务端在**同一上限**按「未拿到回答」继续，
   * 这里只负责收起卡片并如实告知，避免留下一个「点了没反应」的死卡。
   * @param requestId 到期的那次提问 id（只收掉自己那次，防止竞态下误收新提问）
   * @returns 无
   */
  public expireQuestion(requestId: string): void {
    if (this.host.getState().question?.requestId !== requestId) return;
    this.questions.expire(requestId);
    this.host.patch({ question: null });
    this.restorePendingCards(); // 同上：接续下一条挂起提问
    this.showToast(t('提问等待超时，已按「未作答」继续'), 'info');
  }

  /**
   * 设置当前激活面板（控制台导航与右栏面板复用；F8：同步写入 hash）。
   * @param key 面板标识
   * @returns 无
   */
  public setActivePane(key: string): void {
    // 命令面板 / 控制台左导航都走这里；面板或文件打开即退出设置态（两者共用中栏）。
    this.host.patch({ panelModalOpen: key !== 'file', activePane: key, settingsOpen: false });
    this.routeBinding.navigate({ pane: key });
  }

  /**
   * 弹出轻提示（成功 / 错误等），2.2s 后自动隐藏。
   * @param message 提示文案
   * @param kind 提示级别
   * @returns 无
   */
  public showToast(message: string, kind: ToastKind = 'info'): void {
    // 用控制器内自增序号而不是文案比对 / 读尚未提交的 React 状态：同一 tick 连发两条时，
    // 读状态会让两条拿到同一个 seq，先到的定时器就会提前熄灭后一条。
    const seq = ++this.toastSeq;
    this.host.patch({ toastState: { seq, message, kind, visible: true } });
    const timer = window.setTimeout(() => {
      this.toastTimers.delete(timer);
      this.host.patch((s) =>
        s.toastState.seq === seq ? { ...s, toastState: { ...s.toastState, visible: false } } : {},
      );
    }, 2200);
    this.toastTimers.add(timer);
  }

  /**
   * 把后端推送的「插件集 / 插件加载」类通知落为实时轻提示（toast）。
   * 这些事件原先在 SSE 流里被静默丢弃（profile.error / plugin.loaded / plugin.loadError）
   * 或仅触发静默刷新（profile.applied），补齐 UI 对加载成败的可见反馈。
   * @param method 通知方法名。
   * @param params 通知参数。
   * @returns 无
   */
  private applyProfilePluginToast(method: string, params: Record<string, unknown>): void {
    const toast = formatProfilePluginToast(method, params);
    if (toast !== null) this.showToast(toast.message, toast.kind);
  }

  /** 构造注入 AppContext.Provider 的上下文值（api / toast / dialog / refreshModelCatalog）。 @returns 上下文值 */
  public getContextValue(): AppContextValue {
    return {
      api: this.services.api,
      toast: (message: string, kind?: ToastKind) => this.showToast(message, kind),
      dialog: this.services.dialogSvc,
      refreshModelCatalog: () => this.refreshModelCatalog(),
      onConfigSaved: (patch) => this.applyConfigPatch(patch),
      notifyConfigChanged: () => this.bumpConfigEpoch(),
      openContextPane: () => this.navigateRoute({ pane: 'control', view: 'context' }),
      sessionId: this.host.getState().currentThreadId,
      sessionTick: this.host.getState().sessionTick,
      workspaceEpoch: this.host.getState().workspaceEpoch,
      configEpoch: this.host.getState().configEpoch,
    };
  }

  /**
   * 命令面板里的「最近会话」命令（置顶优先、最多 10 条）。
   * @param open 打开会话回调（由视图注入，复用既有 openThread 的队列续发语义）
   * @returns 会话命令
   */
  public sessionCommands(open: (id: string) => void): CommandItem[] {
    return this.services.reducers.buildSessionCommands(this.host.getState().sessions, open);
  }

  /** 预计算命令面板命令集。 @returns 命令集 */
  private buildCommands(): CommandItem[] {
    return this.services.reducers.buildCommands({
      setActivePane: (key: string) => this.setActivePane(key),
      setRightOpen: (open: boolean) => this.host.patch({ rightOpen: open }),
      newSession: () => this.explicitNewSession(),
      refreshSessions: () => void this.children.sessions.refreshSessions(),
      toggleTheme: () => this.children.layout.toggleTheme(),
      toggleLeft: () => this.children.layout.toggleLeft(),
      toggleRight: () => this.children.layout.toggleRight(),
      toggleFocus: () => this.children.layout.toggleFocus(),
      openSettings: () => this.children.settings.open(),
      copySessionLink: () => this.copySessionLink(),
      exportSession: () => this.exportSession(),
    });
  }
}
