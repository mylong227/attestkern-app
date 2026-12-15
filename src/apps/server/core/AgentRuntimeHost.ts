import type { ApprovalPort } from '../../../host/kernel/contracts.ts';
import type { EventPort } from '../../../host/kernel/contracts.ts';
import type { ModelPort } from '../../../host/kernel/contracts.ts';

import type { SkillRegistry } from '../../../host/kernel/platform.ts';
import type { SupervisorPort } from '../../../host/kernel/contracts.ts';
import { Runtime } from '../../composition/Runtime.ts';
import { Agent } from '../../../host/kernel/core.ts';
import { GraphStore } from '../../../host/kernel/autonomy.ts';
import { SubagentPorts } from '../../../host/extensions/kernel/subagent/SubagentPorts.ts';

import { AUTO_ALLOW, DENY_ALL, RULES_DEFAULT } from './AppServerState.ts';
import { PlanApproval } from '../../../host/kernel/adapters-approval.ts';
import { AskApproval } from '../../../host/kernel/adapters-approval.ts';
import { ServerNoopSupervisor } from './ServerNoopSupervisor.ts';
import type { AttestRuntime, ResolvedConfig } from '../../../host/kernel/contracts.ts';
import type { SubagentPortsShape, SubagentTreePort } from '../../../host/kernel/contracts.ts';
import type { FleetControlRegistry } from '../services/fleet/FleetControlRegistry.ts';
import { FleetToolPort } from '../services/fleet/FleetControlRegistry.ts';
import type { DecisionSettings } from '../services/decision/DecisionTypes.ts';
import type { RuntimeHealthProbe } from '../services/KernelHealthBridge.ts';

/** Agent/图运行时宿主依赖。 */
export interface AgentRuntimeDeps {
  /** 基础解析配置（切换工作区后会被替换，故用 getter 实时读取）。 */
  readonly baseConfig: () => ResolvedConfig;
  /** 技能注册表。 */
  readonly skills: SkillRegistry | undefined;
  /** 事件端口工厂（每次构造运行时取一个）。 */
  readonly eventPort: () => EventPort;
  /** 是否开启审批上行（--approval-uplink）。 */
  readonly approvalUplink: boolean;
  /** 启动标志 --auto-approve（UI 可经 config.update 切换，故用 getter）。 */
  readonly autoApprove: () => boolean;
  /** UI 覆盖的审批档位（无覆盖时 undefined）。 */
  readonly approvalOverride: () => string | undefined;
  /**
   * 启动档位（组合根按分层配置解析出的 `args.approval`；缺省 undefined）。
   *
   * 为什么必须有它：UI 切档经 config.update **持久化**到用户级 attestkern.json，
   * 而内存覆盖态重启即空。只看内存覆盖时，重启后生效端口回退到启动时构建的
   * `config.approvals`——`approval: 'ask'` 落盘后重启会静默变回启动端口（历史上是
   * AutoApproval 全放行），界面却仍显示「请求批准」。「档位切换不生效」类缺陷的根因即此。
   */
  readonly configuredApproval: () => string | undefined;
  /** 审批上行端口工厂。 */
  readonly uplink: () => ApprovalPort;
  /**
   * 实时规则审批端口（设置页 `permission` 段保存后下一回合生效）。
   * 返回 undefined = 没有自定义权限规则，沿用内置 `RULES_DEFAULT`。
   */
  readonly rulesApproval: () => ApprovalPort | undefined;
  /** UI 覆盖的运行时模型（无覆盖时 undefined）。 */
  readonly modelOverride: () => ModelPort | undefined;
  /** 当前生效工作区根（图存储位置用）。 */
  readonly workspaceRoot: () => string;
  /** 子代理取消令牌表（工具端口包装注入）。 */
  readonly fleetControl: FleetControlRegistry;
  /** 决策审计设置（用户级；每次构造 Agent 时实时读取）。 */
  readonly decisionAudit: () => DecisionSettings;
  /**
   * 子代理父子树（alpha.21）：注入内核编排器，`fleet.list` 据此在运行中即可拿到子会话 id。
   * 与服务端持有的是同一实例（只读查询侧）。
   */
  readonly subagentTree: SubagentTreePort;
}

