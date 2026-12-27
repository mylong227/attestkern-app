import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import {
  IMPACT_CATEGORY,
  IMPACT_FINDING_CODE,
  IMPACT_REPORT_STATUS,
  IMPACT_STALE_REASON,
  IMPACT_WARNING_CODE,
} from '@attestkern/app-contracts';
import { DeliveryGit } from '../src/apps/server/services/delivery/DeliveryGit.ts';
import { ImpactFindings } from '../src/apps/server/services/impact/ImpactFindings.ts';
import { ImpactGitReader } from '../src/apps/server/services/impact/ImpactGitReader.ts';
import { ImpactProject } from '../src/apps/server/services/impact/ImpactProject.ts';
import { ImpactReportStore } from '../src/apps/server/services/impact/ImpactReportStore.ts';
import { ImpactService } from '../src/apps/server/services/impact/ImpactService.ts';
import type { ImpactDeliveryRead } from '../src/apps/server/services/impact/ImpactDeliveryRead.ts';
import type { ImpactCollaborationRead } from '../src/apps/server/services/impact/ImpactCollaborationRead.ts';
import type { DeliveryOrder } from '../src/types/delivery/DeliveryOrder.ts';
import { FileLock } from '../src/host/kernel/util.ts';
import { AppError } from '../src/apps/server/runtime/AppError.ts';
import type { ImpactReport } from '@attestkern/app-contracts';
import { rmRfSync } from './helpers/RmRfSync.ts';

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

interface ProjectOptions {
  readonly orders?: readonly DeliveryOrder[];
  readonly delivery?: ImpactDeliveryRead;
  readonly collaboration?: ImpactCollaborationRead;
  readonly foreignOrderExists?: (repoRoot: string, orderId: string) => boolean;
}

function projectOf(root: string, repo: string, options: ProjectOptions = {}): ImpactProject {
  const git = new DeliveryGit(join(root, 'indices'));
  const reader = new ImpactGitReader(git);
  const orders = options.orders ?? [];
  return new ImpactProject({
    repoRoot: async () => repo,
    directory: join(root, 'impact'),
    git: reader,
    deliveryReadOf: async () => options.delivery ?? { kind: 'ok', orders },
    collaborationReadOf: () => options.collaboration ?? { kind: 'missing' },
    foreignOrderExists: options.foreignOrderExists ?? (() => false),
  });
}

