// @vitest-environment jsdom
import assert from 'node:assert/strict';
import * as React from 'react';
void React;
import { afterEach, test } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { AppContext } from '../src/ui/Context.ts';
import type { AppContextValue } from '../src/ui/Context.ts';
import { ImpactTab } from '../src/ui/features/impact/ImpactTab.tsx';
import type { ImpactApi } from '../src/core/api/ImpactApi.ts';
import type { ImpactListResult, ImpactReport, ImpactReportView } from '@attestkern/app-contracts';
import { IMPACT_WARNING_CODE, TASK_DEPENDENCY_KIND } from '@attestkern/app-contracts';

afterEach(cleanup);

function report(overrides: Partial<ImpactReport> = {}): ImpactReport {
  return {
    schema: 1,
    id: 'imp_00000000-0000-0000-0000-000000000001',
    repo: '/repo',
    base: 'a'.repeat(40),
    head: 'b'.repeat(40),
    policyVersion: 1,
    requestId: 'req',
    status: 'complete',
    riskLevel: 'high',
    createdAt: '2026-12-16T00:00:00.000Z',
    durationMs: 1,
    summary: { changedFiles: 1, filesByCategory: { contract: 1 }, affectedOrders: 1, affectedTasks: 1, findings: 1 },
    files: [{ path: 'packages/contracts/src/RpcMethods.ts', change: 'modified', category: 'contract' }],
    findings: [{
      id: 'finding_1',
      code: 'contract-change',
      category: 'contract',
      riskLevel: 'high',
      paths: ['packages/contracts/src/RpcMethods.ts'],
    }],
    affected: [],
    warnings: [],
    contentHash: 'c'.repeat(64),
    ...overrides,
  };
}

function summaryOf(reportValue: ImpactReport, overrides: Record<string, unknown> = {}) {
  return {
    id: reportValue.id,
    repo: reportValue.repo,
    base: reportValue.base,
    head: reportValue.head,
    policyVersion: reportValue.policyVersion,
    status: reportValue.status,
    riskLevel: reportValue.riskLevel,
    createdAt: reportValue.createdAt,
    changedFiles: reportValue.summary.changedFiles,
    affectedOrders: reportValue.summary.affectedOrders,
    affectedTasks: reportValue.summary.affectedTasks,
    stale: false,
    ...overrides,
  };
}

function contextOf(api: Partial<ImpactApi>): AppContextValue {
  return {
    api: { impact: api } as unknown as AppContextValue['api'],
    toast: () => undefined,
    dialog: {} as AppContextValue['dialog'],
    sessionId: null,
    sessionTick: 0,
  };
}

test('ImpactTab renders loading, empty, error and report detail states', async () => {
  const view: ImpactReportView = { report: report(), stale: false, dismissals: [] };
  let listResult: ImpactListResult = { reports: [summaryOf(report())], warnings: [] };
  const api: Partial<ImpactApi> = {
    list: async () => listResult,
    get: async () => view,
    analyze: async () => ({ report: report(), deduplicated: false }),
    dismiss: async () => ({ dismissal: view.dismissals[0]!, dismissals: [] }),
  };
  const { unmount } = render(
    <AppContext.Provider value={contextOf(api)}>
      <ImpactTab />
    </AppContext.Provider>,
  );
  await waitFor(() => assert.ok(screen.getByText('契约核心变更')));
  assert.ok(screen.getAllByText('高风险').length >= 1);
  assert.ok(screen.getByText('记录豁免'));
  assert.equal(screen.getByText('记录豁免').closest('button')?.disabled, true);
  unmount();

  listResult = { reports: [], warnings: [] };
  const empty = render(
    <AppContext.Provider value={contextOf({ ...api, list: async () => listResult })}>
      <ImpactTab />
    </AppContext.Provider>,
  );
  await waitFor(() => assert.ok(screen.getByText('尚无影响报告')));
  assert.ok(screen.getByText('选择一份影响报告查看详情'));
  empty.unmount();

  const failed = render(
    <AppContext.Provider value={contextOf({ ...api, list: async () => { throw new Error('列表失败'); } })}>
      <ImpactTab />
    </AppContext.Provider>,
  );
  await waitFor(() => assert.ok(screen.getByText('列表失败')));
  assert.ok(screen.getByText('影响报告详情加载失败'));
  failed.unmount();
});

