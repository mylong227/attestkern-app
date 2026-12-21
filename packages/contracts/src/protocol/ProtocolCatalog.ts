import { APP_ERROR_CATALOG } from '../Errors.ts';
import { RPC_METHODS, RPC_OWNERS, type RpcMethod } from '../RpcMethods.ts';
import { RPC_PARAM_SCHEMAS, type RpcParamField } from '../RpcParams.ts';
import { NOTIFY_EVENTS } from '../NotifyEvents.ts';
import type { JsonSchema, ProtocolDocument, RpcContract } from './ProtocolTypes.ts';

const OPERATION_STATES = [
  'queued', 'running', 'waiting_input', 'canceling', 'succeeded', 'failed', 'canceled', 'interrupted', 'needs_reconciliation',
];
const ERROR_CODES = Object.keys(APP_ERROR_CATALOG).sort();
const SHORT_TIMEOUT_MS = 60_000;
const LONG_TIMEOUT_MS = 1_800_000;
const LONG_RUNNING: ReadonlySet<string> = new Set([
  'turns.run', 'threads.create', 'threads.continue', 'threads.fork', 'graph.run', 'automations.run',
  'delivery.propose', 'delivery.criteria', 'delivery.integrate',
]);
const READ_ONLY: ReadonlySet<string> = new Set([
  'agents.list', 'approval.pending', 'approval.tiers', 'attach.read', 'audit.query', 'automations.list',
  'changes.list', 'changes.comments.list', 'checkpoint.list', 'config.get', 'context.studio', 'context.usage',
  'daemon.status', 'decision.detail', 'decision.session', 'delivery.conversation', 'delivery.criteria',
  'delivery.get', 'delivery.inspect', 'delivery.list', 'delivery.log', 'delivery.report', 'doctor.report',
  'fleet.list', 'fs.browse', 'fs.exists', 'fs.list', 'fs.read', 'governance.history', 'graph.get', 'graph.list',
  'graph.status', 'impact.get', 'impact.list', 'kernel.health', 'memory.facts', 'memory.list', 'memory.search',
  'model.adapters', 'model.catalog', 'model.pricing', 'model.probe', 'modes.get', 'operations.get',
  'operations.list', 'operations.events', 'plugins.list', 'plugins.search', 'profile.active', 'profile.list',
  'proof.turns', 'question.pending', 'quota.get', 'rpc.list', 'search.all', 'sessions.list', 'skills.diff',
  'skills.get', 'skills.list', 'threads.get', 'trace.read', 'usage.stats', 'vault.list', 'workspace.list',
]);

const stringArray: JsonSchema = { type: 'array', items: { type: 'string' } };
const operationView: JsonSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    kind: { type: 'string' },
    state: { type: 'string', enum: OPERATION_STATES },
    sessionId: { type: 'string' },
    targetType: { type: 'string' },
    targetId: { type: 'string' },
    version: { type: 'integer', minimum: 1 },
    progress: { type: 'object' },
    result: {},
    error: {
      type: 'object',
      properties: { code: { type: 'string' }, message: { type: 'string' }, retryable: { type: 'boolean' }, effect: { type: 'string' } },
      required: ['code', 'message'],
      additionalProperties: false,
    },
    createdAt: { type: 'string' },
    updatedAt: { type: 'string' },
    ownerEpoch: { type: 'integer', minimum: 0 },
  },
  required: ['id', 'kind', 'state', 'version', 'createdAt', 'updatedAt', 'ownerEpoch'],
  additionalProperties: false,
};

/**
 * 结果协议表：每个方法都有结果 schema。已知契约的结果收紧结构，其余保持开放的
 * JSON 对象（服务端新增字段向后兼容）；新方法禁止缺条目。
 */
