import { describe, expect, it } from 'vitest';
import { coreModules } from '../src/apps/server/modules/index.ts';
import type { ServerModuleContext } from '../src/apps/server/core/ServerModule.ts';
import type { ServerServices } from '../src/apps/server/core/ServerServices.ts';

/**
 * RPC parity 快照 —— 模块化重构后的「方法全集钉子」。
 *
 * 为什么需要：91 个 RPC 方法曾散布 6 个层文件、协议 schema 只覆盖 8 个、Web 客户端手写镜像。
 * 模块化后方法清单有唯一出处（`coreModules()`），本快照保证：
 *  1. 任何新增/删除 RPC 都**有意识**地改这份快照（顺手同步 web/src/core/ApiClient.ts 与文档）；
 *  2. 永不出现同名方法被两个模块静默覆盖（registerModules 启动期也会抛错，这里是测试面镜像）。
 */

/** 用桩 services 走一遍 register，只收集方法名（闭包不会真的解引用服务）。 */
function collectMethods(modules: readonly { name: string; register(ctx: ServerModuleContext): void }[]): {
  method: string;
  owner: string;
}[] {
  const out: { method: string; owner: string }[] = [];
  const seen = new Map<string, string>();
  for (const module of modules) {
    const ctx: ServerModuleContext = {
      // 桩：只承载 `options`（plugins/automations 模块在 register 期读取一次）。
      // registry 给空对象（truthy）：市场 5 方法才会计数；闭包在调用期才会真正用到它。
      // ⚠️ 脆弱性：本桩能工作依赖「register 期只读 options.registry/automations」这一现状——
      // 未来模块在 register 期解引用更深字段会以 TypeError 暴露，属预期信号。
      // 快照口径 = registry 已注入形态（92）；无 registry 部署少 5 个市场方法
      // （嵌入模式 rpc.list.count=88 属正常，勿「修」）。
      services: { options: { registry: {} } } as unknown as ServerServices,
      rpc: (method) => {
        const previous = seen.get(method);
        expect(previous, `方法 ${method} 被重复注册：${String(previous)} 与 ${module.name}`).toBeUndefined();
        seen.set(method, module.name);
        out.push({ method, owner: module.name });
      },
      notify: () => undefined,
      messageOf: (error) => String(error),
    };
    module.register(ctx);
  }
  return out;
}

