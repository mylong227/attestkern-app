// 输入框切换器 / 发送相关控制器（C3 拆分，标准 class 方式）。
// 承接原 useAppController 中 send / changeModel / changeReasoning / changePermission 回调，
// 经 AppHost.patch 驱动 App 状态，行为逐字节等价。

import { errorMessageOf } from '../../core/ErrorText.ts';
import type { AppHost, AppServices } from './AppController.ts';
import type {
  FileAttachment,
  InterjectResult,
  ThreadEvent,
  TurnRunResult,
} from '../../types/Models.ts';
import type { ToolResultView } from '../Shared.ts';
import type { TaskFailure, TaskOutcome } from '../Shared.ts';
import type { SessionController } from './SessionController.ts';
import { MethodBinder } from './MethodBinder.ts';
import { EventFields } from '../models/EventFields.ts';
import { MessageQuote } from '../models/MessageQuote.ts';
import { AttachmentDraftFactory, type AttachmentDraft } from '../models/AttachmentIcon.ts';
import { ComposerOptions } from '../models/ComposerOptions.ts';
import { RpcError, INVALID_PARAMS_CODE, SERVER_WAIT_TIMEOUT_CODE } from '../../core/RpcError.ts';
import { ConfigEnums } from '../../core/ConfigEnums.ts';
import { INTERJECT_ACTION, OPERATION_STATES as OPERATION_VIEW_STATES, RPC } from '@attestkern/app-contracts';
import type { RpcParamsOf } from '@attestkern/app-contracts';
import { t } from '../i18n/I18n.ts';
import { desktopBridge, notifyDesktop } from '../../core/desktop/DesktopBridge.ts';
import { ChatQueueController } from './ChatQueueController.ts';
import { PENDING_PHASE } from '../models/TaskState.ts';
import type { ImageAttachment } from '../models/ChatMessageQueue.ts';
import { OperationKey } from '../../core/transport/OperationKey.ts';
import { RequestPolicy } from '../../core/transport/RequestPolicy.ts';
import type { OperationStore } from '../../core/OperationStore.ts';
import type { OperationView } from '@attestkern/app-contracts';

/**
 * 把「空会话」统一归一成 null。
 *
 * 为什么需要：路由 / 首屏初始化可能把 `currentThreadId` 写成空串（`''`），它**不是**会话 id。
 * 若当成 id 用，新会话回合会被登记到 `''` 键上、`newRunKey` 又不置位 ⇒ 回合认领后
 * `runForView()` 找不到在跑回合，把「正在生成」误判成「空闲」（2026-11-29 真机 e2e 回归：
 * 插话模式并出了第二个回合）。
 * @param value 状态里的会话 id（可能为 null / undefined / ''）
 * @returns 归一后的会话 id；空值为 null
 */
function normalizeThreadId(value: string | null | undefined): string | null {
  return value === undefined || value === null || value === '' ? null : value;
}

/** 一个在跑回合的登记项（并行会话：每个会话各一份，互不覆盖）。 */
interface ComposerRun {
  /** 登记键：执行前已经确定的会话 id。 */
  readonly key: string;
  /** 该回合所属会话，不依赖事件或回执认领。 */
  readonly threadId: string;
  /** 发起时的视图代数（收尾时比对，判断这一回合还属不属于当前视图）。 */
  readonly epoch: number;
  /** 用户点过「停止」：本回合的成功/失败分支静默，按中断收口。 */
  abortRequested: boolean;
  /** 本回合的「已中止」系统提示是否已写过（stop 与收尾只写一次）。 */
  abortNoted: boolean;
  /** 持久化操作 ID（异步提交成功后由 start 回执补齐）。 */
  operationId?: string;
  /** 早期 start 回执前的取消意图：回执到达后按 operationId 取消，断连不可靠地依赖请求 abort。 */
  cancelPending?: boolean;
  /** 本回合的幂等键（首次提交直到观察到结果/显式拒绝前复用）。 */
  operationKey?: string;
  /** 终止本回合「等待操作终态」的循环；只结束等待/轮询，不取消已提交操作。 */
  waitAbort?: AbortController;
  /** 最近一次观察到的操作终态快照（失败分类 / 是否可重试用）。 */
  terminal?: OperationView;
}

/** 输入框 / 发送控制器：单一职责，仅供 App 组合使用。 */
export class ComposerController {
  /** 系统便签 id 序列（同毫秒多条时不互相撞，loadEarlier 的去重 Set 不会误吞）。 */
  private static sysNoteSeq = 0;
  /** 状态宿主（App class 组件）。 */
  private readonly host: AppHost;
  /** 共享服务。 */
  private readonly services: AppServices;
  /** 会话控制器（send 兜底分支需刷新会话列表；视图代数也经它取——见 SessionController.viewAttachment）。 */
  private readonly sessions: SessionController;
  /**
   * 在跑回合登记（并行会话，2026-11-29）：键 = 会话 id。
   *
   * 为什么从一个 `inFlight` 布尔改成表：服务端 `activeTurns` 本来就是按会话记账的
   * （`turns.run` 的单飞锁只锁同一 threadId），前端却把「任意会话在跑」当成「当前会话忙」，
   * 于是新开会话的消息只能排队。改成表之后，收尾/停止/忙碌态都按会话判定，互不覆盖。
   */
  private readonly runs = new Map<string, ComposerRun>();
  /** React 身份补丁尚未提交时，用此键定位当前视图已经发出的回合。 */
  private newRunKey: string | null = null;
  /** 队列模式协作件（队列真相 / 暂停态 / 聊天模式偏好，见 ChatQueueController）。 */
  private readonly queueController: ChatQueueController;
  /** 「正在停止」超时定时器：取消发出后 8s 未到终态转结果未知（设计 R8）。 */
  private stopTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * 构造并绑定对外回调。
   * @param host 状态宿主
   * @param services 共享服务
   * @param sessions 会话控制器（send 兜底分支需刷新会话列表）
   */
  public constructor(host: AppHost, services: AppServices, sessions: SessionController) {
    this.host = host;
    this.services = services;
    this.sessions = sessions;
    this.queueController = new ChatQueueController({
      host: this.host,
      api: this.services.api.config,
      toast: (message, kind) => this.services.toast(message, kind),
      // 在飞判定 = **当前视图**的本地回合 + 远端回合（打开在跑会话）。别的会话在跑不算：
      // 这正是「新开会话可以并行」的判定点（2026-11-29）。远端仍用 SessionController 的
      // 同步登记字段（hasRemoteBusy），不读 state.busy——它经 React setState 异步提交，
      // 本地回合 finally 里同步 drain 时读到的还是本回合刚要清掉的旧值（2026-11-17 实测回归）。
      isBusy: () => this.runForView() !== undefined || this.sessions.hasRemoteBusy(),
      viewEpoch: () => this.sessions.viewAttachment.epoch(),
      threadId: () => this.viewThreadId(),
      // 续发复用同一个回合执行体（队列只决定"发哪一条"，不自己碰 RPC）。
      sendQueued: (message) => {
        void this.runRound(message.prompt, [...message.images], [...message.files]).catch(() => {
          /* runRound 内部已把失败写进对话流；这里只防未处理 rejection */
        });
      },
    });
    // 一次绑定全部原型方法（这些方法都以裸引用传给输入区子组件）。见 MethodBinder。
    MethodBinder.bindAll(this);
  }

