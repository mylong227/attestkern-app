import { COLLAB_OP } from '../Vocabulary.ts';
import type { CollaborationCommand } from './CollaborationCommand.ts';
import { CollaborationCommandValidationError } from './CollaborationCommandValidationError.ts';
import { CollaborationRpcMethods } from './CollaborationRpcMethods.ts';

type Rule = 'text' | 'string' | 'integer' | 'nonnegative' | 'boolean' | 'strings' | 'tasks' | 'checks' | 'directories' | 'readFiles' | 'repairSourceList' | 'role';
interface OperationSchema {
  readonly fields: Readonly<Record<string, Rule>>;
  readonly required: readonly string[];
  readonly versionRequired: boolean;
}
const text = (): Rule => 'text';
const str = (): Rule => 'string';
const int = (): Rule => 'integer';
const nonnegative = (): Rule => 'nonnegative';
const bool = (): Rule => 'boolean';
const strings = (): Rule => 'strings';
const envelope: Record<string, Rule> = {
  op: str(), version: int(), expectedVersion: int(), orderVersion: int(), id: text(), snapshot: text(), repo: str(),
};
const taskRule = (): Rule => 'tasks';
const deliveryCreateFields: Record<string, Rule> = {
  requestId: text(), goal: text(), acceptance: strings(), tasks: taskRule(), budgetMicros: int(),
  readRepositoryIds: strings(), readFiles: 'readFiles', jointChecks: 'checks', concurrency: int(), dependencyPolicy: str(),
  repairEnabled: bool(), repairRounds: int(), repairBudgetMicros: nonnegative(), repairWebhookChecks: bool(), repairWebhookReview: bool(),
};
const schemas: Readonly<Record<string, OperationSchema>> = {
  [COLLAB_OP.snapshot]: { fields: {}, required: [], versionRequired: false },
  [COLLAB_OP.repository.add]: { fields: { name: text(), path: text(), target: str(), checks: 'checks', active: bool(), remoteOwner: str(), remoteRepository: str() }, required: ['name', 'path', 'checks'], versionRequired: true },
  [COLLAB_OP.repository.update]: { fields: { name: text(), path: text(), target: str(), checks: 'checks', active: bool(), remoteOwner: str(), remoteRepository: str() }, required: ['id'], versionRequired: true },
  [COLLAB_OP.repository.deactivate]: { fields: {}, required: ['id'], versionRequired: true },
  [COLLAB_OP.delivery.create]: { fields: deliveryCreateFields, required: ['requestId', 'goal', 'acceptance', 'tasks', 'budgetMicros'], versionRequired: true },
  [COLLAB_OP.delivery.plan]: { fields: { ...deliveryCreateFields, planVersion: int() }, required: ['id', 'tasks', 'orderVersion'], versionRequired: false },
  [COLLAB_OP.delivery.start]: { fields: {}, required: ['id', 'orderVersion'], versionRequired: false },
  [COLLAB_OP.delivery.pause]: { fields: {}, required: ['id'], versionRequired: false },
  [COLLAB_OP.delivery.stop]: { fields: {}, required: ['id'], versionRequired: false },
  [COLLAB_OP.delivery.integrate]: { fields: {}, required: ['id', 'orderVersion'], versionRequired: false },
  [COLLAB_OP.delivery.accept]: { fields: {}, required: ['id', 'snapshot'], versionRequired: false },
  [COLLAB_OP.delivery.inspect]: { fields: { taskId: text() }, required: ['id', 'taskId'], versionRequired: false },
  [COLLAB_OP.delivery.archive]: { fields: { discard: bool(), confirmed: bool() }, required: ['id'], versionRequired: false },
  [COLLAB_OP.repair.trigger]: { fields: { evidence: text(), authorized: bool() }, required: ['id', 'evidence'], versionRequired: false },
  [COLLAB_OP.budget.configure]: { fields: { currency: str(), timeZone: str(), organizationLimitMicros: int(), projectLimitMicros: int(), strictBudget: bool(), orderId: text(), orderLimitMicros: int(), reason: str(), model: str(), inputPrice: nonnegative(), outputPrice: nonnegative(), priceSource: str(), effectiveAt: str(), capability: str() }, required: [], versionRequired: true },
  [COLLAB_OP.budget.estimate]: { fields: { model: str(), inputTokens: nonnegative(), outputTokens: nonnegative(), calls: nonnegative(), repairMicros: nonnegative() }, required: ['model'], versionRequired: false },
  [COLLAB_OP.budget.reconcile]: { fields: { amountMicros: nonnegative(), receipt: text() }, required: ['id', 'amountMicros', 'receipt'], versionRequired: true },
  [COLLAB_OP.organization.create]: { fields: { name: text() }, required: ['name'], versionRequired: true },
  [COLLAB_OP.organization.rename]: { fields: { name: text() }, required: ['name'], versionRequired: true },
  [COLLAB_OP.organization.transfer]: { fields: { newOwnerId: text() }, required: ['newOwnerId'], versionRequired: true },
  [COLLAB_OP.organization.delete]: { fields: { confirmed: bool() }, required: [], versionRequired: true },
  [COLLAB_OP.member.invite]: { fields: { name: text(), role: 'role', repositoryIds: strings(), directoryPermissions: 'directories', days: int(), memberId: text() }, required: ['name', 'role'], versionRequired: true },
  [COLLAB_OP.member.revoke]: { fields: {}, required: ['id'], versionRequired: true },
  [COLLAB_OP.team.start]: { fields: { port: nonnegative(), webRoot: str() }, required: [], versionRequired: false },
  [COLLAB_OP.team.stop]: { fields: {}, required: [], versionRequired: false },
  [COLLAB_OP.github.connect]: { fields: { token: str() }, required: ['id', 'token'], versionRequired: false },
  [COLLAB_OP.github.disconnect]: { fields: {}, required: ['id'], versionRequired: false },
  [COLLAB_OP.webhook.configure]: { fields: { repositoryId: text(), secret: str(), repairSources: 'repairSourceList', autoRepair: bool(), enabled: bool() }, required: ['repositoryId', 'secret'], versionRequired: true },
  [COLLAB_OP.webhook.disable]: { fields: { repositoryId: text() }, required: ['repositoryId'], versionRequired: true },
  [COLLAB_OP.pr.preview]: { fields: { repositoryId: text() }, required: ['id', 'repositoryId'], versionRequired: false },
  [COLLAB_OP.pr.publish]: { fields: { authorizePush: bool(), authorizeCreate: bool(), ready: bool() }, required: ['id', 'snapshot'], versionRequired: false },
  [COLLAB_OP.pr.sync]: { fields: {}, required: ['id'], versionRequired: false },
  [COLLAB_OP.pr.merge]: { fields: { head: text(), authorized: bool() }, required: ['id', 'head'], versionRequired: false },
};

