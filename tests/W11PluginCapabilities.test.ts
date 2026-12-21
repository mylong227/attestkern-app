/**
 * W11 插件能力的行为判据（静态/纯内存，不加载真实插件代码）：
 * - manifest 权限/网络域/文件范围/资源上限 fail-closed 解析；
 * - 未声明或未安装的能力一律被宿主拒绝；
 * - `revoke` 之后下一次调用立即失败；仅撤销单项不影响其它已声明能力；
 * - 安装升级的权限变更必须显式确认，未确认保留旧授予；
 * - 网络/文件白名单真正参与裁决（通配符子域、路径前缀边界、穿越拒绝）。
 */
import assert from 'node:assert/strict';
import { ENV } from '@attestkern/app-contracts';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { AppError } from '../src/apps/server/runtime/AppError.ts';
import { PluginCapabilityManifest } from '../src/apps/server/services/security/PluginCapabilityManifest.ts';
import {
  PluginCapabilityRegistry,
  type PluginCapabilityAuditRecord,
} from '../src/apps/server/services/security/PluginCapabilityRegistry.ts';
import { PluginHostPermissions } from '../src/apps/server/services/PluginHostPermissions.ts';
import { PermissionGate, PluginRegistry } from '../src/host/kernel/plugin.ts';
import { PluginHost } from '../src/apps/server/services/PluginHost.ts';
import { pluginsModuleFor } from '../src/apps/server/modules/PluginsModule.ts';
import type { PluginsModuleDependencies } from '../src/apps/server/core/ModuleDependencies.ts';
import type { RpcHandler, ServerModuleContext } from '../src/apps/server/core/ServerModule.ts';

/** 构造带固定时钟与审计收集器的注册表。 */
function registryWithAudit(): {
  registry: PluginCapabilityRegistry;
  audit: PluginCapabilityAuditRecord[];
} {
  const audit: PluginCapabilityAuditRecord[] = [];
  return {
    audit,
    registry: new PluginCapabilityRegistry({
      onAudit: (record) => audit.push(record),
      now: () => '2026-12-18T00:00:00.000Z',
    }),
  };
}

test('W11 插件能力：manifest 解析权限/网络域/文件范围/资源上限并去重排序', () => {
  const manifest = PluginCapabilityManifest.parse({
    name: 'github-tools',
    permissions: ['net.connect', 'fs.read', 'net.connect'],
    network: ['*.github.com', 'api.github.com', '*.github.com'],
    fileScopes: ['src/docs', 'src/docs', 'README.md'],
    limits: { memoryMb: 64, wallMs: 1000 },
  });
  assert.deepEqual(manifest.permissions, ['fs.read', 'net.connect']);
  assert.deepEqual(manifest.networkDomains, ['*.github.com', 'api.github.com']);
  assert.deepEqual(manifest.fileScopes, ['README.md', 'src/docs']);
  assert.deepEqual(manifest.limits, { memoryMb: 64, wallMs: 1000 });
  assert.equal(manifest.has('net.connect'), true);
  assert.equal(manifest.has('fs.write'), false);
  const empty = PluginCapabilityManifest.parse({ name: 'noop' });
  assert.deepEqual(empty.permissions, []);
  assert.equal(empty.has('fs.read'), false);
  assert.equal(Object.isFrozen(empty.permissions), true);
});

test('W11 插件能力：非法 manifest 声明一律 fail-closed', () => {
  const bad: unknown[] = [
    null,
    'string',
    { name: 'x', permissions: 'fs.read' },
    { name: 'x', permissions: ['fs.read.execute'] },
    { name: 'x', permissions: ['nope'] },
    { name: 'x', network: ['https://github.com'] },
    { name: 'x', network: ['127.0.0.1'] },
    { name: 'x', network: ['*.github.com'] }, // 没有 net.connect
    { name: 'x', fileScopes: ['../secret'] },
    { name: 'x', fileScopes: ['/etc/passwd'] },
    { name: 'x', fileScopes: ['src\\docs'] },
    { name: 'x', fileScopes: ['src'] }, // 没有 fs.*
    { name: 'x', limits: { memoryMb: 0 } },
    { name: 'x', limits: { network: 1 } },
    { name: 'x', limits: [] },
  ];
  for (const raw of bad) {
    assert.throws(
      () => PluginCapabilityManifest.parse(raw),
      (error: unknown) => error instanceof AppError && error.appCode === 'validation_failed',
    );
  }
});

