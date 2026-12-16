import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import {
  IMPACT_CATEGORY,
  IMPACT_FINDING_CODE,
  IMPACT_STALE_REASON,
  IMPACT_WARNING_CODE,
} from '@attestkern/app-contracts';
import { DeliveryGit } from '../src/apps/server/services/delivery/DeliveryGit.ts';
import { ImpactGitReader } from '../src/apps/server/services/impact/ImpactGitReader.ts';
import { ImpactProject } from '../src/apps/server/services/impact/ImpactProject.ts';
import { ImpactService } from '../src/apps/server/services/impact/ImpactService.ts';
import type { DeliveryOrder } from '../src/types/delivery/DeliveryOrder.ts';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-impact-'));
  const repo = join(root, 'repo');
  mkdirSync(join(repo, 'web', 'src'), { recursive: true });
  mkdirSync(join(repo, 'docs'), { recursive: true });
  mkdirSync(join(repo, 'packages', 'contracts', 'src'), { recursive: true });
  const git = (...args: string[]): string =>
    execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true }).trim();
  git('init', '-b', 'main');
  git('config', 'core.autocrlf', 'false');
  writeFileSync(join(repo, 'web', 'src', 'a.ts'), 'export const a = 1;\n');
  writeFileSync(join(repo, 'docs', 'x.md'), '# docs\n');
  writeFileSync(join(repo, 'packages', 'contracts', 'src', 'RpcMethods.ts'), 'export const RPC = {};\n');
  git('add', '.');
  git('-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-m', 'base');
  writeFileSync(join(repo, 'web', 'src', 'a.ts'), 'export const a = 2;\n');
  writeFileSync(join(repo, 'docs', 'x.md'), '# docs v2\n');
  git('add', '.');
  git('-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-m', 'change');
  return { root, repo, git };
}

function projectOf(root: string, repo: string, orders: readonly DeliveryOrder[] = []): ImpactProject {
  const git = new DeliveryGit(join(root, 'indices'));
  const reader = new ImpactGitReader(git);
  return new ImpactProject({
    repoRoot: async () => repo,
    workspaceRoot: () => repo,
    directory: join(root, 'impact'),
    git: reader,
    ordersOf: async () => orders,
    collaborationViewOf: () => undefined,
    collaborationDbPath: join(root, 'collaboration.sqlite'),
  });
}

test('analyze classifies changed files, computes risk, keeps working tree untouched and deduplicates', async () => {
  const { root, repo, git } = fixture();
  const project = projectOf(root, repo);
  try {
    const base = git('rev-parse', 'HEAD~1');
    const head = git('rev-parse', 'HEAD');
    const before = git('status', '--porcelain');
    const first = await project.analyze({ requestId: 'req-1', base, head });
    assert.equal(first.deduplicated, false);
    assert.equal(first.report.base, base);
    assert.equal(first.report.head, head);
    assert.equal(first.report.summary.changedFiles, 2);
    assert.equal(first.report.files.find((file) => file.path === 'web/src/a.ts')?.category, IMPACT_CATEGORY.web);
    assert.equal(first.report.files.find((file) => file.path === 'docs/x.md')?.category, IMPACT_CATEGORY.docs);
    assert.equal(first.report.riskLevel, 'medium');
    assert.equal(git('status', '--porcelain'), before);

    const repeated = await project.analyze({ requestId: 'req-1', base, head });
    assert.equal(repeated.deduplicated, true);
    assert.equal(repeated.report.id, first.report.id);

    const semantic = await project.analyze({ requestId: 'req-2', base, head });
    assert.equal(semantic.deduplicated, true);
    assert.equal(semantic.report.id, first.report.id);
  } finally {
    project.close();
  }
});