/** Strict, bounded custom validator: no schema dependency, no value/value-secret reflection in errors. */
export class CollaborationCommandValidator {
  /** Legacy aggregation surface: `op` is part of the discriminated union. */
  public static legacy(input: unknown): CollaborationCommand {
    const root = this.object(input, 'input');
    const op = root['op'];
    if (typeof op !== 'string' || this.schemaOf(op) === undefined) throw new CollaborationCommandValidationError('op', 'unknown collaboration operation');
    return this.operation(op, root, true) as unknown as CollaborationCommand;
  }

  /** Scoped RPC surface: method selects the union member; an `op` smuggling field is rejected. */
  public static scoped(method: string, input: unknown): CollaborationCommand {
    const definition = CollaborationRpcMethods.find(method);
    if (definition === undefined) throw new CollaborationCommandValidationError('method', 'unknown collaboration method');
    const root = this.object(input, 'input');
    if (Object.prototype.hasOwnProperty.call(root, 'op')) throw new CollaborationCommandValidationError('op', 'not allowed on a scoped collaboration method');
    const normalized = this.operation(definition.op, root, false);
    return { ...normalized, op: definition.op } as unknown as CollaborationCommand;
  }

  /** Published strict schema metadata for a scoped command (same closed field set as runtime validation). */
  public static fieldsOf(method: string): readonly { readonly name: string; readonly rule: string; readonly required: boolean }[] {
    if (typeof method !== 'string') return [];
    const definition = CollaborationRpcMethods.find(method);
    if (definition === undefined) return [];
    const schema = this.schemaOf(definition.op);
    if (schema === undefined) return [];
    const names = new Set<string>(['id', ...Object.keys(schema.fields), ...(schema.versionRequired ? ['version', 'expectedVersion'] : []), ...(schema.required.includes('orderVersion') ? ['orderVersion'] : []), 'repo']);
    return [...names].map((name) => ({ name, rule: schema.fields[name] ?? (name === 'version' || name === 'expectedVersion' || name === 'orderVersion' ? 'integer' : 'string'), required: schema.required.includes(name) || (schema.versionRequired && (name === 'version' || name === 'expectedVersion')) }));
  }

