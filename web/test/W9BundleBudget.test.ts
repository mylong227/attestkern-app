// W9 构建清单/预算报告判据：不运行真实构建；用临时目录伪造清单与资源文件。
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { test } from 'vitest';
import { buildReport, formatHuman } from '../../scripts/CheckWebBundleBudget.ts';

function withTemp(run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'w9-bundle-'));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function fixture(dir: string, files: Record<string, string>, manifest: unknown): void {
  mkdirSync(join(dir, '.vite'), { recursive: true });
  for (const [relative, content] of Object.entries(files)) {
    mkdirSync(join(dir, relative, '..'), { recursive: true });
    writeFileSync(join(dir, relative), content);
  }
  writeFileSync(join(dir, '.vite', 'manifest.json'), JSON.stringify(manifest));
}

test('缺清单 fail-closed：抛错而不是返回预算通过', () => {
  withTemp((dir) => {
    assert.throws(() => buildReport(dir, undefined), /manifest missing/u);
  });
});

test('畸形清单/指向缺失资源/路径逃逸均抛错', () => {
  withTemp((dir) => {
    fixture(dir, {}, []);
    assert.throws(() => buildReport(dir, undefined), /top-level must be an object/u);
  });
  withTemp((dir) => {
    fixture(dir, { 'assets/a.js': 'a' }, { 'src/main.ts': { file: '../outside.js', isEntry: true } });
    assert.throws(() => buildReport(dir, undefined), /escapes dist/u);
  });
  withTemp((dir) => {
    fixture(dir, {}, { 'src/main.ts': { file: 'assets/missing.js', isEntry: true } });
    assert.throws(() => buildReport(dir, undefined), /manifest asset missing/u);
  });
  withTemp((dir) => {
    fixture(dir, { 'assets/a.js': 'a' }, { 'src/main.ts': { file: 'assets/a.js', isEntry: false } });
    assert.throws(() => buildReport(dir, undefined), /no entry chunk/u);
  });
});

test('入口/初始闭包/总资源 gzip 与 raw 计量：动态懒块不计入首屏，CSS 计入初始闭包', () => {
  withTemp((dir) => {
    const entry = 'console.log("entry")'.repeat(50);
    const shared = 'export const shared = 1;'.repeat(40);
    const css = '.a{color:red}'.repeat(30);
    const lazy = 'export const lazy = "L";'.repeat(80);
    fixture(dir, {
      'assets/index.js': entry,
      'assets/shared.js': shared,
      'assets/index.css': css,
      'assets/panel.js': lazy,
    }, {
      'index.html': { file: 'assets/index.js', isEntry: true, imports: ['_shared'], dynamicImports: ['src/Lazy.ts'], css: ['assets/index.css'] },
      '_shared': { file: 'assets/shared.js' },
      'src/Lazy.ts': { file: 'assets/panel.js', isDynamicEntry: true },
    });
    const report = buildReport(dir, undefined);
    const byFile = new Map(report.assets.map((asset) => [asset.file, asset]));
    for (const [file, content] of Object.entries({ 'assets/index.js': entry, 'assets/shared.js': shared, 'assets/index.css': css, 'assets/panel.js': lazy })) {
      const measure = byFile.get(file);
      assert.ok(measure !== undefined);
      assert.equal(measure.rawBytes, Buffer.byteLength(content));
      assert.equal(measure.gzipBytes, gzipSync(Buffer.from(content), { level: 9 }).length);
    }
    assert.deepEqual(report.entryAssets, ['assets/index.js']);
    assert.deepEqual([...report.initialAssets].sort(), ['assets/index.css', 'assets/index.js', 'assets/shared.js']);
    assert.equal(byFile.get('assets/panel.js')?.initial, false, '动态 import 懒块不是首屏初始资源');
    const initialRaw = ['assets/index.js', 'assets/shared.js', 'assets/index.css'].reduce((n, f) => n + (byFile.get(f)?.rawBytes ?? 0), 0);
    const initialGzip = ['assets/index.js', 'assets/shared.js', 'assets/index.css'].reduce((n, f) => n + (byFile.get(f)?.gzipBytes ?? 0), 0);
    assert.equal(report.totals.initialRawBytes, initialRaw);
    assert.equal(report.totals.initialGzipBytes, initialGzip);
    assert.equal(report.totals.totalRawBytes, initialRaw + Buffer.byteLength(lazy));
    assert.equal(report.totals.largestGzipBytes, Math.max(...report.assets.map((asset) => asset.gzipBytes)));
    assert.equal(report.passed, true, '无预算文件时只报告不判定');
    assert.match(formatHuman(report), /initial closure \(3 files\)/u);
  });
});

