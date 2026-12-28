// 应用根组件：纯视图层（C3 拆分后的标准写法）。
// 状态与副作用全部上移到 AppController（组合根 / 门面）+ 子控制器（Session / Composer / Graph），
// 本组件只负责「状态 → DOM 树」的装配，不含任何业务副作用
// （回调统一经 controller.* 命名引用，App 状态即唯一数据源）。
//
// 函数组件范式：根状态用 useState（惰性初始化）+ 函数式 updater 承接 AppHost.patch；
// 控制器只构造一次（useRef 惰性初始化），host 桥接到「稳定的 setState + 最新状态 ref」，
// 故 patch 永不读到陈旧快照（H5）；挂载启动 / 卸载清理由依赖 [controller] 的 effect 承接。

import { CONNECTION_STATE } from '@attestkern/app-contracts';

import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { AppContext } from './Context.ts';
import { AppController } from './controllers/AppController.ts';
import type { AppHost, AppState } from './controllers/AppController.ts';
import { getLocale, initLocale, t, type Locale } from './i18n/I18n.ts';
import { ChatModePreference, type ChatMode } from './models/ChatModePreference.ts';
import type { ChatQueueView } from './models/ChatMessageQueue.ts';
import type { CommandItem } from './models/CommandPaletteModel.ts';
import type { ThemePreference } from './models/ThemePreference.ts';
import type { ThemeScheme } from './theme/Palette.ts';

import { RenderErrorBoundary } from './components/RenderErrorBoundary.tsx';
import { SessionPanel } from './components/SessionPanel.tsx';
import { StreamView } from './components/StreamView.tsx';
import { TitlebarStrip } from './components/TitlebarStrip.tsx';
import { RightPanel } from './components/RightPanel.tsx';
import { WorkbenchHome } from './components/workbench/WorkbenchHome.tsx';
import { BrowserPane } from './components/BrowserPane.tsx';
import { isSettingKey } from './models/ConsoleRegistry.ts';
import { ApprovalModal } from './components/ApprovalModal.tsx';
import { CommandPalette } from './components/CommandPalette.tsx';
import { ShortcutsOverlay } from './components/ShortcutsOverlay.tsx';
import { Toast } from './components/Toast.tsx';
import { DialogHost } from './components/DialogHost.tsx';
import { TooltipLayer } from './components/TooltipLayer.tsx';
import { Resizer } from './components/Resizer.tsx';

// antd 运行时装配（W1 起）：全站唯一 ConfigProvider/AntApp 收口在 ThemeProvider。
// theme 直接取根状态 state.theme（LayoutController 已按 themePref 解析成 dark/light）。
import { ThemeProvider } from './theme/ThemeProvider.tsx';
import { usePanelParts, type PanelHandlers } from './components/UsePanelParts.ts';
import { useRecentLocalUrls } from './components/UseRecentLocalUrls.ts';

// 右栏文件视保持静态：FileTab 永远挂载为 RightPanel 的 children（不属于面板渲染器表）。
// 其余功能面板的 lazy 声明、渲染器表（`Record<PaneKey, …>` 编译期完整）与空闲预取
// 收口在 `./components/paneRenderers.ts`（W3 单源化，2026-11-21）。
import { FileTab } from './components/tabs/FileTab.tsx';
import { ConsoleView, paneOf, prefetchLazyPanes } from './components/PaneRenderers.ts';
import { SessionsScope } from './models/SessionsScope.ts';
import { TaskState } from './models/TaskState.ts';
import { desktopBridge } from '../core/desktop/DesktopBridge.ts';

/** AppHost.patch 的入参形态（局部补丁 / 函数式 updater）。 */
type AppAction = Partial<AppState> | ((prev: AppState) => Partial<AppState>);

