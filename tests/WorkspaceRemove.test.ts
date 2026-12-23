// 「移除项目」判据（2026-11-28 侧栏项目卡右键菜单）：
//   · ServerConfigStore.removeWorkspace：只删列表记录、落盘用户级、幂等、目录已被删除也能移除；
//   · ServerServices.removeWorkspace：移除当前项目时先切到剩余第一个再删，只剩一个时拒绝。
//
// 为什么服务端用测试壳而不是整机 AppServer：本方法只依赖 configStore + switchWorkspace 两个
// 协作者，起完整服务会把模型/存储/插件全拖进来（判据变慢且与缺陷无关）。

import assert from 'node:assert/strict';
import { test } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ServerConfigStore } from '../src/apps/server/services/ServerConfigStore.ts';
import { ServerServices } from '../src/apps/server/core/ServerServices.ts';

/** 测试壳：只保留 removeWorkspace 真正读写的两个协作者。 */
interface RemovalShell {
  configStore: {
    projectPath: (raw: string) => string;
    workspace: () => string;
    workspaces: () => { current: string; workspaces: string[] };
    removeWorkspace: (raw: unknown) => { current: string; workspaces: string[] };
  };
  switchWorkspace: (raw: unknown) => { workspace: string };
}

/**
 * 造一个隔离 store：临时家目录（用户级配置）+ 两个真实存在的项目目录。
 * @returns store、用户级配置文件路径，以及清理函数。
 */
function isolatedStore(): {
  store: ServerConfigStore;
  file: string;
  home: string;
  projects: [string, string];
} {
  const home = mkdtempSync(join(tmpdir(), 'attestkern-ws-remove-'));
  const alpha = join(home, 'alpha');
  const beta = join(home, 'beta');
  mkdirSync(alpha);
  mkdirSync(beta);
  const work = join(home, 'work');
  mkdirSync(work);
  writeFileSync(join(work, 'attestkern.json'), '{}', 'utf8');
  const file = join(home, '.attestkern', 'attestkern.json');
  mkdirSync(join(home, '.attestkern'), { recursive: true });
  // 预置「上次运行态」：当前项目 alpha + 已添加 beta（用户级本机状态）。
  writeFileSync(file, JSON.stringify({ workspace: alpha, workspaces: [alpha, beta] }), 'utf8');
  const store = new ServerConfigStore({
    displayConfig: { workspace: alpha },
    autoApprove: false,
    probeProvider: async () => undefined,
    onChanged: () => undefined,
    userHomedir: home,
  });
  return { store, file, home, projects: [alpha, beta] };
}

