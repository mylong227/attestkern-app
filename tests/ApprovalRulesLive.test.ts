// 设置页权限规则热生效判据（2026-12-13 设置全量审计）。
//
// 背景：PermissionTab 保存 `permission.rules` 后只更新配置文件；`AgentRuntimeHost`
// 原先在 rules 档总是回退启动时装配的端口或 RULES_DEFAULT，自定义规则要重启才生效——
// 用户看到的是「保存了但没拦住」。本判据钉住：有自定义规则时，下一回合必须用实时端口。
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { AgentRuntimeHost, type AgentRuntimeDeps } from '../src/apps/server/core/AgentRuntimeHost.ts';
import { RULES_DEFAULT } from '../src/apps/server/core/AppServerState.ts';
import type { ApprovalPort, ResolvedConfig } from '../src/host/kernel/contracts.ts';

/** 最小依赖：resolveApprovals 的 rules 分支只读 rulesApproval / configuredApproval / uplink。 */
function hostWithRules(rulesApproval: () => ApprovalPort | undefined): AgentRuntimeHost {
  return new AgentRuntimeHost({
    approvalOverride: () => 'rules',
    autoApprove: () => false,
    configuredApproval: () => 'rules',
    rulesApproval,
    uplink: () => ({ name: 'uplink', decide: async () => 'deny' }),
  } as unknown as AgentRuntimeDeps);
}

test('rules 档：存在自定义规则时必须使用实时端口（不再等重启）', () => {
  const live: ApprovalPort = { name: 'rules', decide: async () => 'deny' };
  const host = hostWithRules(() => live);
  const resolved = host.resolveApprovals({ approvals: RULES_DEFAULT } as unknown as ResolvedConfig);
  assert.equal(resolved, live, '必须返回实时规则端口，而不是启动时那份 RULES_DEFAULT');
});

test('rules 档：没有自定义规则时沿用既有回退（零行为变更）', () => {
  const host = hostWithRules(() => undefined);
  const resolved = host.resolveApprovals({ approvals: RULES_DEFAULT } as unknown as ResolvedConfig);
  assert.equal(resolved, RULES_DEFAULT, '无自定义规则时保持原回退口径');
});