/**
 * Agent 与图运行时宿主：负责运行时装配（Agent / 图端口集）、审批端口解析与
 * SupervisorKernel 放宽判定，并持有三者缓存（切换工作区或配置变更时统一失效）。
 *
 * 组合优于继承：本类不感知 RPC/handlers，只对「如何按配置造出一个运行时」负责，
 * 因此可独立单测。`bypassSupervisorKernel` 是服务端唯一放宽点，语义详见其注释。
 */
export class AgentRuntimeHost {
  /** 宿主依赖（配置 / 事件 / 审批工厂与工作区根，全部为实时取值器）。 */
  private readonly deps: AgentRuntimeDeps;
  /** Agent 缓存（invalidateAgent 失效）。 */
  private agentCache?: Agent | undefined;
  /**
   * 与 `agentCache` 同一份运行时（健康桥读取沙箱名 / 嵌入端口 / 预算读数用）。
   *
   * 为什么不从 Agent 反取：内核 `Agent.runtime` 是私有字段；在装配点留存同一引用，
   * 读到的就是主循环实际使用的那一份运行时，不需要另建。
   */
  private runtimeCache?: AttestRuntime | undefined;
  /**
   * 已被缓存失效但仍可能有在跑回合的 Agent（用于「停止」不失效）。
   *
   * 存在理由（2026-09-26 审计 S4，P1「Stop 静默失效」）：`config.update` / 切换工作区会
   * `invalidateAgent()`，而 `turns.abort` 走的是 `this.runtime.agent()` —— 它会**新建**一个
   * Agent（`runningSessions` 为空），于是取消令牌找不到在跑的会话，停止按钮变成空操作，
   * 原回合继续跑到完成。故失效时把旧实例留在退役表里，取消时一并尝试。
   * 仍在执行的实例必须保留到收尾；空闲实例在访问列表时清理。
   */
  private retiredAgents: Agent[] = [];
  private readonly isolatedAgents = new Set<Agent>();
  /**
   * 最近一次装配完成的 Agent（`cachedAgent()` 的只读兜底）。
   *
   * 为什么保留它：alpha.63 起 `Runtime.createRuntime` 变为异步，配置变更后的重建必须
   * `await`；而事件读取 / 健康探针等同步回调不能等 Promise。重建窗口内继续用上一份
   * Agent 读事件是**只读且事实来源相同**的（同一 storage），新回合仍走异步 `agent()`。
   */
  private lastAgent?: Agent | undefined;
  /** 进行中的装配（并发调用共享同一 Promise，避免重复建运行时）。 */
  private agentPromise?: Promise<Agent> | undefined;
  /**
   * 装配代际：`invalidateAgent` 自增。异步装配跨过 await 后若代际已变，说明配置在
   * 装配期间被切换——丢弃旧运行时重装，避免旧配置的实例回写缓存（同步时代不存在此窗口）。
   */
  private agentGeneration = 0;
  /** 图端口装配代际（同 {@link AgentRuntimeHost.agentGeneration}）。 */
  private graphGeneration = 0;
  /** 进行中的图端口装配（并发图运行共享一次建运行时）。 */
  private portsPromise?: Promise<SubagentPortsShape> | undefined;
  /** 图存储缓存（按工作区根懒建，invalidateGraph 失效）。 */
  private storeCache?: GraphStore | undefined;
  /** 子智能体端口集缓存（图运行复用）。 */
  private portsCache?: SubagentPortsShape | undefined;

  /**
   * @param deps 配置来源、事件/审批工厂与工作区根
   */
  public constructor(deps: AgentRuntimeDeps) {
    this.deps = deps;
  }

  /**
   * 生效审批档位（唯一裁决入口，`resolveApprovals` / `bypassSupervisorKernel` 共用）。
   *
   * 优先级（高 → 低）：
   *  1. **内存覆盖**（UI 本次运行内切档，`config.update` 写入）——最 explicit、也最新；
   *  2. **autoApprove 运行态开关**（`--auto-approve` 或审批弹框里点了「总是允许」）——
   *     语义是「此后不再问」，必须压过落盘档位，否则点完「总是允许」下一回合又弹框；
   *  3. **落盘档位**（用户级 attestkern.json 的 `approval`，UI 切档的持久化形态）——
   *     重启后由它保证「界面显示哪档、实际就是哪档」。
   *
   * @returns 生效档位枚举值；三者皆无时 undefined（维持启动语义）。
   */
  private effectiveApproval(): string | undefined {
    return (
      this.deps.approvalOverride() ??
      (this.deps.autoApprove() ? 'auto' : this.deps.configuredApproval())
    );
  }

