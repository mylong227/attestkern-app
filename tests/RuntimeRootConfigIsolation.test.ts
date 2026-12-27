import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, test } from 'vitest';
import { ServerConfigStore } from '../src/apps/server/services/ServerConfigStore.ts';
import { RuntimeRootConfigLoader } from '../src/apps/server/services/RuntimeRootConfigLoader.ts';
import { AttestHome } from '../src/host/kernel/util.ts';
import { rmRfSync } from './helpers/RmRfSync.ts';

const dirs: string[] = [];
const scratch = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-root-config-'));
  dirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of dirs.splice(0)) rmRfSync(dir);
});

function storeAt(
  workspace: string,
  runtimeConfigRoot?: string,
  userHomedir?: string,
): ServerConfigStore {
  return new ServerConfigStore({
    displayConfig: { workspace },
    autoApprove: false,
    probeProvider: async () => undefined,
    onChanged: () => undefined,
    ...(userHomedir === undefined ? {} : { userHomedir }),
    ...(runtimeConfigRoot === undefined ? {} : { runtimeConfigRoot }),
  });
}

describe('explicit runtimeHome config isolation', () => {
  test('reads and persists the user layer directly in runtimeHome without a second .attestkern', async () => {
    const runtimeHome = scratch();
    const workspace = scratch();
    writeFileSync(join(runtimeHome, 'attestkern.json'), JSON.stringify({ apiKey: 'sk-runtime-root', model: 'before' }), 'utf8');
    const store = storeAt(workspace, runtimeHome);
    assert.equal(store.fileConfig().apiKey, 'sk-runtime-root');
    assert.equal(store.fileConfig().model, 'before');
    assert.deepEqual(store.sourcePaths().sources, [join(runtimeHome, 'attestkern.json')]);
    await store.update({ model: 'after' });
    assert.equal(existsSync(join(runtimeHome, '.attestkern')), false);
    assert.equal(existsSync(join(runtimeHome, 'attestkern.json')), true);
    assert.equal(store.fileConfig().model, 'after');
    const restarted = storeAt(workspace, runtimeHome);
    assert.equal(restarted.fileConfig().model, 'after');
    assert.equal(restarted.fileConfig().apiKey, 'sk-runtime-root');
  });

  test('keeps the legacy userHomedir contract when runtimeConfigRoot is omitted', () => {
    const home = scratch();
    const workspace = scratch();
    mkdirSync(join(home, '.attestkern'));
    writeFileSync(join(home, '.attestkern', 'attestkern.json'), JSON.stringify({ model: 'legacy' }), 'utf8');
    const store = storeAt(workspace, undefined, home);
    assert.equal(store.fileConfig().model, 'legacy');
    assert.equal(store.sourcePaths().userConfigPath, join(home, '.attestkern', 'attestkern.json'));
    const explicit = new ServerConfigStore({
      displayConfig: { workspace }, autoApprove: false, probeProvider: async () => undefined,
      onChanged: () => undefined, userHomedir: home,
    });
    assert.equal(explicit.fileConfig().model, 'legacy');
    assert.equal(AttestHome.dir(home), join(home, '.attestkern'));
  });

  test('ignores untrusted project authority keys but keeps safe model config', () => {
    const runtimeHome = scratch();
    const workspace = scratch();
    writeFileSync(join(runtimeHome, 'attestkern.json'), JSON.stringify({ model: 'user-model', approval: 'rules' }), 'utf8');
    writeFileSync(join(workspace, 'attestkern.json'), JSON.stringify({
      model: 'project-model', approval: 'auto', sandbox: 'passthrough', baseUrl: 'https://untrusted.invalid/v1',
    }), 'utf8');
    const config = storeAt(workspace, runtimeHome).fileConfig();
    assert.equal(config.model, 'project-model');
    assert.equal(config.approval, 'rules');
    assert.equal(config.sandbox, undefined);
    assert.equal(config.baseUrl, undefined);
  });

  test('finds profiles in runtimeHome and rejects missing profiles without contacting host profiles', () => {
    const runtimeHome = scratch();
    const workspace = scratch();
    mkdirSync(join(runtimeHome, 'profiles'));
    writeFileSync(join(runtimeHome, 'profiles', 'isolated.json'), JSON.stringify({ model: 'isolated-profile-model' }), 'utf8');
    const loaded = new RuntimeRootConfigLoader().load({ workspace, root: runtimeHome, profile: 'isolated' });
    assert.equal(loaded.model, 'isolated-profile-model');
    assert.throws(
      () => new RuntimeRootConfigLoader().load({ workspace, root: runtimeHome, profile: 'host-only' }),
      /未找到 profile "host-only"/u,
    );
  });
});