const RESULT_SCHEMAS: Readonly<Record<string, JsonSchema>> = {
  'operations.start': operationView,
  'operations.get': operationView,
  'operations.retry': operationView,
  'operations.cancel': operationView,
  'operations.list': {
    type: 'object',
    properties: { items: { type: 'array', items: operationView }, nextCursor: { type: 'string' } },
    required: ['items'],
    additionalProperties: false,
  },
  'operations.events': {
    type: 'object',
    properties: {
      operation: operationView,
      events: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string' }, seq: { type: 'integer', minimum: 1 }, time: { type: 'string' },
            type: { type: 'string' }, data: { type: 'object' },
          },
          required: ['id', 'seq', 'time', 'type', 'data'],
          additionalProperties: false,
        },
      },
      nextAfter: { type: 'integer', minimum: 0 },
    },
    required: ['operation', 'events', 'nextAfter'],
    additionalProperties: false,
  },
  'rpc.list': {
    type: 'object',
    properties: {
      count: { type: 'integer', minimum: 0 },
      methods: {
        type: 'array',
        items: {
          type: 'object',
          properties: { method: { type: 'string' }, owner: { type: 'string' }, source: { type: 'string', enum: ['builtin', 'plugin'] } },
          required: ['method', 'owner', 'source'],
        },
      },
    },
    required: ['count', 'methods'],
  },
  'agents.list': {
    type: 'object',
    properties: { agents: { type: 'array' } },
    required: ['agents'],
  },
  'approval.tiers': {
    type: 'object',
    properties: { tiers: { type: 'array' } },
    required: ['tiers'],
  },
  'changes.comments.list': {
    type: 'object',
    properties: {
      comments: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string' }, path: { type: 'string' }, side: { type: 'string', enum: ['old', 'new'] },
            line: { type: 'integer', minimum: 0 }, text: { type: 'string' }, ts: { type: 'string' },
          },
          required: ['id', 'path', 'side', 'line', 'text', 'ts'],
        },
      },
    },
    required: ['comments'],
  },
  'changes.comments.add': {
    type: 'object',
    properties: { ok: { type: 'boolean', const: true }, comment: { type: 'object' } },
    required: ['ok', 'comment'],
  },
  'changes.comments.delete': {
    type: 'object', properties: { ok: { type: 'boolean', const: true } }, required: ['ok'],
  },
  'quota.get': {
    type: 'object',
    properties: {
      dailyTokens: { type: 'number' }, effectiveTokens: { type: 'number' }, usedTokens: { type: 'number' },
      remainingPercent: { type: 'number' }, models: { type: 'array' }, source: { type: 'string', const: 'local-budget' },
    },
    required: ['dailyTokens', 'effectiveTokens', 'usedTokens', 'remainingPercent', 'models', 'source'],
  },
  'quota.set': {
    type: 'object',
    properties: {
      dailyTokens: { type: 'number' }, effectiveTokens: { type: 'number' }, usedTokens: { type: 'number' },
      remainingPercent: { type: 'number' }, models: { type: 'array' }, source: { type: 'string', const: 'local-budget' },
    },
    required: ['dailyTokens', 'effectiveTokens', 'usedTokens', 'remainingPercent', 'models', 'source'],
  },
  'workspace.list': {
    type: 'object',
    properties: { workspaces: stringArray, current: { type: 'string' } },
    required: ['workspaces', 'current'],
  },
  'sessions.list': {
    type: 'object',
    properties: { sessions: { type: 'array' } },
    required: ['sessions'],
  },
  'threads.get': {
    type: 'object',
    properties: {
      threadId: { type: 'string' }, items: { type: 'array' }, hasMore: { type: 'boolean' },
      oldestId: { type: 'string' }, error: { type: 'string' },
    },
    required: ['threadId', 'items'],
  },
  'threads.rewind': {
    type: 'object',
    properties: { ok: { type: 'boolean' }, kept: { type: 'integer' }, dropped: { type: 'integer' }, error: { type: 'string' } },
    required: ['ok'],
  },
  'turns.run': {
    type: 'object',
    properties: { threadId: { type: 'string' }, finalText: { type: 'string' }, steps: { type: 'number' }, operationId: { type: 'string' } },
    required: ['threadId'],
  },
  'threads.create': {
    type: 'object',
    properties: { threadId: { type: 'string' }, finalText: { type: 'string' }, steps: { type: 'number' } },
    required: ['threadId'],
  },
  'threads.continue': {
    type: 'object',
    properties: { threadId: { type: 'string' }, finalText: { type: 'string' }, steps: { type: 'number' } },
    required: ['threadId'],
  },
  'threads.fork': {
    type: 'object',
    properties: { threadId: { type: 'string' }, finalText: { type: 'string' }, steps: { type: 'number' } },
    required: ['threadId'],
  },
  'delivery.collaboration': {
    type: 'object',
    properties: { snapshot: { type: 'object' }, result: {} },
    required: ['snapshot'],
  },
  'approval.respond': { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] },
  'question.respond': {
    type: 'object', properties: { ok: { type: 'boolean' }, error: { type: 'string' } }, required: ['ok'],
  },
  'turns.abort': {
    type: 'object',
    properties: { ok: { type: 'boolean' }, threadId: { type: ['string', 'null'] }, abortedGraphs: {} },
    required: ['ok'],
  },
  'kernel.health': {
    type: 'object',
    properties: { generatedAt: { type: 'string' }, uptimeMs: { type: 'number' }, sections: { type: 'array' }, summary: { type: 'string' } },
    required: ['generatedAt', 'uptimeMs', 'sections', 'summary'],
  },
};