/** 根状态初值（与拆分前的 class 构造函数逐字一致）。 */
function initialState(): AppState {
  // 语言偏好必须**首帧前**同步恢复：界面文案直接渲染在首帧，挂载后补设会闪一次语言
  // （与主题不同——主题初值 'dark' 可由 initTheme 在首帧前修正，这里没有第二机会）。
  initLocale();
  return {
    connected: false,
    // 首屏是「连接中」而不是「断开」：还没连上就报红色断开是假故障（徽标文案见 SidebarFooter）。
    streamState: CONNECTION_STATE.connecting,
    adapter: '',
    activePane: 'tools',
    // 控制台默认关闭、默认落在「常规」页（点左栏页脚的设置按钮即进入）。
    settingsOpen: false,
    panelModalOpen: false,
    settingsTab: 'general',
    model: '',
    modelOptions: [],
    providerLabel: '',
    reasoning: '',
    reasoningOptions: undefined,
    effortsByModel: undefined,
    permission: '',
    events: [],
    toolResults: {},
    liveInputs: [],
    sessions: [],
    currentThreadId: null,
    sessionTick: 0,
    workspaceEpoch: 0,
    configEpoch: 0,
    detailEvent: null,
    approval: null,
    question: null,
    fileView: null,
    openFiles: [],
    // 右栏网页标签：默认关闭；地址与标题保留到用户下次打开（关闭标签不清地址）。
    browser: { open: false, active: false, url: '', title: '', reloadKey: 0, error: '' },
    theme: 'dark',
    // 主题偏好初值：`system`（跟随系统）。真正的解析在 LayoutController.initTheme 完成，
    // 首帧前的 data-theme 由 index.html 的内联脚本按 prefers-color-scheme 设好。
    themePref: 'system',
    // 主题色方案初值：ink（靛墨）。恢复在 LayoutController.initTheme（读 localStorage），
    // 首帧前的 data-scheme 由 index.html 内联脚本设好（缺省不写属性 = ink）。
    scheme: 'ink',
    locale: getLocale(),
    leftOpen: false,
    rightOpen: false,
    // 桌面右栏收起态的本机偏好在 LayoutController.initTheme 里恢复；首屏先展开。
    rightCollapsed: false,
    focusMode: false,
    memoryReloadKey: 0,
    profilesReloadKey: 0,
    graphRuns: {},
    busy: false,
    streamOwnedByView: false,
    activeTool: null,
    toastState: { seq: 0, message: '', kind: 'info', visible: false },
    paletteOpen: false,
    shortcutsOpen: false,
    sessionsScopeAll: SessionsScope.read() === 'all',
    dialog: { request: null },
    streamText: '',
    finalizedStreamText: '',
    composerSeed: null,
    pendingPrompt: null,
    outcome: null,
    stopPending: false,
    failure: null,
    loadError: null,
    chatMode: ChatModePreference.read(),
    queuedMessages: [],
    queuePaused: false,
    historyHasMore: false,
    oldestEventId: null,
    historyLoading: false,
    leftWidth: 248,
    rightWidth: 420,
  };
}

/**
 * 把「局部补丁 / 函数式 updater」合并进当前状态（等价 setState 的浅合并语义）。
 * @param prev 当前状态
 * @param action 补丁或基于前态的 updater
 * @returns 合并后的新状态
 */
function mergeAppPatch(prev: AppState, action: AppAction): AppState {
  const patch = typeof action === 'function' ? action(prev) : action;
  return { ...prev, ...patch };
}

/**
 * 按当前激活面板选择右侧内容面板。
 * @param ctrl 根控制器
 * @param s 当前状态
 * @returns 右侧面板节点
 */
function renderPane(ctrl: AppController, s: AppState): ReactElement {
  // 面板级错误边界（2026-11-17 全面 review）：此前全仓只有根级一处边界，任一右栏面板渲染
  // 抛错会把**整个工作台**换成 crash 屏（左右栏、输入区全部陪葬）。包在 switch 输出外、
  // key=activePane：爆炸半径收敛到单面板，切面板即重置边界（上一个面板的错误态不带走）。
  return React.createElement(RenderErrorBoundary, { key: s.activePane }, paneOf(ctrl, s));
}

/**
 * 打开会话，并在加载完成后补一次队列续发。
 *
 * 队列按会话归属：切走再切回时，属于该会话的排队项不会自己发（drain 的会话匹配会跳过）。
 * 回到该会话就立刻接着发，避免"消息静静躺在队列里没人动"。加载失败不吞掉队列。
 * @param ctrl 容器控制器
 * @param id 会话 id
 * @returns 无
 */
function openThread(ctrl: AppController, id: string): void {
  void ctrl.sessions
    .loadThread(id)
    .then(() => ctrl.composer.chatQueue.drain())
    .catch(() => {});
}

/**
 * 命令面板的最终命令顺序：会话动作 → 最近会话 → 界面动作 → 其它 → 面板。
 *
 * 为什么不能简单 `[...commands, ...sessions]`：命令面板按**首次出现的分组**渲染，而键盘
 * 选中用的是扁平下标；把「最近会话」追加到最后会出现「视觉上会话组在第一屏之外、按下键却
 * 先跳到别组」的错位。这里按分组连续排列，保证视觉顺序与键盘顺序一致，同时让 Ctrl/Cmd+K
 * 打开时第一屏就能看到最近会话。
 * @param ctrl 根控制器
 * @returns 排好序的命令集
 */