test('移除项目：只删列表记录并落盘，当前项目不变', () => {
  const { store, file, home, projects } = isolatedStore();
  const [alpha, beta] = projects;
  try {
    assert.deepEqual(store.workspaces(), { current: alpha, workspaces: [alpha, beta] });

    const result = store.removeWorkspace(beta);
    assert.deepEqual(result.workspaces, [alpha], 'beta 必须从列表移除');
    // 落盘是**嵌套段**（`workspace.workspaces`）且路径可能被压成 `~/…`：只断言「只剩一条」。
    const saved = JSON.parse(readFileSync(file, 'utf8')) as {
      workspace?: { workspaces?: string[] };
    };
    assert.equal(saved.workspace?.workspaces?.length, 1, '用户级文件必须同步只有 alpha');
    assert.equal(store.workspaces().current, alpha, '移除别的项目不得改变当前项目');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('移除项目：重复移除幂等，且目录已不存在也能移除', () => {
  const { home, projects } = isolatedStore();
  const [alpha] = projects;
  try {
    const gone = join(home, 'already-deleted');
    // 把「已被外部删除的目录」写进用户级列表（这正是最常见的移除理由）。
    const file = join(home, '.attestkern', 'attestkern.json');
    writeFileSync(
      file,
      JSON.stringify({ workspace: alpha, workspaces: [alpha, gone] }),
      'utf8',
    );
    const fresh = new ServerConfigStore({
      displayConfig: { workspace: alpha },
      autoApprove: false,
      probeProvider: async () => undefined,
      onChanged: () => undefined,
      userHomedir: home,
    });
    assert.equal(existsSync(gone), false);
    assert.deepEqual(fresh.removeWorkspace(gone).workspaces, [alpha], '不存在的目录也必须能移除');
    assert.deepEqual(fresh.removeWorkspace(gone).workspaces, [alpha], '重复移除不得报错或改坏列表');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('用户级列表里的可移植路径（~/…）必须展开成绝对路径再回传与匹配', () => {
  const { home, projects } = isolatedStore();
  const [alpha, beta] = projects;
  try {
    // 用户级落盘用可移植写法（家目录下的项目会被 PortablePath.compact 压成 ~/…）。
    const file = join(home, '.attestkern', 'attestkern.json');
    writeFileSync(
      file,
      JSON.stringify({ workspace: '~/alpha', workspaces: ['~/alpha', '~/beta'] }),
      'utf8',
    );
    const store = new ServerConfigStore({
      displayConfig: { workspace: alpha },
      autoApprove: false,
      probeProvider: async () => undefined,
      onChanged: () => undefined,
      userHomedir: home,
    });
    assert.deepEqual(store.workspaces().workspaces, [alpha, beta], '列表必须回传本机绝对路径');
    assert.deepEqual(store.removeWorkspace(beta).workspaces, [alpha], '展开后才能精确匹配并移除');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('移除当前项目：先切到剩余第一个，再把它从列表删掉', () => {
  const calls: string[] = [];
  const state = {
    current: 'D:\\work\\alpha',
    workspaces: ['D:\\work\\alpha', 'D:\\work\\beta'],
  };
  const shell: RemovalShell = {
    configStore: {
      projectPath: (raw: string) => raw.trim(),
      workspace: () => state.current,
      workspaces: () => ({ current: state.current, workspaces: [...state.workspaces] }),
      removeWorkspace: (raw: unknown) => {
        state.workspaces = state.workspaces.filter((entry) => entry !== raw);
        return { current: state.current, workspaces: [...state.workspaces] };
      },
    },
    switchWorkspace: (raw: unknown) => {
      calls.push(String(raw));
      // 与真实 commitWorkspaceSwitch 同形：旧根会被收编回列表（所以移除必须在切换之后）。
      state.current = String(raw);
      state.workspaces = [...new Set(['D:\\work\\alpha', ...state.workspaces, state.current])];
      return { workspace: state.current };
    },
  };
  const remove = ServerServices.prototype.removeWorkspace.bind(shell as unknown as ServerServices);

  assert.deepEqual(remove('D:\\work\\alpha'), {
    workspace: 'D:\\work\\beta',
    workspaces: ['D:\\work\\beta'],
  });
  assert.deepEqual(calls, ['D:\\work\\beta'], '必须切到剩余的第一个项目');
  assert.equal(state.current, 'D:\\work\\beta', '运行时不能留在已移除的根上');
});

test('移除当前项目且只剩一个：拒绝并给出可行动提示', () => {
  let switched = false;
  const state = { current: 'D:\\work\\alpha', workspaces: ['D:\\work\\alpha'] };
  const shell: RemovalShell = {
    configStore: {
      projectPath: (raw: string) => raw.trim(),
      workspace: () => state.current,
      workspaces: () => ({ current: state.current, workspaces: [...state.workspaces] }),
      removeWorkspace: () => ({ current: state.current, workspaces: [...state.workspaces] }),
    },
    switchWorkspace: () => {
      switched = true;
      return { workspace: state.current };
    },
  };
  const remove = ServerServices.prototype.removeWorkspace.bind(shell as unknown as ServerServices);
  assert.throws(() => remove('D:\\work\\alpha'), /只剩这一个/u);
  assert.equal(switched, false, '拒绝移除时不得尝试切换');
  assert.deepEqual(state.workspaces, ['D:\\work\\alpha'], '拒绝移除时列表不得变化');
});

function switchStoreWith(store: ServerConfigStore): {
  shell: RemovalShell;
  calls: unknown[];
} {
  const calls: unknown[] = [];
  return {
    calls,
    shell: {
      configStore: {
        projectPath: (raw: string) => store.projectPath(raw),
        workspace: () => store.workspace(),
        workspaces: () => store.workspaces(),
        removeWorkspace: (raw: unknown) => store.removeWorkspace(raw),
      },
      switchWorkspace: (raw: unknown) => {
        const next = store.requireDirectory(raw);
        calls.push(next);
        store.commitWorkspaceSwitch(next, store.workspace());
        return { workspace: next };
      },
    },
  };
}

test('移除当前项目：真实 store 识别可移植路径、家目录相对路径与带空白路径并切走后再移除', () => {
  const { home, projects } = isolatedStore();
  const [alpha, beta] = projects;
  try {
    for (const input of ['~/alpha', 'alpha', `  ${alpha}  `]) {
      const file = join(home, '.attestkern', 'attestkern.json');
      writeFileSync(file, JSON.stringify({ workspace: '~/alpha', workspaces: ['~/alpha', '~/beta'] }), 'utf8');
      const store = new ServerConfigStore({
        displayConfig: { workspace: alpha },
        autoApprove: false,
        probeProvider: async () => undefined,
        onChanged: () => undefined,
        userHomedir: home,
      });
      assert.equal(store.workspace(), alpha);
      assert.deepEqual(store.workspaces().workspaces, [alpha, beta]);
      const { shell, calls } = switchStoreWith(store);
      const remove = ServerServices.prototype.removeWorkspace.bind(shell as unknown as ServerServices);
      assert.deepEqual(remove(input), { workspace: beta, workspaces: [beta] }, input);
      assert.deepEqual(calls, [beta], `${input}: current project is switched away before removal`);
      assert.equal(store.workspace(), beta);
      const saved = JSON.parse(readFileSync(file, 'utf8')) as { workspace?: { workspace?: string; workspaces?: string[] } };
      assert.notEqual(saved.workspace?.workspace, alpha, `${input}: persisted current is no longer the removed root`);
      assert.deepEqual(store.workspaces().workspaces, [beta], `${input}: removed current stays gone until restart`);
    }
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('移除项目：非当前路径与空值不会误触发切换或删除当前根', () => {
  const { home, projects } = isolatedStore();
  const [alpha, beta] = projects;
  try {
    const store = new ServerConfigStore({
      displayConfig: { workspace: '~/alpha' },
      autoApprove: false,
      probeProvider: async () => undefined,
      onChanged: () => undefined,
      userHomedir: home,
    });
    const { shell, calls } = switchStoreWith(store);
    const remove = ServerServices.prototype.removeWorkspace.bind(shell as unknown as ServerServices);
    assert.deepEqual(remove(beta), { workspaces: [alpha] });
    assert.deepEqual(calls, []);
    assert.equal(store.workspace(), alpha);
    assert.deepEqual(remove('   ').workspaces, [alpha]);
    assert.deepEqual(calls, []);
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