const STRICT_RESULTS = new Set([
  'operations.start', 'operations.get', 'operations.retry', 'operations.cancel', 'operations.list', 'operations.events',
  'rpc.list', 'agents.list', 'approval.tiers', 'quota.get', 'quota.set', 'workspace.list', 'sessions.list',
  'changes.comments.list', 'changes.comments.add', 'changes.comments.delete', 'threads.get', 'kernel.health',
]);

const INPUT_OVERRIDES: Readonly<Record<string, JsonSchema>> = {
  'operations.start': {
    type: 'object',
    properties: {
      kind: { type: 'string', const: 'turn' },
      input: {
        type: 'object',
        properties: {
          prompt: { type: 'string', minLength: 1 },
          threadId: { type: 'string' },
          images: { type: 'array' },
          files: { type: 'array' },
        },
        required: ['prompt'],
        additionalProperties: false,
      },
      idempotencyKey: { type: 'string', minLength: 1, maxLength: 128 },
    },
    required: ['kind', 'input', 'idempotencyKey'],
    additionalProperties: false,
  },
  'operations.get': {
    type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false,
  },
  'operations.list': {
    type: 'object',
    properties: {
      sessionId: { type: 'string' }, state: { type: 'string', enum: OPERATION_STATES },
      limit: { type: 'integer', minimum: 1, maximum: 200 }, cursor: { type: 'string' },
    },
    additionalProperties: false,
  },
  'operations.cancel': {
    type: 'object',
    properties: { id: { type: 'string' }, expectedVersion: { type: 'integer', minimum: 1 } },
    required: ['id'],
    additionalProperties: false,
  },
  'operations.retry': {
    type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false,
  },
  'operations.events': {
    type: 'object',
    properties: { id: { type: 'string' }, after: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 1, maximum: 500 } },
    required: ['id'],
    additionalProperties: false,
  },
  'turns.run': {
    type: 'object',
    properties: {
      threadId: { type: 'string' },
      prompt: { type: 'string', minLength: 1 },
      images: { type: 'array' },
      files: { type: 'array' },
      idempotencyKey: { type: 'string', minLength: 1, maxLength: 128 },
    },
    required: ['prompt'],
    additionalProperties: true,
  },
};

/** 把既有参数推断转换为 JSON Schema 2020-12 子集。 */
export function paramSchema(fields: Readonly<Record<string, RpcParamField>>): JsonSchema {
  const properties: Record<string, JsonSchema> = {};
  const required: string[] = [];
  for (const [name, field] of Object.entries(fields)) {
    const mapped = fieldSchema(field);
    properties[name] = mapped;
    if (field.required === true) required.push(name);
  }
  return {
    type: 'object',
    properties,
    ...(required.length === 0 ? {} : { required }),
    additionalProperties: true,
  };
}

function fieldSchema(field: RpcParamField): JsonSchema {
  const property: Record<string, unknown> = {};
  if (field.type !== 'unknown') {
    property['type'] = field.type === 'array' ? 'array' : field.type;
  }
  if (field.enum !== undefined) property['enum'] = [...field.enum];
  if (field.items !== undefined) property['items'] = fieldSchema(field.items);
  if (field.properties !== undefined) {
    const properties = Object.fromEntries(Object.entries(field.properties).map(([key, child]) => [key, fieldSchema(child)]));
    const required = Object.entries(field.properties).filter(([, child]) => child.required === true).map(([key]) => key);
    property['properties'] = properties;
    if (required.length > 0) property['required'] = required;
  }
  if (field.additionalProperties !== undefined) property['additionalProperties'] = field.additionalProperties;
  if (field.format !== undefined) property['format'] = field.format;
  if (field.nullable === true) {
    const existing = property['type'];
    if (typeof existing === 'string') property['type'] = [existing, 'null'];
    else property['nullable'] = true;
  }
  return property as JsonSchema;
}