test('ImpactTab localizes warnings and shows stale reason, dependency kind and dismissal details', async () => {
  const created = '2026-12-16T00:00:00.000Z';
  const reportValue = report({
    warnings: [
      { code: IMPACT_WARNING_CODE.missingDelivery },
      { code: IMPACT_WARNING_CODE.corruptCollaboration },
      { code: IMPACT_WARNING_CODE.missingOrder, value: 'order-x' },
    ],
    affected: [
      {
        source: 'collaboration',
        orderId: 'order-1',
        taskId: 'web',
        repositoryId: 'repo-b',
        repositoryName: '前端仓',
        dependencyKind: TASK_DEPENDENCY_KIND.contract,
        status: 'pending',
        match: 'upstream-dependency',
        paths: ['packages/contracts/src/RpcMethods.ts'],
      },
    ],
  });
  const dismissal = {
    reportId: reportValue.id,
    reportHash: reportValue.contentHash,
    findingId: 'finding_1',
    reason: '已人工确认',
    actorId: 'local-owner',
    createdAt: created,
  };
  const view: ImpactReportView = { report: reportValue, stale: true, staleReason: 'head-moved', dismissals: [dismissal] };
  const api: Partial<ImpactApi> = {
    list: async () => ({ reports: [summaryOf(reportValue)], warnings: [{ code: IMPACT_WARNING_CODE.corruptReport, count: 2 }] }),
    get: async () => view,
    analyze: async () => ({ report: reportValue, deduplicated: false }),
    dismiss: async () => ({ dismissal, dismissals: [dismissal] }),
  };
  render(
    <AppContext.Provider value={contextOf(api)}>
      <ImpactTab />
    </AppContext.Provider>,
  );
  await waitFor(() => assert.ok(screen.getByText('交付订单数据缺失')));
  assert.ok(screen.getByText('协作数据损坏'));
  assert.ok(screen.getByText(/绑定交付单缺失：order-x/));
  assert.ok(screen.getByText('报告文件损坏 × 2'));
  assert.ok(screen.getByText(/原因：HEAD 已移动/));
  assert.ok(screen.getByText('契约依赖'));
  assert.ok(screen.getByText('上游依赖'));
  assert.ok(screen.getByText('豁免原因：已人工确认'));
  assert.ok(screen.getByText('豁免操作者：local-owner'));
  assert.ok(screen.getByText('豁免时间：' + created));
  assert.equal(screen.queryByText('记录豁免'), null);
});

test('ImpactTab analyze button enables when base is non-empty and sends trimmed inputs', async () => {
  const calls: unknown[] = [];
  const api: Partial<ImpactApi> = {
    list: async () => ({ reports: [], warnings: [] }),
    get: async () => ({ report: report(), stale: false, dismissals: [] }),
    analyze: async (params: Record<string, unknown>) => {
      calls.push(params);
      return { report: report(), deduplicated: false };
    },
    dismiss: async () => ({ dismissal: { reportId: report().id, reportHash: 'c'.repeat(64), findingId: 'f', reason: 'r', actorId: 'a', createdAt: '' }, dismissals: [] }),
  };
  render(
    <AppContext.Provider value={contextOf(api)}>
      <ImpactTab />
    </AppContext.Provider>,
  );
  await waitFor(() => assert.ok(screen.getByText('尚无影响报告')));
  const baseInput = screen.getByLabelText('基准提交') as HTMLInputElement;
  const headInput = screen.getByLabelText('目标提交') as HTMLInputElement;
  const orderInput = screen.getByLabelText('绑定交付单 id') as HTMLInputElement;
  const button = screen.getByText('开始分析').closest('button')!;
  assert.equal(button.disabled, true);
  setInput(baseInput, '  ' + 'a'.repeat(40) + '  ');
  setInput(headInput, ' HEAD ');
  setInput(orderInput, ' order-1 ');
  await waitFor(() => assert.equal(button.disabled, false));
  button.click();
  await waitFor(() => assert.equal(calls.length, 1));
  const sent = calls[0] as Record<string, unknown>;
  assert.equal(sent['base'], 'a'.repeat(40));
  assert.equal(sent['head'], 'HEAD');
  assert.equal(sent['orderId'], 'order-1');
});

function setInput(input: HTMLInputElement, value: string): void {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!;
  descriptor.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}