test('W11 插件能力：未安装/未声明/未授予的调用被拒绝并审计', () => {
  const { registry, audit } = registryWithAudit();
  assert.equal(registry.check('ghost', 'fs.read').reason, 'not_installed');
  assert.throws(
    () => registry.authorize('ghost', 'fs.read'),
    (error: unknown) => error instanceof AppError && error.appCode === 'forbidden',
  );
  assert.deepEqual(registry.status('ghost'), {
    pluginId: 'ghost',
    installed: false,
    disabled: false,
    declared: [],
    granted: [],
    revoked: [],
    networkDomains: [],
    fileScopes: [],
  });
  const declaration = PluginCapabilityManifest.parse({ name: 'reader', permissions: ['fs.read'] });
  registry.install('reader', declaration);
  // 只声明了 fs.read，其余能力一律拒绝。
  for (const permission of ['fs.write', 'fs.delete', 'net.connect', 'env.read', 'rpc.register'] as const) {
    assert.throws(
      () => registry.authorize('reader', permission),
      (error: unknown) => error instanceof AppError && error.appCode === 'forbidden',
    );
  }
  registry.authorize('reader', 'fs.read');
  assert.equal(registry.check('reader', 'fs.write').reason, 'not_declared');
  assert.ok(audit.some((record) => record.pluginId === 'reader' && record.action === 'deny'));
});

test('W11 插件能力：撤销后下一次调用立即失败，且重装同声明不会洗白', () => {
  const { registry, audit } = registryWithAudit();
  const manifest = PluginCapabilityManifest.parse({
    name: 'writer',
    permissions: ['fs.read', 'fs.write', 'net.connect'],
    network: ['api.example.com'],
  });
  registry.install('writer', manifest);
  registry.authorize('writer', 'fs.write');
  const afterRevoke = registry.revoke('writer', 'fs.write');
  assert.deepEqual(afterRevoke.revoked, ['fs.write']);
  assert.deepEqual(afterRevoke.granted, ['fs.read', 'net.connect']);
  assert.throws(
    () => registry.authorize('writer', 'fs.write'),
    (error: unknown) => error instanceof AppError && error.appCode === 'forbidden',
  );
  assert.equal(registry.check('writer', 'fs.write').reason, 'revoked');
  // 同一声明重新 install 不清除撤销标记。
  const reinstalled = registry.install('writer', manifest);
  assert.deepEqual(reinstalled.revoked, ['fs.write']);
  assert.throws(
    () => registry.authorize('writer', 'fs.write'),
    (error: unknown) => error instanceof AppError && error.appCode === 'forbidden',
  );
  // 其它已声明能力不受影响。
  registry.authorize('writer', 'fs.read');
  // 整插件停用后全部拒绝。
  const disabled = registry.revoke('writer');
  assert.equal(disabled.disabled, true);
  assert.deepEqual(disabled.granted, []);
  assert.throws(
    () => registry.authorize('writer', 'fs.read'),
    (error: unknown) => error instanceof AppError && error.appCode === 'forbidden',
  );
  assert.ok(audit.some((record) => record.pluginId === 'writer' && record.action === 'revoke'));
  // 卸载后拒绝。
  registry.uninstall('writer');
  assert.equal(registry.check('writer', 'fs.read').reason, 'not_installed');
});