/** 从已声明真源构建完整协议文档；生成器落盘 JSON，运行时校验消费同一对象。 */
export function buildProtocolDocument(): ProtocolDocument {
  const methods: Record<string, RpcContract> = {};
  for (const method of RPC_METHODS) {
    const key = method as string;
    // 未逐一冻结的旧方法以开放对象 schema 过渡：仍要求结果是对象、允许新增字段；
    // 关键域和所有新协议已给出结构约束（strict=true），避免把历史宽接口误标成严格。
    const result = RESULT_SCHEMAS[key] ?? { type: 'object', additionalProperties: true } as JsonSchema;
    const params = RPC_PARAM_SCHEMAS[method as RpcMethod];
    if (params === undefined) throw new Error(`缺少请求 schema：${key}`);
    const longRunning = LONG_RUNNING.has(key);
    const deprecated = key === 'delivery.collaboration'
      ? { since: '0.7.0', replacement: 'collaboration computed op validation' }
      : undefined;
    methods[key] = {
      version: 1,
      owner: RPC_OWNERS[method as RpcMethod],
      description: `${RPC_OWNERS[method as RpcMethod]} domain method ${key}`,
      request: INPUT_OVERRIDES[key] ?? paramSchema(params),
      result,
      errors: ERROR_CODES,
      timeoutMs: longRunning ? LONG_TIMEOUT_MS : SHORT_TIMEOUT_MS,
      cancel: key === 'operations.cancel' ? 'operation' : longRunning ? 'signal' : 'none',
      effect: READ_ONLY.has(key) ? 'read' : longRunning ? 'long-running' : 'write',
      ...(deprecated === undefined ? {} : { deprecated }),
      ...(key === 'operations.start' || key === 'operations.cancel'
        ? { events: ['operation.queued', 'operation.running', 'operation.progress', 'operation.succeeded', 'operation.failed', 'operation.canceled', 'operation.canceling'] }
        : longRunning ? { events: ['thread.event', 'thread.tool_input', 'thread.stream_reset', 'thread.text_delta', 'sessions.changed'] } : {}),
      strict: STRICT_RESULTS.has(key),
      idempotency: key === 'operations.start' ? 'required'
        : READ_ONLY.has(key) ? 'read'
          : key.startsWith('operations.') ? 'optional' : 'none',
      sensitivity: 'user',
      scope: key === 'operations.start' || key.startsWith('operations.') ? 'operation'
        : key.startsWith('threads.') || key.startsWith('turns.') ? 'session' : 'workspace',
    };
  }
  const errors = Object.fromEntries(Object.entries(APP_ERROR_CATALOG).map(([code, definition]) => [code, {
    jsonRpcCode: definition.jsonRpcCode ?? -32000,
    category: definition.category,
    retryable: definition.retryable,
    effect: definition.effect,
  }]));
  return {
    schemaVersion: 1,
    jsonrpc: '2.0',
    methods,
    notifications: buildNotificationSchemas(),
    errors: errors as ProtocolDocument['errors'],
    compatibility: { major: 1, minor: 0, breakingPolicy: '同一 major 内只允许新增可选入参/结果字段、新增方法与新增错误码；移除或收紧须提升 major' },
    transports: ['http', 'embedded', 'stdio'],
    sensitive: { public: [], user: Object.keys(methods), secret: [] },
  };
}

function buildNotificationSchemas(): Readonly<Record<string, JsonSchema>> {
  const operation: Readonly<Record<string, JsonSchema>> = {
    'operation.queued': operationEventNotification('queued'),
    'operation.running': operationEventNotification('running'),
    'operation.progress': operationEventNotification('running', true),
    'operation.succeeded': operationEventNotification('succeeded'),
    'operation.failed': operationEventNotification('failed'),
    'operation.canceled': operationEventNotification('canceled'),
    'operation.canceling': operationEventNotification('canceling'),
    'operation.recovered': operationEventNotification('interrupted'),
  };
  return Object.fromEntries(NOTIFY_EVENTS.map((event) => [
    event,
    operation[event] ?? { type: 'object', description: `registered notification ${event}` },
  ]));
}

function operationEventNotification(state: string, withProgress = false): JsonSchema {
  return {
    type: 'object',
    properties: {
      operationId: { type: 'string' },
      version: { type: 'integer' },
      operation: {
        type: 'object',
        properties: {
          id: { type: 'string' }, state: { type: 'string', const: state },
          ...(withProgress ? { progress: { type: 'object' } } : {}),
        },
        required: ['id', 'state'],
      },
    },
    required: ['operationId', 'operation'],
  };
}

let cached: ProtocolDocument | undefined;
/** 运行时读取同一份已生成冻结文档；缺失时构建一次（开发态源码入口）。 */
export function protocolDocument(): ProtocolDocument {
  cached ??= buildProtocolDocument();
  return cached;
}