function paletteCommandsOf(ctrl: AppController): CommandItem[] {
  const commands = ctrl.commands;
  const byGroup = (group: string): CommandItem[] => commands.filter((c) => c.group === group);
  const rest = commands.filter(
    (c) => c.group !== '会话' && c.group !== '界面' && c.group !== '面板',
  );
  return [
    ...byGroup('会话'),
    ...ctrl.sessionCommands((id) => openThread(ctrl, id)),
    ...byGroup('界面'),
    ...rest,
    ...byGroup('面板'),
  ];
}

/**
 * 当前会话标题（设计 §4.3 T2）：优先自定义标签；标签缺位或长得像内部 id
 * （`sess_…` / `new_work_…`）时，取用户首句的单行摘要；再退化为空串（中栏头兜底）。
 * @param s 当前状态
 * @returns 标题文案
 */
function sessionTitleOf(s: AppState): string {
  const cur = s.sessions.find((x) => x.id === s.currentThreadId);
  if (cur !== undefined && cur.label !== '' && !isInternalIdLike(cur.label)) return cur.label;
  // 不把裸会话 id 当标题：新会话在第一事件里**提前认领** currentThreadId（见 SessionController）
  // 时它还没进 sessions 列表，直接把 id 顶上会让标题闪一串 UUID。
  const firstUser = s.events.find((ev) => ev.type === 'user');
  const text = typeof firstUser?.payload?.content === 'string' ? firstUser.payload.content : '';
  const source = text !== '' ? text : (s.pendingPrompt?.text ?? '');
  return firstSentenceOf(source);
}

/** 内部 id 形态（`sess_…` / `new_work_…`）：绝不当作任务标题。 */
function isInternalIdLike(label: string): boolean {
  return /^(sess_|new_work_)/.test(label);
}

/** 首句单行摘要：取首个非空行，超长截断（hover 有重命名入口，全句可改）。 */
function firstSentenceOf(text: string): string {
  const line = text
    .split('\n')
    .map((row) => row.trim())
    .find((row) => row !== '');
  if (line === undefined || line === '') return '';
  return line.length > 48 ? line.slice(0, 48) + '…' : line;
}

/** 当前会话服务端有效时长（ms；历史会话/新会话可能没有）。 */
function sessionActiveMsOf(s: AppState): number | undefined {
  return s.sessions.find((x) => x.id === s.currentThreadId)?.activeMs;
}

/**
 * 组装队列坞的视图契约（队列模式）。
 *
 * 只暴露**当前会话**的排队项（`threadId === null` 的项属于"会话尚未创建"，对所有会话可见），
 * 避免在 A 会话排的消息出现在 B 会话的坞里造成"要发错地方"的误解。
 * 操作回调统一走 `ComposerController.chatQueue`（action / resume；真相在控制器，视图不持数组）。
 * @param ctrl 容器控制器
 * @param s 根状态
 * @returns 队列坞视图契约
 */
function chatQueueViewOf(ctrl: AppController, s: AppState): ChatQueueView {
  return {
    mode: s.chatMode,
    items: ctrl.composer.chatQueue.messagesForThread(s.currentThreadId),
    paused: s.queuePaused,
    busy: s.busy,
    onRemove: (id: string) => ctrl.composer.chatQueue.action('remove', id),
    onPromote: (id: string) => ctrl.composer.chatQueue.action('promote', id),
    onClear: () => ctrl.composer.chatQueue.action('clear'),
    onResume: () => ctrl.composer.chatQueue.resume(),
  };
}

/**
 * 装配顶层 DOM 树（三栏主体 + 审批弹窗 + 抽屉遮罩 + 命令面板 + toast）。
 * 壳层为截图式三栏：会话侧栏（品牌 / 新会话 / 插件 / 工作区 / 设置）+ 中栏对话 + 右栏代码查看器；
 * 无全局顶栏——品牌在侧栏头，连接状态在侧栏页脚；功能面板与设置收进同一个「工作台控制台」。
 * @param ctrl 根控制器
 * @param s 当前状态
 * @param pane 右侧内容面板节点
 * @param recentLocalUrls 会话里出现过的回环地址（网页标签空态的一键入口）
 * @returns 顶层 DOM 树
 */