test('W11 插件能力：权限/白名单变更需显式确认，未确认保留旧授予', () => {
  const { registry } = registryWithAudit();
  const v1 = PluginCapabilityManifest.parse({
    name: 'tool',
    permissions: ['fs.read'],
    fileScopes: ['docs'],
  });
  registry.install('tool', v1);
  const v2 = PluginCapabilityManifest.parse({
    name: 'tool',
    permissions: ['fs.read', 'net.connect', 'fs.write'],
    network: ['api.example.com'],
    fileScopes: ['docs', 'src'],
  });
  const preview = registry.previewChange('tool', v2);
  assert.deepEqual(preview.addedPermissions, ['fs.write', 'net.connect']);
  assert.deepEqual(preview.removedPermissions, []);
  assert.deepEqual(preview.addedNetworkDomains, ['api.example.com']);
  assert.deepEqual(preview.addedFileScopes, ['src']);
  assert.throws(
    () => registry.install('tool', v2),
    (error: unknown) => error instanceof AppError && error.appCode === 'conflict',
  );
  // 未确认：仍是旧授予，新增能力被拒。
  assert.deepEqual(registry.status('tool').granted, ['fs.read']);
  assert.throws(
    () => registry.authorize('tool', 'fs.write'),
    (error: unknown) => error instanceof AppError && error.appCode === 'forbidden',
  );
  // 显式确认后才升级。
  const accepted = registry.install('tool', v2, { confirmCapabilityChange: true });
  assert.deepEqual(accepted.granted, ['fs.read', 'fs.write', 'net.connect']);
});

test('W11 插件能力：网络域白名单精确/通配/路径注入判定', () => {
  const { registry } = registryWithAudit();
  registry.install(
    'net',
    PluginCapabilityManifest.parse({
      name: 'net',
      permissions: ['net.connect'],
      network: ['api.github.com', '*.example.com'],
    }),
  );
  registry.authorizeNetwork('net', 'api.github.com');
  registry.authorizeNetwork('net', 'API.GITHUB.COM.');
  registry.authorizeNetwork('net', 'sub.example.com');
  registry.authorizeNetwork('net', 'a.b.example.com');
  for (const host of [
    'evil.com',
    'example.com',
    'notexample.com',
    'api.github.com.evil.com',
    'api.github.com:443',
    'https://api.github.com',
    'api.github.com/path',
    '127.0.0.1',
    '*.example.com',
    '',
  ]) {
    assert.throws(
      () => registry.authorizeNetwork('net', host),
      (error: unknown) => error instanceof AppError && error.appCode === 'forbidden',
    );
  }
  // 未声明 net.connect 的插件即便伪造 domain 参数也拒绝。
  registry.install('nonet', PluginCapabilityManifest.parse({ name: 'nonet' }));
  assert.throws(
    () => registry.authorizeNetwork('nonet', 'api.github.com'),
    (error: unknown) => error instanceof AppError && error.appCode === 'forbidden',
  );
});

test('W11 插件能力：文件范围前缀边界与路径穿越拒绝', () => {
  const { registry } = registryWithAudit();
  registry.install(
    'reader',
    PluginCapabilityManifest.parse({
      name: 'reader',
      permissions: ['fs.read', 'fs.write'],
      fileScopes: ['src/docs', 'README.md'],
    }),
  );
  registry.authorizeFile('reader', 'fs.read', 'src/docs/guide.md');
  registry.authorizeFile('reader', 'fs.read', 'src/docs');
  registry.authorizeFile('reader', 'fs.write', 'src/docs/guide.md');
  registry.authorizeFile('reader', 'fs.read', 'README.md');
  for (const path of [
    'src/docs-other/guide.md',
    'src/docs/../secret',
    '../src/docs/guide.md',
    'src/docs//guide.md',
    '/src/docs/guide.md',
    'src\\docs\\guide.md',
    'C:/src/docs/guide.md',
    '',
  ]) {
    assert.throws(
      () => registry.authorizeFile('reader', 'fs.read', path),
      (error: unknown) => error instanceof AppError && error.appCode === 'forbidden',
    );
  }
  // 未声明 fs.delete：即便路径在范围内也拒绝。
  assert.throws(
    () => registry.authorizeFile('reader', 'fs.delete', 'src/docs/guide.md'),
    (error: unknown) => error instanceof AppError && error.appCode === 'forbidden',
  );
});