  /**
   * 当前在本页面跑着的回合数（并行会话判定用）。
   * @returns 在跑回合数
   */
  public runningCount(): number {
    return this.runs.size;
  }

  /** 同步视图归属优先于尚未提交的 React 状态。 */
  private viewThreadId(): string | null {
    const attachment = this.sessions.viewAttachment;
    if (attachment.detached) return null;
    return attachment.expectedThreadId ?? normalizeThreadId(this.host.getState().currentThreadId);
  }

  /** getRandomValues 在非 HTTPS 的远程工作台也可用。 */
  private newThreadId(): string {
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
    return 'sess_' + Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  }

  /**
   * 取当前视图正在跑的回合。
   *
   * 先按同步视图身份查找，再按发起回合时记录的键兜底；兜底只能用于同一代视图。
   * 点「新建」会推进代数，旧回合继续后台执行，但不能把新视图判定为忙碌。
   * @returns 回合登记项；当前视图空闲为 undefined。
   */
  private runForView(): ComposerRun | undefined {
    const threadId = this.viewThreadId();
    if (threadId !== null) {
      const byThreadId = this.runs.get(threadId);
      if (byThreadId !== undefined) return byThreadId;
    }
    if (this.newRunKey === null) return undefined;
    const pending = this.runs.get(this.newRunKey);
    if (pending === undefined) return undefined;
    return pending.epoch === this.sessions.viewAttachment.epoch() ? pending : undefined;
  }

  /**
   * 把「忙碌态」与「流式归属」同步进 App 状态（唯一的写入点，避免多处各改一半）。
   *
   * - `busy`：当前视图那个回合在不在跑（别的会话在跑不算）；
   * - `streamOwnedByView`：当前视图有在跑回合；增量的会话归属由 ViewAttachment 单独校验。
   * @returns 无
   */
  private syncRunState(): void {
    const viewRun = this.runForView();
    const remoteBusy = this.sessions.hasRemoteBusy();
    const ownedByView = viewRun !== undefined || remoteBusy;
    this.host.patch({
      busy: viewRun !== undefined || remoteBusy,
      streamOwnedByView: ownedByView,
    });
  }

  /**
   * 队列模式协作件（App 组装队列坞视图时读取/操作它）。
   * @returns 队列控制器
   */
  public get chatQueue(): ChatQueueController {
    return this.queueController;
  }

  /**
   * 按失败原因给出**可执行**的下一步建议（静态纯函数，便于单测）。
   *
   * 分类**结构化**（2026-11-18 硬编码清理批次）：`RpcError.kind` / `status` / `code` 驱动，
   * 不再匹配翻译后的文案——en 词条变化不再让提示静默失效（与批次 C 的 `includes('重启')`
   * 同类缺陷）。后端桥接等待超时（`SERVER_WAIT_TIMEOUT_CODE` = -32002，协议面）单列：
   * 回合可能仍在后台继续，绝不能把用户引向「换模型 / 查 Key」。
   * @param error 抛出值（RpcError 优先分类；字符串/旧 Error 走文案兜底）。
   * @returns 追加在系统提示末尾的建议句（含前导句号）。
   */
  public static failureHint(error: unknown): string {
    const kind = RpcError.kindOf(error);
    if (kind === 'network') {
      return t('。服务端不可达：请确认本地服务正在运行（或检查网络/代理设置），恢复后重新发送即可。');
    }
    if (kind === 'auth') {
      return t('。请按页面顶部的授权提示重新建立会话，或用服务端新输出的一次性地址重新打开后再试。');
    }
    const rpcError = error instanceof RpcError ? error : undefined;
    if (rpcError?.category === 'authentication') {
      return t('。请按页面顶部的授权提示重新建立会话，或用服务端新输出的一次性地址重新打开后再试。');
    }
    if (rpcError?.category === 'cancellation' || rpcError?.appCode === 'aborted') {
      return t('。');
    }
    // 调用方参数问题（JSON-RPC 标准 Invalid params，后端域模块「X 需要 Y / 未找到 X / 拒绝」
    // 形态）：错误信息本身已说明缺什么——换模型/查 Key 都是误导（2026-11-19 遗留清偿）。
    if (
      rpcError !== undefined &&
      (rpcError.category === 'validation' || rpcError.code === INVALID_PARAMS_CODE)
    ) {
      return t('。请求未满足服务端要求（属调用参数问题）：请按上方错误信息修正后重试，无需切换模型或检查 Key。');
    }
    if (
      (rpcError !== undefined &&
        (rpcError.appCode === 'timeout' ||
          rpcError.code === SERVER_WAIT_TIMEOUT_CODE ||
          rpcError.category === 'availability')) ||
      (kind === 'http-status' && (error as RpcError).status !== undefined && (error as RpcError).status! >= 500)
    ) {
      return t('。服务端等待超时，回合可能仍在后台继续；可稍候重新打开该会话查看结果，或点「停止」后再发一次。');
    }
    // 非结构化兜底（旧客户端 / 非 rpc() 抛出）：按文案识别中止；其余给通用建议。
    const message = errorMessageOf(error);
    if (/中止|abort/i.test(message)) {
      return t('。');
    }
    if (/HTTP 5\d\d/.test(message)) {
      return t('。服务端等待超时，回合可能仍在后台继续；可稍候重新打开该会话查看结果，或点「停止」后再发一次。');
    }
    return t('。可尝试切换模型或检查 API Key。');
  }

  /**
   * 发送入口（聊天模式分流，2026-10-31）：
   *
   * - 空闲：若有排队项则先入队并按队列顺序发送（FIFO，保证排队语义一致）；否则直接开跑；
   * - 在飞 + 队列模式：入队，等当前任务结束后自动逐条发送；
   * - 在飞 + 插话模式：交给服务端按相关性分流（并入当前回合 / 中断并转新任务）。
   * @param prompt 用户输入
   * @param images 图片/视频等图像附件
   * @param files 文件附件
   * @returns 无
   */
  public async send(
    prompt: string,
    images: ImageAttachment[],
    files: FileAttachment[],
  ): Promise<void> {
    // busy 覆盖两种在跑：**当前视图**的本地回合与打开「正在运行」会话时的远端回合。
    // 别的会话在跑不在判定内——新开会话可以并行（2026-11-29，见 runs 字段注释）。
    if (this.runForView() !== undefined || this.sessions.hasRemoteBusy()) {
      // 在跑回合里再发：按设置的模式处理（此前一律退化为 steering，队列模式无入口）。
      if (this.host.getState().chatMode === 'steer') {
        await this.interject(prompt, images, files);
        return;
      }
      this.queueController.enqueue(prompt, images, files, false);
      return;
    }
    // 空闲：已有排队（含「停止」后暂停的）就按队列顺序来，不插队直接开跑。
    if (this.queueController.hasPending()) {
      // 新消息 = 用户重新开工：恢复暂停并先发队首（FIFO），本条排到队尾。
      this.queueController.resume();
      this.queueController.enqueue(prompt, images, files, false);
      return;
    }
    await this.runRound(prompt, images, files);
  }