  private static operation(op: string, root: Record<string, unknown>, legacy: boolean): Record<string, unknown> {
    const schema = this.schemaOf(op);
    if (schema === undefined) throw new CollaborationCommandValidationError('op', 'unknown collaboration operation');
    const fields: Record<string, Rule> = { ...schema.fields };
    if (!legacy && schema.required.includes('id')) fields['id'] = text();
    const scopedEnvelope = [
      ...(schema.versionRequired ? ['version', 'expectedVersion'] : []),
      ...(schema.required.includes('orderVersion') ? ['orderVersion'] : []),
      'repo',
    ];
    const allowed = new Set([
      ...Object.keys(fields),
      ...Object.keys(envelope).filter((key) => legacy || scopedEnvelope.includes(key)),
      ...(legacy ? ['op'] : []),
    ]);
    // The legacy web bundle still sends broad create payloads when opening a plan modal.
    if (legacy && op === COLLAB_OP.delivery.plan) { Object.assign(fields, deliveryCreateFields); for (const key of Object.keys(deliveryCreateFields)) allowed.add(key); allowed.add('planVersion'); }
    for (const key of Object.keys(root)) {
      if (!allowed.has(key)) throw new CollaborationCommandValidationError(key, 'unknown field');
      const value = root[key];
      if (value === undefined) continue;
      const rule = fields[key] ?? envelope[key];
      if (rule === undefined) throw new CollaborationCommandValidationError(key, 'unknown field');
      // The legacy UI action envelope sends an empty id when no delivery is selected.
      if (legacy && key === 'id' && value === '') continue;
      this.value(rule, value, key, legacy);
    }
    for (const key of schema.required) {
      if (root[key] === undefined) throw new CollaborationCommandValidationError(key, 'required field missing');
    }
    const version = root['version'] ?? root['expectedVersion'];
    if (root['version'] !== undefined && root['expectedVersion'] !== undefined && root['version'] !== root['expectedVersion']) {
      throw new CollaborationCommandValidationError('expectedVersion', 'must equal version when both are supplied');
    }
    if (schema.versionRequired) {
      if (version === undefined) throw new CollaborationCommandValidationError('version', 'required field missing');
      this.integer(version, 'version', 1);
    }
    if (version !== undefined) this.integer(version, 'version', 1);
    if (root['expectedVersion'] !== undefined) this.integer(root['expectedVersion'], 'expectedVersion', 1);
    const orderVersion = root['orderVersion'];
    if (orderVersion !== undefined) this.integer(orderVersion, 'orderVersion', 1);
    return { ...root, ...(version === undefined ? {} : { version }) };
  }

  /** Prototype-named operation strings are unknown operations unless the schema table owns them. */
  private static schemaOf(op: string): OperationSchema | undefined {
    return Object.hasOwn(schemas, op) ? schemas[op] : undefined;
  }

