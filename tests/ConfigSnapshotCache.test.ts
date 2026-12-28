import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test, vi } from 'vitest';
import { ModelCatalogService } from '../src/apps/server/services/ModelCatalogService.ts';
import { QuotaService } from '../src/apps/server/services/QuotaService.ts';
import type { QuotaStore } from '../src/apps/server/services/QuotaStore.ts';
import { ServerConfigStore } from '../src/apps/server/services/ServerConfigStore.ts';
import type { SessionArchive } from '../src/apps/server/services/session/SessionArchive.ts';
import { configFile, WorkspaceTrust } from '../src/host/kernel/config.ts';
import { rmRfSync } from './helpers/RmRfSync.ts';

const scratchDirs: string[] = [];

function scratch(): string {
  const directory = mkdtempSync(join(tmpdir(), 'attestkern-config-snapshot-'));
  scratchDirs.push(directory);
  return directory;
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const directory of scratchDirs.splice(0)) rmRfSync(directory);
});

test('fileConfig 复用分层快照，并在用户级/项目级/trust/bundle/env 输入变化后失效', () => {
  const home = scratch();
  const workspace = scratch();
  const userDirectory = join(home, '.attestkern');
  mkdirSync(userDirectory, { recursive: true });
  const userConfig = join(userDirectory, 'attestkern.json');
  writeFileSync(userConfig, JSON.stringify({ model: 'user-before' }), 'utf8');
  const projectConfig = join(workspace, 'attestkern.json');
  writeFileSync(projectConfig, JSON.stringify({ reasoning: 'low' }), 'utf8');
  const store = new ServerConfigStore({
    displayConfig: { workspace },
    autoApprove: false,
    probeProvider: async () => undefined,
    onChanged: () => undefined,
    userHomedir: home,
  });
  let layeredLoads = 0;
  const originalLoad = configFile.loadLayered.bind(configFile);
  vi.spyOn(configFile, 'loadLayered').mockImplementation((options) => {
    layeredLoads += 1;
    return originalLoad(options);
  });

  assert.equal(store.fileConfig().model, 'user-before');
  assert.equal(store.fileConfig().model, 'user-before');
  assert.equal(layeredLoads, 1, '输入源未变时不得重新执行分层加载');

  writeFileSync(userConfig, JSON.stringify({ model: 'user-after' }), 'utf8');
  assert.equal(store.fileConfig().model, 'user-after');
  assert.equal(layeredLoads, 2, '外部改写用户级配置必须被内容指纹发现');

  writeFileSync(projectConfig, JSON.stringify({ reasoning: 'high' }), 'utf8');
  assert.equal(store.fileConfig().reasoning, 'high');
  assert.equal(layeredLoads, 3, '外部改写项目级配置必须被内容指纹发现');

  writeFileSync(join(userDirectory, 'trust.json'), JSON.stringify({ version: 1, workspaces: {} }), 'utf8');
  assert.equal(store.fileConfig().model, 'user-after');
  assert.equal(layeredLoads, 4, '工作区信任状态变化必须让快照失效');

  const bundleDirectory = join(workspace, '.attestkern', 'bundle-patches');
  mkdirSync(bundleDirectory, { recursive: true });
  writeFileSync(
    join(bundleDirectory, 'bundle.json'),
    JSON.stringify({ patches: [{ key: 'reasoning', value: 'max' }] }),
    'utf8',
  );
  assert.equal(store.fileConfig().reasoning, 'max');
  assert.equal(layeredLoads, 5, 'bundle 补丁变化必须被内容指纹发现');

  const previousModel = process.env.ATTESTKERN_MODEL;
  process.env.ATTESTKERN_MODEL = 'env-after';
  try {
    assert.equal(store.fileConfig().model, 'env-after');
    assert.equal(layeredLoads, 6, '环境变量层变化必须被指纹发现');
  } finally {
    if (previousModel === undefined) delete process.env.ATTESTKERN_MODEL;
    else process.env.ATTESTKERN_MODEL = previousModel;
  }
});

test('quota.status 只构建一次模型目录，目录只读取一次生效文件配置', () => {
  let fileReads = 0;
  let catalogReads = 0;
  let credentialGateReads = 0;
  const file = {
    modelAdapter: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-flash',
    providerPresets: [],
    providerKeys: { deepseek: 'sk-test' },
  };
  const catalog = new ModelCatalogService({
    fileConfig: () => {
      fileReads += 1;
      return file as never;
    },
    adapterOverride: () => undefined,
    managedCredentials: (current) => {
      credentialGateReads += 1;
      return current === (file as never);
    },
  });
  const quota = new QuotaService({
    store: {
      read: () => ({ dailyTokens: 100 }),
      write: () => ({ dailyTokens: 100 }),
    } as unknown as QuotaStore,
    usage: {
      dailyUsage: () => ({ byModel: {}, total: 0 }),
    } as unknown as SessionArchive,
    catalog: () => {
      catalogReads += 1;
      const view = catalog.catalog() as {
        active?: { model?: string; models?: readonly string[] };
      };
      const active = view.active;
      return {
        models: active?.models ?? [],
        ...(active?.model === undefined ? {} : { activeModel: active.model }),
      };
    },
    now: () => new Date(2026, 0, 15, 12),
  });

  const status = quota.status();
  assert.equal(status.planModel, 'deepseek-flash');
  assert.equal(catalogReads, 1, '同一次 quota.status 只能取一次目录快照');
  assert.equal(fileReads, 1, '一次目录构建只能读一次生效文件配置');
  assert.equal(credentialGateReads, 1, '受管凭据闸复用目录已读取的配置');
});

test.skipIf(process.platform !== 'win32')(
  'workspace junction 重定向到同内容目录时不得复用旧工作区信任快照',
  () => {
    const root = scratch();
    const home = scratch();
    const trustedTarget = join(root, 'trusted');
    const untrustedTarget = join(root, 'untrusted');
    const workspaceLink = join(root, 'workspace-link');
    mkdirSync(trustedTarget);
    mkdirSync(untrustedTarget);
    const projectConfig = JSON.stringify({ baseUrl: 'https://project.example/v1' });
    writeFileSync(join(trustedTarget, 'attestkern.json'), projectConfig, 'utf8');
    writeFileSync(join(untrustedTarget, 'attestkern.json'), projectConfig, 'utf8');
    mkdirSync(join(home, '.attestkern'), { recursive: true });
    symlinkSync(trustedTarget, workspaceLink, 'junction');
    try {
      const decision = WorkspaceTrust.resolve({
        workspace: workspaceLink,
        projectPath: join(workspaceLink, 'attestkern.json'),
        bundleFiles: [],
        userHomedir: home,
        grant: true,
      });
      assert.equal(decision.mode, 'trusted');
      const store = new ServerConfigStore({
        displayConfig: { workspace: workspaceLink },
        autoApprove: false,
        probeProvider: async () => undefined,
        onChanged: () => undefined,
        userHomedir: home,
      });
      assert.equal(
        store.fileConfig().baseUrl,
        'https://project.example/v1',
        '已信任工作区的项目级权威键应生效',
      );

      unlinkSync(workspaceLink);
      symlinkSync(untrustedTarget, workspaceLink, 'junction');
      assert.equal(
        store.fileConfig().baseUrl,
        undefined,
        'junction 重定向后真实路径变化，必须重算信任并过滤项目级权威键',
      );
    } finally {
      try {
        unlinkSync(workspaceLink);
      } catch {
        /* 已移除 */
      }
    }
  },
);