test('Worker 等未写入主 manifest 的 JS 仍计入总预算并触发判定', () => {
  withTemp((dir) => {
    const entry = 'console.log("entry")'.repeat(20);
    const worker = 'self.onmessage = function () {};'.repeat(80);
    fixture(dir, {
      'assets/index.js': entry,
      'assets/MermaidWorker-abc.js': worker,
      'assets/MermaidWorker-abc.js.map': '{"version":3}',
    }, {
      'index.html': { file: 'assets/index.js', isEntry: true },
    });
    const budgetPath = join(dir, 'budget.json');
    writeFileSync(budgetPath, JSON.stringify({
      totalRawBytes: Buffer.byteLength(entry) + Buffer.byteLength(worker) - 1,
      totalGzipBytes: 1_000_000,
    }));

    const report = buildReport(dir, budgetPath);
    const workerAsset = report.assets.find((asset) => asset.file === 'assets/MermaidWorker-abc.js');
    assert.ok(workerAsset !== undefined, 'Worker 产物未进入总代码计量');
    assert.equal(workerAsset.initial, false, 'Worker 产物不是主线程首屏资源');
    assert.equal(report.initialAssets.includes(workerAsset.file), false);
    assert.equal(
      report.totals.totalRawBytes,
      Buffer.byteLength(entry) + Buffer.byteLength(worker),
      '总预算必须包含 manifest 未记录的 Worker 代码',
    );
    assert.equal(report.checks.find((check) => check.metric === 'totalRawBytes')?.pass, false);
    assert.equal(report.passed, false);
    assert.equal(
      report.auxiliaryAssets.some((asset) => asset.file.endsWith('.map')),
      false,
      'source map 不得计入辅助资源',
    );
  });
});

test('预算超出：报告 passed=false 并产出 FAIL 明细；预算畸形 fail-closed', () => {
  withTemp((dir) => {
    fixture(dir, { 'assets/index.js': 'x'.repeat(500) }, { 'src/main.ts': { file: 'assets/index.js', isEntry: true } });
    const budgetPath = join(dir, 'budget.json');
    writeFileSync(budgetPath, JSON.stringify({ entryGzipBytes: 1, entryRawBytes: 100000, largestGzipBytes: 100000 }));
    const report = buildReport(dir, budgetPath);
    assert.equal(report.passed, false);
    assert.equal(report.checks.find((check) => check.metric === 'entryGzipBytes')?.pass, false);
    assert.match(formatHuman(report), /FAIL entryGzipBytes/u);
    writeFileSync(budgetPath, JSON.stringify({ entryGzipBytes: '10' }));
    assert.throws(() => buildReport(dir, budgetPath), /must be a positive number/u);
    writeFileSync(budgetPath, JSON.stringify({ unknownKey: 10 }));
    assert.throws(() => buildReport(dir, budgetPath), /unknown key/u);
    const noFile = join(dir, 'missing.json');
    assert.throws(() => buildReport(dir, noFile), /budget missing/u);
  });
});

test('预算相对回归：超 10% 基线增长即使绝对预算达标也失败；缺基线与非法策略 fail-closed', () => {
  withTemp((dir) => {
    const content = 'x'.repeat(10_000);
    fixture(dir, { 'assets/index.js': content }, { 'src/main.ts': { file: 'assets/index.js', isEntry: true } });
    const budgetPath = join(dir, 'budget.json');
    const policy = {
      entryRawBytes: 1_000_000,
      baseline: { entryRawBytes: 9000 },
      maxBaselineGrowthBps: 1000,
    };
    writeFileSync(budgetPath, JSON.stringify(policy));
    const report = buildReport(dir, budgetPath);
    assert.equal(report.checks.every((check) => check.pass), true, '绝对预算仍可通过');
    assert.equal(report.passed, false, '相对增长超 10% 必须判红');
    assert.equal(report.growth.find((check) => check.metric === 'entryRawBytes')?.pass, false);
    assert.equal(report.growth.find((check) => check.metric === 'entryRawBytes')?.increaseBps, 1111);
    assert.match(formatHuman(report), /FAIL entryRawBytes growth: 11\.11%/u);

    writeFileSync(budgetPath, JSON.stringify({ ...policy, baseline: { entryRawBytes: 9100 } }));
    assert.equal(buildReport(dir, budgetPath).passed, true, '恰好 9.9% 应通过');
    for (const invalid of [
      { maxBaselineGrowthBps: 1000 },
      { baseline: { entryRawBytes: 9000 }, maxBaselineGrowthBps: -1 },
      { baseline: { entryRawBytes: 9000 }, maxBaselineGrowthBps: 1.5 },
      { baseline: { entryRawBytes: 0 }, maxBaselineGrowthBps: 1000 },
      { baseline: { entryRawBytes: 9000, mystery: 1 }, maxBaselineGrowthBps: 1000 },
    ]) {
      writeFileSync(budgetPath, JSON.stringify(invalid));
      assert.throws(() => buildReport(dir, budgetPath), /budget invalid/u);
    }
  });
});