  /**
   * 跑一个真实回合：标注 busy、调用后端、补 finalText 兜底事件、错误写回流 + toast。
   *
   * 与 `send` 拆开的原因：`send` 只做「该不该现在发 / 发哪一条」的路由，`runRound` 才是
   * 一回合的执行体。队列续发、插话打断都复用同一个执行体，避免两条发送路径行为漂移。
   * @param prompt 用户输入
   * @param images 图片附件
   * @param files 文件附件
   * @returns 无
   */
  private async runRound(
    prompt: string,
    images: ImageAttachment[],
    files: FileAttachment[],
  ): Promise<void> {
    // 空串不是会话 id；新任务在执行前分配独立身份。
    const currentThreadId = this.viewThreadId();
    // 内核支持 resume 空存档：执行前确定 id，事件、停止与并发会话始终有明确归属。
    const threadId = currentThreadId ?? this.newThreadId();
    const params: {
      threadId?: string;
      prompt: string;
      images?: ImageAttachment[];
      files?: FileAttachment[];
    } = { threadId, prompt };
    if (images.length > 0) params.images = images;
    if (files.length > 0) params.files = files;
    // 同一会话不得并出第二个回合（服务端也会以 session_running 拒绝）：并发的两个回合会
    // 各自 hydrate、回合末互相覆盖写。别的会话在跑不算——那正是并行要放行的情形。
    if (this.runForView() !== undefined) {
      this.services.toast(t('正在生成，请稍候再发送'), 'info');
      this.queueController.enqueue(prompt, images, files, true);
      return;
    }
    // 始终以确定的会话 id 登记本回合。
    const key = threadId;
    if (currentThreadId === null) this.newRunKey = key;
    // 记下"这一回合属于哪个视图"：用户若在回合进行中点「+ 新建」或切走，代数会变，
    // 收尾就不得把旧会话拽回视图（真机实测："新建会话无反应"就是这个原因）。
    // 视图状态对象归 SessionController 所有（摘 / 挂同源，避免两处各改一半），这里只借代数比对。
    const previousEpoch = this.sessions.viewAttachment.epoch();
    const epoch = this.sessions.viewAttachment.attach(threadId);
    this.queueController.onRoundStarted(previousEpoch, epoch, currentThreadId);
    this.host.patch({ currentThreadId: threadId });
    const run: ComposerRun = {
      key,
      threadId,
      epoch,
      abortRequested: false,
      abortNoted: false,
      waitAbort: new AbortController(),
    };
    this.runs.set(key, run);
    // 即时任务卡（设计 §4.3 T0）：同步落本地占位卡 + 清上一轮失败/结果态；服务端 user 事件到达后由真实事件接管。
    this.host.patch({
      pendingPrompt: {
        text: prompt,
        images: images.length,
        files: files.map((f) => f.name),
        at: Date.now(),
        phase: PENDING_PHASE.SUBMITTING,
      },
      outcome: null,
      failure: null,
      stopPending: false,
      loadError: null,
    });
    // 新回合：开一份干净的流式缓冲（上一个回合的残留在 flushStream/discard 时已释放）。
    // 只在没有别的回合在跑时清空/开缓冲：并行时清空会把另一个会话正在展示的正文抹掉。
    if (this.runs.size === 1) {
      this.sessions.streamPhase('open');
      this.host.patch({ streamText: '', finalizedStreamText: '' });
    }
    this.syncRunState();
    this.host.patch({ activeTool: null });
    void desktopBridge()?.setProgress?.(2);
    try {
      const res = await this.startRound(params, run);
      // 将旧客户端兼容路径中尚未绑定的待发项归入该会话。
      this.queueController.bindDraft(run.epoch, res.threadId);
      // 用户已中止：即使后端以正常响应收尾（取消在飞请求后的回落），也不再补最终文本，
      // 统一走 finally 的中止收口，避免「停了又冒出一条回复」。
      if (run.abortRequested) return;
      // 视图在这一回合期间被换掉（按了「新建」/ 切了别的会话）：内容（currentThreadId /
      // 会话列表 / hash / 最终文本）一律不写——那属于用户已经离开的视图。
      if (this.sessions.viewAttachment.epoch() !== run.epoch) return;
      this.applySuccess(res, prompt, files);
    } catch (e) {
      // 用户主动中断已由 stop() 即时收口（含「已中止」提示），此处不再重复报错。
      // 视图已换掉时也不写错误提示：那条报错属于用户已离开的回合，写进去只会让新视图莫名多出一条 system 事件。
      if (!run.abortRequested && run.waitAbort?.signal.aborted !== true && this.sessions.viewAttachment.epoch() === run.epoch) {
        const msg = (e as Error).message || t('未知错误');
        const { failure, outcome } = this.taskFailureOf(run, e, prompt, images, files);
        // 错误不再弹窗阻断，而是写进对话流作为 system 提示 + toast，页面保持可用。
        this.services.toast(t('运行失败：{msg}', { msg }), 'err');
        this.host.patch((s) => ({
          events: [...s.events, this.systemNote(t('运行失败：{msg}{hint}', { msg, hint: ComposerController.failureHint(e) }))],
          pendingPrompt: s.pendingPrompt === null ? null : { ...s.pendingPrompt, phase: PENDING_PHASE.FAILED },
          failure,
          outcome,
        }));
      }
    } finally {
      const aborted = run.abortRequested;
      if (this.runs.get(run.key) === run) this.runs.delete(run.key);
      if (this.newRunKey === run.key) this.newRunKey = null;
      // 无论正常结束、失败还是中止，都在此重算忙碌态（并行：别的会话在跑时本视图仍可能是空闲）。
      // 只收口**当前视图**那一回合：后台会话收尾不得把正在看的会话的清成空闲。
      const ownsView = this.sessions.viewAttachment.epoch() === run.epoch;
      this.syncRunState();
      if (ownsView) this.settleView(aborted, run);
      if (aborted) this.settleStopped();
      // 队列模式：本回合结束后立刻续发下一条（暂停态 / 别的会话的项不发；
      // 只在收口的是当前视图时续发，后台会话结束不替当前视图开跑）。
      if (ownsView) this.queueController.drain();
    }
  }

  /**
   * 把失败/未知归因为任务级回执（设计 §6.1 / §6.2）。
   * @param run 收口的回合
   * @param error 抛出错
   * @param prompt 原始提交文本
   * @param images 原始图片附件（提交级失败的重试要原样重发）
   * @param files 原始文件附件（同上）
   * @returns 回执、结果形态（canceled/interrupted/unknown/failed 与服务端状态对齐 §6.1）
   */
  private taskFailureOf(
    run: ComposerRun,
    error: unknown,
    prompt: string,
    images: readonly ImageAttachment[],
    files: readonly FileAttachment[],
  ): { failure: TaskFailure; outcome: TaskOutcome } {
    const msg = (error as Error).message || t('未知错误');
    const terminal = run.terminal;
    const state = terminal?.state;
    const effect = terminal?.error?.effect;
    const transient = RequestPolicy.isTransientFailure(error);
    const unknown =
      state === OPERATION_VIEW_STATES.needsReconciliation ||
      (run.operationId !== undefined && state === undefined && transient);
    // 附件原样进回执：提交级失败的重试 send() 要带上（不丢图/文件）。
    const attachments = {
      ...(images.length > 0 ? { images: [...images] } : {}),
      ...(files.length > 0 ? { files: [...files] } : {}),
    };
    if (unknown) {
      return {
        failure: {
          scope: 'turn',
          unknown: true,
          message: t('结果未知：任务可能仍在后台继续，或已产生副作用'),
          detail: msg,
          retryable: false,
          ...(run.operationId === undefined ? {} : { operationId: run.operationId }),
          prompt,
          ...attachments,
          at: Date.now(),
        },
        outcome: 'unknown',
      };
    }
    const retryable =
      state === OPERATION_VIEW_STATES.interrupted
        ? true
        : state === OPERATION_VIEW_STATES.failed
          ? effect === 'none'
          : run.operationId === undefined;
    // 服务端状态对齐 §6.1 的胶囊专名：canceled/interrupted 不落「运行失败」。
    const outcome: TaskOutcome =
      state === OPERATION_VIEW_STATES.canceled
        ? 'canceled'
        : state === OPERATION_VIEW_STATES.interrupted
          ? 'interrupted'
          : 'failed';
    return {
      failure: {
        scope: run.operationId === undefined ? 'submit' : 'turn',
        message: msg,
        detail: errorMessageOf(error),
        retryable,
        ...(run.operationId === undefined ? {} : { operationId: run.operationId }),
        prompt,
        ...attachments,
        at: Date.now(),
      },
      outcome,
    };
  }