/**
 * 装配工作台控制台（设置 + 全部面板共用的全窗口页）。
 *
 * 设置按钮与「全部面板」按钮共用同一个控制台，只是落点不同；面板走既有的 Suspense 边界。
 * @param ctrl 容器控制器
 * @param s 根状态
 * @param pane 当前激活面板节点（App 按 activePane 渲染好的）
 * @param workspacePath 工作区路径（左栏页脚）
 * @param consoleOpenerRef 打开瞬间焦点来源（见 onOpenSettings）
 * @returns 控制台节点
 */
function consoleViewElement(
  ctrl: AppController,
  s: AppState,
  pane: ReactElement,
  workspacePath: string,
  consoleOpenerRef: React.RefObject<HTMLElement | null>,
): ReactElement {
  return React.createElement(ConsoleView, {
    open: s.settingsOpen || s.panelModalOpen,
    active: s.settingsOpen ? s.settingsTab : s.activePane,
    consoleOpenerRef,
    onPick: (key: string) => {
      if (isSettingKey(key)) {
        ctrl.layout.closePanels();
        ctrl.settings.open(key);
        return;
      }
      ctrl.settings.close();
      ctrl.setActivePane(key);
    },
    onClose: () => {
      ctrl.settings.close();
      ctrl.layout.closePanels();
    },
    panelContent: React.createElement(
      React.Suspense,
      {
        fallback: React.createElement(
          'div',
          { className: 'pane-loading empty note' },
          t('加载中…'),
        ),
      },
      pane,
    ),
    settings: {
      theme: s.theme,
      themePref: s.themePref,
      onThemePrefChange: (pref: ThemePreference) => ctrl.layout.setThemePref(pref),
      schemePref: s.scheme,
      onSchemePrefChange: (scheme: ThemeScheme) => ctrl.layout.setSchemePref(scheme),
      locale: s.locale,
      onLocaleChange: (l: Locale) => ctrl.settings.setLocale(l),
      // 聊天模式（2026-10-31）：设置「常规」页与队列坞共用同一份状态与落盘通道。
      chatMode: s.chatMode,
      onChatModeChange: (mode: ChatMode) => ctrl.composer.chatQueue.setMode(mode),
      workspacePath,
      sessionScopeAll: s.sessionsScopeAll,
      onToggleSessionsScope: ctrl.sessions.toggleSessionsScope,
      leftWidth: s.leftWidth,
      rightWidth: s.rightWidth,
      onLeftWidthChange: ctrl.layout.onLeftWidthChange,
      onRightWidthChange: ctrl.layout.onRightWidthChange,
    },
    workspacePath,
    connected: s.connected,
    streamState: s.streamState,
  });
}

/**
 * 左栏会话面板元素：会话/工作区/布局/设置入口的全量回调接线。
 * @param ctrl 应用控制器
 * @param s 应用状态
 * @param h 稳定回调束（usePanelParts 产物）
 * @param leftStyle 稳定的左栏宽度样式（usePanelParts 产物）
 * @param onWorkspaceResolved 工作区解析回调（透传面板）
 * @returns SessionPanel 元素（组件自身已 memo 化，身份不变即整棵跳过）
 */
function sessionPanelElement(
  ctrl: AppController,
  s: AppState,
  h: PanelHandlers,
  leftStyle: Record<string, string>,
  onWorkspaceResolved: (path: string) => void,
): ReactElement {
  return React.createElement(SessionPanel, {
    sessions: s.sessions,
    currentThreadId: s.currentThreadId,
    onSelect: h.onSelect,
    onNew: ctrl.sessions.newSession,
    onNewExplicit: () => ctrl.explicitNewSession(),
    onOpenFile: ctrl.files.openFile,
    onRename: ctrl.sessions.renameSession,
    onDelete: ctrl.sessions.deleteSession,
    onFork: ctrl.sessions.forkSession,
    onArchive: ctrl.sessions.archiveSession,
    onTogglePin: (id, pinned) => void ctrl.sessions.setPinned(id, pinned),
    onReorder: ctrl.sessions.reorderSessions,
    onWorkspaceSwitched: h.onWorkspaceSwitched,
    onSessionsRefresh: () => void ctrl.sessions.refreshSessions(),
    onWorkspaceResolved,
    scopeAll: s.sessionsScopeAll,
    onToggleScope: h.onToggleScope,
    // 设置固定在左栏页脚（2026-10-17）：它打开工作台控制台，不再从面板列表进入。
    onOpenSettings: h.onOpenSettings,
    connected: s.connected,
    streamState: s.streamState,
    // T0 本地占位行（设计 §4.3）：服务端认领会话前，左栏先出现「新任务 · 准备中」。
    pendingPrompt: s.currentThreadId === null ? s.pendingPrompt : null,
    // 多会话并行聚合（2026-11-17 粘性批次）：页脚徽标显示「N 个会话在跑」——
    // 运行态只在侧栏行内有指示，切走后用户回不到"全局还有几只在跑"的感知。
    runningCount: s.sessions.reduce((n, x) => (x.running === true ? n + 1 : n), 0),
    open: s.leftOpen,
    style: leftStyle,
  });
}

