// @vitest-environment jsdom
// 模型角色路由卡受管凭据预挡判据（2026-12-27）：
//   model.catalog 下发 routerBlockedByManagedCredentials=true 时，卡片显示诚实告警、
//   禁用「启用角色路由」/「保存」，但保留「停用角色路由」供历史遗留配置自救；
//   同时钉住文案不再宣称「缺凭据不阻塞启动 / 启动不受影响」。
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { fireEvent, renderUi, waitFor } from './RtlHarness.ts';
import { ModelRouterCard } from '../src/ui/components/console/ModelRouterCard.tsx';
import type { SettingsModel } from '../src/ui/models/SettingsModel.ts';
import type { Config } from '../src/types/Models.ts';

const BLOCK_TEXT = '当前配置含受管凭据（DPAPI）';
const ROUTER = {
  strategy: 'by-role',
  entries: [{ model: 'deepseek-flash', provider: 'deepseek' }],
};

/** 最小设置模型桩（组件只用 getSnapshot / save）。 */
function settingsStub(saves: unknown[]): SettingsModel {
  return {
    getSnapshot: () => ({ saving: false }),
    save: (patch: unknown, field: string) => {
      saves.push({ patch, field });
      return Promise.resolve();
    },
  } as unknown as SettingsModel;
}

/** 按可见文案找按钮。 */
function buttonOf(container: HTMLElement, label: string): HTMLButtonElement | undefined {
  // antd 两字按钮会插空格（「保 存」），归一化后再匹配。
  return Array.from(container.querySelectorAll('button')).find((b) =>
    (b.textContent ?? '').replace(/\s+/g, '').includes(label),
  ) as HTMLButtonElement | undefined;
}

test('受管凭据 + 未启用：显示原因、禁用启用按钮、文案诚实', async () => {
  const saves: unknown[] = [];
  const { container, unmount } = renderUi(ModelRouterCard, {
    props: { cfg: null, settings: settingsStub(saves) },
    responses: {
      modelAdapters: { adapters: [] },
      modelCatalog: { providers: [], routerBlockedByManagedCredentials: true },
    },
  });
  try {
    await waitFor(() => assert.ok(container.textContent?.includes(BLOCK_TEXT)));
    const enable = buttonOf(container, '启用角色路由');
    assert.ok(enable, '启用按钮应存在');
    assert.equal(enable.disabled, true);
    assert.ok(container.textContent?.includes('受管凭据（DPAPI）暂不支持路由条目'));
    assert.equal(container.textContent?.includes('不再阻塞启动'), false);
    assert.equal(container.textContent?.includes('启动不受影响'), false);
    assert.deepEqual(saves, []);
  } finally {
    unmount();
  }
});

test('受管凭据 + 已启用：禁用保存、保留停用自救', async () => {
  const saves: unknown[] = [];
  const cfg = { modelRouter: ROUTER } as unknown as Config;
  const { container, unmount } = renderUi(ModelRouterCard, {
    props: { cfg, settings: settingsStub(saves) },
    responses: {
      modelAdapters: { adapters: [] },
      modelCatalog: { providers: [], routerBlockedByManagedCredentials: true },
    },
  });
  try {
    await waitFor(() => assert.ok(container.textContent?.includes(BLOCK_TEXT)));
    assert.equal(buttonOf(container, '保存')?.disabled, true);
    const disable = buttonOf(container, '停用角色路由');
    assert.ok(disable, '停用按钮应存在');
    assert.equal(disable.disabled, false);
    fireEvent.click(disable);
    assert.deepEqual(saves, [{ patch: { modelRouter: null }, field: 'modelRouter' }]);
  } finally {
    unmount();
  }
});

test('非受管凭据：无阻断提示、启用按钮可用', async () => {
  const { container, unmount } = renderUi(ModelRouterCard, {
    props: { cfg: null, settings: settingsStub([]) },
    responses: {
      modelAdapters: { adapters: [] },
      modelCatalog: { providers: [], routerBlockedByManagedCredentials: false },
    },
  });
  try {
    await waitFor(() => assert.ok(buttonOf(container, '启用角色路由')));
    assert.equal(container.textContent?.includes(BLOCK_TEXT), false);
    assert.equal(buttonOf(container, '启用角色路由')?.disabled, false);
  } finally {
    unmount();
  }
});