test('W11 插件能力：宿主 PermissionGate 默认仍拒绝危险与出网权限（现有边界不变）', () => {
  const defaultGate = PluginHostPermissions.resolve({});
  assert.equal(defaultGate.check(['fs.read']).allowed, true);
  assert.equal(defaultGate.check(['fs.write']).allowed, false);
  assert.equal(defaultGate.check(['net.connect']).allowed, false);
  assert.equal(defaultGate.check(['env.read']).allowed, false);
  assert.equal(defaultGate.check(['proc.exec']).allowed, false);
  assert.equal(defaultGate.check(undefined).allowed, true);
  const explicitGate = PermissionGate.fromList(['net.connect']);
  assert.equal(explicitGate.check(['net.connect']).allowed, true);
  assert.equal(explicitGate.check(['net.connect', 'env.read']).allowed, false);
});

test('W11 PluginHost.reloadInstalled registers capabilities for runtime-loaded plugins', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-plugin-host-'));
  const pluginsDir = join(root, 'plugins');
  mkdirSync(pluginsDir, { recursive: true });
  const host = new PluginHost({
    pluginsDir,
    baseConfig: () => ({ workspaceRoot: root, model: {}, tools: {}, storage: {}, events: {}, sandbox: {}, approvals: {} } as never),
    transport: { send: () => undefined, onMessage: () => undefined } as never,
    registry: undefined,
    messageOf: (error) => String(error),
  });
  const previousPermissions = process.env[ENV.pluginPermissions];
  process.env[ENV.pluginPermissions] = 'rpc.register';
  try {
    await host.ensure();
    mkdirSync(join(pluginsDir, 'runtime-good'), { recursive: true });
    writeFileSync(join(pluginsDir, 'runtime-good', 'attestkern.plugin.json'), JSON.stringify({
      name: 'runtime-good', version: '1.0.0', source: 'local', entry: 'index.js', permissions: ['rpc.register'],
    }), 'utf8');
    writeFileSync(join(pluginsDir, 'runtime-good', 'index.js'), [
      'export default {',
      '  meta: { name: "runtime-good", permissions: ["rpc.register"] },',
      '  apply(ctx) { ctx.registerRpc("test.runtime.call", async () => ({ ok: true })); },',
      '};',
      '',
    ].join('\n'), 'utf8');
    const errors: string[] = [];
    const loaded = await host.reloadInstalled((_name, error) => errors.push(String(error)));
    assert.deepEqual(errors, []);
    assert.ok(loaded.includes('runtime-good'));
    assert.equal(host.capabilityRegistry.status('runtime-good').installed, true);
    assert.ok(host.rpcHandlerOf('test.runtime.call') !== undefined);
    const answer = await host.rpcHandlerOf('test.runtime.call')!({}) as { ok: boolean };
    assert.equal(answer.ok, true);
    assert.ok(host.pluginRpcMethods().some((entry) => entry.method === 'test.runtime.call'));
    host.revokePluginCapabilities('runtime-good', 'rpc.register');
    assert.throws(
      () => host.rpcHandlerOf('test.runtime.call'),
      (error: unknown) => error instanceof AppError && error.appCode === 'forbidden',
    );
    await host.manager!.uninstall('runtime-good');
    rmSync(join(pluginsDir, 'runtime-good'), { recursive: true, force: true });
    await host.reloadInstalled();
    assert.equal(host.capabilityRegistry.status('runtime-good').installed, false);
    assert.equal(host.capabilityRegistry.status('runtime-good').revoked.length, 0);
    assert.equal(host.rpcHandlerOf('test.runtime.call'), undefined);
  } finally {
    await host.shutdown();
    assert.equal(host.capabilityRegistry.status('runtime-good').installed, false);
    if (previousPermissions === undefined) delete process.env[ENV.pluginPermissions];
    else process.env[ENV.pluginPermissions] = previousPermissions;
    rmSync(root, { recursive: true, force: true });
  }
});

