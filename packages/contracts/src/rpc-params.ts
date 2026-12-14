// 由 scripts/generateRpcParams.ts 生成，勿手改。
// 重新生成：node scripts/generateRpcParams.ts
import type { RpcMethod } from './rpc-methods.ts';

/** 参数字段类型（unknown = 已知字段名但类型无法从字面量推断，不校验）。 */
export type RpcParamFieldType = 'string' | 'number' | 'boolean' | 'array' | 'object' | 'unknown';

/** 单个字段 schema。 */
export interface RpcParamField {
  readonly type: RpcParamFieldType;
  readonly required?: boolean;
  readonly enum?: readonly (string | number | boolean)[];
  readonly format?: 'path' | 'id' | 'iso-time' | 'sha256' | 'url';
  readonly items?: RpcParamField;
  readonly properties?: Readonly<Record<string, RpcParamField>>;
  readonly additionalProperties?: boolean;
}

/** 方法 → 参数字段表；空对象表示该方法的入参尚未声明（只校验 params 是对象）。 */
export const RPC_PARAM_SCHEMAS: Readonly<
  Record<RpcMethod, Readonly<Record<string, RpcParamField>>>
> = {
  'agents.list': {

  },
  'approval.pending': {

  },
  'approval.respond': {
    "requestId": {"type":"string","format":"id","required":true},
    "decision": {"type":"string","required":true},
  },
  'approval.tiers': {

  },
  'attach.read': {
    "paths": {"type":"array","required":true,"items":{"type":"string","required":true}},
  },
  'audit.query': {

  },
  'automations.create': {

  },
  'automations.delete': {
    "id": {"type":"string","format":"id","required":true},
  },
  'automations.list': {

  },
  'automations.run': {
    "id": {"type":"string","format":"id","required":true},
  },
  'automations.setEnabled': {
    "id": {"type":"string","format":"id","required":true},
    "enabled": {"type":"boolean","required":true},
  },
  'bundle.pack': {

  },
  'bundle.unpack': {
    "zipPath": {"type":"string","required":true},
  },
  'changes.comments.add': {
    "path": {"type":"string","required":true},
    "side": {"type":"string","required":true},
    "line": {"type":"number","required":true},
    "text": {"type":"string","required":true},
  },
  'changes.comments.delete': {
    "id": {"type":"string","format":"id","required":true},
  },
  'changes.comments.list': {

  },
  'changes.list': {
    "path": {"type":"string","required":true},
  },
  'changes.revertFile': {
    "path": {"type":"string","required":true},
  },
  'changes.revertHunk': {
    "path": {"type":"string","required":true},
    "hunk": {"type":"object","required":true},
  },
  'changes.stageFile': {
    "path": {"type":"string","required":true},
  },
  'changes.stageHunk': {
    "path": {"type":"string","required":true},
    "hunk": {"type":"object","required":true},
    "isNew": {"type":"boolean","required":false},
  },
  'checkpoint.create': {
    "sessionId": {"type":"string","format":"id","required":true},
    "label": {"type":"string","required":true},
  },
  'checkpoint.list': {
    "sessionId": {"type":"string","format":"id","required":true},
  },
  'checkpoint.rollback': {
    "sessionId": {"type":"string","format":"id","required":true},
    "label": {"type":"string","required":false},
  },
  'config.get': {

  },
  'config.update': {

  },
  'context.compact': {
    "threadId": {"type":"string","format":"id","required":true},
    "confirm": {"type":"boolean","required":false},
  },
  'context.handoff.add': {
    "text": {"type":"string","required":true},
    "tags": {"type":"array","required":false,"items":{"type":"string","required":true}},
  },
  'context.handoff.clear': {

  },
  'context.studio': {
    "threadId": {"type":"string","format":"id","required":true},
  },
  'context.usage': {
    "threadId": {"type":"string","format":"id","required":true},
  },
  'daemon.status': {

  },
  'decision.configure': {
    "enabled": {"type":"boolean","required":true},
    "confirm": {"type":"boolean","required":false},
  },
  'decision.detail': {
    "threadId": {"type":"string","format":"id","required":true},
    "recordId": {"type":"string","format":"id","required":true},
  },
  'decision.export': {
    "threadId": {"type":"string","format":"id","required":true},
    "confirm": {"type":"boolean","required":false},
  },
  'decision.session': {
    "threadId": {"type":"string","format":"id","required":true},
  },
  'delivery.accept': {
    "repo": {"type":"string","required":false},
    "id": {"type":"string","format":"id","required":true},
    "commit": {"type":"string","required":true},
  },
  'delivery.applyDraft': {
    "repo": {"type":"string","required":false},
    "id": {"type":"string","format":"id","required":true},
  },
  'delivery.archive': {
    "repo": {"type":"string","required":false},
    "id": {"type":"string","format":"id","required":true},
    "discard": {"type":"boolean","required":true},
  },
  'delivery.cancelTask': {
    "repo": {"type":"string","required":false},
    "id": {"type":"string","format":"id","required":true},
    "taskId": {"type":"string","format":"id","required":true},
  },
  'delivery.collaboration': {
    "op": {"type":"string","required":true},
    "repo": {"type":"string","required":false},
  },
  'delivery.conversation': {
    "repo": {"type":"string","required":false},
    "id": {"type":"string","format":"id","required":true},
    "taskId": {"type":"string","format":"id","required":true},
    "attemptId": {"type":"string","format":"id","required":true},
  },
  'delivery.create': {
    "requestId": {"type":"string","format":"id","required":true},
    "goal": {"type":"string","required":true},
    "acceptance": {"type":"array","required":false,"items":{"type":"string","required":true}},
    "checks": {"type":"array","required":true},
    "title": {"type":"string","required":false},
    "concurrency": {"type":"number","required":false},
    "targetRef": {"type":"string","required":false},
    "baseArtifact": {"type":"string","required":false},
    "dependencyPolicy": {"type":"string","required":false,"enum":["manual","lockfile"]},
    "allowedPaths": {"type":"array","required":false,"items":{"type":"string","required":true}},
    "forbiddenPaths": {"type":"array","required":false,"items":{"type":"string","required":true}},
    "budget": {"type":"object","required":false,"additionalProperties":true},
    "evidence": {"type":"array","required":false},
    "keepOnFailure": {"type":"boolean","required":false},
  },
  'delivery.criteria': {
    "repo": {"type":"string","required":false},
    "id": {"type":"string","format":"id","required":true},
    "acceptance": {"type":"array","required":false,"items":{"type":"string","required":true}},
  },
  'delivery.get': {
    "repo": {"type":"string","required":false},
    "id": {"type":"string","format":"id","required":true},
  },
  'delivery.inspect': {
    "repo": {"type":"string","required":false},
    "id": {"type":"string","format":"id","required":true},
    "taskId": {"type":"string","format":"id","required":true},
  },
  'delivery.integrate': {
    "repo": {"type":"string","required":false},
    "id": {"type":"string","format":"id","required":true},
  },
  'delivery.list': {
    "repo": {"type":"string","required":false},
  },
  'delivery.log': {
    "repo": {"type":"string","required":false},
    "id": {"type":"string","format":"id","required":true},
    "evidenceId": {"type":"string","format":"id","required":true},
  },
  'delivery.pause': {
    "repo": {"type":"string","required":false},
    "id": {"type":"string","format":"id","required":true},
  },
  'delivery.plan': {
    "repo": {"type":"string","required":false},
    "id": {"type":"string","format":"id","required":true},
    "tasks": {"type":"array","required":true},
    "planVersion": {"type":"number","required":true},
    "acceptance": {"type":"array","required":false,"items":{"type":"string","required":true}},
  },
  'delivery.propose': {
    "repo": {"type":"string","required":false},
    "id": {"type":"string","format":"id","required":true},
  },
  'delivery.report': {
    "repo": {"type":"string","required":false},
    "id": {"type":"string","format":"id","required":true},
  },
  'delivery.resolveFinding': {
    "repo": {"type":"string","required":false},
    "id": {"type":"string","format":"id","required":true},
    "taskId": {"type":"string","format":"id","required":true},
    "findingId": {"type":"string","format":"id","required":true},
    "resolution": {"type":"string","required":true,"enum":["dismissed","accepted"]},
    "reason": {"type":"string","required":true},
  },
  'delivery.start': {
    "repo": {"type":"string","required":false},
    "id": {"type":"string","format":"id","required":true},
    "planVersion": {"type":"number","required":true},
  },
  'delivery.stop': {
    "repo": {"type":"string","required":false},
    "id": {"type":"string","format":"id","required":true},
  },
  'delivery.updateBase': {
    "repo": {"type":"string","required":false},
    "id": {"type":"string","format":"id","required":true},
  },
  'doctor.report': {
    "workspaceRoot": {"type":"string","required":true},
  },
  'fleet.applyPatch': {
    "path": {"type":"string","required":true},
    "confirm": {"type":"boolean","required":false},
  },
  'fleet.cancel': {
    "callId": {"type":"string","format":"id","required":true},
  },
  'fleet.list': {
    "threadId": {"type":"string","format":"id","required":true},
  },
  'fleet.patch': {
    "path": {"type":"string","required":true},
  },
  'fs.browse': {
    "path": {"type":"string","required":true},
    "includeFiles": {"type":"boolean","required":false},
  },
  'fs.exists': {
    "path": {"type":"string","required":true},
  },
  'fs.list': {
    "depth": {"type":"number","required":false},
  },
  'fs.mkdir': {
    "parent": {"type":"string","required":true},
    "name": {"type":"string","required":true},
  },
  'fs.read': {
    "path": {"type":"string","required":true},
  },
  'governance.history': {

  },
  'graph.delete': {
    "id": {"type":"string","format":"id","required":true},
  },
  'graph.get': {
    "id": {"type":"string","format":"id","required":true},
  },
  'graph.list': {

  },
  'graph.resume': {
    "runId": {"type":"string","format":"id","required":true},
  },
  'graph.run': {
    "id": {"type":"string","format":"id","required":true},
    "def": {"type":"object","required":true},
  },
  'graph.save': {
    "def": {"type":"object","required":true},
  },
  'graph.status': {
    "runId": {"type":"string","format":"id","required":true},
  },
  'kernel.health': {

  },
  'memory.add': {

  },
  'memory.delete': {
    "id": {"type":"string","format":"id","required":true},
  },
  'memory.facts': {

  },
  'memory.list': {

  },
  'memory.search': {
    "query": {"type":"string","required":true},
    "limit": {"type":"number","required":false},
  },
  'memory.update': {

  },
  'model.adapters': {

  },
  'model.catalog': {

  },
  'model.pricing': {

  },
  'model.probe': {
    "provider": {"type":"string","required":true},
  },
  'modes.get': {
    "threadId": {"type":"string","format":"id","required":true},
  },
  'modes.set': {
    "threadId": {"type":"string","format":"id","required":true},
    "goal": {"type":"string","required":false},
    "planMode": {"type":"boolean","required":false},
    "sketchMode": {"type":"boolean","required":false},
  },
  'plugins.install': {
    "name": {"type":"string","required":true},
  },
  'plugins.list': {

  },
  'plugins.reload': {

  },
  'plugins.remove': {
    "name": {"type":"string","required":true},
  },
  'plugins.search': {
    "query": {"type":"string","required":true},
  },
  'profile.active': {

  },
  'profile.apply': {
    "id": {"type":"string","format":"id","required":true},
  },
  'profile.delete': {
    "id": {"type":"string","format":"id","required":true},
  },
  'profile.list': {

  },
  'profile.save': {
    "profile": {"type":"object","required":true},
  },
  'proof.build': {
    "threadId": {"type":"string","format":"id","required":true},
    "turnIndex": {"type":"number","required":true},
  },
  'proof.export': {
    "threadId": {"type":"string","format":"id","required":true},
    "turnIndex": {"type":"number","required":true},
  },
  'proof.turns': {
    "threadId": {"type":"string","format":"id","required":true},
  },
  'proof.verify': {
    "bundle": {"type":"object","required":true},
  },
  'question.pending': {

  },
  'question.respond': {
    "requestId": {"type":"string","format":"id","required":true},
    "answers": {"type":"array","required":true},
  },
  'quota.get': {

  },
  'quota.set': {

  },
  'rpc.list': {

  },
  'search.all': {
    "query": {"type":"string","required":true},
    "limit": {"type":"number","required":false},
  },
  'sessions.archive': {
    "sessionId": {"type":"string","format":"id","required":true},
    "archived": {"type":"boolean","required":true},
  },
  'sessions.delete': {
    "sessionId": {"type":"string","format":"id","required":true},
  },
  'sessions.fork': {
    "sessionId": {"type":"string","format":"id","required":true},
  },
  'sessions.list': {
    "includeArchived": {"type":"boolean","required":false},
    "includeMock": {"type":"boolean","required":false},
    "workspace": {"type":"string","required":false},
  },
  'sessions.rename': {
    "sessionId": {"type":"string","format":"id","required":true},
    "title": {"type":"string","required":true},
  },
  'sessions.reorder': {
    "ids": {"type":"array","required":true,"items":{"type":"string","required":true}},
  },
  'sessions.setPinned': {
    "sessionId": {"type":"string","format":"id","required":true},
    "pinned": {"type":"boolean","required":true},
  },
  'sessions.setWorkspace': {
    "sessionId": {"type":"string","format":"id","required":true},
    "workspace": {"type":"string","required":true},
  },
  'skills.apply': {

  },
  'skills.delete': {
    "name": {"type":"string","required":true},
  },
  'skills.diff': {

  },
  'skills.get': {
    "name": {"type":"string","required":true},
  },
  'skills.list': {

  },
  'threads.continue': {
    "threadId": {"type":"string","format":"id","required":true},
    "prompt": {"type":"string","required":true},
  },
  'threads.create': {
    "prompt": {"type":"string","required":true},
    "threadId": {"type":"string","format":"id","required":false},
  },
  'threads.fork': {
    "threadId": {"type":"string","format":"id","required":true},
  },
  'threads.get': {
    "threadId": {"type":"string","format":"id","required":true},
    "limit": {"type":"number","required":false},
    "before": {"type":"string","format":"id","required":false},
  },
  'threads.rewind': {
    "threadId": {"type":"string","format":"id","required":true},
    "keepEventId": {"type":"string","format":"id","required":true},
  },
  'trace.read': {

  },
  'turns.abort': {
    "threadId": {"type":"string","format":"id","required":false},
  },
  'turns.interject': {
    "threadId": {"type":"string","format":"id","required":true},
    "prompt": {"type":"string","required":true},
    "images": {"type":"array","required":false},
    "files": {"type":"array","required":false},
  },
  'turns.run': {
    "threadId": {"type":"string","format":"id","required":false},
    "prompt": {"type":"string","required":true},
    "images": {"type":"array","required":false},
    "files": {"type":"array","required":false},
  },
  'turns.steer': {
    "threadId": {"type":"string","format":"id","required":true},
    "text": {"type":"string","required":true},
    "images": {"type":"array","required":false},
    "files": {"type":"array","required":false},
  },
  'usage.stats': {

  },
  'vault.delete': {
    "name": {"type":"string","required":true},
  },
  'vault.list': {

  },
  'vault.set': {
    "name": {"type":"string","required":true},
    "secret": {"type":"string","required":true},
  },
  'workspace.add': {
    "path": {"type":"string","required":true},
  },
  'workspace.list': {

  },
  'workspace.remove': {
    "path": {"type":"string","required":true},
  },
  'workspace.switch': {
    "path": {"type":"string","required":true},
  },
};