  /**
   * 是否应跳过生产级 SupervisorKernel：仅「完全访问」档（`--auto-approve` 或生效档位 auto）
   * 即跳过（用户已显式选「完全访问」即终局授权，fail-closed safe-mode 拦截写类工具与
   * 该授权矛盾）。上一版曾叠加 `sandbox.name === 'passthrough'`，但生产默认 sandbox 是
   * policySandbox（用户配置文件未显式设 sandbox），导致绕过条件不命中，supervisor
   * 仍拒写文件（2026-09-07 用户截图反馈）。其余配置保持原 SupervisorKernel 不动——本判断
   * 是服务端唯一放宽点，调用方只需把它当 supervisor 覆盖项传入 `createRuntime.create`。
   *
   * 生效档位经 {@link effectiveApproval} 取——**落盘的 auto 也算数**（历史 bug：此处只看
   * 内存覆盖与启动标志，UI 选「完全访问」→ 落盘 → 重启后覆盖态清空，supervisor 重新
   * fail-closed，「完全访问」档静默降级）。
   * @param config 已解析配置（当前实现仅占位，sandbox 类型由 ToolGate / 升级路径自行处理）
   * @returns 放宽用 no-op 监督内核；不满足条件时 undefined（保持生产内核）
   */
  public bypassSupervisorKernel(config: ResolvedConfig): SupervisorPort | undefined {
    // sandbox 类型由 ToolGate / 升级路径自行处理
    void config;
    if (this.effectiveApproval() !== 'auto') {
      return undefined;
    }
    return new ServerNoopSupervisor();
  }

  /**
   * 解析审批端口：按生效档位裁决，并实时采纳 config.update 的档位切换。
   * 抽出来供 Agent 与图运行共用，避免两处审批逻辑漂移。
   *
   * 档位 → 端口对应（与 `ApprovalTierCatalog` 的五档一一对应，缺一即「切档不生效」）：
   *  - `auto`  → AUTO_ALLOW（完全访问）；
   *  - `deny`  → DENY_ALL（全部拒绝）；
   *  - `ask`   → AskApproval，询问回调走上行弹框（请求批准：本地只读自动放行，
   *              编辑/联网/命令逐次弹框——与档位描述「编辑外部文件和使用互联网时始终询问」一致）；
   *  - `plan`  → PlanApproval 只读白名单（计划模式）；
   *  - `rules` → 配置端口本身是 rules（或落盘值就是 rules，含 approvalCache 包装形态）则沿用，
   *              否则回退 `RULES_DEFAULT`（真规则审批：rm/del 拒绝，其余放行）。
   * @param config 已解析配置（提供其 approvals 端口作默认）
   * @returns 生效的审批端口
   */
  public resolveApprovals(config: ResolvedConfig): ApprovalPort {
    const tier = this.effectiveApproval();
    if (tier === 'auto') {
      return AUTO_ALLOW;
    }
    if (tier === 'deny') {
      return DENY_ALL;
    }
    if (tier === 'ask') {
      // 审批档：本地只读放行，其余经上行端口发 approval.request 等用户确认（UI 弹框）。
      return new AskApproval({ askHandler: (request) => this.deps.uplink().decide(request) });
    }
    if (tier === 'plan') {
      // 计划模式（UI「+ → 计划模式」）：只读白名单，写类工具一律 deny（fail-closed）。
      // 与 CLI `--approval plan` 同一实现，保证两条入口语义一致。
      return new PlanApproval();
    }
    if (tier === 'rules') {
      // 自定义权限规则热生效（2026-12-13 设置全量审计）：PermissionTab 保存后必须按新规则裁决，
      // 不能继续沿用启动时那份端口。无自定义规则时保持原有回退口径。
      const liveRules = this.deps.rulesApproval();
      if (liveRules !== undefined) {
        return liveRules;
      }
      // 默认档：优先沿用启动时按 rules 构建的配置端口（保留自定义 permission.rules 与
      // approvalCache 包装）；配置端口明显不是 rules（auto/deny/plan 等被临时切过来）时，
      // 回退到与启动路径同规则的内置默认端口，绝不沿用旧的 AutoApproval/DenyAll。
      const configuredIsRules =
        config.approvals.name === 'rules' || this.deps.configuredApproval() === 'rules';
      return configuredIsRules ? config.approvals : RULES_DEFAULT;
    }
    // 无任何档位值（或 CLI 专属的 guardian 策略）：维持启动语义——上行开关 / autoApprove /
    // 配置端口，与既有行为逐字一致。
    const useUplink = this.deps.approvalUplink && !this.deps.autoApprove();
    return useUplink ? this.deps.uplink() : config.approvals;
  }