  /** 清理停止确认定时器（收尾/重试/退出时调用）。 */
  private clearStopTimer(): void {
    if (this.stopTimer !== null) {
      clearTimeout(this.stopTimer);
      this.stopTimer = null;
    }
  }

  /** 卸载清理：8s 停止确认超时不得在控制器销毁后继续 patch 状态。 */
  public dispose(): void {
    this.clearStopTimer();
  }

  /** 进入「正在停止」：8s 未到终态转结果未知（设计 R8），不悄悄假称已停止。 */
  private beginStopping(): void {
    this.clearStopTimer();
    this.stopTimer = setTimeout(() => {
      this.stopTimer = null;
      if (!this.host.getState().stopPending) return;
      const f = this.host.getState().failure;
      // 原话回执：编辑后重发要从这里拿内容（failure.prompt 缺位时退回末条用户消息）。
      const prompt = f?.prompt ?? this.lastUserMessage()?.text ?? '';
      this.host.patch({
        stopPending: false,
        outcome: 'unknown',
        failure: {
          scope: 'turn',
          unknown: true,
          message: t('结果未知：停止尚未得到确认，任务可能已停止或仍在继续'),
          detail: t('停止请求超时（8 秒）'),
          retryable: false,
          ...(f?.operationId === undefined ? {} : { operationId: f.operationId }),
          ...(prompt === '' ? {} : { prompt }),
          at: Date.now(),
        },
      });
    }, 8_000);
    this.host.patch({ stopPending: true });
  }

  /** 停止收尾：清除「正在停止」，写入已停止/结果未知。 */
  private settleStopped(): void {
    this.clearStopTimer();
    if (!this.host.getState().stopPending) return;
    this.host.patch((s) => ({
      stopPending: false,
      outcome: s.outcome === 'unknown' ? 'unknown' : 'stopped',
    }));
  }

  /**
   * 提交持久化操作并等待终态快照。请求断开不等于任务取消；终态未知时明确提示去查询操作，
   * 不把网络错误伪装成模型失败。旧后端没有 operations.start 时仅在明确 method_not_found 才走兼容路径。
   */
  private async startRound(
    params: { threadId?: string; prompt: string; images?: ImageAttachment[]; files?: FileAttachment[] },
    run: ComposerRun,
  ): Promise<TurnRunResult> {
    const operations = this.operations();
    if (typeof run.threadId !== 'string' || typeof this.services.api.operations?.startTurn !== 'function') {
      return this.services.api.threads.runTurn(params);
    }
    // 同一逻辑提交（线程 + 内容摘要）在未决期间复用同一个幂等键：请求响应丢失后重发命中同一操作。
    const { key } = OperationKey.reserve(
      `turn:${run.threadId}`,
      OperationKey.fingerprintOf({ prompt: params.prompt, images: params.images ?? [], files: params.files ?? [] }),
    );
    run.operationKey = key;
    let submitted: OperationView;
    try {
      // 不把等待信号的取消传给 start 请求：用户点停止不等于服务端未受理；先拿到回执再取消操作。
      submitted = await this.services.api.operations.startTurn(params, key);
    } catch (error) {
      if (error instanceof RpcError && error.kind === 'rpc-error' && error.code === -32601) {
        OperationKey.release(key);
        return this.services.api.threads.runTurn(params);
      }
      // 结果未知（断连/超时/进程崩溃）时保留键：用户重发相同内容将复用该键，不会重复执行。
      if (!RequestPolicy.isTransientFailure(error)) OperationKey.release(key);
      throw error;
    }
    run.operationId = submitted.id;
    OperationKey.bind(key, submitted.id);
    operations?.track(submitted.id);
    operations?.apply(submitted);
    return this.awaitOperation(submitted.id, run);
  }

  /**
   * 等待操作终态：优先用 OperationStore 的实时通知/恢复等待；
   * 旧测试/旧宿主没有注入 store 时，以有界退避轮询持久快照。
   * 瞬时故障只影响等待，不把已提交任务报告成失败；鉴权/4xx/协议错误立即停止，由用户重新查询。
   * run.waitAbort 只结束等待，不取消已提交操作（取消只经 stop 的显式意图）。
   */
  private async awaitOperation(operationId: string, run: ComposerRun): Promise<TurnRunResult> {
    const signal = run.waitAbort?.signal;
    // 回执前用户已点停止：拿到 operationId 后立刻按它发取消，不依赖 start 请求的中止语义。
    if (run.cancelPending === true || run.abortRequested) {
      run.cancelPending = false;
      const known = this.operations()?.get(operationId);
      this.requestOperationCancel(operationId, known?.version);
    }
    const store = this.operations();
    let terminal: OperationView | undefined;
    if (store !== undefined) {
      store.track(operationId);
      try {
        terminal = await store.waitForTerminal(operationId, signal);
      } catch (error) {
        if (signal?.aborted) throw new Error(t('已中止（用户中断）。'));
        throw error;
      }
    } else {
      terminal = await this.pollOperation(operationId, signal);
    }
    // 用户已中止但等待先被终态解除：仍按中止收口（不再补最终正文）。
    if (run.abortRequested || signal?.aborted) throw new Error(t('已中止（用户中断）。'));
    return this.outcomeOf(terminal, run);
  }

  private outcomeOf(operation: OperationView, run?: ComposerRun): TurnRunResult {
    if (run !== undefined) run.terminal = operation;
    // 观察到终态即释放幂等登记（含没有注入 OperationStore 的兼容轮询路径），下一回合用新键。
    OperationKey.settle(operation.id);
    if (operation.state === OPERATION_VIEW_STATES.succeeded) {
      const result = operation.result as Partial<TurnRunResult> | undefined;
      if (result !== undefined && typeof result === 'object' && typeof result.threadId === 'string') return result as TurnRunResult;
      throw new Error(t('操作成功但缺少回合结果'));
    }
    if (operation.state === OPERATION_VIEW_STATES.needsReconciliation) {
      throw new Error(t('结果未知：任务可能仍在后台继续，或已产生副作用'));
    }
    if (operation.state === OPERATION_VIEW_STATES.interrupted) {
      throw new Error(operation.error?.message ?? t('已中断'));
    }
    if (operation.state === OPERATION_VIEW_STATES.canceled) {
      throw new Error(operation.error?.message ?? t('已取消'));
    }
    throw new Error(operation.error?.message ?? t('操作未完成：{state}', { state: operation.state }));
  }

