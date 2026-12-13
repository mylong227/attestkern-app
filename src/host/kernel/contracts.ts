/**
 * 内核对接面 · contracts 域 —— **自动生成，勿手改**。
 *
 * 生成器：`npm run kernel:surface`（读业务代码实际 import + 内核包 .d.ts）。
 * 门禁：`npm run kernel:check` 第 8 条拒绝漂移。新增内核符号时，在业务代码里正常 import，
 * 再跑生成器即可（无需手写 re-export）；生成物只保留实际使用的符号。
 *
 * 分域原因：按域加载——根入口整包实测 ~780ms，单域 ~60ms（Node 22，见 vendor/README.md）。
 */

export { BudgetExceededError, MODEL_ADAPTER_IDS, ModelCallError } from '@attestkern/kernel/contracts';
export type { ApprovalDecision, ApprovalPort, ApprovalRequest, AskAnswer, AskContext, AskQuestion, AssetPackManifest, AssetPackPort, AttestConfig, AttestRuntime, AuditEvent, AuditSinkLike, BudgetDegradeSignal, Candidate, CapabilityConfig, CapabilityRecord, CapabilityStack, DecisionAnswer, DecisionEngine, DecisionEngineConfig, DecisionQuestion, DecisionRequest, DecisionResponse, DiscoveryEngine, EscalationDecision, EscalationDeniedBy, EscalationPort, EscalationRequest, EventPort, EventType, EvolutionController, EvolutionControllerOptions, EvolutionGate, ExtraTool, FileAttachment, FileConfig, HealthEntry, HealthSnapshot, ImageContent, IsolationPayload, KvPort, LongTermMemoryPort, LspPort, LspServerConfig, McpInputRequiredContext, McpInputRequiredDecision, McpInputRequiredPort, MemoryFact, MemoryFactPatch, ModelAdapterId, ModelContextSnapshot, ModelMessage, ModelOutput, ModelPort, ModelRequest, ModelToolCallRef, ModelToolSpec, ModelUsage, MoireOptions, PackAssetEntry, PreviewLimits, PromotionLedgerEntry, PromotionVerdict, RbacConfig, RegistryMetadata, ResolvedConfig, ResolvedRuntimeLimits, RoutePrice, RuntimeLimitsConfig, RuntimeObservation, RuntimeTelemetryPort, SafeMode, SandboxAction, SandboxCapabilityEntry, SandboxDecision, SandboxDenialCategory, SandboxPort, SessionEvent, SkillPort, SkillRestorePlan, Spectrum, SpillHandle, SpillPort, StoragePort, SubagentPortsShape, SubagentTreePort, SupervisorOptions, SupervisorPort, TelemetryChainReport, TelemetryKind, TelemetryProvenance, ToolCall, ToolContext, ToolDefinition, ToolGatePort, ToolHandler, ToolInputDelta, ToolInputSink, ToolParametersSchema, ToolPort, ToolResult, TraceEntry, TraceFilter, TraceReadRequest, TraceReadResult, UserResponder, VaultPort } from '@attestkern/kernel/contracts';
export type { McpServerConfig } from '@attestkern/kernel/protocols';
export type { ModelRouterConfig } from '@attestkern/kernel/runtime';
