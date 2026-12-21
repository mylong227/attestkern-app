/**
 * 本产品识别的环境变量名（`ATTESTKERN_*`）的**单一声明**（2026-12-15 硬编码收口）。
 *
 * 为什么集中：这些名字是**对外接口**——文档、CLI 帮助、部署脚本、i18n 文案都在写它们，
 * 而代码里此前以字符串字面量散落 139 处（`process.env['ATTESTKERN_SERVE_TOKEN']`、
 * `envLimit('ATTESTKERN_ATTACH_FILE_MAX_BYTES', …)`、静态字段 `TOKEN_ENV = '…'`）。
 * 拼错一个字母不会报错，只会表现为「旋钮设了没生效」——这类缺陷只能靠人眼在部署现场发现。
 *
 * 范围：只收**本产品自己定义**的变量名。第三方 SDK 的变量（`OPENAI_API_KEY`、
 * `PATH`、`PATHEXT` 等）属于外部契约，不在此声明。
 *
 * 命名：`ENV.<camelCase>`，值就是完整变量名。文档/文案里继续写完整名字（那是给人看的）。
 */
export const ENV = {
  approvalUplinkTimeoutMs: 'ATTESTKERN_APPROVAL_UPLINK_TIMEOUT_MS',
  attachFileMaxBytes: 'ATTESTKERN_ATTACH_FILE_MAX_BYTES',
  attachTotalMaxBytes: 'ATTESTKERN_ATTACH_TOTAL_MAX_BYTES',
  auditDir: 'ATTESTKERN_AUDIT_DIR',
  auditHmacKey: 'ATTESTKERN_AUDIT_HMAC_KEY',
  auditSourceMaxBytes: 'ATTESTKERN_AUDIT_SOURCE_MAX_BYTES',
  auditSourceMaxFiles: 'ATTESTKERN_AUDIT_SOURCE_MAX_FILES',
  backendPort: 'ATTESTKERN_BACKEND_PORT',
  backendRoot: 'ATTESTKERN_BACKEND_ROOT',
  behindTlsProxy: 'ATTESTKERN_BEHIND_TLS_PROXY',
  bootstrapTicket: 'ATTESTKERN_BOOTSTRAP_TICKET',
  cacheHitWarn: 'ATTESTKERN_CACHE_HIT_WARN',
  clientsGoneGraceMs: 'ATTESTKERN_CLIENTS_GONE_GRACE_MS',
  compactionV1: 'ATTESTKERN_COMPACTION_V1',
  contextWindow: 'ATTESTKERN_CONTEXT_WINDOW',
  controlStdio: 'ATTESTKERN_CONTROL_STDIO',
  deliveryCriteria: 'ATTESTKERN_DELIVERY_CRITERIA',
  deliveryPlan: 'ATTESTKERN_DELIVERY_PLAN',
  deliveryRepositories: 'ATTESTKERN_DELIVERY_REPOSITORIES',
  deliveryReview: 'ATTESTKERN_DELIVERY_REVIEW',
  deliverySnapshot: 'ATTESTKERN_DELIVERY_SNAPSHOT',
  desktopConfig: 'ATTESTKERN_DESKTOP_CONFIG',
  devHost: 'ATTESTKERN_DEV_HOST',
  distDir: 'ATTESTKERN_DIST_DIR',
  embeddingCacheDir: 'ATTESTKERN_EMBEDDING_CACHE_DIR',
  enterpriseSubjects: 'ATTESTKERN_ENTERPRISE_SUBJECTS',
  frontendPort: 'ATTESTKERN_FRONTEND_PORT',
  gcKeep: 'ATTESTKERN_GC_KEEP',
  gcMaxAgeDays: 'ATTESTKERN_GC_MAX_AGE_DAYS',
  gcMaxBytes: 'ATTESTKERN_GC_MAX_BYTES',
  gitPushToken: 'ATTESTKERN_GIT_PUSH_TOKEN',
  harnessEntry: 'ATTESTKERN_HARNESS_ENTRY',
  hfEndpoint: 'ATTESTKERN_HF_ENDPOINT',
  home: 'ATTESTKERN_HOME',
  httpHeadersTimeoutMs: 'ATTESTKERN_HTTP_HEADERS_TIMEOUT_MS',
  kernelRoot: 'ATTESTKERN_KERNEL_ROOT',
  kernelTag: 'ATTESTKERN_KERNEL_TAG',
  kernelTarball: 'ATTESTKERN_KERNEL_TARBALL',
  license: 'ATTESTKERN_LICENSE',
  licenseFile: 'ATTESTKERN_LICENSE_FILE',
  licensePublicKey: 'ATTESTKERN_LICENSE_PUBLIC_KEY',
  locale: 'ATTESTKERN_LOCALE',
  loopMaxMs: 'ATTESTKERN_LOOP_MAX_MS',
  maintenance: 'ATTESTKERN_MAINTENANCE',
  networkAllow: 'ATTESTKERN_NETWORK_ALLOW',
  nodeBin: 'ATTESTKERN_NODE_BIN',
  noOpen: 'ATTESTKERN_NO_OPEN',
  noServeInstance: 'ATTESTKERN_NO_SERVE_INSTANCE',
  noUiUrl: 'ATTESTKERN_NO_UI_URL',
  pluginPermissions: 'ATTESTKERN_PLUGIN_PERMISSIONS',
  protocolValidate: 'ATTESTKERN_PROTOCOL_VALIDATE',
  previewSourceMaxBytes: 'ATTESTKERN_PREVIEW_SOURCE_MAX_BYTES',
  questionUplinkTimeoutMs: 'ATTESTKERN_QUESTION_UPLINK_TIMEOUT_MS',
  readyFile: 'ATTESTKERN_READY_FILE',
  reasoning: 'ATTESTKERN_REASONING',
  requestId: 'ATTESTKERN_REQUEST_ID',
  searchContentMaxFileBytes: 'ATTESTKERN_SEARCH_CONTENT_MAX_FILE_BYTES',
  searchContentMaxHits: 'ATTESTKERN_SEARCH_CONTENT_MAX_HITS',
  searchContentMaxMatchesPerFile: 'ATTESTKERN_SEARCH_CONTENT_MAX_MATCHES_PER_FILE',
  searchMaxVisited: 'ATTESTKERN_SEARCH_MAX_VISITED',
  semanticRecall: 'ATTESTKERN_SEMANTIC_RECALL',
  serveHost: 'ATTESTKERN_SERVE_HOST',
  serveToken: 'ATTESTKERN_SERVE_TOKEN',
  skillTrustedKey: 'ATTESTKERN_SKILL_TRUSTED_KEY',
  smoke: 'ATTESTKERN_SMOKE',
  smokeOut: 'ATTESTKERN_SMOKE_OUT',
  smokeTimeoutMs: 'ATTESTKERN_SMOKE_TIMEOUT_MS',
  sseHistoryMaxBytes: 'ATTESTKERN_SSE_HISTORY_MAX_BYTES',
  storageFailure: 'ATTESTKERN_STORAGE_FAILURE',
  taskPort: 'ATTESTKERN_TASK_PORT',
  traceId: 'ATTESTKERN_TRACE_ID',
  traceparent: 'ATTESTKERN_TRACEPARENT',
  uiPort: 'ATTESTKERN_UI_PORT',
  vault: 'ATTESTKERN_VAULT',
  vaultKey: 'ATTESTKERN_VAULT_KEY',
  vecCache: 'ATTESTKERN_VEC_CACHE',
} as const;

/** 环境变量名联合。 */
export type EnvKey = (typeof ENV)[keyof typeof ENV];