  /**
   * 把用户级决策审计设置烘焙进解析配置。
   *
   * 为什么在 Agent 构造时覆盖：`auditRecords` / `auditPrincipal` 是构造期字段；设置变更后
   * 组合根会先失效 Agent，再走这里重建。关闭时必须显式写 `false`，否则会沿用启动配置。
   * @param config 已解析配置（含端口）。
   * @returns 带审计开关的配置副本。
   */
  private withDecisionAudit(config: ResolvedConfig): ResolvedConfig {
    const audit = this.deps.decisionAudit();
    const next: Record<string, unknown> = {
      ...config,
      auditRecords: audit.enabled,
    };
    if (audit.principal === undefined) delete next['auditPrincipal'];
    else next['auditPrincipal'] = audit.principal;
    return next as unknown as ResolvedConfig;
  }

  /**
   * 构建 Agent（覆盖事件端口；审批按需上行；UI 覆盖的模型配置实时生效）。
   * @returns 缓存的 Agent 实例（首次调用时按当前配置装配）。
   */
  public async isolated(config: ResolvedConfig): Promise<{ agent: Agent; dispose: () => Promise<void> }> {
    const scoped = this.withDecisionAudit({ ...config, tools: new FleetToolPort(config.tools, this.deps.fleetControl), subagentTree: this.deps.subagentTree });
    const supervisor = this.bypassSupervisorKernel(scoped);
    const runtime = await Runtime.createRuntime(supervisor === undefined ? scoped : { ...scoped, supervisor });
    const agent = new Agent(runtime, this.deps.skills);
    this.isolatedAgents.add(agent);
    return { agent, dispose: async () => { try { await runtime.dispose?.(); } finally { this.isolatedAgents.delete(agent); } } };
  }

  /**
   * 装配（或取缓存的）主 Agent；并发调用共享同一装配 Promise。
   * @returns 已就绪的 Agent
   */
  public async agent(): Promise<Agent> {
    if (this.agentCache !== undefined) return this.agentCache;
    if (this.agentPromise === undefined) {
      const pending = this.assembleAgent().finally(() => {
        // 只清自己：失效后可能已有新的装配 Promise 接手。
        if (this.agentPromise === pending) this.agentPromise = undefined;
      });
      this.agentPromise = pending;
    }
    return this.agentPromise;
  }

  /**
   * 同步只读入口：返回当前缓存（或最近一次装配）的 Agent，供事件/健康等同步回调使用。
   * 首次装配尚未完成时返回 undefined（启动期已 prewarm），调用方按空读处理。
   * @returns 可读的 Agent 或 undefined
   */
  public cachedAgent(): Agent | undefined {
    return this.agentCache ?? this.lastAgent;
  }

