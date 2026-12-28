// 模型角色路由受管凭据闸门判据（2026-12-27）：
//   CLI serve 与服务端 config.update 共用 ModelRouterCredentials，受管凭据引用
//   （modelcred.*）写进路由条目会在启动期 fail-closed ⇒ 保存期即拒绝，不落盘；
//   model.catalog 下发 routerBlockedByManagedCredentials 供设置页预挡，
//   而「停用角色路由」（modelRouter: null）必须始终可成功自救。
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { configFile, ConfigError } from '../src/host/kernel/config.ts';
import type { FileConfig, ModelRouterConfig } from '../src/host/kernel/contracts.ts';
import { ModelCatalogService } from '../src/apps/server/services/ModelCatalogService.ts';
import { ServerConfigStore } from '../src/apps/server/services/ServerConfigStore.ts';
import { rmRfSync } from './helpers/RmRfSync.ts';

const MANAGED_REF = 'modelcred.provider.0123456789abcdef01234567';
const ROUTER: ModelRouterConfig = {
  strategy: 'by-role',
  entries: [{ model: 'deepseek-flash', provider: 'deepseek' }],
};

/** 造隔离的用户级配置目录与 store/catalog（临时家目录，绝不触碰真实 ~/.attestkern）。 */
function envOf(seed: Partial<FileConfig>): {
  home: string;
  file: string;
  store: ServerConfigStore;
  catalog: ModelCatalogService;
} {
  const home = mkdtempSync(join(tmpdir(), 'attestkern-router-gate-'));
  const work = join(home, 'work');
  mkdirSync(work);
  const userDir = join(home, '.attestkern');
  mkdirSync(userDir);
  const file = join(userDir, 'attestkern.json');
  configFile.save(file, seed);
  const store = new ServerConfigStore({
    displayConfig: { workspace: work },
    autoApprove: false,
    probeProvider: async () => undefined,
    onChanged: () => undefined,
    userHomedir: home,
  });
  const catalog = new ModelCatalogService({
    fileConfig: () => store.fileConfig(),
    adapterOverride: () => store.adapterOverride(),
    managedCredentials: (file) => store.hasManagedCredentials(file),
  });
  return { home, file, store, catalog };
}

test('受管凭据：目录下发禁路由信号、保存 modelRouter 被拒且不落盘、停用仍可成功', async () => {
  const { home, file, store, catalog } = envOf({
    providerKeys: { deepseek: MANAGED_REF },
    modelRouter: ROUTER,
  });
  try {
    assert.equal(store.hasManagedCredentials(), true);
    assert.equal((catalog.catalog() as Record<string, unknown>)['routerBlockedByManagedCredentials'], true);

    await assert.rejects(
      () => store.update({ modelRouter: ROUTER }),
      (error: unknown) =>
        error instanceof ConfigError && error.message.includes('受管凭据引用'),
    );
    assert.equal(store.fileConfig().modelRouter?.entries[0]?.model, 'deepseek-flash', '失败更新不得改内存');

    // 停用（null）走 cleared 分支，不受闸门阻拦，可清掉历史遗留的不可启动配置。
    await store.update({ modelRouter: null });
    assert.equal(store.fileConfig().modelRouter, undefined);
    assert.equal(configFile.load(file).modelRouter, undefined);
  } finally {
    rmRfSync(home);
  }
});

test('明文凭据：目录不报禁路由信号，modelRouter 正常保存并往返', async () => {
  const { home, file, store, catalog } = envOf({ providerKeys: { deepseek: 'sk-plain-test-key' } });
  try {
    assert.equal(store.hasManagedCredentials(), false);
    assert.equal((catalog.catalog() as Record<string, unknown>)['routerBlockedByManagedCredentials'], false);

    await store.update({ modelRouter: ROUTER });
    assert.deepEqual(configFile.load(file).modelRouter, ROUTER);
    assert.equal(store.fileConfig().modelRouter?.entries[0]?.provider, 'deepseek');
  } finally {
    rmRfSync(home);
  }
});