test('W11 profile.apply stays on PluginHost: transition unloads old grants and preserves host event envelope', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-plugin-profile-'));
  const workspace = join(root, 'workspace');
  const pluginsDir = join(root, 'plugins');
  mkdirSync(workspace, { recursive: true });
  mkdirSync(join(pluginsDir, 'installed-a'), { recursive: true });
  writeFileSync(join(pluginsDir, 'installed-a', 'attestkern.plugin.json'), JSON.stringify({
    name: 'installed-a', version: '1.0.0', source: 'local', entry: 'index.js', permissions: ['rpc.register'],
  }), 'utf8');
  writeFileSync(join(pluginsDir, 'installed-a', 'index.js'), [
    'export default {',
    '  meta: { name: "installed-a", permissions: ["rpc.register"] },',
    '  apply(ctx) { ctx.registerRpc("test.profile.old", async () => ({ old: true })); },',
    '};',
    '',
  ].join('\n'), 'utf8');
  const sent: unknown[] = [];
  const host = new PluginHost({
    pluginsDir,
    baseConfig: () => ({ workspaceRoot: workspace, model: {}, tools: {}, storage: {}, events: {}, sandbox: {}, approvals: {} } as never),
    transport: { send: (message: unknown) => sent.push(message), onMessage: () => undefined } as never,
    registry: {} as PluginRegistry,
    messageOf: (error) => String(error),
  });
  const previousPermissions = process.env[ENV.pluginPermissions];
  process.env[ENV.pluginPermissions] = 'rpc.register';
  try {
    await host.ensure();
    assert.ok(host.pluginRpcMethods().some((entry) => entry.method === 'test.profile.old'));
    const result = await host.applyProfile({ name: 'empty-target', plugins: [] });
    assert.deepEqual(result.deactivated, ['installed-a']);
    assert.equal(host.manager?.names().includes('installed-a'), false);
    assert.equal(host.rpcHandlerOf('test.profile.old'), undefined);
    assert.equal(host.capabilityRegistry.status('installed-a').installed, false);
    assert.ok(sent.some((entry) => JSON.stringify(entry).includes('"method":"profile.event"') && JSON.stringify(entry).includes('"name":"installed-a"')));
  } finally {
    await host.shutdown();
    if (previousPermissions === undefined) delete process.env[ENV.pluginPermissions];
    else process.env[ENV.pluginPermissions] = previousPermissions;
    rmSync(root, { recursive: true, force: true });
  }
});

test('W11 profile.apply RPC delegates transitions to PluginHost.applyProfile', async () => {
  const calls: string[] = [];
  const notifications: { method: string; params: unknown }[] = [];
  const profile = { name: 'review-only', plugins: ['a'] };
  const plugins: PluginsModuleDependencies['plugins'] = {
    ensure: async () => undefined,
    reloadInstalled: async () => [],
    applyProfile: async (value) => {
      calls.push(value.name);
      return { activated: ['a'], deactivated: [], installed: [], missing: [] };
    },
    remove: async () => undefined,
  };
  const deps = {
    registry: {}, plugins, pluginManager: {}, pluginsDir: '/tmp/plugins',
    displayConfig: { workspace: '/tmp/workspace' }, awaitPlugins: async () => undefined,
  } as unknown as PluginsModuleDependencies;
  const module = pluginsModuleFor(deps);
  let handler: RpcHandler | undefined;
  module.register({
    rpc: (name: string, fn: RpcHandler) => { if (name === 'profile.apply') handler = fn; },
    notify: (method: string, params: unknown) => { notifications.push({ method, params }); },
    messageOf: (error: unknown) => String(error),
  } as unknown as ServerModuleContext);
  assert.ok(handler !== undefined);
  const result = await handler!({ profile }, {} as never);
  assert.deepEqual(calls, ['review-only']);
  assert.deepEqual(result, { activated: ['a'], deactivated: [], installed: [], missing: [] });
  assert.deepEqual(notifications, [{
    method: 'profile.applied',
    params: { name: 'review-only', activated: ['a'], deactivated: [], installed: [], missing: [] },
  }]);
});

