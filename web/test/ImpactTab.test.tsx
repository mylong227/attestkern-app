// @vitest-environment jsdom
import assert from 'node:assert/strict';
import * as React from 'react';
void React;
import { test } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { AppContext } from '../src/ui/Context.ts';
import type { AppContextValue } from '../src/ui/Context.ts';
import { ImpactTab } from '../src/ui/features/impact/ImpactTab.tsx';
import type { ImpactApi } from '../src/core/api/ImpactApi.ts';
import type { ImpactReport, ImpactReportView } from '@attestkern/app-contracts';

function report(): ImpactReport {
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
    summary: { changedFiles: 1, filesByCategory: { contract: 1 }, affectedOrders: 0, affectedTasks: 0, findings: 1 },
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

test('ImpactTab renders empty list and detail after selecting a report', async () => {
  const view: ImpactReportView = { report: report(), stale: false, dismissals: [] };
  const api: Partial<ImpactApi> = {
    list: async () => ({
      reports: [{ id: report().id, repo: '/repo', base: 'a'.repeat(40), head: 'b'.repeat(40), policyVersion: 1, status: 'complete', riskLevel: 'high', createdAt: '2026-12-16T00:00:00.000Z', changedFiles: 1, affectedOrders: 0, affectedTasks: 0, stale: false }],
      warnings: [],
    }),
    get: async () => view,
    analyze: async () => ({ report: report(), deduplicated: false }),
    dismiss: async () => ({ dismissal: view.dismissals[0]!, dismissals: [] }),
  };
  render(
    <AppContext.Provider value={contextOf(api)}>
      <ImpactTab />
    </AppContext.Provider>,
  );
  await waitFor(() => assert.ok(screen.getByText('契约核心变更')));
  assert.ok(screen.getAllByText('高风险').length >= 1);
  assert.ok(screen.getByText('记录豁免'));
  assert.equal(screen.getByText('记录豁免').closest('button')?.disabled, true);
});