function orderFixture(repo: string, overrides: Partial<DeliveryOrder> = {}): DeliveryOrder {
  return {
    id: 'order-1',
    repo,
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
    ...overrides,
  } as unknown as DeliveryOrder;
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

test('analyze validates every input and repository binding before request replay', async () => {
  const { root, repo, git } = fixture();
  const project = projectOf(root, repo);
  try {
    const base = git('rev-parse', 'HEAD~1');
    const head = git('rev-parse', 'HEAD');
    const first = await project.analyze({ requestId: 'replay-1', base, head });
    await assert.rejects(project.analyze({ requestId: 'replay-1', base: 'not-a-ref', head }), /提交/);
    await assert.rejects(project.analyze({ requestId: 'replay-1', base, head, orderId: '' }), /交付单/);
    await assert.rejects(project.analyze({ requestId: 'replay-1', base, head, repo: join(root, 'other') }), /项目已变化/);
    const replay = await project.analyze({ requestId: 'replay-1', base, head });
    assert.equal(replay.deduplicated, true);
    assert.equal(replay.report.id, first.report.id);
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

test('public RPC surface and large changes produce deterministic findings; dirty worktree adds warning', async () => {
  const { root, repo, git } = fixture();
  const project = projectOf(root, repo);
  try {
    const base = git('rev-parse', 'HEAD');
    mkdirSync(join(repo, 'src', 'apps', 'server', 'modules'), { recursive: true });
    writeFileSync(join(repo, 'src', 'apps', 'server', 'modules', 'ImpactModule.ts'), 'export {};\n');
    git('add', '.');
    git('-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-m', 'module');
    const head = git('rev-parse', 'HEAD');
    writeFileSync(join(repo, 'docs', 'x.md'), '# dirty\n');
    const result = await project.analyze({ requestId: 'rpc-1', base, head });
    assert.ok(result.report.findings.some((finding) => finding.code === IMPACT_FINDING_CODE.publicRpcChange));
    assert.ok(result.report.warnings.some((warning) => warning.code === IMPACT_WARNING_CODE.uncommittedChanges));
    assert.equal(result.report.riskLevel, 'high');
    const largeFiles = Array.from({ length: 50 }, (_, index) => ({ path: 'docs/' + String(index) + '.md', change: 'modified', category: IMPACT_CATEGORY.docs }));
    const large = ImpactFindings.of(largeFiles, 50);
    assert.ok(large.some((finding) => finding.code === IMPACT_FINDING_CODE.largeChange && finding.riskLevel === 'medium'));
  } finally {
    project.close();
  }
});

test('non-ancestor range produces partial report with warning', async () => {
  const { root, repo, git } = fixture();
  const project = projectOf(root, repo);
  try {
    const mainHead = git('rev-parse', 'HEAD');
    git('checkout', '-b', 'side', 'HEAD~1');
    writeFileSync(join(repo, 'docs', 'side.md'), '# side\n');
    git('add', '.');
    git('-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-m', 'side');
    const sideHead = git('rev-parse', 'HEAD');
    const result = await project.analyze({ requestId: 'non-ancestor', base: sideHead, head: mainHead });
    assert.equal(result.report.status, IMPACT_REPORT_STATUS.partial);
    assert.ok(result.report.warnings.some((warning) => warning.code === IMPACT_WARNING_CODE.nonAncestor));
  } finally {
    project.close();
  }
});

test('Git diff parsing preserves non-ASCII and whitespace paths including renames', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-impact-unicode-'));
  const repo = join(root, 'repo');
  mkdirSync(repo);
  const git = (...args: string[]): string =>
    execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true }).trim();
  git('init', '-b', 'main');
  git('config', 'core.autocrlf', 'false');
  writeFileSync(join(repo, '中文 文件.txt'), 'a\n');
  writeFileSync(join(repo, 'old name.txt'), 'old\n');
  git('add', '.');
  git('-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-m', 'base');
  renameSync(join(repo, 'old name.txt'), join(repo, '新 名字.txt'));
  writeFileSync(join(repo, '中文 文件.txt'), 'b\n');
  git('add', '-A');
  git('-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-m', 'change');
  const project = projectOf(root, repo);
  try {
    const base = git('rev-parse', 'HEAD~1');
    const head = git('rev-parse', 'HEAD');
    const result = await project.analyze({ requestId: 'unicode-1', base, head });
    const modified = result.report.files.find((file) => file.path === '中文 文件.txt');
    assert.ok(modified !== undefined);
    assert.equal(modified.change, 'modified');
    const renamed = result.report.files.find((file) => file.path === '新 名字.txt');
    assert.ok(renamed !== undefined);
    assert.equal(renamed.change, 'renamed');
    assert.equal(renamed.oldPath, 'old name.txt');
  } finally {
    project.close();
  }
});

test('renames check both paths for risk and dependencies without double counting files', async () => {
  const { root, repo, git } = fixture();
  writeFileSync(join(repo, '.env'), 'fixture\n');
  git('add', '-f', '.env');
  git('-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-m', 'fixture');
  const base = git('rev-parse', 'HEAD');
  const contract = 'packages/contracts/src/RpcMethods.ts';
  git('mv', '.env', 'docs/example.md');
  git('mv', contract, 'docs/old.md');
  git('-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-m', 'rename');
  const project = projectOf(root, repo, {
    collaboration: {
      kind: 'ok',
      view: {
        projectId: 'p', organizationId: 'org',
        repositories: [{ id: 'r', name: 'repo', path: repo, active: true }],
        orders: [{ id: 'o', status: 'ready', tasks: [
          { id: 't', title: 'task', repositoryId: 'r', status: 'ready', contract, dependencies: [] },
        ] }],
      },
    },
  });
  try {
    const { report } = await project.analyze({ requestId: 'renames', base });
    assert.equal(report.summary.changedFiles, 2);
    assert.equal(report.summary.filesByCategory.docs, 2);
    assert.equal(report.riskLevel, 'high');
    assert.deepEqual(report.findings.find((item) => item.code === IMPACT_FINDING_CODE.sensitivePath)?.paths, ['.env']);
    assert.deepEqual(report.findings.find((item) => item.code === IMPACT_FINDING_CODE.contractChange)?.paths, [contract]);
    assert.deepEqual(report.affected[0]?.paths, [contract]);
  } finally {
    project.close();
  }
});

test('project switch pins the in-flight analysis and isolates current and legacy reports and dismissals', async () => {
  const { root, repo, git } = fixture();
  const sibling = join(root, 'repo-b');
  git('clone', '--quiet', '--no-hardlinks', repo, sibling);
  const firstRoot = realpathSync.native(repo);
  const secondRoot = realpathSync.native(sibling);
  const directory = join(root, 'service');
  let workspace = firstRoot;
  const service = new ImpactService({
    workspaceRoot: () => workspace, directory, deliveriesDirectory: join(root, 'deliveries'),
  });
  const base = git('rev-parse', 'HEAD');
  writeFileSync(join(repo, '.env'), 'fixture\n');
  git('add', '-f', '.env');
  git('-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-m', 'sensitive path');
  const request = { requestId: 'shared', base };
  try {
    const pending = service.analyze(request);
    workspace = secondRoot;
    const first = (await pending).report;
    assert.equal(first.repo, firstRoot);
    assert.equal(first.head, git('rev-parse', 'HEAD'));
    const key = process.platform === 'win32' ? firstRoot.toLowerCase() : firstRoot;
    const oldDir = join(directory, Buffer.from(key).toString('hex').slice(0, 48));
    const legacy = new ImpactReportStore(oldDir);
    const old = await legacy.create({ ...first, id: ImpactReportStore.nextId(), policyVersion: 1, requestId: 'old' });
    const unreviewed = await legacy.create({ ...old, id: ImpactReportStore.nextId(), requestId: 'unreviewed', orderId: 'old-order' });
    const findingId = old.findings[0]!.id;
    await legacy.dismiss({ report: old, findingId, reason: 'previous decision', actorId: 'owner' });
    legacy.close();
    const previous = readFileSync(join(oldDir, 'dismissals.jsonl'));
    assert.deepEqual((await service.list({})).reports, []);
    await assert.rejects(service.get({ id: first.id }), /不存在/);
    await assert.rejects(service.get({ id: old.id }), /不存在/);
    await assert.rejects(service.dismiss({ id: old.id, reportHash: old.contentHash, findingId, reason: 'wrong' }), /不存在/);
    const second = await service.analyze(request);
    assert.equal(second.deduplicated, false);
    assert.equal(second.report.repo, secondRoot);
    assert.equal((await service.analyze({ base, requestId: 'old' })).report.repo, secondRoot);
    workspace = firstRoot;
    assert.equal((await service.analyze(request)).report.id, first.id);
    assert.equal((await service.analyze({ base, requestId: 'old' })).report.id, old.id);
    assert.equal((await service.get({ id: old.id })).dismissals[0]?.reason, 'previous decision');
    const dismissal = { id: unreviewed.id, reportHash: unreviewed.contentHash, findingId, reason: 'new decision' };
    await service.dismiss(dismissal);
    await service.dismiss(dismissal);
    const view = await service.get({ id: unreviewed.id });
    assert.deepEqual(view.dismissals.map((item) => item.reason), ['new decision']);
    assert.equal((await service.list({})).reports.length, 3);
    await assert.rejects(service.get({ id: second.report.id }), /不存在/);
    assert.deepEqual(readFileSync(join(oldDir, 'dismissals.jsonl')), previous);
    writeFileSync(join(oldDir, 'dismissals.jsonl'), '{invalid\n');
    assert.equal((await service.get({ id: first.id })).report.id, first.id);
    await assert.rejects(service.dismiss(dismissal), /豁免记录损坏/);
    assert.equal(readFileSync(join(oldDir, 'dismissals.jsonl'), 'utf8'), '{invalid\n');
  } finally {
    await service.close();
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

test('report validation rejects structurally malformed reports even with matching hash and index mismatch fail-closed', async () => {
  const { root, repo, git } = fixture();
  const project = projectOf(root, repo);
  try {
    const base = git('rev-parse', 'HEAD~1');
    const head = git('rev-parse', 'HEAD');
    const created = await project.analyze({ requestId: 'struct-1', base, head });
    const file = join(root, 'impact', 'reports', created.report.id + '.json');
    const original = readFileSync(file, 'utf8');
    const parsed = JSON.parse(original) as Record<string, unknown>;
    const malformed = { ...parsed, files: [{ path: 'x.ts', change: 'unknown', category: 'contract' }] };
    const withHash = { ...malformed, contentHash: ImpactReportStore.hashOf(malformed as unknown as typeof created.report) };
    writeFileSync(file, JSON.stringify(withHash));
    await assert.rejects(project.get({ id: created.report.id }), /格式不支持|校验/);

    const wrongRequest = { ...parsed, requestId: 'different-request' };
    const wrongRequestHash = { ...wrongRequest, contentHash: ImpactReportStore.hashOf(wrongRequest as unknown as typeof created.report) };
    writeFileSync(file, JSON.stringify(wrongRequestHash));
    await assert.rejects(project.analyze({ requestId: 'struct-1', base, head }), /索引不一致/);
    writeFileSync(file, original);
    const recovered = await project.get({ id: created.report.id });
    assert.equal(recovered.report.id, created.report.id);
    const index = join(root, 'impact', 'requests.jsonl');
    const record = JSON.parse(readFileSync(index, 'utf8')) as Record<string, string>;
    const invalidKey = JSON.stringify({ ...record, semanticKey: 'wrong' }) + '\n';
    writeFileSync(index, invalidKey);
    await assert.rejects(project.analyze({ requestId: 'struct-1', base, head }), /索引不一致/);
    assert.equal(readFileSync(index, 'utf8'), invalidKey);
    const invalidRequest = JSON.stringify({ ...record, requestId: 'wrong' }) + '\n';
    writeFileSync(index, invalidRequest);
    await assert.rejects(project.analyze({ requestId: 'struct-2', base, head }), /索引不一致/);
    assert.equal(readFileSync(index, 'utf8'), invalidRequest);
  } finally {
    project.close();
  }
});

test('corrupt request index fails closed without creating new report files', async () => {
  const { root, repo, git } = fixture();
  const project = projectOf(root, repo);
  try {
    const base = git('rev-parse', 'HEAD~1');
    const head = git('rev-parse', 'HEAD');
    writeFileSync(join(root, 'impact', 'requests.jsonl'), '{broken-index\n');
    await assert.rejects(project.analyze({ requestId: 'index-corrupt', base, head }), /请求索引损坏/);
    const reports = join(root, 'impact', 'reports');
    assert.equal(readFileSync(join(root, 'impact', 'requests.jsonl'), 'utf8'), '{broken-index\n');
    assert.equal(existsSync(reports), true);
  } finally {
    project.close();
  }
});

test('dismiss appends once and validates report hash and finding id', async () => {
  const { root, repo, git } = fixture();
  const project = projectOf(root, repo);
  try {
    const base = git('rev-parse', 'HEAD~1');
    writeFileSync(join(repo, 'packages', 'contracts', 'src', 'RpcMethods.ts'), 'export const RPC = { b: 2 };\n');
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
  } finally {
    project.close();
  }
});

test('malformed persisted dismissals fail closed and cannot impersonate or duplicate an existing acceptance', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-impact-dismissal-'));
  const directory = join(root, 'impact');
  const store = new ImpactReportStore(directory);
  try {
    const draft: Omit<ImpactReport, 'contentHash'> = {
      schema: 1,
      id: ImpactReportStore.nextId(),
      repo: 'repo',
      base: 'a'.repeat(40),
      head: 'b'.repeat(40),
      policyVersion: 1,
      requestId: 'dismiss-validation',
      status: 'complete',
      riskLevel: 'low',
      createdAt: new Date().toISOString(),
      durationMs: 0,
      summary: { changedFiles: 0, filesByCategory: {}, affectedOrders: 0, affectedTasks: 0, findings: 0 },
      files: [],
      findings: [],
      affected: [],
      warnings: [],
    };
    const created = await store.create({ ...draft, contentHash: ImpactReportStore.hashOf(draft as ImpactReport) });
    const evidence = join(directory, 'dismissals.jsonl');
    const valid = {
      reportId: created.id,
      reportHash: created.contentHash,
      findingId: 'finding-1',
      reason: 'accepted after review',
      actorId: 'owner',
      createdAt: '2026-12-21T10:00:00.000Z',
    };
    writeFileSync(evidence, `${JSON.stringify(valid)}\n`);
    const persistRequest = { report: created, findingId: 'finding-1', reason: 'retry', actorId: 'owner' };
    // Identical finding replay returns the original decision and does not append another line.
    const replay = await store.dismiss(persistRequest);
    assert.deepEqual(replay.dismissal, valid);
    assert.equal(replay.dismissals.length, 1);
    assert.equal(readFileSync(evidence, 'utf8'), `${JSON.stringify(valid)}\n`);

    // Records for another report remain valid, but malformed rows must not be silently discarded (including
    // rows that are not for this report). Every failure leaves the original line and no new append.
    const invalidRows: readonly unknown[] = [
      { ...valid, reason: '' }, { ...valid, actorId: '  ' }, { ...valid, createdAt: '' },
      { ...valid, reportHash: 'short' }, { ...valid, reportId: 'not-a-report-id' },
      { ...valid, createdAt: 'not a timestamp' }, [valid], null,
      { findingId: 'another-report' }, true,
    ];
    for (const invalid of invalidRows) {
      const line = `${JSON.stringify(invalid)}\n`;
      writeFileSync(evidence, line);
      await assert.rejects(
        store.dismiss(persistRequest),
        (error: unknown) => {
          assert.ok(error instanceof AppError);
          if (!(error instanceof AppError)) return false;
          assert.equal(error.appCode, 'internal');
          assert.equal(error.effect, 'none');
          assert.match(error.message, /豁免记录损坏/u);
          return true;
        },
        `malformed record must fail closed: ${line}`,
      );
      assert.equal(readFileSync(evidence, 'utf8'), line);
    }

    // Records for different reports are retained on disk and excluded from this report's filtered history.
    const other = { ...valid, reportId: ImpactReportStore.nextId(), findingId: 'other-finding', reason: 'other' };
    writeFileSync(evidence, `${JSON.stringify(valid)}\n${JSON.stringify(other)}\n`);
    const filtered = await store.dismiss(persistRequest);
    assert.deepEqual(filtered.dismissals, [valid]);
    // A different finding still appends once and retains the other report's accepted decision.
    const next = await store.dismiss({ ...persistRequest, findingId: 'finding-2', reason: 'second' });
    assert.equal(next.dismissals.length, 2);
    assert.equal(next.dismissal.findingId, 'finding-2');
    assert.equal(readFileSync(evidence, 'utf8').trimEnd().split('\n').length, 3);
    // Duplicate existing lines remain readable history; deduplication returns the first persisted decision.
    writeFileSync(evidence, `${JSON.stringify(valid)}\n${JSON.stringify({ ...valid, reason: 'duplicate' })}\n`);
    const duplicates = await store.dismiss(persistRequest);
    assert.equal(duplicates.dismissals.length, 2);
    assert.equal(duplicates.dismissal.reason, valid.reason);
  } finally {
    store.close();
    rmRfSync(root);
  }
});

test('list validates limit bounds and returns newest first', async () => {
  const { root, repo, git } = fixture();
  const project = projectOf(root, repo);
  try {
    const base = git('rev-parse', 'HEAD~1');
    const head = git('rev-parse', 'HEAD');
    await project.analyze({ requestId: 'limit-1', base, head });
    await assert.rejects(project.list({ limit: 0 }), /整数/);
    await assert.rejects(project.list({ limit: 101 }), /整数/);
    const listed = await project.list({ limit: 1 });
    assert.equal(listed.reports.length, 1);
    assert.equal(listed.warnings.some((warning) => warning.code === IMPACT_WARNING_CODE.corruptReport), false);
  } finally {
    project.close();
  }
});

test('dependency source statuses produce warnings without blocking Git analysis', async () => {
  const { root, repo, git } = fixture();
  const base = git('rev-parse', 'HEAD~1');
  const head = git('rev-parse', 'HEAD');
  const missing = projectOf(root, repo, { delivery: { kind: 'missing', orders: [] }, collaboration: { kind: 'missing' } });
  try {
    const result = await missing.analyze({ requestId: 'deps-missing', base, head });
    assert.ok(result.report.warnings.some((warning) => warning.code === IMPACT_WARNING_CODE.missingDelivery));
    assert.ok(result.report.warnings.some((warning) => warning.code === IMPACT_WARNING_CODE.missingCollaboration));
    assert.equal(result.report.status, IMPACT_REPORT_STATUS.complete);
  } finally {
    missing.close();
  }
  const corruptRoot = mkdtempSync(join(tmpdir(), 'attestkern-impact-corrupt-'));
  const corrupt = projectOf(corruptRoot, repo, { delivery: { kind: 'corrupt', orders: [] }, collaboration: { kind: 'corrupt' } });
  try {
    const result = await corrupt.analyze({ requestId: 'deps-corrupt', base, head });
    assert.ok(result.report.warnings.some((warning) => warning.code === IMPACT_WARNING_CODE.corruptDelivery));
    assert.ok(result.report.warnings.some((warning) => warning.code === IMPACT_WARNING_CODE.corruptCollaboration));
  } finally {
    corrupt.close();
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
  const createdRepo = join(projectRoot, 'repo');
  mkdirSync(join(createdRepo, 'web', 'src'), { recursive: true });
  mkdirSync(join(createdRepo, 'docs'), { recursive: true });
  mkdirSync(join(createdRepo, 'packages', 'contracts', 'src'), { recursive: true });
  writeFileSync(join(createdRepo, 'web', 'src', 'a.ts'), 'export const a = 1;\n');
  writeFileSync(join(createdRepo, 'docs', 'x.md'), '# docs\n');
  writeFileSync(join(createdRepo, 'packages', 'contracts', 'src', 'RpcMethods.ts'), 'export const RPC = {};\n');
  const orderGit = (...args: string[]): string => execFileSync('git', args, { cwd: createdRepo, encoding: 'utf8', windowsHide: true }).trim();
  orderGit('init', '-b', 'main');
  orderGit('config', 'core.autocrlf', 'false');
  orderGit('add', '.');
  orderGit('-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-m', 'base');
  writeFileSync(join(createdRepo, 'docs', 'x.md'), '# docs v2\n');
  orderGit('add', '.');
  orderGit('-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-m', 'change');
  const realRepo = realpathSync.native(createdRepo);
  const repoRoot = realpathSync.native(orderGit('rev-parse', '--show-toplevel'));
  const order = orderFixture(repoRoot);
  const project = projectOf(projectRoot, realRepo, { orders: [order] });
  try {
    const base = orderGit('rev-parse', 'HEAD~1');
    const head = orderGit('rev-parse', 'HEAD');
    const bound = await project.analyze({ requestId: 'order-bound', base, head, orderId: 'order-1', planVersion: 1 });
    const boundView = await project.get({ id: bound.report.id });
    const replay = { requestId: 'order-bound', base, head, orderId: 'order-1', planVersion: 1 };
    await assert.rejects(project.analyze({ requestId: 'order-bound', base, head }), /绑定不一致/);
    assert.equal(boundView.stale, false, JSON.stringify({ staleReason: boundView.staleReason, repoRoot, realRepo, warnings: bound.report.warnings }));
    const changed = projectOf(projectRoot, realRepo, { orders: [{ ...order, planVersion: 2 }] });
    try {
      const view = await changed.get({ id: bound.report.id });
      assert.equal(view.staleReason, IMPACT_STALE_REASON.orderChanged);
      await assert.rejects(changed.analyze(replay), /计划版本已变化/);
      const missing = projectOf(projectRoot, realRepo, { orders: [] });
      try {
        const missingView = await missing.get({ id: bound.report.id });
        assert.equal(missingView.staleReason, IMPACT_STALE_REASON.orderMissing);
        const missingOrder = await missing.analyze({ requestId: 'order-missing-warning', base, head, orderId: 'order-unknown' });
        assert.ok(missingOrder.report.warnings.some((warning) => warning.code === IMPACT_WARNING_CODE.missingOrder && warning.value === 'order-unknown'));
      } finally {
        missing.close();
      }
      const foreignStored = projectOf(projectRoot, realRepo, { orders: [{ ...order, repo: join(projectRoot, 'other-repo') }] });
      try {
        const summary = (await foreignStored.list({})).reports.find((item) => item.id === bound.report.id);
        assert.equal(summary?.staleReason, IMPACT_STALE_REASON.orderMissing);
        assert.equal((await foreignStored.get({ id: bound.report.id })).staleReason, summary?.staleReason);
        await assert.rejects(foreignStored.analyze(replay), /不属于当前项目/);
        await assert.rejects(foreignStored.analyze({ requestId: 'foreign-order', base, head, orderId: 'order-1' }), /不属于当前项目/);
      } finally {
        foreignStored.close();
      }
      const foreignExternal = projectOf(projectRoot, realRepo, { foreignOrderExists: (_repo, id) => id === 'order-1' });
      try {
        await assert.rejects(foreignExternal.analyze(replay), /不属于当前项目/);
        await assert.rejects(foreignExternal.analyze({ requestId: 'foreign-order-2', base, head, orderId: 'order-1' }), /不属于当前项目/);
      } finally {
        foreignExternal.close();
      }
    } finally {
      changed.close();
    }
  } finally {
    project.close();
  }
});

test('missing bound order records warning and plan version mismatch is rejected', async () => {
  const { root, repo, git } = fixture();
  const canonicalRepo = realpathSync.native(repo);
  const order = orderFixture(canonicalRepo, { planVersion: 2 });
  const project = projectOf(root, canonicalRepo, { orders: [order] });
  try {
    const base = git('rev-parse', 'HEAD~1');
    const head = git('rev-parse', 'HEAD');
    const bound = await project.analyze({ requestId: 'order-warning', base, head, orderId: 'unknown-order' });
    assert.ok(bound.report.warnings.some((warning) => warning.code === IMPACT_WARNING_CODE.missingOrder));
    await assert.rejects(
      project.analyze({ requestId: 'order-version', base, head, orderId: 'order-1', planVersion: 1 }),
      /计划版本已变化/,
    );
  } finally {
    project.close();
  }
});


test('report store waits asynchronously for a held lock and writes once it is released', async () => {
  const { root, repo, git } = fixture();
  const directory = join(root, 'impact');
  const project = projectOf(root, repo);
  let store: ImpactReportStore | undefined;
  let held: FileLock | undefined;
  try {
    const created = await project.analyze({ requestId: 'lock-seed', base: git('rev-parse', 'HEAD~1'), head: git('rev-parse', 'HEAD') });
    project.close();
    store = new ImpactReportStore(directory);
    const report = { ...created.report, id: ImpactReportStore.nextId(), requestId: 'lock-wait', orderId: 'lock-wait-order' };
    held = new FileLock(join(directory, 'impact.lock'), { leaseMs: 30000, waitMs: 0 });
    assert.equal(held.tryAcquire(), true);
    let released = false;
    setTimeout(() => { held?.release(); released = true; }, 120);
    const saved = await store.createOrGet(report);
    assert.equal(released, true);
    assert.equal(saved.deduplicated, false);
    assert.equal(saved.report.requestId, 'lock-wait');
  } finally {
    held?.release();
    store?.close();
    project.close();
  }
});

test('report store rejects with a retryable message when lock contention outlives the configured wait', async () => {
  const { root, repo, git } = fixture();
  const directory = join(root, 'impact');
  const project = projectOf(root, repo);
  let store: ImpactReportStore | undefined;
  let held: FileLock | undefined;
  try {
    const created = await project.analyze({ requestId: 'lock-timeout-seed', base: git('rev-parse', 'HEAD~1'), head: git('rev-parse', 'HEAD') });
    project.close();
    store = new ImpactReportStore(directory);
    held = new FileLock(join(directory, 'impact.lock'), { leaseMs: 30000, waitMs: 0 });
    assert.equal(held.tryAcquire(), true);
    const before = Date.now();
    await assert.rejects(
      store.createOrGet({ ...created.report, id: ImpactReportStore.nextId(), requestId: 'lock-timeout' }),
      /占用，请稍后重试/,
    );
    assert.ok(Date.now() - before >= 4000, '应在配置的等待上限附近才显式失败，而不是立即报错');
    await assert.rejects(
      store.dismiss({ report: created.report, findingId: 'finding-lock', reason: 'x', actorId: 'owner' }),
      /占用，请稍后重试/,
    );
  } finally {
    held?.release();
    store?.close();
    project.close();
  }
});

test('service degrades to cached project when workspace is a git subdirectory and repository becomes unavailable', async () => {
  const { root, repo, git } = fixture();
  const subdirectory = join(repo, 'web'); // workspace 指向仓库子目录而非 git 顶层——缓存键不一致 bug 的触发前提
  const service = new ImpactService({
    workspaceRoot: () => subdirectory,
    directory: join(root, 'impact-service'),
    deliveriesDirectory: join(root, 'deliveries'),
  });
  const base = git('rev-parse', 'HEAD~1');
  const head = git('rev-parse', 'HEAD');
  try {
    // 正常路径：以 git 根为缓存键建立 ProjectEntry。
    const seeded = await service.analyze({ requestId: 'subdir-seed', base, head });
    assert.equal(seeded.report.repo, realpathSync.native(repo));

    // 让仓库瞬时失效：移走 .git，使 reader.root() 抛错，进入降级分支。
    const gitDir = join(repo, '.git');
    const offlineGitDir = join(repo, '.git-offline');
    renameSync(gitDir, offlineGitDir);
    try {
      // 降级路径此前用 resolve(subdirectory) 查缓存必然 miss（写入键是 git 根），抛错；
      // 修复后经 workspace→root 映射命中同一份缓存，list 以 repositoryAvailable=false 继续服务。
      const listed = await service.list({});
      assert.ok(Array.isArray(listed.reports));
      assert.ok(
        listed.reports.some((report) => report.id === seeded.report.id),
        '仓库失效时应仍能从缓存列出此前已生成的报告',
      );
    } finally {
      renameSync(offlineGitDir, gitDir);
    }
  } finally {
    await service.close();
  }
});