  /**
   * 启动预热：装配主 Agent（失败不抛出，留给首个真实回合的 `agent()` 暴露）。
   * @returns 装配完成
   */
  public async prepare(): Promise<void> {
    try {
      await this.agent();
    } catch {
      // 预热的失败不在这里吞掉语义：下一次 `agent()` 会重新装配并把错误抛给调用方。
    }
  }

private async assembleAgent(): Promise<Agent> {
    // 装配跨 await：期间若配置被切换（invalidateAgent 自增代际），丢弃旧实例重装，
    // 否则旧配置的 Agent 会回写缓存，表现为「改了设置但下一回合仍按旧配置跑」。
    for (;;) {
      const generation = this.agentGeneration;
      const config = this.deps.baseConfig();
      const modelOverride = this.deps.modelOverride();
      const approvals = this.resolveApprovals(config);
      const serverConfig: ResolvedConfig = this.withDecisionAudit({
        ...config,
        ...(modelOverride !== undefined ? { model: modelOverride } : {}),
        events: this.deps.eventPort(),
        approvals,
        ...(approvals.permitsEverything === true || approvals.name === 'auto'
          ? { riskAcknowledgement: 'unsafe-adapter-combination' as const }
          : {}),
        tools: new FleetToolPort(config.tools, this.deps.fleetControl),
        subagentTree: this.deps.subagentTree,
      });
      const supervisor = this.bypassSupervisorKernel(serverConfig);
      const runtime = await Runtime.createRuntime(
        supervisor !== undefined ? { ...serverConfig, supervisor } : serverConfig,
      );
      if (generation !== this.agentGeneration) {
        await runtime.dispose?.();
        continue;
      }
      this.runtimeCache = runtime;
      const agent = new Agent(runtime, this.deps.skills);
      this.agentCache = agent;
      this.lastAgent = agent;
      return agent;
    }
  }

  /**
   * 失效 Agent 缓存（配置变更 / 切换工作区后下回合重建）。
   *
   * 旧实例进入**退役表**而不是直接丢弃：它可能仍有在跑回合，`turns.abort` 必须还能找到它的取消
   * 令牌（见 {@link AgentRuntimeHost.cancelAll}）。
   * @returns 无返回值。
   */
  public invalidateAgent(): void {
    const runtime = this.runtimeCache;
    if (this.agentCache !== undefined && this.hasSessions(this.agentCache)) {
      this.retiredAgents.push(this.agentCache);
    } else if (runtime !== undefined) {
      // 空闲实例没有任何在飞回合：不 dispose 会把 MCP 子进程、worker、监听器、定时器
      // 一起漏到进程退出（配置每改一次就漏一份）。退役表只收仍在跑的实例。
      const disposed = runtime.dispose?.();
      if (disposed !== undefined) void disposed.catch(() => undefined);
    }
    this.agentCache = undefined;
    this.runtimeCache = undefined;
    this.agentGeneration += 1;
    this.agentPromise = undefined;
    this.agents();
  }

  /** 保留所有仍在执行的退役实例；只清理已空闲实例，不按数量丢弃取消句柄。 */
  private agents(): readonly Agent[] {
    this.retiredAgents = this.retiredAgents.filter((agent) => this.hasSessions(agent));
    return [...(this.agentCache !== undefined ? [this.agentCache] : []), ...this.retiredAgents, ...this.isolatedAgents];
  }

  private hasSessions(agent: Agent): boolean {
    return agent.runningSessionIds().length > 0 || agent.reservedSessionIds().length > 0;
  }

  /** 查找实际执行目标会话的实例，包含配置切换前的后台实例。 */
  public agentForSession(sessionId: string): Agent | undefined {
    return this.agents().find((agent) => agent.runningSessionIds().includes(sessionId));
  }

  /**
   * 在跑会话 id（当前 Agent ∪ 全部退役 Agent；只读，不构造 Agent）。
   *
   * 为什么不直接 `agent()`：健康探针是只读观测，构造 Agent 会连带装配运行时与插件栈，
   * 使「看一眼健康」变成副作用。没有在跑实例时返回空表就是事实。
   * @returns 去重后的在跑会话 id
   */
  public runningSessionIds(): string[] {
    const ids = new Set<string>();
    for (const agent of this.agents()) {
      for (const id of agent.runningSessionIds()) ids.add(id);
      for (const id of agent.reservedSessionIds()) ids.add(id);
    }
    return [...ids];
  }

  /**
   * 运行时健康探针（沙箱名 / 嵌入端口 / 预算读数）；运行时尚未装配时 undefined。
   * @returns 探针实值或 undefined
   */
  public healthProbe(): RuntimeHealthProbe | undefined {
    const runtime = this.runtimeCache;
    if (runtime === undefined) return undefined;
    const budget = runtime.budgetDegrade;
    return {
      sandboxName: runtime.sandbox.name,
      semanticRecallActive: runtime.embedding !== undefined,
      spentUsd: budget?.spentUsd,
      limitUsd: budget?.limitUsd,
    };
  }