  /**
   * 兼容旧测试/旧宿主：没有 OperationStore 时，按操作 ID 查询 ≥10s 内有界退避的持久快照。
   * 被用户停止（waitAbort）或不可重试错误时停止；网络故障不伪装成操作失败。
   */
  private async pollOperation(operationId: string, signal: AbortSignal | undefined): Promise<OperationView> {
    let operation: OperationView | undefined;
    let delay = 300;
    for (;;) {
      if (operation !== undefined) {
        this.operations()?.apply(operation);
        if (this.isTerminalState(operation.state)) return operation;
      }
      if (signal?.aborted) throw new Error(t('已中止（用户中断）。'));
      try {
        operation = await this.services.api.operations.get(
          operationId,
          signal === undefined ? {} : { signal },
        );
        delay = 300;
      } catch (error) {
        if (signal?.aborted) throw new Error(t('已中止（用户中断）。'));
        if (!RequestPolicy.isTransientFailure(error)) throw error;
        delay = Math.min(5_000, delay * 2);
      }
      if (operation !== undefined && this.isTerminalState(operation.state)) continue;
      await this.sleepForOperation(delay, signal);
    }
  }

  /**
   * 显式取消已提交操作：优先经 OperationStore 持久取消意图（刷新/断线后仍会续送）；
   * 没有 store 的旧测试/宿主直接发 cancel。等待信号只用于取消请求本身，不影响服务端执行。
   */
  private requestOperationCancel(operationId: string, expectedVersion?: number): void {
    const store = this.operations();
    if (store !== undefined) {
      void store.cancel(operationId).catch(() => { /* 失败不回滚为已取消，服务端事实为准 */ });
      return;
    }
    void this.services.api.operations.cancel(
      operationId,
      expectedVersion,
    ).catch(() => {});
  }