/**
 * 中栏对话流元素：事件流 + 队列坞 + 输入区的全量回调接线。
 * @param ctrl 应用控制器
 * @param s 应用状态
 * @param workspacePath 当前项目路径（中栏面包屑）
 * @returns StreamView 元素
 */
function streamViewElement(
  ctrl: AppController,
  s: AppState,
  workspacePath: string,
): ReactElement {
  return React.createElement(StreamView, {
    events: s.events,
    historyHasMore: s.historyHasMore,
    historyLoading: s.historyLoading,
    onLoadEarlier: ctrl.sessions.loadEarlier,
    toolResults: s.toolResults,
    liveInputs: s.liveInputs,
    streamText: s.streamText,
    finalizedStreamText: s.finalizedStreamText,
    composerSeed: s.composerSeed,
    // 队列模式：排队消息坞（空队列时组件自身不渲染任何东西）。
    queue: chatQueueViewOf(ctrl, s),
    onOpenSettings: () => ctrl.settings.open('general'),
    onEventClick: ctrl.sessions.showDetail,
    onOpenFile: ctrl.files.openFile,
    onCheckFile: ctrl.files.exists,
    // 助手消息里的回环 URL（dev server 地址）可一键进右栏网页标签。
    onOpenUrl: ctrl.browser.open,
    onSend: ctrl.composer.send,
    busy: s.busy,
    activeTool: s.activeTool,
    question: s.question,
    onAnswerQuestion: ctrl.answerQuestion,
    onQuestionExpired: ctrl.expireQuestion,
    onStop: ctrl.composer.stop,
    onRegenerate: ctrl.composer.regenerate,
    onEditUser: ctrl.composer.editLastUser,
    // 引用追问：任意一条消息以引用块填回输入框（纯前端拼接，零新 RPC）。
    onQuote: (ev) => ctrl.composer.quoteMessage(ev),
    // 轨迹导出：TraceView 筛选后的行上抛，控制器格式化（TraceTranscript）并下载。
    onExportTrace: (rows, meta) => {
      const entry = s.sessions.find((x) => x.id === s.currentThreadId);
      ctrl.exportTrace(rows, {
        title: entry !== undefined ? entry.label : '',
        filtered: meta.filtered,
        filterLabel: meta.filterLabel,
      });
    },
    model: s.model,
    modelOptions: s.modelOptions,
    providerLabel: s.providerLabel,
    reasoning: s.reasoning,
    reasoningOptions: s.reasoningOptions,
    effortsByModel: s.effortsByModel,
    permission: s.permission,
    threadId: s.currentThreadId,
    onToast: ctrl.showToast,
    // 编排未跑完时状态栏出现一键续跑（与「编排」面板卡片共用 ctrl.graph.resumeRun）。
    graphRuns: s.graphRuns,
    onGraphResume: ctrl.graph.resumeRun,
    onApplyMode: (patch: { goal?: string; planMode?: boolean; sketchMode?: boolean }) =>
      ctrl.sessions.applyModes(patch),
    onOpenTab: ctrl.openPane,
    onLoadThread: (id: string) => openThread(ctrl, id),
    // 空态「快速开始」示例 → 填进输入框（不是直接发送：示例是给人改的模板，且会立刻耗额度）。
    // 起点示例（设计 §4.2）：草稿为空替换、已有草稿追加；其余回填通道（引用/编辑重发）保持替换。
    onUseStarter: (text: string) => ctrl.composer.seedDraft(text, { append: true }),
    // 历史消息「从此处重开」：服务端回退事件流后，把该条原文回填输入框，用户改完直接回车。
    onRewindUser: (ev) => {
      const text = typeof ev.payload?.content === 'string' ? ev.payload.content : '';
      void ctrl.sessions.rewindTo(ev.id).then((ok) => {
        if (ok && text !== '') ctrl.composer.seedDraft(text);
      });
    },
    onModelChange: ctrl.composer.changeModel,
    onReasoningChange: ctrl.composer.changeReasoning,
    onPermissionChange: ctrl.composer.changePermission,
    api: ctrl.api,
    sessionTitle: sessionTitleOf(s),
    workspacePath,
    // 新任务页头项目 chip 可点切换（设计 §4.2）：add+switch 工作区后复用 onWorkspaceSwitched 收口。
    onPickProject: (path: string) => ctrl.sessions.switchProjectFromHeader(path),
    sessionActiveMs: sessionActiveMsOf(s),
    streamState: s.streamState,
    adapter: s.adapter,
    onToggleLeft: () => ctrl.layout.toggleLeft(),
    onToggleRight: () => ctrl.layout.toggleRight(),
    rightCollapsed: s.rightCollapsed,
    focusMode: s.focusMode,
    onToggleFocus: () => ctrl.layout.toggleFocus(),
    // 任务态（设计 §4.3 / §6）：即时任务卡、结果形态、停止确认、失败回执、历史读取失败、挂起审批。
    pendingPrompt: s.pendingPrompt,
    outcome: s.outcome,
    stopPending: s.stopPending,
    failure: s.failure,
    loadError: s.loadError,
    approvalPending: s.approval !== null,
    onRenameSession: (title: string) => {
      if (s.currentThreadId !== null) void ctrl.sessions.renameSession(s.currentThreadId, title);
    },
    onRetryTask: () => void ctrl.composer.retryTask(),
    onRefreshTaskState: () => void ctrl.composer.refreshTaskState(),
    onEditFailure: ctrl.composer.editFailurePrompt,
    // 收束事实行（设计 §5.4）：变更计数随项目代数重取；入口打开右旁注「工作区变更」。
    onOpenChanges: () => ctrl.openPane('changes'),
    workspaceEpoch: s.workspaceEpoch,
    onCancelSend: ctrl.composer.stop,
    onReloadThread: () => {
      if (s.currentThreadId !== null) void ctrl.sessions.loadThread(s.currentThreadId);
    },
  });
}