test('contract change is high risk and stale detection follows head movement', async () => {
  const { root, repo, git } = fixture();
  const project = projectOf(root, repo);
  try {
    const base = git('rev-parse', 'HEAD');
    writeFileSync(join(repo, 'packages', 'contracts', 'src', 'RpcMethods.ts'), 'export const RPC = { a: 1 };\n');
    git('add', '.');
    git('-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-m', 'contract');
    const head = git('rev-parse', 'HEAD');
    const result = await project.analyze({ requestId: 'contract-1', base, head });
    assert.equal(result.report.riskLevel, 'high');
    assert.ok(result.report.findings.some((finding) => finding.code === IMPACT_FINDING_CODE.contractChange));

    const view = await project.get({ id: result.report.id });
    assert.equal(view.stale, false);

    writeFileSync(join(repo, 'docs', 'x.md'), '# moved\n');
    git('add', '.');
    git('-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-m', 'move');
    const staleView = await project.get({ id: result.report.id });
    assert.equal(staleView.stale, true);
    assert.equal(staleView.staleReason, IMPACT_STALE_REASON.headMoved);
    renameSync(repo, repo + '-missing');
    const missingView = await project.get({ id: result.report.id });
    assert.equal(missingView.stale, true);
    assert.equal(missingView.staleReason, IMPACT_STALE_REASON.repositoryMissing);
  } finally {
    project.close();
  }
});

test('risk summary treats cross-application changes as medium while single docs changes stay low', async () => {
  const { root, repo, git } = fixture();
  const project = projectOf(root, repo);
  try {
    const base = git('rev-parse', 'HEAD');
    writeFileSync(join(repo, 'docs', 'x.md'), '# docs v3\n');
    mkdirSync(join(repo, 'tests'), { recursive: true });
    writeFileSync(join(repo, 'tests', 'a.test.ts'), 'export {};\n');
    git('add', '.');
    git('-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-m', 'cross-app');
    const cross = await project.analyze({ requestId: 'cross-1', base, head: git('rev-parse', 'HEAD') });
    assert.equal(cross.report.riskLevel, 'medium');

    const docsOnly = await project.analyze({ requestId: 'docs-only', base, head: base });
    assert.equal(docsOnly.report.riskLevel, 'low');
  } finally {
    project.close();
  }
});

test('sensitive paths are reported without reading content and malformed refs are rejected', async () => {
  const { root, repo, git } = fixture();
  const project = projectOf(root, repo);
  try {
    const base = git('rev-parse', 'HEAD');
    writeFileSync(join(repo, '.env'), 'SECRET=super-secret-value\n');
    git('add', '.');
    git('-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-m', 'env');
    const head = git('rev-parse', 'HEAD');
    const result = await project.analyze({ requestId: 'sensitive-1', base, head });
    assert.ok(result.report.findings.some((finding) => finding.code === IMPACT_FINDING_CODE.sensitivePath));
    const text = JSON.stringify(result.report);
    assert.equal(text.includes('super-secret-value'), false);

    await assert.rejects(project.analyze({ requestId: 'bad-ref', base: 'not-a-ref' }), /提交/);
  } finally {
    project.close();
  }
});

test('report store rejects corruption fail-closed while list reports warning', async () => {
  const { root, repo, git } = fixture();
  const project = projectOf(root, repo);
  try {
    const base = git('rev-parse', 'HEAD~1');
    const head = git('rev-parse', 'HEAD');
    const created = await project.analyze({ requestId: 'store-1', base, head });
    const file = join(root, 'impact', 'reports', created.report.id + '.json');
    const original = readFileSync(file, 'utf8');
    writeFileSync(file, '{broken');
    await assert.rejects(project.get({ id: created.report.id }), /损坏|格式|校验/);
    await assert.rejects(project.analyze({ requestId: 'store-1', base, head }), /损坏|格式|校验/);
    assert.equal(readFileSync(file, 'utf8'), '{broken');
    const listed = await project.list({});
    assert.ok(listed.warnings.some((warning) => warning.code === IMPACT_WARNING_CODE.corruptReport));
    writeFileSync(file, original);
  } finally {
    project.close();
  }
});

test('dismiss appends once and validates report hash and finding id', async () => {
  const { root, repo, git } = fixture();
  const project = projectOf(root, repo);
  try {
    const base = git('rev-parse', 'HEAD~1');
    const head = git('rev-parse', 'HEAD');
    // Force a finding by changing a contract core file in a dedicated commit range.
    writeFileSync(join(repo, 'packages', 'contracts', 'src', 'RpcMethods.ts'), 'export const RPC = { b: 2 };\\n');
    git('add', '.');
    git('-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-m', 'contract');
    const contractHead = git('rev-parse', 'HEAD');
    const created = await project.analyze({ requestId: 'dismiss-1', base, head: contractHead });
    const finding = created.report.findings[0];
    assert.ok(finding !== undefined);
    await assert.rejects(project.dismiss({ id: created.report.id, findingId: finding.id, reason: 'why', reportHash: 'bad' }), /哈希/);
    const first = await project.dismiss({ id: created.report.id, findingId: finding.id, reason: 'why', reportHash: created.report.contentHash });
    const second = await project.dismiss({ id: created.report.id, findingId: finding.id, reason: 'again', reportHash: created.report.contentHash });
    assert.equal(first.dismissal.findingId, finding.id);
    assert.equal(second.dismissal.createdAt, first.dismissal.createdAt);
    assert.equal(second.dismissals.length, 1);
    await assert.rejects(project.dismiss({ id: created.report.id, findingId: 'missing', reason: 'why', reportHash: created.report.contentHash }), /不存在/);
    void head;
  } finally {
    project.close();
  }
});