  /**
   * 取消在跑回合：**当前 Agent ∪ 全部退役 Agent**。
   *
   * 为什么必须覆盖退役实例（2026-09-26 审计 S4）：`config.update` / 切换工作区只清缓存，
   * 若取消只打当前缓存实例，则「配置改过一次之后停止按钮就是死的」—— 用户在 UI 上点了停止，
   * 回合却继续跑完。返回被触及的实例数，供调用方与测试观测。
   * @param reason 取消原因（透传取消令牌，用于事件与错误文案）。
   * @param sessionId 目标会话 id；缺省表示取消全部在跑会话。
   * @returns 实际被尝试取消的 Agent 实例数（含当前与退役）。
   */
  public cancelAll(reason: 'user' | 'timeout' | 'shutdown', sessionId?: string): number {
    let touched = 0;
    const targets = this.agents();
    for (const agent of targets) {
      agent.cancelCurrentRun(reason, sessionId);
      touched += 1;
    }
    return touched;
  }

  /**
   * 懒初始化图存储（工作区 .attestkern/graphs）。
   * @returns 当前工作区的 GraphStore 实例（缓存复用）。
   */
  public graphStore(): GraphStore {
    if (this.storeCache === undefined) {
      this.storeCache = new GraphStore(this.deps.workspaceRoot());
    }
    return this.storeCache;
  }

  /**
   * 懒初始化子智能体端口集（供图运行复用同一运行时能力）。
   * @returns 端口集（图运行审批按**生效档位**解析，见实现内注释）。
   */
public async graphPorts(): Promise<SubagentPortsShape> {
    if (this.portsCache !== undefined) return this.portsCache;
    if (this.portsPromise === undefined) {
      const pending = this.assembleGraphPorts().finally(() => {
        if (this.portsPromise === pending) this.portsPromise = undefined;
      });
      this.portsPromise = pending;
    }
    return this.portsPromise;
  }

  private async assembleGraphPorts(): Promise<SubagentPortsShape> {
    // 与 {@link AgentRuntimeHost.assembleAgent} 同一代际守卫：装配期间切换工作区
    // 不能把旧根的端口回写缓存。
    for (;;) {
      const generation = this.graphGeneration;
      const config = this.deps.baseConfig();
      const approvals = this.resolveApprovals(config);
      const serverConfig: ResolvedConfig = this.withDecisionAudit({
        ...config,
        events: this.deps.eventPort(),
        // 图运行的审批与普通回合同一档位裁决（resolveApprovals）：「完全访问」放行一切、
        // 「全部拒绝」一个工具都不跑。历史实现固定 AUTO_ALLOW，用户切到 deny 档后图运行
        // 照样产生副作用——正是「切档不生效」的又一条通路。
        // 「点击运行即视为已授权」的旧口径只在 auto 档下成立；无人值守场景（ask 档弹框
        // 无人应答）由上行审批的超时 deny 兜底，不会永久挂死。
        approvals,
        ...(approvals.permitsEverything === true || approvals.name === 'auto'
          ? { riskAcknowledgement: 'unsafe-adapter-combination' as const }
          : {}),
        tools: new FleetToolPort(config.tools, this.deps.fleetControl),
        subagentTree: this.deps.subagentTree,
      });
      const supervisor = this.bypassSupervisorKernel(serverConfig);
      const runtime = await Runtime.createRuntime(
        supervisor !== undefined ? { ...serverConfig, supervisor } : serverConfig,
      );
      if (generation !== this.graphGeneration) {
        await runtime.dispose?.();
        continue;
      }
      const ports = SubagentPorts.portsOf(runtime);
      this.portsCache = ports;
      return ports;
    }
  }

  /**
   * 失效图存储与端口缓存（切换工作区后按新根重建）。
   * @returns 无返回值。
   */
  public invalidateGraph(): void {
    this.storeCache = undefined;
    this.portsCache = undefined;
    this.portsPromise = undefined;
    this.graphGeneration += 1;
  }
}