/**
 * 右栏元素：缩放条 + 面板（文件视图 / 网页标签）。
 * @param ctrl 应用控制器
 * @param s 应用状态
 * @param recentLocalUrls 近期本地地址（网页标签的快捷入口）
 * @returns RightPanel 元素（含右缩放条）
 */
function rightPanelElement(
  ctrl: AppController,
  s: AppState,
  recentLocalUrls: readonly string[],
  workspacePath: string,
): ReactElement {
  return React.createElement(
    RightPanel,
    {
      open: s.rightOpen,
      openFiles: s.openFiles,
      activeFileTitle: s.fileView?.title ?? null,
      onShowFile: ctrl.files.showOpenFile,
      onCloseFile: ctrl.files.closeOpenFile,
      style: { width: s.rightWidth + 'px' },
      // 右栏网页标签（2026-10-19）：地址 / 重载 / 关闭全部由 BrowserController 收口。
      browser: s.browser,
      onOpenBrowser: ctrl.browser.show,
      onShowBrowser: ctrl.browser.show,
      onCloseBrowser: ctrl.browser.close,
      onPreviewFile: ctrl.browser.previewFile,
      browserContent: React.createElement(BrowserPane, {
        view: s.browser,
        recentUrls: recentLocalUrls,
        onNavigate: ctrl.browser.open,
        onReload: ctrl.browser.reload,
      }),
      // 无文件 / 无网页时的首页（2026-11-10）：只留项目、本会话与工作区变更三块。
      home: React.createElement(WorkbenchHome, {
        workspacePath,
        workspaceEpoch: s.workspaceEpoch,
        currentSession: s.sessions.find((session) => session.id === s.currentThreadId),
        events: s.events,
        api: ctrl.api,
        onOpenFile: (path: string) => void ctrl.files.openFile(path),
        onOpenChanges: () => ctrl.openPane('changes'),
        // 口径唯一来源：TaskState.isNewTaskView（与 StreamView 首屏共用同一份判定）。
        // 失败 / 已收束的任务不是「新任务」，右栏不该再挂「任务开始后…」占位
        // （失败回执有自己的旁注呈现）。
        isNewTask: TaskState.isNewTaskView({
          threadId: s.currentThreadId,
          events: s.events,
          busy: s.busy === true,
          liveInputs: s.liveInputs.length,
          streaming: s.streamText,
          pendingPrompt: s.pendingPrompt,
          failure: s.failure,
          outcome: s.outcome,
        }),
      }),
    },
    // 右栏文件视图；功能面板与设置在下面的控制台（ConsoleView）里。
    React.createElement(FileTab, { fileView: s.fileView }),
  );
}