test('impact service redacts secrets from error messages', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-impact-redactor-'));
  const service = new ImpactService({
    workspaceRoot: () => { throw new Error('failed for Bearer abcdefghijklmnop'); },
    directory: join(root, 'impact-service'),
    deliveriesDirectory: join(root, 'deliveries'),
  });
  try {
    await assert.rejects(
      service.analyze({ requestId: 'redactor-1', base: 'HEAD' }),
      (error: unknown) => error instanceof Error
        && error.message.includes('<redacted>')
        && !error.message.includes('abcdefghijklmnop'),
    );
  } finally {
    await service.close();
  }
});


test('stale reasons cover missing and changed bound orders and foreign order is rejected', async () => {
  const projectRoot = mkdtempSync(join(tmpdir(), 'attestkern-impact-order-'));
  const realRepo = join(projectRoot, 'repo');
  mkdirSync(join(realRepo, 'web', 'src'), { recursive: true });
  mkdirSync(join(realRepo, 'docs'), { recursive: true });
  mkdirSync(join(realRepo, 'packages', 'contracts', 'src'), { recursive: true });
  writeFileSync(join(realRepo, 'web', 'src', 'a.ts'), 'export const a = 1;\n');
  writeFileSync(join(realRepo, 'docs', 'x.md'), '# docs\n');
  writeFileSync(join(realRepo, 'packages', 'contracts', 'src', 'RpcMethods.ts'), 'export const RPC = {};\n');
  const orderGit = (...args: string[]): string => execFileSync('git', args, { cwd: realRepo, encoding: 'utf8', windowsHide: true }).trim();
  orderGit('init', '-b', 'main');
  orderGit('config', 'core.autocrlf', 'false');
  orderGit('add', '.');
  orderGit('-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-m', 'base');
  writeFileSync(join(realRepo, 'docs', 'x.md'), '# docs v2\n');
  orderGit('add', '.');
  orderGit('-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-m', 'change');
  const order = {
    id: 'order-1',
    repo: orderGit('rev-parse', '--show-toplevel'),
    planVersion: 1,
    status: 'ready',
    createdAt: '2026-12-16T00:00:00.000Z',
    requestId: 'req',
    title: 't',
    goal: 'g',
    acceptance: [],
    checks: [],
    concurrency: 1,
    version: 1,
    updatedAt: '2026-12-16T00:00:00.000Z',
    tasks: [],
    plans: [],
  } as unknown as DeliveryOrder;
  const project = projectOf(projectRoot, realRepo, [order]);
  try {
    const base = orderGit('rev-parse', 'HEAD~1');
    const head = orderGit('rev-parse', 'HEAD');
    const bound = await project.analyze({ requestId: 'order-bound', base, head, orderId: 'order-1', planVersion: 1 });
    assert.equal((await project.get({ id: bound.report.id })).stale, false);
    const changed = projectOf(projectRoot, realRepo, [{ ...order, planVersion: 2 }]);
    try {
      const view = await changed.get({ id: bound.report.id });
      assert.equal(view.staleReason, IMPACT_STALE_REASON.orderChanged);
      const missing = projectOf(projectRoot, realRepo, []);
      const missingView = await missing.get({ id: bound.report.id });
      assert.equal(missingView.staleReason, IMPACT_STALE_REASON.orderMissing);
      const foreign = projectOf(projectRoot, realRepo, [{ ...order, repo: join(projectRoot, 'other-repo') }]);
      await assert.rejects(foreign.analyze({ requestId: 'foreign-order', base, head, orderId: 'order-1' }), /不属于当前项目/);
      missing.close();
      foreign.close();
    } finally {
      changed.close();
    }
  } finally {
    project.close();
  }
});