describe('RPC parity 快照（coreModules）', () => {
  const entries = collectMethods(coreModules());
  const methods = entries.map((e) => e.method).sort();

  it('方法总数 == 182（含 impact 域 4 方法、持久化操作 6 方法与协作 33 个独立命令；同步 Web 客户端）', () => {
    expect(methods.length).toBe(182);
  });

  it('全量方法清单（按域前缀分组快照）', () => {
    expect(methods).toMatchInlineSnapshot(`
      [
        "agents.list",
        "approval.pending",
        "approval.respond",
        "approval.tiers",
        "attach.read",
        "audit.query",
        "automations.create",
        "automations.delete",
        "automations.list",
        "automations.run",
        "automations.setEnabled",
        "bundle.pack",
        "bundle.unpack",
        "changes.comments.add",
        "changes.comments.delete",
        "changes.comments.list",
        "changes.list",
        "changes.revertFile",
        "changes.revertHunk",
        "changes.stageFile",
        "changes.stageHunk",
        "checkpoint.create",
        "checkpoint.list",
        "checkpoint.rollback",
        "collaboration.budget.configure",
        "collaboration.budget.estimate",
        "collaboration.budget.reconcile",
        "collaboration.github.connect",
        "collaboration.github.disconnect",
        "collaboration.member.invite",
        "collaboration.member.revoke",
        "collaboration.order.accept",
        "collaboration.order.archive",
        "collaboration.order.create",
        "collaboration.order.inspect",
        "collaboration.order.integrate",
        "collaboration.order.pause",
        "collaboration.order.plan",
        "collaboration.order.start",
        "collaboration.order.stop",
        "collaboration.organization.create",
        "collaboration.organization.delete",
        "collaboration.organization.rename",
        "collaboration.organization.transfer",
        "collaboration.pr.merge",
        "collaboration.pr.preview",
        "collaboration.pr.publish",
        "collaboration.pr.sync",
        "collaboration.repair.trigger",
        "collaboration.repository.add",
        "collaboration.repository.deactivate",
        "collaboration.repository.update",
        "collaboration.snapshot",
        "collaboration.team.start",
        "collaboration.team.stop",
        "collaboration.webhook.configure",
        "collaboration.webhook.disable",
        "config.get",
        "config.update",
        "context.compact",
        "context.handoff.add",
        "context.handoff.clear",
        "context.studio",
        "context.usage",
        "daemon.status",
        "decision.configure",
        "decision.detail",
        "decision.export",
        "decision.session",
        "delivery.accept",
        "delivery.applyDraft",
        "delivery.archive",
        "delivery.cancelTask",
        "delivery.collaboration",
        "delivery.conversation",
        "delivery.create",
        "delivery.criteria",
        "delivery.get",
        "delivery.inspect",
        "delivery.integrate",
        "delivery.list",
        "delivery.log",
        "delivery.pause",
        "delivery.plan",
        "delivery.propose",
        "delivery.report",
        "delivery.resolveFinding",
        "delivery.start",
        "delivery.stop",
        "delivery.updateBase",
        "doctor.report",
        "fleet.applyPatch",
        "fleet.cancel",
        "fleet.list",
        "fleet.patch",
        "fs.browse",
        "fs.exists",
        "fs.list",
        "fs.mkdir",
        "fs.read",
        "governance.history",
        "graph.delete",
        "graph.get",
        "graph.list",
        "graph.resume",
        "graph.run",
        "graph.save",
        "graph.status",
        "impact.analyze",
        "impact.dismiss",
        "impact.get",
        "impact.list",
        "kernel.health",
        "memory.add",
        "memory.delete",
        "memory.facts",
        "memory.list",
        "memory.search",
        "memory.update",
        "model.adapters",
        "model.catalog",
        "model.pricing",
        "model.probe",
        "modes.get",
        "modes.set",
        "operations.cancel",
        "operations.events",
        "operations.get",
        "operations.list",
        "operations.retry",
        "operations.start",
        "plugins.install",
        "plugins.list",
        "plugins.reload",
        "plugins.remove",
        "plugins.search",
        "profile.active",
        "profile.apply",
        "profile.delete",
        "profile.list",
        "profile.save",
        "proof.build",
        "proof.export",
        "proof.turns",
        "proof.verify",
        "question.pending",
        "question.respond",
        "quota.get",
        "quota.set",
        "rpc.list",
        "search.all",
        "sessions.archive",
        "sessions.delete",
        "sessions.fork",
        "sessions.list",
        "sessions.rename",
        "sessions.reorder",
        "sessions.setPinned",
        "sessions.setWorkspace",
        "skills.apply",
        "skills.delete",
        "skills.diff",
        "skills.get",
        "skills.list",
        "threads.continue",
        "threads.create",
        "threads.fork",
        "threads.get",
        "threads.rewind",
        "trace.read",
        "turns.abort",
        "turns.interject",
        "turns.run",
        "turns.steer",
        "usage.stats",
        "vault.delete",
        "vault.list",
        "vault.set",
        "workspace.add",
        "workspace.list",
        "workspace.remove",
        "workspace.switch",
      ]
    `);
  });

  it('每族方法归属唯一模块（抽样核对台账）', () => {
    const byOwner = new Map(entries.map((e) => [e.method, e.owner]));
    expect(byOwner.get('threads.create')).toBe('threads');
    expect(byOwner.get('turns.run')).toBe('threads');
    expect(byOwner.get('approval.respond')).toBe('uplink');
    expect(byOwner.get('config.update')).toBe('config');
    expect(byOwner.get('automations.run')).toBe('automations');
    expect(byOwner.get('workspace.switch')).toBe('workspace');
    expect(byOwner.get('sessions.reorder')).toBe('sessions');
    expect(byOwner.get('sessions.setPinned')).toBe('sessions');
    // 2026-11-20 批次三按域重排：control 三拆（fleet/contextStudio/proof），
    // surface 清仓（quota→observability、modes→threads、setWorkspace→sessions）。
    expect(byOwner.get('context.usage')).toBe('contextStudio');
    expect(byOwner.get('fleet.list')).toBe('fleet');
    expect(byOwner.get('fleet.cancel')).toBe('fleet');
    expect(byOwner.get('fleet.applyPatch')).toBe('fleet');
    expect(byOwner.get('context.compact')).toBe('contextStudio');
    expect(byOwner.get('context.handoff.add')).toBe('contextStudio');
    expect(byOwner.get('fleet.patch')).toBe('fleet');
    expect(byOwner.get('proof.verify')).toBe('proof');
    expect(byOwner.get('context.studio')).toBe('contextStudio');
    expect(byOwner.get('proof.build')).toBe('proof');
    expect(byOwner.get('modes.get')).toBe('threads');
    expect(byOwner.get('modes.set')).toBe('threads');
    expect(byOwner.get('quota.get')).toBe('observability');
    expect(byOwner.get('sessions.setWorkspace')).toBe('sessions');
    expect(byOwner.get('decision.session')).toBe('decision');
    expect(byOwner.get('decision.configure')).toBe('decision');
    expect(byOwner.get('decision.export')).toBe('decision');
    expect(byOwner.get('plugins.reload')).toBe('plugins');
    expect(byOwner.get('graph.resume')).toBe('graphs');
    expect(byOwner.get('memory.search')).toBe('memory');
    expect(byOwner.get('memory.facts')).toBe('memory');
    expect(byOwner.get('skills.list')).toBe('skills');
    expect(byOwner.get('skills.apply')).toBe('skills');
    expect(byOwner.get('model.pricing')).toBe('config');
    expect(byOwner.get('model.adapters')).toBe('config');
    expect(byOwner.get('checkpoint.rollback')).toBe('checkpoints');
    expect(byOwner.get('changes.stageHunk')).toBe('review');
    expect(byOwner.get('trace.read')).toBe('observability');
    expect(byOwner.get('vault.set')).toBe('vault');
    expect(byOwner.get('governance.history')).toBe('governance');
    expect(byOwner.get('kernel.health')).toBe('observability');
    expect(byOwner.get('rpc.list')).toBe('introspect');
    expect(byOwner.get('impact.analyze')).toBe('impact');
    expect(byOwner.get('impact.get')).toBe('impact');
    expect(byOwner.get('impact.list')).toBe('impact');
    expect(byOwner.get('impact.dismiss')).toBe('impact');
  });
});