  private static value(rule: Rule, value: unknown, path: string, legacy: boolean): void {
    switch (rule) {
      case 'text':
        if (typeof value !== 'string' || value.trim() === '' || value.includes('\0')) throw new CollaborationCommandValidationError(path, 'must be a non-empty string');
        return;
      case 'string': case 'role':
        if (typeof value !== 'string' || value.includes('\0')) throw new CollaborationCommandValidationError(path, 'must be a string');
        if (rule === 'role' && value !== 'admin' && value !== 'developer' && value !== 'reviewer' && value !== 'observer' && value !== 'budget') throw new CollaborationCommandValidationError(path, 'invalid role');
        return;
      case 'repairSourceList':
        if (!Array.isArray(value) || value.length > 2 || value.some((item) => item !== 'checks' && item !== 'review')) throw new CollaborationCommandValidationError(path, 'invalid repair sources');
        return;
      case 'integer': this.integer(value, path, Number.MIN_SAFE_INTEGER); return;
      case 'nonnegative': this.integer(value, path, 0); return;
      case 'boolean':
        if (typeof value !== 'boolean') throw new CollaborationCommandValidationError(path, 'must be boolean');
        return;
      case 'strings':
        if (!Array.isArray(value) || value.length > 100) throw new CollaborationCommandValidationError(path, 'must be a string array');
        value.forEach((item, index) => { if (typeof item !== 'string' || item.includes('\0')) throw new CollaborationCommandValidationError(`${path}[${String(index)}]`, 'must be a string'); });
        return;
      case 'tasks': this.tasks(value, path, legacy); return;
      case 'checks': this.checks(value, path); return;
      case 'directories': this.directories(value, path); return;
      case 'readFiles': this.readFiles(value, path); return;
    }
  }
  private static object(value: unknown, path: string): Record<string, unknown> {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new CollaborationCommandValidationError(path, 'must be an object');
    return value as Record<string, unknown>;
  }
  private static integer(value: unknown, path: string, min: number): void {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min) throw new CollaborationCommandValidationError(path, 'must be a safe integer in range');
  }
  private static tasks(value: unknown, path: string, legacy: boolean): void {
    if (!Array.isArray(value) || value.length < 1 || value.length > 5) throw new CollaborationCommandValidationError(path, 'must contain 1-5 tasks');
    value.forEach((item, index) => {
      const task = this.object(item, `${path}[${String(index)}]`), prefix = `${path}[${String(index)}]`;
      const allowed = new Set(['id', 'repositoryId', 'title', 'prompt', 'acceptance', 'dependencies', 'contract', 'budgetMicros', ...(legacy ? ['budget'] : [])]);
      for (const key of Object.keys(task)) if (!allowed.has(key)) throw new CollaborationCommandValidationError(`${prefix}.${key}`, 'unknown field');
      for (const key of ['id', 'repositoryId', 'title', 'prompt']) {
        const field = task[key]; if (typeof field !== 'string' || field.trim() === '' || field.includes('\0')) throw new CollaborationCommandValidationError(`${prefix}.${key}`, 'must be a non-empty string');
      }
      const acceptance = task['acceptance'];
      if (!Array.isArray(acceptance)) throw new CollaborationCommandValidationError(`${prefix}.acceptance`, 'must be a string array');
      acceptance.forEach((line, lineIndex) => { if (typeof line !== 'string' || line.trim() === '' || line.includes('\0')) throw new CollaborationCommandValidationError(`${prefix}.acceptance[${String(lineIndex)}]`, 'must be a non-empty string'); });
      if (task['contract'] !== undefined && (typeof task['contract'] !== 'string' || task['contract'].includes('\0'))) throw new CollaborationCommandValidationError(`${prefix}.contract`, 'must be a string');
      if (task['budgetMicros'] !== undefined) this.integer(task['budgetMicros'], `${prefix}.budgetMicros`, 1);
      if (legacy && task['budget'] !== undefined && typeof task['budget'] !== 'string') throw new CollaborationCommandValidationError(`${prefix}.budget`, 'must be a string');
      if (task['dependencies'] !== undefined) {
        const dependencies = task['dependencies']; if (!Array.isArray(dependencies) || dependencies.length > 5) throw new CollaborationCommandValidationError(`${prefix}.dependencies`, 'must be an array');
        dependencies.forEach((edge: unknown, edgeIndex) => {
          const row = this.object(edge, `${prefix}.dependencies[${String(edgeIndex)}]`), edgePath = `${prefix}.dependencies[${String(edgeIndex)}]`;
          for (const key of Object.keys(row)) if (key !== 'taskId' && key !== 'kind') throw new CollaborationCommandValidationError(`${edgePath}.${key}`, 'unknown field');
          if (typeof row['taskId'] !== 'string' || row['taskId'].trim() === '') throw new CollaborationCommandValidationError(`${edgePath}.taskId`, 'must be a non-empty string');
          if (row['kind'] !== 'commit' && row['kind'] !== 'contract' && row['kind'] !== 'order') throw new CollaborationCommandValidationError(`${edgePath}.kind`, 'invalid dependency kind');
        });
      }
    });
  }
  private static checks(value: unknown, path: string): void {
    if (!Array.isArray(value) || value.length < 1 || value.length > 10) throw new CollaborationCommandValidationError(path, 'must contain 1-10 checks');
    value.forEach((item, index) => {
      const row = this.object(item, `${path}[${String(index)}]`), prefix = `${path}[${String(index)}]`;
      for (const key of Object.keys(row)) if (key !== 'name' && key !== 'command' && key !== 'timeoutMs') throw new CollaborationCommandValidationError(`${prefix}.${key}`, 'unknown field');
      for (const key of ['name', 'command']) if (typeof row[key] !== 'string' || row[key].trim() === '' || row[key].includes('\0')) throw new CollaborationCommandValidationError(`${prefix}.${key}`, 'must be a non-empty string');
      if (row['timeoutMs'] !== undefined) { this.integer(row['timeoutMs'], `${prefix}.timeoutMs`, 1000); if (Number(row['timeoutMs']) > 900000) throw new CollaborationCommandValidationError(`${prefix}.timeoutMs`, 'out of range'); }
    });
  }
  private static directories(value: unknown, path: string): void {
    if (!Array.isArray(value) || value.length > 20) throw new CollaborationCommandValidationError(path, 'must be an array');
    value.forEach((item, index) => {
      const row = this.object(item, `${path}[${String(index)}]`), prefix = `${path}[${String(index)}]`;
      for (const key of Object.keys(row)) if (key !== 'repositoryId' && key !== 'read' && key !== 'write') throw new CollaborationCommandValidationError(`${prefix}.${key}`, 'unknown field');
      if (typeof row['repositoryId'] !== 'string' || row['repositoryId'].trim() === '') throw new CollaborationCommandValidationError(`${prefix}.repositoryId`, 'must be a non-empty string');
      for (const key of ['read', 'write']) { const list = row[key]; if (!Array.isArray(list) || list.length > 30 || list.some((entry) => typeof entry !== 'string' || entry.includes('\0'))) throw new CollaborationCommandValidationError(`${prefix}.${key}`, 'must be a string array'); }
    });
  }
  private static readFiles(value: unknown, path: string): void {
    const root = this.object(value, path), keys = Object.keys(root);
    if (keys.length > 10) throw new CollaborationCommandValidationError(path, 'too many repositories');
    for (const key of keys) {
      const paths = root[key]; if (!Array.isArray(paths) || paths.length > 10 || paths.some((item) => typeof item !== 'string' || item.trim() === '' || item.includes('\0'))) throw new CollaborationCommandValidationError(`${path}.${key}`, 'must be an array of non-empty paths');
    }
  }
}
