# 内核下沉 RFC（W1/W2）

- 目标：把通用引擎能力从 `@attestkern/app` 下沉到 `@attestkern/kernel`，应用只保留产品编排。
- 约束：内核是外部 npm 包（当前 vendored `0.1.0-alpha.66`）。任何下沉都必须走
  kernel 仓发版 → `npm run kernel:vendor` → `npm run kernel:surface` → `npm run kernel:check`。
- 本文给出 W1/W2 的 API 提案、迁移步骤与验收；**不是**在应用仓直接改 `node_modules`。

## 0. 准入标准（四条同时满足）

1. 跨产品复用，不是 AttestKernel 产品语义；
2. 可用类型/JSON Schema 描述，不依赖 UI 文案；
3. 不启动 Electron、不依赖应用配置即可独立判据；
4. 应用侧删除 ≥300 行或消除一处重复实现/安全边界。

不满足则留在应用层，最多抽 `packages/contracts` 端口。

## 1. W1-1 协议 schema / 校验 / 客户端生成

### 现状

- 应用侧 `packages/contracts` 已有 139 方法清单（名称 + owner）与 `RpcMethod` 联合。
- `protocolSchema` 仅覆盖 8 个方法；Web 端 22 个 API 文件仍手写参数/结果类型。

### 提案 API（kernel `protocol`）

```ts
export interface RpcFieldSchema {
  readonly type: 'string' | 'number' | 'boolean' | 'object' | 'array';
  readonly required?: boolean;
  readonly enum?: readonly string[];
  readonly format?: 'path' | 'id' | 'iso-time' | 'sha256' | 'url';
  readonly items?: RpcFieldSchema;
  readonly properties?: Readonly<Record<string, RpcFieldSchema>>;
  readonly additionalProperties?: boolean;
}

export interface RpcMethodSchema {
  readonly name: string;
  readonly owner: string;
  readonly params: Readonly<Record<string, RpcFieldSchema>>;
  readonly result: Readonly<Record<string, RpcFieldSchema>>;
  readonly errors?: readonly number[];
  readonly stream?: { readonly event: string };
  readonly deprecated?: string;
}

export interface RpcProtocol {
  readonly version: number;
  readonly methods: readonly RpcMethodSchema[];
}

export interface RpcValidator {
  /** 返回 null 表示通过；否则返回字段路径 + 可读原因。 */
  validate(method: string, params: unknown): { path: string; message: string } | null;
}

export interface RpcClientGenerator {
  generateTs(protocol: RpcProtocol): string;
  generateDocs(protocol: RpcProtocol): string;
}
```

### 迁移

1. 应用把 `packages/contracts` 的清单升级为带参数 schema 的 `rpcProtocol`（逐域补 139 条）。
2. `ServerModuleContext.rpc` 注册时要求 `schemaKey`；启动期校验 `registered ⊆ protocol`。
3. `handlePost`/WS 入口调用 `RpcValidator`；失败返回 `-32602`，不进业务层。
4. Web `ApiClient` 改由 `RpcClientGenerator` 生成；删除 22 个手写签名。
5. `rpc.list` 返回 `protocol.version` + `deprecated`。

### 验收

- 139/139 参数 schema；非法参数在边界拒绝（判据：每个方法至少 1 条非法输入）。
- 生成物 `git diff --exit-code` 绿；Web 手写签名 0。
- 应用侧删除 ≥1000 行手写客户端/校验代码。

## 2. W1-2 安全 FS / 工作区

### 提案 API（kernel `fs`）

```ts
export interface WorkspaceFs {
  readonly root: string;
  resolveSafe(rel: string): string;          // 词法 + realpath；越界抛 PathTraversalError
  stat(rel: string): { size: number; isFile: boolean; mtimeMs: number };
  read(rel: string, opts?: { maxBytes?: number }): Buffer;
  readText(rel: string, opts?: { maxBytes?: number }): string;
  list(rel: string, opts?: { depth?: number; maxNodes?: number }): FsNode[];
  search(rel: string, query: string, opts?: SearchOptions): Promise<SearchHit[]>;
  writeAtomic(rel: string, data: Buffer | string): void;
}
```

### 迁移

- 应用 `SafeFs` / `workspaceTree` / `workspaceContentSearch` 改为调用 `WorkspaceFs`；
  `WorkspaceGuard` 保留为 kernel 内部实现，不在应用再展开。
- Windows junction/UNC/ADS/大小写归一判据随实现迁移到 kernel。
- 应用只保留 RPC 门面与 UI 需要的 DTO。

### 验收

