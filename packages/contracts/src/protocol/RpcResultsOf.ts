// 由 scripts/GenerateProtocol.ts 根据 protocol/rpc.schema.json 生成，勿手改。
import type { JsonValue } from './JsonValue.ts';

export interface RpcResultsOf {
  "agents.list": {
    "agents": (JsonValue)[];
  };
  "approval.pending": Readonly<Record<string, JsonValue>>;
  "approval.respond": {
    "ok": boolean;
  };
  "approval.tiers": {
    "tiers": (JsonValue)[];
  };
  "attach.read": Readonly<Record<string, JsonValue>>;
  "audit.query": Readonly<Record<string, JsonValue>>;
  "automations.create": Readonly<Record<string, JsonValue>>;
  "automations.delete": Readonly<Record<string, JsonValue>>;
  "automations.list": Readonly<Record<string, JsonValue>>;
  "automations.run": Readonly<Record<string, JsonValue>>;
  "automations.setEnabled": Readonly<Record<string, JsonValue>>;
  "bundle.pack": Readonly<Record<string, JsonValue>>;
  "bundle.unpack": Readonly<Record<string, JsonValue>>;
  "changes.comments.add": {
    "ok": true;
    "comment": Readonly<Record<string, JsonValue>>;
  };
  "changes.comments.delete": {
    "ok": true;
  };
  "changes.comments.list": {
    "comments": ({
      "id": string;
      "path": string;
      "side": "old" | "new";
      "line": number;
      "text": string;
      "ts": string;
    })[];
  };
  "changes.list": Readonly<Record<string, JsonValue>>;
  "changes.revertFile": Readonly<Record<string, JsonValue>>;
  "changes.revertHunk": Readonly<Record<string, JsonValue>>;
  "changes.stageFile": Readonly<Record<string, JsonValue>>;
  "changes.stageHunk": Readonly<Record<string, JsonValue>>;
  "checkpoint.create": Readonly<Record<string, JsonValue>>;
  "checkpoint.list": Readonly<Record<string, JsonValue>>;
  "checkpoint.rollback": Readonly<Record<string, JsonValue>>;
  "collaboration.budget.configure": Readonly<Record<string, JsonValue>>;
  "collaboration.budget.estimate": Readonly<Record<string, JsonValue>>;
  "collaboration.budget.reconcile": Readonly<Record<string, JsonValue>>;
  "collaboration.github.connect": Readonly<Record<string, JsonValue>>;
  "collaboration.github.disconnect": Readonly<Record<string, JsonValue>>;
  "collaboration.member.invite": Readonly<Record<string, JsonValue>>;
  "collaboration.member.revoke": Readonly<Record<string, JsonValue>>;
  "collaboration.order.accept": Readonly<Record<string, JsonValue>>;
  "collaboration.order.archive": Readonly<Record<string, JsonValue>>;
  "collaboration.order.create": Readonly<Record<string, JsonValue>>;
  "collaboration.order.inspect": Readonly<Record<string, JsonValue>>;
  "collaboration.order.integrate": Readonly<Record<string, JsonValue>>;
  "collaboration.order.pause": Readonly<Record<string, JsonValue>>;
  "collaboration.order.plan": Readonly<Record<string, JsonValue>>;
  "collaboration.order.start": Readonly<Record<string, JsonValue>>;
  "collaboration.order.stop": Readonly<Record<string, JsonValue>>;
  "collaboration.organization.create": Readonly<Record<string, JsonValue>>;
  "collaboration.organization.delete": Readonly<Record<string, JsonValue>>;
  "collaboration.organization.rename": Readonly<Record<string, JsonValue>>;
  "collaboration.organization.transfer": Readonly<Record<string, JsonValue>>;
  "collaboration.pr.merge": Readonly<Record<string, JsonValue>>;
  "collaboration.pr.preview": Readonly<Record<string, JsonValue>>;
  "collaboration.pr.publish": Readonly<Record<string, JsonValue>>;
  "collaboration.pr.sync": Readonly<Record<string, JsonValue>>;
  "collaboration.repair.trigger": Readonly<Record<string, JsonValue>>;
  "collaboration.repository.add": Readonly<Record<string, JsonValue>>;
  "collaboration.repository.deactivate": Readonly<Record<string, JsonValue>>;
  "collaboration.repository.update": Readonly<Record<string, JsonValue>>;
  "collaboration.snapshot": Readonly<Record<string, JsonValue>>;
  "collaboration.team.start": Readonly<Record<string, JsonValue>>;
  "collaboration.team.stop": Readonly<Record<string, JsonValue>>;
  "collaboration.webhook.configure": Readonly<Record<string, JsonValue>>;
  "collaboration.webhook.disable": Readonly<Record<string, JsonValue>>;
  "config.get": Readonly<Record<string, JsonValue>>;
  "config.update": Readonly<Record<string, JsonValue>>;
  "context.compact": Readonly<Record<string, JsonValue>>;
  "context.handoff.add": Readonly<Record<string, JsonValue>>;
  "context.handoff.clear": Readonly<Record<string, JsonValue>>;
  "context.studio": Readonly<Record<string, JsonValue>>;
  "context.usage": Readonly<Record<string, JsonValue>>;
  "daemon.status": Readonly<Record<string, JsonValue>>;
  "decision.configure": Readonly<Record<string, JsonValue>>;
  "decision.detail": Readonly<Record<string, JsonValue>>;
  "decision.export": Readonly<Record<string, JsonValue>>;
  "decision.session": Readonly<Record<string, JsonValue>>;
  "delivery.accept": Readonly<Record<string, JsonValue>>;
  "delivery.applyDraft": Readonly<Record<string, JsonValue>>;
  "delivery.archive": Readonly<Record<string, JsonValue>>;
  "delivery.cancelTask": Readonly<Record<string, JsonValue>>;
  "delivery.collaboration": {
    "snapshot": Readonly<Record<string, JsonValue>>;
    "result"?: JsonValue;
  };
  "delivery.conversation": Readonly<Record<string, JsonValue>>;
  "delivery.create": Readonly<Record<string, JsonValue>>;
  "delivery.criteria": Readonly<Record<string, JsonValue>>;
  "delivery.get": Readonly<Record<string, JsonValue>>;
  "delivery.inspect": Readonly<Record<string, JsonValue>>;
  "delivery.integrate": Readonly<Record<string, JsonValue>>;
  "delivery.list": Readonly<Record<string, JsonValue>>;
  "delivery.log": Readonly<Record<string, JsonValue>>;
  "delivery.pause": Readonly<Record<string, JsonValue>>;
  "delivery.plan": Readonly<Record<string, JsonValue>>;
  "delivery.propose": Readonly<Record<string, JsonValue>>;
  "delivery.report": Readonly<Record<string, JsonValue>>;
  "delivery.resolveFinding": Readonly<Record<string, JsonValue>>;
  "delivery.start": Readonly<Record<string, JsonValue>>;
  "delivery.stop": Readonly<Record<string, JsonValue>>;
  "delivery.updateBase": Readonly<Record<string, JsonValue>>;
  "doctor.report": Readonly<Record<string, JsonValue>>;
  "fleet.applyPatch": Readonly<Record<string, JsonValue>>;
  "fleet.cancel": Readonly<Record<string, JsonValue>>;
  "fleet.list": Readonly<Record<string, JsonValue>>;
  "fleet.patch": Readonly<Record<string, JsonValue>>;
  "fs.browse": Readonly<Record<string, JsonValue>>;
  "fs.exists": Readonly<Record<string, JsonValue>>;
  "fs.list": Readonly<Record<string, JsonValue>>;
  "fs.mkdir": Readonly<Record<string, JsonValue>>;
  "fs.read": Readonly<Record<string, JsonValue>>;
  "governance.history": Readonly<Record<string, JsonValue>>;
  "graph.delete": Readonly<Record<string, JsonValue>>;
  "graph.get": Readonly<Record<string, JsonValue>>;
  "graph.list": Readonly<Record<string, JsonValue>>;
  "graph.resume": Readonly<Record<string, JsonValue>>;
  "graph.run": Readonly<Record<string, JsonValue>>;
  "graph.save": Readonly<Record<string, JsonValue>>;
  "graph.status": Readonly<Record<string, JsonValue>>;
  "impact.analyze": Readonly<Record<string, JsonValue>>;
  "impact.dismiss": Readonly<Record<string, JsonValue>>;
  "impact.get": Readonly<Record<string, JsonValue>>;
  "impact.list": Readonly<Record<string, JsonValue>>;
  "kernel.health": {
    "generatedAt": string;
    "uptimeMs": number;
    "sections": (JsonValue)[];
    "summary": string;
  };
  "memory.add": Readonly<Record<string, JsonValue>>;
  "memory.delete": Readonly<Record<string, JsonValue>>;
  "memory.facts": Readonly<Record<string, JsonValue>>;
  "memory.list": Readonly<Record<string, JsonValue>>;
  "memory.search": Readonly<Record<string, JsonValue>>;
  "memory.update": Readonly<Record<string, JsonValue>>;
  "model.adapters": Readonly<Record<string, JsonValue>>;
  "model.catalog": Readonly<Record<string, JsonValue>>;
  "model.pricing": Readonly<Record<string, JsonValue>>;
  "model.probe": Readonly<Record<string, JsonValue>>;
  "modes.get": Readonly<Record<string, JsonValue>>;
  "modes.set": Readonly<Record<string, JsonValue>>;
  "operations.cancel": {
    "id": string;
    "kind": string;
    "state": "queued" | "running" | "waiting_input" | "canceling" | "succeeded" | "failed" | "canceled" | "interrupted" | "needs_reconciliation";
    "sessionId"?: string;
    "targetType"?: string;
    "targetId"?: string;
    "version": number;
    "progress"?: Readonly<Record<string, JsonValue>>;
    "result"?: JsonValue;
    "error"?: {
      "code": string;
      "message": string;
      "retryable"?: boolean;
      "effect"?: string;
    };
    "createdAt": string;
    "updatedAt": string;
    "ownerEpoch": number;
  };
  "operations.events": {
    "operation": {
      "id": string;
      "kind": string;
      "state": "queued" | "running" | "waiting_input" | "canceling" | "succeeded" | "failed" | "canceled" | "interrupted" | "needs_reconciliation";
      "sessionId"?: string;
      "targetType"?: string;
      "targetId"?: string;
      "version": number;
      "progress"?: Readonly<Record<string, JsonValue>>;
      "result"?: JsonValue;
      "error"?: {
        "code": string;
        "message": string;
        "retryable"?: boolean;
        "effect"?: string;
      };
      "createdAt": string;
      "updatedAt": string;
      "ownerEpoch": number;
    };
    "events": ({
      "id": string;
      "seq": number;
      "time": string;
      "type": string;
      "data": Readonly<Record<string, JsonValue>>;
    })[];
    "nextAfter": number;
  };
  "operations.get": {
    "id": string;
    "kind": string;
    "state": "queued" | "running" | "waiting_input" | "canceling" | "succeeded" | "failed" | "canceled" | "interrupted" | "needs_reconciliation";
    "sessionId"?: string;
    "targetType"?: string;
    "targetId"?: string;
    "version": number;
    "progress"?: Readonly<Record<string, JsonValue>>;
    "result"?: JsonValue;
    "error"?: {
      "code": string;
      "message": string;
      "retryable"?: boolean;
      "effect"?: string;
    };
    "createdAt": string;
    "updatedAt": string;
    "ownerEpoch": number;
  };
  "operations.list": {
    "items": ({
      "id": string;
      "kind": string;
      "state": "queued" | "running" | "waiting_input" | "canceling" | "succeeded" | "failed" | "canceled" | "interrupted" | "needs_reconciliation";
      "sessionId"?: string;
      "targetType"?: string;
      "targetId"?: string;
      "version": number;
      "progress"?: Readonly<Record<string, JsonValue>>;
      "result"?: JsonValue;
      "error"?: {
        "code": string;
        "message": string;
        "retryable"?: boolean;
        "effect"?: string;
      };
      "createdAt": string;
      "updatedAt": string;
      "ownerEpoch": number;
    })[];
    "nextCursor"?: string;
  };
  "operations.retry": {
    "id": string;
    "kind": string;
    "state": "queued" | "running" | "waiting_input" | "canceling" | "succeeded" | "failed" | "canceled" | "interrupted" | "needs_reconciliation";
    "sessionId"?: string;
    "targetType"?: string;
    "targetId"?: string;
    "version": number;
    "progress"?: Readonly<Record<string, JsonValue>>;
    "result"?: JsonValue;
    "error"?: {
      "code": string;
      "message": string;
      "retryable"?: boolean;
      "effect"?: string;
    };
    "createdAt": string;
    "updatedAt": string;
    "ownerEpoch": number;
  };
  "operations.start": {
    "id": string;
    "kind": string;
    "state": "queued" | "running" | "waiting_input" | "canceling" | "succeeded" | "failed" | "canceled" | "interrupted" | "needs_reconciliation";
    "sessionId"?: string;
    "targetType"?: string;
    "targetId"?: string;
    "version": number;
    "progress"?: Readonly<Record<string, JsonValue>>;
    "result"?: JsonValue;
    "error"?: {
      "code": string;
      "message": string;
      "retryable"?: boolean;
      "effect"?: string;
    };
    "createdAt": string;
    "updatedAt": string;
    "ownerEpoch": number;
  };
  "plugins.install": Readonly<Record<string, JsonValue>>;
  "plugins.list": Readonly<Record<string, JsonValue>>;
  "plugins.reload": Readonly<Record<string, JsonValue>>;
  "plugins.remove": Readonly<Record<string, JsonValue>>;
  "plugins.search": Readonly<Record<string, JsonValue>>;
  "profile.active": Readonly<Record<string, JsonValue>>;
  "profile.apply": Readonly<Record<string, JsonValue>>;
  "profile.delete": Readonly<Record<string, JsonValue>>;
  "profile.list": Readonly<Record<string, JsonValue>>;
  "profile.save": Readonly<Record<string, JsonValue>>;
  "proof.build": Readonly<Record<string, JsonValue>>;
  "proof.export": Readonly<Record<string, JsonValue>>;
  "proof.turns": Readonly<Record<string, JsonValue>>;
  "proof.verify": Readonly<Record<string, JsonValue>>;
  "question.pending": Readonly<Record<string, JsonValue>>;
  "question.respond": {
    "ok": boolean;
    "error"?: string;
  };
  "quota.get": {
    "dailyTokens": number;
    "effectiveTokens": number;
    "usedTokens": number;
    "remainingPercent": number;
    "models": (JsonValue)[];
    "source": "local-budget";
  };
  "quota.set": {
    "dailyTokens": number;
    "effectiveTokens": number;
    "usedTokens": number;
    "remainingPercent": number;
    "models": (JsonValue)[];
    "source": "local-budget";
  };
  "rpc.list": {
    "count": number;
    "methods": ({
      "method": string;
      "owner": string;
      "source": "builtin" | "plugin";
    })[];
  };
  "search.all": Readonly<Record<string, JsonValue>>;
  "sessions.archive": Readonly<Record<string, JsonValue>>;
  "sessions.delete": Readonly<Record<string, JsonValue>>;
  "sessions.fork": Readonly<Record<string, JsonValue>>;
  "sessions.list": {
    "sessions": (JsonValue)[];
  };
  "sessions.rename": Readonly<Record<string, JsonValue>>;
  "sessions.reorder": Readonly<Record<string, JsonValue>>;
  "sessions.setPinned": Readonly<Record<string, JsonValue>>;
  "sessions.setWorkspace": Readonly<Record<string, JsonValue>>;
  "skills.apply": Readonly<Record<string, JsonValue>>;
  "skills.delete": Readonly<Record<string, JsonValue>>;
  "skills.diff": Readonly<Record<string, JsonValue>>;
  "skills.get": Readonly<Record<string, JsonValue>>;
  "skills.list": Readonly<Record<string, JsonValue>>;
  "threads.continue": {
    "threadId": string;
    "finalText"?: string;
    "steps"?: number;
  };
  "threads.create": {
    "threadId": string;
    "finalText"?: string;
    "steps"?: number;
  };
  "threads.fork": {
    "threadId": string;
    "finalText"?: string;
    "steps"?: number;
  };
  "threads.get": {
    "threadId": string;
    "items": (JsonValue)[];
    "hasMore"?: boolean;
    "oldestId"?: string;
    "error"?: string;
  };
  "threads.rewind": {
    "ok": boolean;
    "kept"?: number;
    "dropped"?: number;
    "error"?: string;
  };
  "trace.read": Readonly<Record<string, JsonValue>>;
  "turns.abort": {
    "ok": boolean;
    "threadId"?: string | null;
    "abortedGraphs"?: JsonValue;
  };
  "turns.interject": Readonly<Record<string, JsonValue>>;
  "turns.run": {
    "threadId": string;
    "finalText"?: string;
    "steps"?: number;
    "operationId"?: string;
  };
  "turns.steer": Readonly<Record<string, JsonValue>>;
  "usage.stats": Readonly<Record<string, JsonValue>>;
  "vault.delete": Readonly<Record<string, JsonValue>>;
  "vault.list": Readonly<Record<string, JsonValue>>;
  "vault.set": Readonly<Record<string, JsonValue>>;
  "workspace.add": Readonly<Record<string, JsonValue>>;
  "workspace.list": {
    "workspaces": (string)[];
    "current": string;
  };
  "workspace.remove": Readonly<Record<string, JsonValue>>;
  "workspace.switch": Readonly<Record<string, JsonValue>>;
}