test('W11 plugins.remove refuses a loaded plugin and allows removal only after it is unloaded', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-plugin-remove-'));
  const workspace = join(root, 'workspace');
  const pluginsDir = join(root, 'plugins');
  mkdirSync(workspace, { recursive: true });
  mkdirSync(join(pluginsDir, 'loaded-remove'), { recursive: true });
  writeFileSync(join(pluginsDir, 'loaded-remove', 'attestkern.plugin.json'), JSON.stringify({
    name: 'loaded-remove', version: '1.0.0', source: 'local', entry: 'index.js', permissions: ['rpc.register'],
  }), 'utf8');
  writeFileSync(join(pluginsDir, 'loaded-remove', 'index.js'), [
    'export default {',
    '  meta: { name: "loaded-remove", permissions: ["rpc.register"] },',
    '  apply(ctx) { ctx.registerRpc("test.remove.stays", async () => ({ loaded: true })); },',
    '};',
    '',
  ].join('\n'), 'utf8');
  const registry = new PluginRegistry({ pluginsDir, bundledBaseDir: root });
  const host = new PluginHost({
    pluginsDir,
    baseConfig: () => ({ workspaceRoot: workspace, model: {}, tools: {}, storage: {}, events: {}, sandbox: {}, approvals: {} } as never),
    transport: { send: () => undefined, onMessage: () => undefined } as never,
    registry,
    messageOf: (error) => String(error),
  });
  const previousPermissions = process.env[ENV.pluginPermissions];
  process.env[ENV.pluginPermissions] = 'rpc.register';
  try {
    await host.ensure();
    assert.ok(host.rpcHandlerOf('test.remove.stays') !== undefined);
    let removeHandler: RpcHandler | undefined;
    const deps = {
      registry,
      plugins: {
        ensure: () => host.ensure(),
        reloadInstalled: (onError?: (name: string, error: unknown) => void) => host.reloadInstalled(onError),
        applyProfile: (profile: Parameters<typeof host.applyProfile>[0]) => host.applyProfile(profile),
        remove: (name: string) => host.remove(name),
      },
      get pluginManager() { return host.manager; },
      get pluginsDir() { return pluginsDir; },
      displayConfig: { workspace },
      awaitPlugins: async () => undefined,
    } as PluginsModuleDependencies;
    pluginsModuleFor(deps).register({
      rpc: (method: string, handler: RpcHandler) => { if (method === 'plugins.remove') removeHandler = handler; },
      notify: () => undefined,
      messageOf: (error: unknown) => String(error),
    } as unknown as ServerModuleContext);
    assert.ok(removeHandler !== undefined);
    const remove = removeHandler!;
    await assert.rejects(
      async () => await remove({ name: 'loaded-remove' }, {} as never),
      /当前已加载/u,
    );
    assert.equal(existsSync(join(pluginsDir, 'loaded-remove', 'attestkern.plugin.json')), true);
    assert.ok(host.rpcHandlerOf('test.remove.stays') !== undefined);
    assert.equal(host.capabilityRegistry.status('loaded-remove').installed, true);
    assert.deepEqual(host.capabilityRegistry.status('loaded-remove').granted, ['rpc.register']);
    await host.manager!.uninstall('loaded-remove');
    assert.equal(host.capabilityRegistry.status('loaded-remove').installed, true, 'unload alone keeps the host grant until removal');
    assert.deepEqual(await remove({ name: 'loaded-remove' }, {} as never), { ok: true, name: 'loaded-remove' });
    assert.equal(existsSync(join(pluginsDir, 'loaded-remove')), false);
    assert.equal(host.capabilityRegistry.status('loaded-remove').installed, false);
    assert.deepEqual(host.capabilityRegistry.status('loaded-remove').granted, []);
    assert.equal(host.capabilityRegistry.status('loaded-remove').revoked.length, 0);
  } finally {
    await host.shutdown();
    if (previousPermissions === undefined) delete process.env[ENV.pluginPermissions];
    else process.env[ENV.pluginPermissions] = previousPermissions;
    rmSync(root, { recursive: true, force: true });
  }
});

