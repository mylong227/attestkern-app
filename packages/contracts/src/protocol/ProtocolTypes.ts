/** 语言无关协议描述（由 scripts/GenerateProtocol.ts 生成到 protocol/rpc.schema.json）。 */
export interface ProtocolDocument {
  readonly schemaVersion: 1;
  readonly jsonrpc: '2.0';
  readonly methods: Readonly<Record<string, RpcContract>>;
  readonly notifications: Readonly<Record<string, JsonSchema>>;
  readonly errors: Readonly<Record<string, { readonly jsonRpcCode: number; readonly category: string; readonly retryable: boolean; readonly effect: string }>>;
  readonly compatibility: { readonly major: number; readonly minor: number; readonly breakingPolicy: string };
  readonly transports: readonly string[];
  readonly sensitive: Readonly<Record<'public' | 'user' | 'secret', readonly string[]>>;
}

export interface RpcContract {
  /** 方法名称与所属域在此对象外由 methods 的键和 owner 给出。 */
  readonly version: number;
  readonly owner: string;
  readonly description: string;
  readonly request: JsonSchema;
  readonly result: JsonSchema;
  readonly errors: readonly string[];
  readonly timeoutMs: number;
  readonly cancel: 'signal' | 'operation' | 'none';
  readonly effect: 'read' | 'write' | 'external' | 'long-running';
  readonly deprecated?: { readonly since: string; readonly replacement?: string; readonly removeAfter?: string };
  readonly events?: readonly string[];
  readonly strict: boolean;
  readonly idempotency: 'read' | 'required' | 'optional' | 'none';
  readonly sensitivity: 'public' | 'user' | 'secret';
  readonly scope: 'read' | 'workspace' | 'session' | 'operation';
}

export type JsonSchema = boolean | {
  readonly $schema?: string;
  readonly $id?: string;
  readonly $ref?: string;
  readonly $defs?: Readonly<Record<string, JsonSchema>>;
  readonly type?: string | readonly string[];
  readonly properties?: Readonly<Record<string, JsonSchema>>;
  readonly required?: readonly string[];
  readonly additionalProperties?: boolean | JsonSchema;
  readonly items?: JsonSchema;
  readonly enum?: readonly unknown[];
  readonly const?: unknown;
  readonly anyOf?: readonly JsonSchema[];
  readonly oneOf?: readonly JsonSchema[];
  readonly allOf?: readonly JsonSchema[];
  readonly nullable?: boolean;
  readonly description?: string;
  readonly default?: unknown;
  readonly deprecated?: boolean;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly pattern?: string;
  readonly minItems?: number;
  readonly maxItems?: number;
  readonly format?: string;
  readonly [extension: `x-${string}`]: unknown;
};

export interface ProtocolValidationIssue {
  readonly path: string;
  readonly message: string;
}

export interface ProtocolBreakingChange {
  readonly method: string;
  readonly change: string;
}
