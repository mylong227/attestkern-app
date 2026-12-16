import assert from 'node:assert/strict';
import { test } from 'vitest';
import type { ImpactApi } from '../src/core/api/ImpactApi.ts';
import type {
  ImpactAnalyzeResult,
  ImpactDismissResult,
  ImpactListResult,
  ImpactReport,
  ImpactReportSummary,
  ImpactReportView,
} from '@attestkern/app-contracts';
import { ImpactController } from '../src/ui/features/impact/ImpactController.ts';

function summary(id: string, overrides: Partial<ImpactReportSummary> = {}): ImpactReportSummary {
  return {
    id,
    repo: '/repo',
    base: 'a'.repeat(40),
    head: 'b'.repeat(40),
    policyVersion: 1,
    status: 'complete',
    riskLevel: 'low',
    createdAt: '2026-12-16T00:00:00.000Z',
    changedFiles: 1,
    affectedOrders: 0,
    affectedTasks: 0,
    ...overrides,
  };
}

function report(id: string): ImpactReport {
  return {
    schema: 1,
    id,
    repo: '/repo',
    base: 'a'.repeat(40),
    head: 'b'.repeat(40),
    policyVersion: 1,
    requestId: 'req',
    status: 'complete',
    riskLevel: 'low',
    createdAt: '2026-12-16T00:00:00.000Z',
    durationMs: 1,
    summary: { changedFiles: 1, filesByCategory: { web: 1 }, affectedOrders: 0, affectedTasks: 0, findings: 0 },
    files: [{ path: 'web/src/a.ts', change: 'modified', category: 'web' }],
    findings: [],
    affected: [],
    warnings: [],
    contentHash: 'c'.repeat(64),
  };
}

function view(id: string): ImpactReportView {
  return { report: report(id), stale: false, dismissals: [] };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function apiOf(overrides: Partial<Record<keyof ImpactApi, unknown>> = {}): ImpactApi {
  return {
    list: async (): Promise<ImpactListResult> => ({ reports: [summary('imp_1')], warnings: [] }),
    get: async ({ id }: { id: string }): Promise<ImpactReportView> => view(id),
    analyze: async (): Promise<ImpactAnalyzeResult> => ({ report: report('imp_1'), deduplicated: false }),
    dismiss: async (): Promise<ImpactDismissResult> => ({
      dismissal: { reportId: 'imp_1', reportHash: 'c'.repeat(64), findingId: 'f1', reason: 'why', actorId: 'local-owner', createdAt: '' },
      dismissals: [],
    }),
    ...overrides,
  } as unknown as ImpactApi;
}

test('late report response for A does not overwrite newly selected B', async () => {
  const a = deferred<ImpactReportView>();
  const controller = new ImpactController(apiOf({
    get: ({ id }: { id: string }) => id === 'imp_a' ? a.promise : Promise.resolve(view('imp_b')),
  }));
  const unmount = controller.mount();
  try {
    const pendingA = controller.select('imp_a');
    await controller.select('imp_b');
    a.resolve(view('imp_a'));
    await pendingA;
    assert.equal(controller.snapshot().view?.report.id, 'imp_b');
  } finally {
    unmount();
  }
});

test('unmount discards late analysis updates', async () => {
  const pending = deferred<ImpactAnalyzeResult>();
  const controller = new ImpactController(apiOf({ analyze: () => pending.promise }));
  const unmount = controller.mount();
  unmount();
  pending.resolve({ report: report('imp_late'), deduplicated: false });
  await Promise.resolve();
  assert.equal(controller.snapshot().view, null);
  assert.equal(controller.snapshot().selectedId, null);
});

test('analyze sends trimmed inputs once and selects returned report', async () => {
  const calls: unknown[] = [];
  const controller = new ImpactController(apiOf({
    analyze: async (params: Record<string, unknown>) => {
      calls.push(params);
      return { report: report('imp_1'), deduplicated: false };
    },
  }));
  const unmount = controller.mount();
  try {
    await controller.analyze({ base: 'HEAD~1', head: 'HEAD', orderId: 'order-1' });
    const sent = calls[0] as Record<string, unknown>;
    assert.equal(sent['base'], 'HEAD~1');
    assert.equal(sent['head'], 'HEAD');
    assert.equal(sent['orderId'], 'order-1');
    assert.equal(typeof sent['requestId'], 'string');
    assert.equal(controller.snapshot().selectedId, 'imp_1');
  } finally {
    unmount();
  }
});

test('dismiss failure keeps current view and reports error', async () => {
  const controller = new ImpactController(apiOf({
    dismiss: async () => { throw new Error('哈希不匹配'); },
  }));
  const unmount = controller.mount();
  try {
    await controller.refresh();
    await controller.select('imp_1');
    const ok = await controller.dismiss('finding_1', 'reason');
    assert.equal(ok, false);
    assert.equal(controller.snapshot().view?.report.id, 'imp_1');
    assert.match(controller.snapshot().error ?? '', /哈希不匹配/);
  } finally {
    unmount();
  }
});