function renderBody(
  ctrl: AppController,
  s: AppState,
  pane: ReactElement,
  recentLocalUrls: readonly string[],
  workspacePath: string,
  h: PanelHandlers,
  leftStyle: Record<string, string>,
  onWorkspaceResolved: (path: string) => void,
  consoleOpenerRef: React.RefObject<HTMLElement | null>,
): ReactElement {
  const consoleOpen = s.settingsOpen || s.panelModalOpen;
  const consoleView = consoleViewElement(ctrl, s, pane, workspacePath, consoleOpenerRef);

  return React.createElement(
    'div',
    {
      className:
        'app' + (desktopBridge()?.windowFrame === 'hidden' ? ' has-titlebar' : ''),
    },
    // 桌面壳（win32 隐藏系统标题栏）的一体化标题条：非桌面/旧壳渲染 null，浏览器无感。
    React.createElement(TitlebarStrip, {
      onQuickCapture: () => ctrl.focusComposer(),
    }),
    React.createElement(
      'div',
      {
        className:
          'body' +
          (s.rightCollapsed ? ' rcollapsed' : '') +
          (s.focusMode ? ' focus' : '') +
          (consoleOpen ? ' console-open' : ''),
      },
      sessionPanelElement(ctrl, s, h, leftStyle, onWorkspaceResolved),
      React.createElement(Resizer, {
        side: 'left',
        width: s.leftWidth,
        onChange: (w: number) => ctrl.layout.onLeftWidthChange(w),
      }),
      consoleOpen
        ? React.createElement(
            'div',
            { className: 'col center console-host' },
            // ConsoleView 是 lazy 块，打开控制台的首帧先落到与面板一致的「加载中…」；
            // 空闲预取通常让这一帧根本不出现。
            React.createElement(
              React.Suspense,
              {
                fallback: React.createElement(
                  'div',
                  { className: 'pane-loading empty note' },
                  t('加载中…'),
                ),
              },
              consoleView,
            ),
          )
        : React.createElement(
            React.Fragment,
            null,
            streamViewElement(ctrl, s, workspacePath),
            React.createElement(Resizer, {
              side: 'right',
              width: s.rightWidth,
              onChange: (w: number) => ctrl.layout.onRightWidthChange(w),
            }),
            rightPanelElement(ctrl, s, recentLocalUrls, workspacePath),
          ),
    ),
    React.createElement(ApprovalModal, {
      approval: s.approval,
      onRespond: ctrl.respondApproval,
      // 「修改权限」直接打开控制台的权限页（原实现打开的是一个已不存在的面板 key）。
      onChangePermission: ctrl.settings.openPermission,
    }),
    React.createElement('div', {
      className: 'drawer-backdrop' + (s.leftOpen || s.rightOpen ? ' show' : ''),
      onClick: ctrl.sessions.closeDrawers,
    }),
    React.createElement(CommandPalette, {
      open: s.paletteOpen,
      // 最近会话并入命令结果（置顶优先）：Ctrl/Cmd+K 可以直接跳会话，不必回左栏找。
      commands: s.paletteOpen ? paletteCommandsOf(ctrl) : ctrl.commands,
      onClose: ctrl.closePalette,
    }),
    // 快捷键速查浮层（2026-11-17 粘性批次）：非输入焦点按「?」呼出。
    React.createElement(ShortcutsOverlay, { open: s.shortcutsOpen, onClose: ctrl.closeShortcuts }),
    React.createElement(Toast, { toast: s.toastState }),
    React.createElement(DialogHost, { dialog: s.dialog }),
  );
}

/**
 * 应用根组件：消费容器控制器 AppController 的全部状态与回调，装配三栏布局树。
 * @returns 根渲染树（含 AppContext.Provider）
 */