test('W11 PluginHost.remove validates options, preserves grants on rejected removal and fails closed without storage', async () => {
  const calls: string[] = [];
  const loaded = new Set<string>(['still-loaded']);
  const registry = {
    async remove(name: string, isLoaded?: (candidate: string) => boolean) {
      calls.push('registry.remove:' + name);
      if (isLoaded?.(name)) throw AppError.conflict('loaded conflict');
    },
  } as unknown as PluginRegistry;
  const host = new PluginHost({
    pluginsDir: '/explicit/plugins',
    baseConfig: () => ({ workspaceRoot: '/explicit/workspace' }) as never,
    transport: { send: () => undefined, onMessage: () => undefined } as never,
    registry,
    messageOf: String,
  });
  const internal = host as unknown as {
    pluginManager: { names: () => string[]; disposeAll: () => Promise<void> } | undefined;
    capabilities: PluginCapabilityRegistry;
  };
  try {
    await host.ensure();
    internal.pluginManager = { names: () => [...loaded], disposeAll: async () => undefined };
    internal.capabilities.install('still-loaded', PluginCapabilityManifest.parse({
      name: 'still-loaded', version: '1.0.0', source: 'local', entry: 'index.js', permissions: ['rpc.register'],
    }));
    await assert.rejects(async () => await host.remove('still-loaded'), /loaded conflict/);
    assert.equal(host.capabilityRegistry.status('still-loaded').installed, true);
    assert.equal(existsSync('/explicit/plugins'), false, 'host never creates files in synthetic paths');
  } finally { await host.shutdown(); }
  assert.equal(calls[0], 'registry.remove:still-loaded');

  const missing = new PluginHost({
    pluginsDir: undefined,
    baseConfig: () => ({ workspaceRoot: '/workspace' }) as never,
    transport: { send: () => undefined, onMessage: () => undefined } as never,
    registry: undefined,
    messageOf: String,
  });
  await assert.rejects(async () => await missing.remove('absent'), /插件系统未初始化/);
});

test('W11 plugins.remove RPC validates name, delegates removal to the host and returns the existing ack envelope', async () => {
  const calls: string[] = [];
  const deps = {
    registry: {},
    plugins: {
      ensure: async () => undefined,
      reloadInstalled: async () => [],
      applyProfile: async () => ({ activated: [], deactivated: [], installed: [], missing: [] }),
      remove: async (name: string) => { calls.push(name); },
    },
    pluginManager: {},
    pluginsDir: '/explicit/plugins',
    displayConfig: { workspace: '/explicit/workspace' },
    awaitPlugins: async () => undefined,
  } as unknown as PluginsModuleDependencies;
  let removeHandler: RpcHandler | undefined;
  pluginsModuleFor(deps).register({
    rpc: (name: string, handler: RpcHandler) => { if (name === 'plugins.remove') removeHandler = handler; },
    notify: () => undefined,
    messageOf: String,
  } as unknown as ServerModuleContext);
  assert.ok(removeHandler !== undefined);
  const remove = removeHandler!;
  assert.deepEqual(await remove({ name: 'unloaded' }, {} as never), { ok: true, name: 'unloaded' });
  assert.deepEqual(calls, ['unloaded']);
  await assert.rejects(async () => await remove({}, {} as never), /需要 name/);
  await assert.rejects(async () => await remove({ name: '' }, {} as never), /需要 name/);
  assert.deepEqual(calls, ['unloaded'], 'invalid name does not reach the host');
});