- 应用删除 `safeFs.ts` + `workspaceTree.ts` + `workspaceContentSearch.ts`（约 900 行）。
- 越界/symlink/UNC/`..\`/`%2e%2e` 判据在 kernel 仓通过，应用侧同判据双跑。

## 3. W1-3 会话存储 / 检查点 / 回退

### 提案 API（kernel `session`）

```ts
export interface SessionStore {
  load(id: string, opts?: { fromSeq?: number; limit?: number }): Promise<SessionEvent[]>;
  append(id: string, events: readonly SessionEvent[]): Promise<{ seq: number }>;
  truncate(id: string, seq: number): Promise<void>;
  list(opts?: { cursor?: string; limit?: number; updatedAfter?: string }): Promise<SessionPage>;
  summary(id: string): Promise<SessionSummary>;
}

export interface CheckpointStore {
  snapshot(sessionId: string, label: string, workspace: string): Promise<Checkpoint>;
  rollback(sessionId: string, label?: string): Promise<Checkpoint>;
  list(sessionId: string): Promise<Checkpoint[]>;
}
```

### 迁移

- 应用 `sessionArchive` / `sessionEventsCache` / `sessionCheckpoints` / `sessionRewindService`
  改为薄门面；事件格式迁移提供一次性升级器。
- 回退/回滚的会话锁仍由应用注入（运行态是产品概念）。

### 验收

- JSONL 旧格式可读、可写新格式；回退/检查点判据双跑一致。
- 应用删除 ≥1200 行存储/缓存/回退实现。

## 4. W1-4 审计链 / 回执

### 提案 API（kernel `receipts`）

```ts
export interface AuditWriter {
  append(event: AuditEvent): Promise<{ seq: number; hash: string }>;
  verify(opts?: { fromSeq?: number; toSeq?: number }): Promise<AuditVerifyReport>;
  exportBundle(opts: AuditExportOptions): Promise<AuditBundle>;
}
export interface ReceiptSignerPort {
  signCertificate(cert: ExecutionCertificate): Promise<SignedExecutionCertificate>;
  signBundle(bundle: AuditBundle): Promise<SignedAuditBundle>;
}
```

### 迁移

- `auditSink` 的窗口校验、HMAC、sidecar 续链迁入 kernel；应用只做 RPC/导出入口。
- 私钥生成/DPAPI/Keychain 归 kernel `receipts` 适配器。

### 验收

- 大日志窗口校验（>64 MiB）与篡改检测判据在 kernel 通过；应用 proof/audit 判据双跑。

## 5. W2-1 调度器

```ts
export interface RoutineStore {
  list(scope: string): Promise<Routine[]>;
  upsert(routine: Routine): Promise<void>;
  remove(name: string, scope: string): Promise<boolean>;
  markRun(name: string, scope: string, at: number): Promise<void>;
}
export interface Scheduler {
  due(now: number, scope: string): Promise<Routine[]>;
  start(run: (routine: Routine) => Promise<void>, tickMs: number): void;
  stop(): void;
}
```

迁移：`routineScheduler` 的 cron/interval、唯一临时名、跨进程锁、fsync 迁入 kernel；
应用保留 routines.json 兼容迁移与 web DTO。

验收：跨 scope 重名拒绝、损坏隔离、并发写不丢任务判据双跑。

## 6. W2-2 Provider 目录 / 探测

```ts
export interface ProviderCatalog {
  list(): Promise<ProviderDescriptor[]>;
  models(provider: string): Promise<ModelDescriptor[]>;
  probe(provider: string, credentials: ProviderCredentials): Promise<ProbeResult>;
}
```

迁移：`providerPresets`/`providerProbe`/`modelCatalogService` 的目录与探测迁入 kernel；
应用保留设置页 DTO 与用户配置持久化。

## 7. W2-3 上下文装配 / 压缩

```ts
export interface ContextAssemblerPort {
  build(input: ContextBuildInput): ContextBuildResult;
  compact(input: ContextCompactInput): Promise<ContextCompactResult>;
  usage(input: ContextUsageInput): ContextUsageReport;
}
```

迁移：`ContextAssembler`/`ContextCompactor`/token 计量统一由 kernel 提供；应用只配置
fragments、预算与 UI 展示。

## 8. 迁移检查表（每个候选）

- [ ] 应用侧判据先行（输入/输出/错误/边界）
- [ ] kernel issue/ADR 合入
- [ ] kernel 发版 + `kernel:vendor` + `kernel:surface`
- [ ] 双实现开关（env/config）
- [ ] 同判据双跑一致
- [ ] 删除应用旧实现
- [ ] `knip` / `typecheck` / `verify` 全绿
- [ ] 更新 `docs/ARCHITECTURE.md` 归属表

## 9. 不做

- 交付中心/协作/预算/PR/Webhook：产品状态机，留在应用。
- 插件市场/Profile/技能编辑：运营面，留在应用。
- 企业 OIDC 租户策略/审批档位：企业产品策略，留在应用。
- 桌面窗口/托盘/更新/侧车：壳层，留在 desktop。