function App(): ReactElement {
  const [state, setState] = React.useState<AppState>(initialState);
  // 最新状态镜像：供控制器同步读取（getState），避免闭包读到陈旧快照。
  const stateRef = React.useRef<AppState>(state);
  stateRef.current = state;
  // 当前项目路径只服务中栏面包屑，放在视图层局部状态：不必进 AppController 的上帝类。
  const [workspacePath, setWorkspacePath] = React.useState('');
  // 控制台打开瞬间的焦点来源：ConsoleView 是 lazy 块，挂载时浏览器可能已因「收起抽屉」
  // 把「打开设置」触发器失焦（visibility:hidden 不可聚焦）——归还焦点以打开瞬间为准。
  const consoleOpenerRef = React.useRef<HTMLElement | null>(null);

  // 组合根：控制器只构造一次；host 桥接到稳定 setState + 最新状态 ref。
  const controllerRef = React.useRef<AppController | null>(null);
  if (controllerRef.current === null) {
    const host: AppHost = {
      patch: (action: AppAction) => setState((prev) => mergeAppPatch(prev, action)),
      getState: () => stateRef.current,
    };
    controllerRef.current = new AppController(host);
  }
  const controller = controllerRef.current;

  // 挂载后启动控制器（连接 SSE / 拉取配置 / 恢复主题），卸载前清理（原 componentDidMount/WillUnmount）。
  React.useEffect(() => {
    controller.mount();
    return () => {
      controller.unmount();
    };
  }, [controller]);

  // 空闲期预取按需面板（2026-10-18）：不阻塞首屏；预取完成后首次点开面板零等待。
  // 用 requestIdleCallback（带 2s 上限）而不是立即执行：首屏的 SSE/配置请求优先。
  React.useEffect(() => {
    const idle = window.requestIdleCallback;
    if (typeof idle === 'function') {
      const id = idle(() => prefetchLazyPanes(), { timeout: 2000 });
      return () => window.cancelIdleCallback(id);
    }
    const timer = window.setTimeout(prefetchLazyPanes, 800);
    return () => window.clearTimeout(timer);
  }, []);

  // 会话里出现过的本地开发地址 + 三份渲染期稳定产物（回调束 / 左栏样式 / 上下文值）：
  // 抽进独立 hook（useRecentLocalUrls / usePanelParts），App() 体量与 App.ts 文件上限都因此
  // 回到基线内；memo 化的 SessionPanel 与 useApp() 消费者的重渲染收敛语义见 hook 文件头。
  const recentLocalUrls = useRecentLocalUrls(state.events, state.toolResults);
  const openThreadId = React.useMemo(() => (id: string) => openThread(controller, id), [controller]);
  const { panelHandlers, leftStyle, contextValue } = usePanelParts(
    controller,
    consoleOpenerRef,
    state,
    openThreadId,
  );

  const pane = renderPane(controller, state);
  return React.createElement(
    AppContext.Provider,
    { value: contextValue },
    // W1：整棵视图树包进 ThemeProvider（antd 主题/locale/message 上下文）。
    // 2026-10-29 合并：全站悬浮提示层也在主题内——它是 position:fixed 的覆盖层，
    // 与 `.app` 平级、不参与三栏布局（不塞进 renderBody，那里函数体有冻结基线）。
    React.createElement(ThemeProvider, {
      theme: state.theme, scheme: state.scheme,
      children: React.createElement(
        React.Fragment,
        null,
        React.createElement(TooltipLayer, null),
        renderBody(controller, state, pane, recentLocalUrls, workspacePath, panelHandlers, leftStyle, setWorkspacePath, consoleOpenerRef),
      ),
    }),
  );
}

/**
 * 在容器元素上挂载应用（由 main.ts 调用，便于独立测试）。
 * @param container 挂载容器元素
 * @returns 无
 */
export function mountApp(container: Element): void {
  // 最外层套**渲染错误边界**：渲染期抛错若无人接管，React 会卸载整棵树 ⇒ 用户看到全黑空白页
  // （2026-09-27 两次报障即此形态）。有边界则降级为可读错误面板 + 原地重试，并留存现场。
  // 层次：StrictMode（最外）→ RenderErrorBoundary → App。
  //
  // 为什么套 **StrictMode**（标准 Vite React 模板的默认形态，2026-10-17 补）：
  //   它在**开发**态故意让状态更新函数与 effect 跑两遍，从而暴露三类只有并发渲染才会犯的错——
  //   副作用没清理、effect 依赖写漏、在渲染期做副作用。这些错误在生产态表现为偶发的
  //   "数据重复加载 / 监听器泄漏"，极难复现；开着 StrictMode 时一写就露。
  //   生产构建里它是**空操作**（不双跑），故不影响线上行为与包体积（gzip 后 < 10 字节）。
  //
  // 为什么放在**错误边界外面**：边界若自己抛错，StrictMode 不接错误，不该被当成兜底手段；
  //   而边界放里层才能既接住 App 的错、又让自己处在双跑检验之外（边界本不该有副作用）。
  createRoot(container).render(
    React.createElement(
      React.StrictMode,
      null,
      React.createElement(RenderErrorBoundary, null, React.createElement(App, null)),
    ),
  );
}