  /** 等待下一次查询或用户停止（中止等待不等于取消已提交操作）。 */
  private sleepForOperation(ms: number, signal: AbortSignal | undefined): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error(t('已中止（用户中断）。')));
        return;
      }
      const onAbort = (): void => {
        clearTimeout(timer);
        reject(new Error(t('已中止（用户中断）。')));
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  private isTerminalState(state: OperationView['state']): boolean {
    return state === OPERATION_VIEW_STATES.succeeded || state === OPERATION_VIEW_STATES.failed || state === OPERATION_VIEW_STATES.canceled
      || state === OPERATION_VIEW_STATES.interrupted || state === OPERATION_VIEW_STATES.needsReconciliation;
  }

  private operations(): OperationStore | undefined {
    return this.services.operations;
  }

  /**
   * 插话模式：把在跑回合里的新消息交给服务端分流。
   *
   * 相关 ⇒ 服务端入 steering 队列（步边界注入，附件一起带）；无关 ⇒ 服务端立即取消当前回合，
   * 本条内容插到队首，由 `runRound` 收尾后的队列续发作为新任务发出。
   * 服务端不可用（旧版本 / 瞬时错误）时回退到旧 steering 通道，最差也只是排队，绝不丢消息。
   * @param prompt 文本
   * @param images 图像附件
   * @param files 文件附件
   * @returns 无
   */
  private async interject(
    prompt: string,
    images: ImageAttachment[],
    files: FileAttachment[],
  ): Promise<void> {
    if (prompt.trim() === '' && images.length + files.length === 0) return;
    const originalRun = this.runForView();
    const threadId = originalRun?.threadId ?? this.viewThreadId();
    if (threadId === null) {
      this.queueController.enqueue(prompt, images, files, false);
      return;
    }
    const owner = { threadId, draftEpoch: this.sessions.viewAttachment.epoch() };
    let result: InterjectResult;
    try {
      result = await this.services.api.threads.interjectTurn({ threadId, prompt, images, files });
    } catch {
      // RPC 不可用：回退到旧 steering（只做并入；失败就排队，等本回合结束后再发）。
      const steered = await this.services.api
        .threads.steerTurn(threadId, prompt, images, files)
        .then((r) => r.ok === true)
        .catch(() => false);
      if (steered) this.services.toast(t('已并入当前任务，下一步生效'), 'info');
      else this.queueController.enqueue(prompt, images, files, false, owner);
      return;
    }
    if (result.ok && result.action === INTERJECT_ACTION.steered) {
      // 持久回执（A10）：结果不只活在 toast 里——写一条 system 旁白进对话流，
      // 用户回看本轮时能看到「这条插话发生了什么」。视图已切走则不写（避免污染新视图）。
      if (this.sessions.viewAttachment.epoch() === owner.draftEpoch) {
        this.host.patch((s) => ({ events: [...s.events, this.systemNote(t('插话已并入当前任务，下一步生效。'))] }));
      }
      this.services.toast(t('已并入当前任务，下一步生效'), 'info');
      return;
    }
    if (result.ok && result.action === INTERJECT_ACTION.interrupted) {
      // 服务端已取消当前回合：收尾按「用户中断」处理（写系统提示、不报错误），
      // 本条内容插到队首，等 runRound 的 finally 续发成新任务。
      if (originalRun !== undefined) {
        originalRun.abortRequested = true;
        originalRun.waitAbort?.abort();
      }
      this.queueController.enqueue(prompt, images, files, true, owner);
      if (this.sessions.viewAttachment.epoch() === owner.draftEpoch) {
        this.host.patch((s) => ({
          events: [...s.events, this.systemNote(t('检测到新任务：当前任务已中断，插话将作为新任务开始。'))],
        }));
        this.services.toast(t('检测到新任务，已中断当前任务并转入新任务'), 'info');
      }
      return;
    }
    // 会话刚好结束（session_not_running）或服务端拒绝：直接排队，由收尾逻辑续发。
    this.queueController.enqueue(prompt, images, files, false, owner);
  }

  /**
   * 回合成功收尾：落 sessionId、刷会话列表、补 finalText、收口流式缓冲、桌面通知。
   * @param res 后端回合结果。
   * @param prompt 用户输入（用于新会话标签）。
   * @param files 文件附件（无 prompt 时用首个附件名作标签）。
   * @returns 无
   */
  private applySuccess(res: TurnRunResult, prompt: string, files: FileAttachment[]): void {
    if (res.threadId) {
      this.host.patch({ currentThreadId: res.threadId });
      try {
        void this.sessions.modes.flush(res.threadId);
      } catch {
        /* 模式落盘失败不影响回合 */
      }
      this.host.patch((s) => {
        if (s.sessions.some((x) => x.id === res.threadId)) return s;
        const next = [{ id: res.threadId, label: prompt || files[0]?.name || '' }, ...s.sessions];
        return { sessions: next };
      });
      void this.sessions.refreshSessions();
      this.services.navigate({ threadId: res.threadId });
    }
    this.host.patch({ pendingPrompt: null, failure: null, stopPending: false, outcome: 'completed' });
    this.host.patch((s) => ({ events: this.services.reducers.appendFinalText(s.events, res.finalText) }));
    this.host.patch((s) =>
      s.streamText === '' ? {} : { streamText: '', finalizedStreamText: s.streamText },
    );
    notifyDesktop({
      title: t('回合完成'),
      body: t('Agent 已完成本轮任务。'),
      ...(res.threadId ? { sessionId: res.threadId } : {}),
    });
  }

  /**
   * 中断在跑回合：**立即**停掉本地 UI（清忙碌与流式残留 + 写「已中止」），再通知后端取消在飞请求。
   * 立即收口是必要的：后端取消需要一次往返，若等回执，流式卡片会继续「生成中」直到响应回来。
   * @returns 无返回值。
   */
  public stop(): void {
    const threadId = this.viewThreadId();
    const viewRun = this.runForView();
    if (viewRun === undefined) {
      // 打开「正在运行」的会话（loadThread 置 busy）时，跑着的回合不是本页面发起的：没有本地
      // runRound 可收口，但不能就此吞掉停止——降级为「立即收口本地 UI + 通知后端取消」，
      // 否则停止按钮点了没反应、发送还会并出第二个回合（2026-11-17 全面 review）。
      if (!this.sessions.hasRemoteBusy() || threadId === null) return;
      // 登记先清：否则随后的本地回合会被远端收尾检测误伤（busy 被清 ⇒ 增量被丢弃）。
      this.sessions.clearRemoteBusy();
      this.queueController.pauseIfPending(threadId);
      this.host.patch({ busy: false, streamOwnedByView: false });
      this.settleView(true, null);
      this.beginStopping();
      // 只有确认（resolve）才收口为「已停止」；请求被拒（网络断等）不收口，
      // 留给 8s 超时转「结果未知」——取消失败不得静默假称成功（设计 A11）。
      void this.services.api.threads
        .abortTurn(threadId)
        .then(() => this.settleStopped())
        .catch(() => {});
      return;
    }
    if (viewRun.abortRequested) return;
    // 「停止」要停的是**这一串**：队列里还有待发项时一并暂停，避免回合收尾时自动续发，
    // 让用户看到「刚停下又自己跑起来」。恢复入口在队列坞（继续）。
    // abortRequested 必须置位：runRound 的成功/失败分支据此静默，迟到收尾不再补正文或报错。
    // 只停**当前视图**这一回合：并行会话里别的回合不受影响（服务端 abortTurn 带 threadId）。
    viewRun.abortRequested = true;
    viewRun.waitAbort?.abort();
    if (viewRun.operationId !== undefined) {
      const operation = this.operations()?.get(viewRun.operationId);
      this.requestOperationCancel(viewRun.operationId, operation?.version);
    } else {
      viewRun.cancelPending = true;
    }
    this.queueController.pauseIfPending(threadId);
    // 立即从登记表摘除：停止按钮要马上变回「发送」，不能等 RPC 往返收尾。
    this.runs.delete(viewRun.key);
    if (this.newRunKey === viewRun.key) this.newRunKey = null;
    this.syncRunState();
    this.settleView(true, viewRun);
    this.beginStopping();
    // 带上当前 threadId：服务端允许多回合并行，不带 id 会退化成「取消全部在跑回合」
    // （2026-09-22 修：此前不带 id，并发会话下会误停别的会话）。
    void this.services.api
      .threads.abortTurn(viewRun.threadId)
      .catch(() => {});
  }

  /**
   * 远端回合（打开在跑会话）收尾后的队列续发入口：由组合根接到
   * `SessionController.onRemoteBusyCleared`，与本地回合 finally 的 drain 同一口径。
   * @returns 无
   */
  public queueDrain(): void {
    this.queueController.drain();
  }

  /**
   * Whether this view owns an in-flight local turn for the session. Terminal
   * refreshes must not replace the view out from under that turn while its
   * waiter is settling and draining the queue.
   */
  public hasActiveRunFor(sessionId: string): boolean {
    return [...this.runs.values()].some((run) => run.threadId === sessionId && !run.abortRequested);
  }

  /**
   * 回合收尾的**视图面**：定稿半截正文、清活动工具/实时输入，中止时补写一条系统提示
   * （幂等，stop 与 finally 共用）。忙碌态不在这里写——它由 {@link syncRunState} 按登记表算。
   * @param aborted 本次收尾是否因用户中止
   * @param run 收口的回合（null = 远端回合的降级收口）
   * @returns 无
   */
  private settleView(aborted: boolean, run: ComposerRun | null): void {
    // 先收尾流式节流器：把缓冲区里最后一段增量刷进 streamText，再释放（否则最后一段会丢，
    // 且「停止」之后迟到增量可能重新点亮流式卡片）。必须在下面的 patch 之前调用——那个 patch
    // 会读 s.streamText 把它定稿。
    this.sessions.streamPhase('flush');
    const alreadyNoted = run !== null && run.abortNoted;
    if (aborted && !alreadyNoted) {
      if (run !== null) run.abortNoted = true;
      this.host.patch((s) => ({ events: [...s.events, this.systemNote(t('已中止（用户中断）。'))] }));
    }
    this.host.patch((s) => ({
      activeTool: null,
      liveInputs: [],
      // 失败收尾保留占位卡（catch 里已把 phase 写成 FAILED）：左栏「未开始 · 发送失败」
      // 占位行与中栏失败块都依赖它；成功 / 中止（failure 为 null）才清——真实行接管。
      // 此前无条件清 null，会把 catch 刚写的 FAILED 覆盖掉（同一同步批次后者赢），
      // 「发送失败」占位行从未真正显示过。
      pendingPrompt: s.failure === null ? null : s.pendingPrompt,
      // 已流出的半截正文收口为「已定稿」（避免它再被当成流式内容重播），并清空流式缓冲。
      finalizedStreamText: s.streamText === '' ? s.finalizedStreamText : s.streamText,
      streamText: '',
    }));
    void desktopBridge()?.setProgress?.(-1);
    // 回合收尾刷新一次会话列表：中栏「已完成，用时 …」依赖服务端 activeMs；正常路径在
    // runTurn 返回时也会刷，但中止/失败路径没有，计数器会停在旧值。best-effort，不阻塞收尾。
    void this.sessions.refreshSessions();
  }

  /**
   * 重生成：先请**服务端**回退到末条用户消息（截断其后的事件与工具结果），再复用既有提交通路重发。
   *
   * 为什么必须等服务端回退成功再重发：只截断视图层时，服务端存档里的旧一轮仍在，重跑等于
   * 「接着旧答案再来一轮」（且刷新页面旧回答会复活）。回退失败时**不发**——宁可不动，也不制造
   * 「看着像重生成、实际是追加」的假象。
   * @returns 异步完成
   */
  public async regenerate(): Promise<void> {
    if (this.runForView() !== undefined || this.sessions.hasRemoteBusy()) {
      this.services.toast(t('正在生成，请先停止后再重生成'), 'info');
      return;
    }
    const last = this.lastUserMessage();
    if (last === null || last.text.trim() === '') {
      this.services.toast(t('没有可重生成的用户消息'), 'info');
      return;
    }
    const threadId = this.host.getState().currentThreadId;
    if (threadId !== null) {
      const outcome = await this.services.api
        .threads.rewindThread(threadId, last.id)
        .catch((e: unknown) => ({ ok: false, error: (e as Error).message || t('未知错误') }));
      if (!outcome.ok) {
        this.services.toast(t('重生成失败（服务端未回退）：{reason}', { reason: outcome.error ?? t('未知原因') }), 'err');
        return;
      }
    }
    this.rewindTo(last.index);
    // 直接走执行体（不经 send）：此时队列里可能还有排队项，重生成不该被当成"又排一条"。
    await this.runRound(last.text, [], []);
  }

  /**
   * 把一段文本**填进输入框**（不发送），并聚焦，等用户改完自己回车。
   *
   * 用途：中栏空态的「快速开始」示例任务（2026-10-08 易用性轮）。为什么是"填入"而不是
   * "直接发送"：入门示例是**给人改的模板**（"读一下 README.md" 里的文件名通常要换成自己的），
   * 而且直接发送会**立刻消耗真实额度**——第一次点按钮就花钱，对客户是惊吓不是引导。
   *
   * 与 `editLastUser` 共用同一条回填通道（`composerSeed` + 单调 `nonce`）：nonce 递增保证
   * 「连续点同一个示例两次」也能各自触发一次回填（否则第二次文本与上次相同，Composer 不会响应）。
   * @param text 要填入输入框的文本
   * @returns 无
   */
  public seedDraft(
    text: string,
    opts?: {
      readonly append?: boolean;
      readonly attachments?: readonly AttachmentDraft[];
    },
  ): void {
    const trimmed = text.trim();
    const seedAttachments = opts?.attachments;
    if (trimmed === '' && (seedAttachments === undefined || seedAttachments.length === 0)) {
      // fail-closed：空文本且无附件不写状态（否则用户看到"点了没反应"，却查不出原因）。
      this.services.toast(t('示例内容为空，已忽略'), 'err');
      return;
    }
    this.host.patch((s) => ({
      // 仅起点示例（显式传 append）在已有草稿时追加；引用 / 编辑重发 / 从此处重开
      // 都走**替换**——回填的是"要发送的原文"，拼在旧草稿后面会发出拼凑内容。
      composerSeed: {
        text: trimmed,
        nonce: (s.composerSeed?.nonce ?? 0) + 1,
        ...(opts?.append === true ? { append: true } : {}),
        ...(seedAttachments === undefined ? {} : { attachments: [...seedAttachments] }),
      },
    }));
  }

  /**
   * 引用追问（2026-11-17 粘性批次）：把任意一条 user / assistant 消息以 Markdown 引用块
   * 填回输入框，用户在引用下面直接补问题发送——模型天然能从 blockquote 分辨「哪段是历史、
   * 哪段是新问题」。与编辑重发共用 seedDraft 回填通道，零新 RPC。
   * @param ev 被引用的消息事件
   * @returns 无
   */
  public quoteMessage(ev: ThreadEvent): void {
    const quote = MessageQuote.compose(EventFields.content(ev));
    if (quote === null) {
      this.services.toast(t('这条消息没有可引用的正文'), 'info');
      return;
    }
    this.seedDraft(quote);
  }

  /**
   * 编辑重发：把末条用户消息填回底部输入框并聚焦，用户改完直接回车即走既有提交通路重发。
   * 不新造 RPC——重发本身完全复用 send（turns.run）。
   * @returns 无
   */
  public editLastUser(): void {
    const last = this.lastUserMessage();
    if (last === null) {
      this.services.toast(t('没有可编辑的用户消息'), 'info');
      return;
    }
    this.host.patch((s) => ({ composerSeed: { text: last.text, nonce: (s.composerSeed?.nonce ?? 0) + 1 } }));
    this.services.toast(t('已填回输入框，编辑后回车重发'), 'info');
  }

  /**
   * 重试本轮（设计 §6.1 / §7.2）：尚无 operationId 的提交失败复用原 start 幂等键重发；
   * 已受理的失败/中断只走 `operations.retry(id)` 生成新操作，绝不用旧终态键重放。
   * @returns 异步完成
   */
  public async retryTask(): Promise<void> {
    const s = this.host.getState();
    const f = s.failure;
    if (f === null || s.busy || s.stopPending === true || !f.retryable) return;
    const prompt = f.prompt ?? '';
    if (f.scope === 'submit' || f.operationId === undefined) {
      this.host.patch({ failure: null, pendingPrompt: null, outcome: null });
      // 复用原 start 幂等键重发：原话 + 原附件原样重投（不丢图/文件）。
      await this.send(prompt, [...(f.images ?? [])], [...(f.files ?? [])]);
      return;
    }
    const ops = this.services.api.operations;
    if (typeof ops?.retry !== 'function') {
      this.services.toast(t('当前服务端不支持重试本轮'), 'err');
      return;
    }
    this.clearStopTimer();
    this.host.patch({ failure: null, outcome: null, stopPending: false });
    try {
      const next = await ops.retry(f.operationId);
      await this.followRetried(next, prompt, [...(f.images ?? [])], [...(f.files ?? [])]);
    } catch (e) {
      const msg = errorMessageOf(e);
      this.host.patch({
        failure: { ...f, message: msg, detail: msg, at: Date.now() },
        outcome: 'failed',
      });
      this.services.toast(t('重试失败：{msg}', { msg }), 'err');
    }
  }

  /**
   * 跟随重试创建的新操作直到终态（与 runRound 同一套收尾口径）。
   * @param op 重试得到的操作快照
   * @param prompt 原提交文本
   * @param images 原图片附件（即时任务卡如实显示附件数）
   * @param files 原文件附件（同上）
   * @returns 异步完成
   */
  private async followRetried(
    op: OperationView,
    prompt: string,
    images: readonly ImageAttachment[] = [],
    files: readonly FileAttachment[] = [],
  ): Promise<void> {
    const threadId = op.sessionId ?? this.viewThreadId() ?? this.newThreadId();
    const epoch = this.sessions.viewAttachment.attach(threadId);
    const run: ComposerRun = {
      key: threadId,
      threadId,
      epoch,
      abortRequested: false,
      abortNoted: false,
      waitAbort: new AbortController(),
      operationId: op.id,
    };
    this.runs.set(threadId, run);
    this.host.patch({
      currentThreadId: threadId,
      // 即时任务卡如实带原附件（turn 级重试不丢图/文件的可见性；submit 级走 send 原路）。
      pendingPrompt: {
        text: prompt,
        images: images.length,
        files: files.map((f) => f.name),
        at: Date.now(),
        phase: PENDING_PHASE.SUBMITTING,
      },
      outcome: null,
      failure: null,
    });
    this.syncRunState();
    try {
      this.operations()?.track(op.id);
      this.operations()?.apply(op);
      const res = await this.awaitOperation(op.id, run);
      if (run.abortRequested) return;
      if (this.sessions.viewAttachment.epoch() !== run.epoch) return;
      this.applySuccess(res, prompt, []);
    } catch (e) {
      if (!run.abortRequested && run.waitAbort?.signal.aborted !== true && this.sessions.viewAttachment.epoch() === run.epoch) {
        const msg = (e as Error).message || t('未知错误');
        // 原附件进回执：二次重试时即时任务卡与重试载荷不丢图/文件（与 runRound 同口径）。
        const { failure, outcome } = this.taskFailureOf(run, e, prompt, images, files);
        this.services.toast(t('运行失败：{msg}', { msg }), 'err');
        this.host.patch((s) => ({
          events: [...s.events, this.systemNote(t('运行失败：{msg}{hint}', { msg, hint: ComposerController.failureHint(e) }))],
          pendingPrompt: s.pendingPrompt === null ? null : { ...s.pendingPrompt, phase: PENDING_PHASE.FAILED },
          failure,
          outcome,
        }));
      }
    } finally {
      const aborted = run.abortRequested;
      if (this.runs.get(run.key) === run) this.runs.delete(run.key);
      this.syncRunState();
      const ownsView = this.sessions.viewAttachment.epoch() === run.epoch;
      if (ownsView) this.settleView(aborted, run);
      if (aborted) this.settleStopped();
      if (ownsView) this.queueController.drain();
    }
  }

  /**
   * 刷新结果未知/待核对状态（设计 §6.1）：只读取最新快照并如实播报，不承诺能收敛为终态。
   * @returns 异步完成
   */
  public async refreshTaskState(): Promise<void> {
    const f = this.host.getState().failure;
    if (f === null) return;
    const id = f.operationId;
    const ops = this.services.api.operations;
    if (id === undefined || typeof ops?.get !== 'function') {
      // 没有回执就没有可读的快照：如实说明，不假称「已读取」。
      this.services.toast(t('当前失败没有可查询的操作回执'), 'info');
      return;
    }
    try {
      const op = await ops.get(id);
      const time = new Date().toLocaleTimeString();
      if (op.state === OPERATION_VIEW_STATES.needsReconciliation) {
        this.host.patch({
          failure: {
            ...f,
            message: t('结果未知 · 仍待核对'),
            detail: t('状态来源：操作回执 · 已重新读取（{time}）；服务端仍待核对', { time }),
            retryable: false,
            at: Date.now(),
          },
          outcome: 'unknown',
        });
        this.services.toast(t('已重新读取最新状态'), 'info');
        return;
      }
      this.services.toast(t('已重新读取最新状态：{state}', { state: op.state }), 'info');
    } catch (e) {
      this.services.toast(t('刷新状态失败：{msg}', { msg: errorMessageOf(e) }), 'err');
    }
  }

  /**
   * 失败后「编辑重发」：把原提交文本与图片/文件附件一并回填到指令台，
   * 由用户确认/修改后再发送（不自动重投、不丢附件）。
   * @returns 无
   */
  public editFailurePrompt(): void {
    const f = this.host.getState().failure;
    if (f === null) return;
    const attachments = AttachmentDraftFactory.fromAttachments(f.images ?? [], f.files ?? []);
    this.seedDraft(f.prompt ?? '', { attachments });
  }

  /**
   * 末条用户消息（重生成 / 编辑重发的共同锚点）。
   * @returns 事件下标、事件 id 与文本；无用户消息时为 null
   */
  private lastUserMessage(): { index: number; id: string; text: string } | null {
    const events = this.host.getState().events;
    for (let i = events.length - 1; i >= 0; i--) {
      const ev = events[i];
      if (ev !== undefined && ev.type === 'user') {
        return { index: i, id: ev.id, text: String((ev.payload?.content as string) ?? '') };
      }
    }
    return null;
  }

  /**
   * 回退到指定事件下标（含）：截断其后的事件与工具结果，并清掉流式残留，使重跑从该点分叉。
   * @param index 保留到的事件下标（含）
   * @returns 无
   */
  private rewindTo(index: number): void {
    const kept = this.host.getState().events.slice(0, index + 1);
    this.host.patch({
      events: kept,
      toolResults: this.pruneToolResults(kept),
      liveInputs: [],
      streamText: '',
      finalizedStreamText: '',
      activeTool: null,
    });
  }

  /**
   * 按保留的事件裁剪工具结果表，避免回退后留下指向已丢弃事件的孤儿结果。
   * @param kept 回退后保留的事件
   * @returns 裁剪后的工具结果表
   */
  private pruneToolResults(kept: ThreadEvent[]): Record<string, ToolResultView> {
    const ids = new Set<string>();
    for (const ev of kept) {
      if (ev.type === 'tool_call') ids.add(EventFields.callId(ev));
    }
    const prev = this.host.getState().toolResults;
    const out: Record<string, ToolResultView> = {};
    for (const id of ids) {
      const view = prev[id];
      if (view !== undefined) out[id] = view;
    }
    return out;
  }

  /**
   * 构造一条 system 事件（用于中断/失败提示写入对话流）。
   * @param content 提示文案
   * @returns 事件对象
   */
  private systemNote(content: string): ThreadEvent {
    return {
      id: 'sys-' + Date.now().toString(36) + '-' + (ComposerController.sysNoteSeq++).toString(36),
      type: 'system',
      timestamp: Date.now(),
      payload: { content },
    };
  }

  /**
   * 切换当前模型并写回配置。
   * @param v 模型标识
   * @returns 无
   */
  public async changeModel(v: string): Promise<void> {
    // 切模型即钳强度（adaptive-reasoning，2026-11-14）：同一厂商不同模型支持的档位不同，
    // 已保存的档位可能越界——只画"该模型不支持"标记会让越界值一直留在配置里、每次请求
    // 都带着（上游报错才暴露）。越界时钳到新模型最近的支持档，并**合并进同一次**
    // config.update（不新增请求窗口）。档位源与 ModelPicker 同口径（effortsFor）。
    //
    // 档位源为空/未知时保留原值不钳制：空串不是合法配置值（内核枚举 fail-closed），
    // 且 closestLevel([]) 会返回 ''（清空用户偏好）。2026-12-18 起任何模型都渲染四档、
    // 强度始终可调；这条守卫只防"服务端突发空集合"的脏数据，不代表隐藏模型强度。
    const state = this.host.getState();
    const efforts = ComposerOptions.effortsFor(v, state.effortsByModel, state.reasoningOptions);
    const clamped =
      efforts === undefined || efforts.length === 0
        ? state.reasoning
        : ComposerOptions.closestLevel(efforts, state.reasoning);
    // 界面补丁与落盘补丁分开：AppState.reasoning 是 string，config 补丁里是枚举联合（含 null）。
    const level = clamped !== state.reasoning ? ConfigEnums.reasoning(clamped) : undefined;
    this.host.patch({ model: v, ...(level === undefined ? {} : { reasoning: level }) });
    const patch: RpcParamsOf[typeof RPC.config.update] = { model: v, ...(level === undefined ? {} : { reasoning: level }) };
    try {
      await this.services.api.config.updateConfig(patch);
      // 生效模型变了：推进配置身份代数，容量等依赖当前模型档位的视图据此重取配额。
      this.host.patch((s) => ({ configEpoch: (s.configEpoch ?? 0) + 1 }));
    } catch (e) {
      this.services.toast(t('切换模型失败：{msg}', { msg: (e as Error).message }), 'err');
    }
  }

  /**
   * 切换推理强度档位并写回配置。
   *
   * 档位字符串来自服务端目录（DTO 上是 `string`），落盘前经 {@link ConfigEnums.reasoning}
   * 收窄到 contracts 枚举：不在七档内的值只更新界面、不写配置（避免把未知档位落盘成坏配置）。
   * @param v 档位
   * @returns 无
   */
  public async changeReasoning(v: string): Promise<void> {
    this.host.patch({ reasoning: v });
    const level = ConfigEnums.reasoning(v);
    if (level === undefined) return;
    try {
      await this.services.api.config.updateConfig({ reasoning: level });
    } catch (e) {
      this.services.toast(t('切换推理强度失败：{msg}', { msg: (e as Error).message }), 'err');
    }
  }

  /**
   * 切换权限等级并写回配置。
   *
   * 同理收窄到 contracts 的审批枚举（未知档位只更新界面、不落盘）。
   * @param v 等级
   * @returns 无
   */
  public async changePermission(v: string): Promise<void> {
    this.host.patch({ permission: v });
    const tier = ConfigEnums.approval(v);
    if (tier === undefined) return;
    try {
      await this.services.api.config.updateConfig({ approval: tier });
    } catch (e) {
      this.services.toast(t('切换权限等级失败：{msg}', { msg: (e as Error).message }), 'err');
    }
  }
}
