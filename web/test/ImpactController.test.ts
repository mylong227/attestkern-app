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

function view(id: string, overrides: Partial<ImpactReportView> = {}): ImpactReportView {
  return { report: report(id), stale: false, dismissals: [], ...overrides };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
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

test('analyze sends trimmed valid hash inputs once and selects returned report', async () => {
  const calls: unknown[] = [];
  const controller = new ImpactController(apiOf({
    analyze: async (params: Record<string, unknown>) => {
      calls.push(params);
      return { report: report('imp_1'), deduplicated: false };
    },
  }));
  const unmount = controller.mount();
  try {
    await controller.analyze({ base: '  ' + 'a'.repeat(40) + '  ', head: ' HEAD ', orderId: ' order-1 ' });
    const sent = calls[0] as Record<string, unknown>;
    assert.equal(sent['base'], 'a'.repeat(40));
    assert.equal(sent['head'], 'HEAD');
    assert.equal(sent['orderId'], 'order-1');
    assert.equal(typeof sent['requestId'], 'string');
    assert.equal(controller.snapshot().selectedId, 'imp_1');
    assert.equal(controller.snapshot().busy, false);
  } finally {
    unmount();
  }
});

test('analyze after mount starts a fresh list instead of reusing the stale in-flight list', async () => {
  const lists: Array<ReturnType<typeof deferred<ImpactListResult>>> = [];
  const controller = new ImpactController(apiOf({
    list: async () => {
      const pending = deferred<ImpactListResult>();
      lists.push(pending);
      return pending.promise;
    },
  }));
  const unmount = controller.mount();
  try {
    assert.equal(lists.length, 1);
    const analysis = controller.analyze({ base: 'a'.repeat(40) });
    await Promise.resolve();
    assert.equal(lists.length, 2);
    lists[1]!.resolve({ reports: [summary('imp_1'), summary('imp_new')], warnings: [] });
    await analysis;
    assert.equal(controller.snapshot().selectedId, 'imp_1');
    assert.equal(controller.snapshot().view?.report.id, 'imp_1');
    lists[0]!.resolve({ reports: [], warnings: [] });
    await Promise.resolve();
    assert.equal(controller.snapshot().selectedId, 'imp_1');
  } finally {
    unmount();
  }
});

test('selection change during analyze is not overwritten when the response arrives', async () => {
  const pending = deferred<ImpactAnalyzeResult>();
  const controller = new ImpactController(apiOf({
    list: async () => ({ reports: [summary('imp_old'), summary('imp_1')], warnings: [] }),
    analyze: () => pending.promise,
  }));
  const unmount = controller.mount();
  try {
    await controller.refresh();
    const analysis = controller.analyze({ base: 'a'.repeat(40) });
    await controller.select('imp_old');
    pending.resolve({ report: report('imp_1'), deduplicated: false });
    await analysis;
    assert.equal(controller.snapshot().selectedId, 'imp_old');
    assert.equal(controller.snapshot().view?.report.id, 'imp_old');
    assert.equal(controller.snapshot().busy, false);
  } finally {
    unmount();
  }
});

test('analysis clears the previous detail before enabling dismissal and loads its result only once', async () => {
  const listing = deferred<ImpactListResult>();
  const detail = deferred<ImpactReportView>();
  const dismissed: string[] = [];
  const loaded: string[] = [];
  let initial = true;
  const controller = new ImpactController(apiOf({
    list: async () => initial ? { reports: [summary('a')], warnings: [] } : listing.promise,
    analyze: async () => ({ report: report('b'), deduplicated: false }),
    get: async ({ id }: { id: string }) => {
      loaded.push(id);
      return id === 'b' ? detail.promise : view(id);
    },
    dismiss: async ({ repo, id }: { repo: string; id: string }) => {
      assert.equal(repo, '/repo');
      dismissed.push(id);
      return { dismissals: [] };
    },
  }));
  const stop = controller.mount();
  try {
    await controller.refresh();
    assert.equal(controller.snapshot().view?.report.id, 'a');
    initial = false;
    const pending = controller.analyze({ base: 'HEAD' });
    await Promise.resolve();
    assert.equal(controller.snapshot().selectedId, 'b');
    assert.equal(controller.snapshot().view, null);
    assert.equal(await controller.dismiss('f', 'reason'), false);
    assert.deepEqual(dismissed, []);
    listing.resolve({ reports: [summary('b'), summary('a')], warnings: [] });
    detail.resolve(view('b'));
    await pending;
    assert.deepEqual(loaded, ['a', 'b']);
    assert.equal(await controller.dismiss('f', 'reason'), true);
    assert.deepEqual(dismissed, ['b']);
  } finally {
    stop();
  }
});

test('selection during analysis refresh survives both a stale list and a late detail failure', async () => {
  const listing = deferred<ImpactListResult>();
  const failed = deferred<ImpactReportView>();
  let initial = true;
  const controller = new ImpactController(apiOf({
    list: async () => initial ? { reports: [summary('a'), summary('c')], warnings: [] } : listing.promise,
    analyze: async () => ({ report: report('b'), deduplicated: false }),
    get: async ({ id }: { id: string }) => id === 'b' ? failed.promise : view(id),
  }));
  const stop = controller.mount();
  try {
    await controller.refresh();
    initial = false;
    const pending = controller.analyze({ base: 'HEAD' });
    await Promise.resolve();
    await controller.select('c');
    listing.resolve({ reports: [summary('b'), summary('a')], warnings: [] });
    failed.reject(new Error('B unavailable'));
    await pending;
    assert.equal(controller.snapshot().selectedId, 'c');
    assert.equal(controller.snapshot().view?.report.id, 'c');
    assert.equal(controller.snapshot().error, null);
  } finally {
    stop();
  }
});

test('dismiss busy state clears when selection switches while dismissal is in flight', async () => {
  const pending = deferred<ImpactDismissResult>();
  const controller = new ImpactController(apiOf({
    list: async () => ({ reports: [summary('imp_1'), summary('imp_2')], warnings: [] }),
    dismiss: () => pending.promise,
  }));
  const unmount = controller.mount();
  try {
    await controller.refresh();
    const dismissal = controller.dismiss('finding_1', 'reason');
    assert.equal(controller.snapshot().busy, true);
    await controller.select('imp_2');
    pending.resolve({
      dismissal: { reportId: 'imp_1', reportHash: 'c'.repeat(64), findingId: 'finding_1', reason: 'reason', actorId: 'local-owner', createdAt: '' },
      dismissals: [],
    });
    await dismissal;
    assert.equal(controller.snapshot().busy, false);
    assert.equal(controller.snapshot().view?.report.id, 'imp_2');
    assert.equal(controller.snapshot().view?.dismissals.length, 0);
  } finally {
    unmount();
  }
});

test('a late dismissal error cannot clear the error for a newly selected report', async () => {
  const pending = deferred<ImpactDismissResult>();
  const controller = new ImpactController(apiOf({
    get: async ({ id }: { id: string }) => {
      if (id === 'imp_2') throw new Error('new detail failed');
      return view(id);
    },
    dismiss: () => pending.promise,
  }));
  const stop = controller.mount();
  try {
    await controller.refresh();
    const dismissal = controller.dismiss('f', 'reason');
    await controller.select('imp_2');
    pending.reject(new Error('old dismissal failed'));
    assert.equal(await dismissal, false);
    assert.equal(controller.snapshot().error, 'new detail failed');
    assert.equal(controller.snapshot().busy, false);
  } finally {
    stop();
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
    assert.equal(controller.snapshot().busy, false);
  } finally {
    unmount();
  }
});

test('dismiss success updates dismissals in the current view', async () => {
  const dismissal = { reportId: 'imp_1', reportHash: 'c'.repeat(64), findingId: 'finding_1', reason: 'reason', actorId: 'local-owner', createdAt: '2026-12-16T00:00:00.000Z' };
  const controller = new ImpactController(apiOf({
    dismiss: async () => ({ dismissal, dismissals: [dismissal] }),
  }));
  const unmount = controller.mount();
  try {
    await controller.refresh();
    await controller.select('imp_1');
    const ok = await controller.dismiss('finding_1', 'reason');
    assert.equal(ok, true);
    assert.equal(controller.snapshot().view?.dismissals.length, 1);
    assert.equal(controller.snapshot().busy, false);
  } finally {
    unmount();
  }
});
