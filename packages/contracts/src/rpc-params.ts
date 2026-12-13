// 由 scripts/generateRpcParams.ts 生成，勿手改。
// 重新生成：node scripts/generateRpcParams.ts
import type { RpcMethod } from './rpc-methods.ts';

/** 参数字段类型（unknown = 已知字段名但类型无法从字面量推断，不校验）。 */
export type RpcParamFieldType = 'string' | 'number' | 'boolean' | 'array' | 'object' | 'unknown';

/** 单个字段 schema。 */
export interface RpcParamField {
  readonly type: RpcParamFieldType;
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
    "requestId": { type: 'unknown' },
    "decision": { type: 'unknown' },
  },
  'approval.tiers': {

  },
  'attach.read': {
    "paths": { type: 'unknown' },
  },
  'audit.query': {

  },
  'automations.create': {

  },
  'automations.delete': {
    "id": { type: 'unknown' },
  },
  'automations.list': {

  },
  'automations.run': {
    "id": { type: 'unknown' },
  },
  'automations.setEnabled': {
    "id": { type: 'unknown' },
    "enabled": { type: 'unknown' },
  },
  'bundle.pack': {

  },
  'bundle.unpack': {
    "zipPath": { type: 'unknown' },
  },
  'changes.comments.add': {
    "path": { type: 'unknown' },
    "side": { type: 'unknown' },
    "line": { type: 'unknown' },
    "text": { type: 'unknown' },
  },
  'changes.comments.delete': {
    "id": { type: 'unknown' },
  },
  'changes.comments.list': {

  },
  'changes.list': {
    "path": { type: 'unknown' },
  },
  'changes.revertFile': {
    "path": { type: 'unknown' },
  },
  'changes.revertHunk': {
    "path": { type: 'unknown' },
    "hunk": { type: 'unknown' },
  },
  'changes.stageFile': {
    "path": { type: 'unknown' },
  },
  'changes.stageHunk': {
    "path": { type: 'unknown' },
    "hunk": { type: 'unknown' },
    "isNew": { type: 'unknown' },
  },
  'checkpoint.create': {
    "sessionId": { type: 'unknown' },
    "label": { type: 'unknown' },
  },
  'checkpoint.list': {
    "sessionId": { type: 'unknown' },
  },
  'checkpoint.rollback': {
    "sessionId": { type: 'unknown' },
    "label": { type: 'unknown' },
  },
  'config.get': {

  },
  'config.update': {

  },
  'context.compact': {
    "threadId": { type: 'unknown' },
    "confirm": { type: 'boolean' },
  },
  'context.handoff.add': {
    "text": { type: 'unknown' },
    "tags": { type: 'unknown' },
  },
  'context.handoff.clear': {

  },
  'context.studio': {
    "threadId": { type: 'unknown' },
  },
  'context.usage': {
    "threadId": { type: 'unknown' },
  },
  'daemon.status': {

  },
  'decision.configure': {
    "enabled": { type: 'unknown' },
    "confirm": { type: 'boolean' },
  },
  'decision.detail': {
    "threadId": { type: 'unknown' },
    "recordId": { type: 'unknown' },
  },
  'decision.export': {
    "threadId": { type: 'unknown' },
    "confirm": { type: 'boolean' },
  },
  'decision.session': {
    "threadId": { type: 'unknown' },
  },
  'delivery.accept': {
    "repo": { type: 'unknown' },
    "id": { type: 'unknown' },
    "commit": { type: 'unknown' },
  },
  'delivery.applyDraft': {
    "repo": { type: 'unknown' },
    "id": { type: 'unknown' },
  },
  'delivery.archive': {
    "repo": { type: 'unknown' },
    "id": { type: 'unknown' },
    "discard": { type: 'unknown' },
  },
  'delivery.cancelTask': {
    "repo": { type: 'unknown' },
    "id": { type: 'unknown' },
    "taskId": { type: 'unknown' },
  },
  'delivery.collaboration': {
    "op": { type: 'unknown' },
  },
  'delivery.conversation': {
    "repo": { type: 'unknown' },
    "id": { type: 'unknown' },
    "taskId": { type: 'unknown' },
    "attemptId": { type: 'unknown' },
  },
  'delivery.create': {

  },
  'delivery.criteria': {
    "repo": { type: 'unknown' },
    "id": { type: 'unknown' },
    "acceptance": { type: 'unknown' },
  },
  'delivery.get': {
    "repo": { type: 'unknown' },
    "id": { type: 'unknown' },
  },
  'delivery.inspect': {
    "repo": { type: 'unknown' },
    "id": { type: 'unknown' },
    "taskId": { type: 'unknown' },
  },
  'delivery.integrate': {
    "repo": { type: 'unknown' },
    "id": { type: 'unknown' },
  },
  'delivery.list': {
    "repo": { type: 'unknown' },
  },
  'delivery.log': {
    "repo": { type: 'unknown' },
    "id": { type: 'unknown' },
    "evidenceId": { type: 'unknown' },
  },
  'delivery.pause': {
    "repo": { type: 'unknown' },
    "id": { type: 'unknown' },
  },
  'delivery.plan': {
    "repo": { type: 'unknown' },
    "id": { type: 'unknown' },
    "tasks": { type: 'unknown' },
    "planVersion": { type: 'unknown' },
    "acceptance": { type: 'unknown' },
  },
  'delivery.propose': {
    "repo": { type: 'unknown' },
    "id": { type: 'unknown' },
  },
  'delivery.report': {
    "repo": { type: 'unknown' },
    "id": { type: 'unknown' },
  },
  'delivery.resolveFinding': {
    "repo": { type: 'unknown' },
    "id": { type: 'unknown' },
    "taskId": { type: 'unknown' },
    "findingId": { type: 'unknown' },
    "resolution": { type: 'unknown' },
    "reason": { type: 'unknown' },
  },
  'delivery.start': {
    "repo": { type: 'unknown' },
    "id": { type: 'unknown' },
    "planVersion": { type: 'unknown' },
  },
  'delivery.stop': {
    "repo": { type: 'unknown' },
    "id": { type: 'unknown' },
  },
  'delivery.updateBase': {
    "repo": { type: 'unknown' },
    "id": { type: 'unknown' },
  },
  'doctor.report': {
    "workspaceRoot": { type: 'unknown' },
  },
  'fleet.applyPatch': {
    "path": { type: 'unknown' },
    "confirm": { type: 'boolean' },
  },
  'fleet.cancel': {
    "callId": { type: 'unknown' },
  },
  'fleet.list': {
    "threadId": { type: 'unknown' },
  },
  'fleet.patch': {
    "path": { type: 'unknown' },
  },
  'fs.browse': {
    "path": { type: 'unknown' },
    "includeFiles": { type: 'unknown' },
  },
  'fs.exists': {
    "path": { type: 'unknown' },
  },
  'fs.list': {
    "depth": { type: 'unknown' },
  },
  'fs.mkdir': {
    "parent": { type: 'unknown' },
    "name": { type: 'unknown' },
  },
  'fs.read': {
    "path": { type: 'unknown' },
  },
  'governance.history': {

  },
  'graph.delete': {
    "id": { type: 'unknown' },
  },
  'graph.get': {
    "id": { type: 'unknown' },
  },
  'graph.list': {

  },
  'graph.resume': {
    "runId": { type: 'unknown' },
  },
  'graph.run': {
    "id": { type: 'unknown' },
    "def": { type: 'unknown' },
  },
  'graph.save': {
    "def": { type: 'unknown' },
  },
  'graph.status': {
    "runId": { type: 'unknown' },
  },
  'kernel.health': {

  },
  'memory.add': {

  },
  'memory.delete': {
    "id": { type: 'unknown' },
  },
  'memory.facts': {

  },
  'memory.list': {

  },
  'memory.search': {
    "query": { type: 'unknown' },
    "limit": { type: 'unknown' },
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
    "provider": { type: 'unknown' },
  },
  'modes.get': {
    "threadId": { type: 'unknown' },
  },
  'modes.set': {
    "threadId": { type: 'unknown' },
  },
  'plugins.install': {
    "name": { type: 'unknown' },
  },
  'plugins.list': {

  },
  'plugins.reload': {

  },
  'plugins.remove': {
    "name": { type: 'unknown' },
  },
  'plugins.search': {
    "query": { type: 'unknown' },
  },
  'profile.active': {

  },
  'profile.apply': {
    "id": { type: 'unknown' },
  },
  'profile.delete': {
    "id": { type: 'unknown' },
  },
  'profile.list': {

  },
  'profile.save': {
    "profile": { type: 'unknown' },
  },
  'proof.build': {
    "threadId": { type: 'unknown' },
    "turnIndex": { type: 'unknown' },
  },
  'proof.export': {
    "threadId": { type: 'unknown' },
    "turnIndex": { type: 'unknown' },
  },
  'proof.turns': {
    "threadId": { type: 'unknown' },
  },
  'proof.verify': {
    "bundle": { type: 'unknown' },
  },
  'question.pending': {

  },
  'question.respond': {
    "requestId": { type: 'unknown' },
    "answers": { type: 'unknown' },
  },
  'quota.get': {

  },
  'quota.set': {

  },
  'rpc.list': {

  },
  'search.all': {
    "query": { type: 'unknown' },
    "limit": { type: 'unknown' },
  },
  'sessions.archive': {
    "sessionId": { type: 'unknown' },
    "archived": { type: 'unknown' },
  },
  'sessions.delete': {
    "sessionId": { type: 'unknown' },
  },
  'sessions.fork': {
    "sessionId": { type: 'unknown' },
  },
  'sessions.list': {
    "includeArchived": { type: 'unknown' },
  },
  'sessions.rename': {
    "sessionId": { type: 'unknown' },
    "title": { type: 'unknown' },
  },
  'sessions.reorder': {
    "ids": { type: 'unknown' },
  },
  'sessions.setPinned': {
    "sessionId": { type: 'unknown' },
    "pinned": { type: 'unknown' },
  },
  'sessions.setWorkspace': {
    "sessionId": { type: 'unknown' },
    "workspace": { type: 'unknown' },
  },
  'skills.apply': {

  },
  'skills.delete': {
    "name": { type: 'unknown' },
  },
  'skills.diff': {

  },
  'skills.get': {
    "name": { type: 'unknown' },
  },
  'skills.list': {

  },
  'threads.continue': {

  },
  'threads.create': {

  },
  'threads.fork': {

  },
  'threads.get': {
    "threadId": { type: 'unknown' },
  },
  'threads.rewind': {
    "threadId": { type: 'unknown' },
    "keepEventId": { type: 'unknown' },
  },
  'trace.read': {

  },
  'turns.abort': {
    "threadId": { type: 'unknown' },
  },
  'turns.interject': {

  },
  'turns.run': {

  },
  'turns.steer': {

  },
  'usage.stats': {

  },
  'vault.delete': {
    "name": { type: 'unknown' },
  },
  'vault.list': {

  },
  'vault.set': {
    "name": { type: 'unknown' },
    "secret": { type: 'unknown' },
  },
  'workspace.add': {
    "path": { type: 'unknown' },
  },
  'workspace.list': {

  },
  'workspace.remove': {
    "path": { type: 'unknown' },
  },
  'workspace.switch': {
    "path": { type: 'unknown' },
  },
};
