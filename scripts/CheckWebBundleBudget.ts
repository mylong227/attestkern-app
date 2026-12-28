#!/usr/bin/env node
/**
 * W9 Web 构建清单与性能预算报告（只读构建产物，不构建、不改 dist）。
 *
 * 前置：允许构建的窗口里跑一次 `vite build`（web/vite.config.ts 已开 `build.manifest: true`），
 * 产物清单在 `web/dist/.vite/manifest.json`。本脚本：
 *   1. 清单缺失 / 畸形 / 指向的文件不存在 → 退出码 1（fail-closed，不把缺失当预算通过）；
 *   2. 按 manifest 读取入口的初始资源（静态 imports 递归闭包 + CSS），及全部构建资源；
 *      Worker 的依赖图不会写入主 manifest，因此总预算额外扫描 dist 内全部 JS/CSS；
 *   3. 用 gzip 压缩（zlib，固定等级）计算 raw 与 gzip 字节数，输出 JSON（--json）或可读表；
 *   4. 与 `scripts/web-bundle-budget.json` 比较；任一超预算退出码 2，并打印原因。
 *
 * 用法：node scripts/CheckWebBundleBudget.ts [--dist <dir>] [--budget <file>] [--json]
 * 这是 W9 独立脚本；package.json 的 script 接线由 W12 负责，不在此处改根元数据。
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_DIST = join(ROOT, 'web', 'dist');
const DEFAULT_BUDGET = join(ROOT, 'scripts', 'web-bundle-budget.json');
const GZIP_LEVEL = 9;

interface ManifestChunk {
  readonly file: string;
  readonly src?: string;
  readonly isEntry?: boolean;
  readonly isDynamicEntry?: boolean;
  readonly imports?: readonly string[];
  readonly dynamicImports?: readonly string[];
  readonly css?: readonly string[];
  readonly assets?: readonly string[];
}

interface BudgetFile {
  readonly baseline?: Readonly<Partial<Record<BudgetMetric, number>>>;
  readonly maxBaselineGrowthBps?: number;
  readonly entryRawBytes?: number;
  readonly entryGzipBytes?: number;
  readonly initialRawBytes?: number;
  readonly initialGzipBytes?: number;
  readonly totalRawBytes?: number;
  readonly totalGzipBytes?: number;
  readonly largestGzipBytes?: number;
}

type BudgetMetric = 'entryRawBytes' | 'entryGzipBytes' | 'initialRawBytes' | 'initialGzipBytes' | 'totalRawBytes' | 'totalGzipBytes' | 'largestGzipBytes';

interface AssetMeasure {
  readonly file: string;
  readonly rawBytes: number;
  readonly gzipBytes: number;
  readonly initial: boolean;
}

interface BudgetCheck {
  readonly metric: string;
  readonly actual: number;
  readonly limit: number;
  readonly pass: boolean;
}

interface BudgetGrowth {
  readonly metric: string;
  readonly actual: number;
  readonly baseline: number;
  readonly increaseBps: number;
  readonly limitBps: number;
  readonly pass: boolean;
}

interface BundleReport {
  readonly dist: string;
  readonly manifest: string;
  readonly generatedAt: string;
  readonly compressedWith: string;
  readonly entryAssets: readonly string[];
  readonly initialAssets: readonly string[];
  readonly assets: readonly AssetMeasure[];
  /** Fonts, images and other non-code assets measured but outside JS/CSS budgets. */
  readonly auxiliaryAssets: readonly AssetMeasure[];
  readonly totals: {
    readonly entryRawBytes: number;
    readonly entryGzipBytes: number;
    readonly initialRawBytes: number;
    readonly initialGzipBytes: number;
    readonly totalRawBytes: number;
    readonly totalGzipBytes: number;
    readonly largestFile?: string;
    readonly largestGzipBytes: number;
  };
  readonly budgetFile?: string | undefined;
  readonly checks: readonly BudgetCheck[];
  readonly growth: readonly BudgetGrowth[];
  readonly passed: boolean;
}

/** 读取并校验命令行（未知参数直接失败，避免拼写错误时静默用默认值）。 */
function parseArgs(argv: readonly string[]): { dist: string; budget: string | undefined; json: boolean } {
  let dist = DEFAULT_DIST;
  let budget: string | undefined = DEFAULT_BUDGET;
  let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') json = true;
    else if (arg === '--dist' || arg === '--budget') {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) throw new Error(`missing value for ${arg}`);
      if (arg === '--dist') dist = resolve(value);
      else budget = resolve(value);
      i += 1;
    } else if (arg === '--no-budget') budget = undefined;
    else throw new Error(`unknown argument: ${arg}`);
  }
  return { dist, budget, json };
}

/** 解析构建产物中的清单；不存在即抛错（fail-closed）。 */
function readManifest(dist: string): { manifestPath: string; entries: Record<string, ManifestChunk> } {
  const candidates = [join(dist, '.vite', 'manifest.json'), join(dist, 'manifest.json')];
  const manifestPath = candidates.find((candidate) => existsSync(candidate));
  if (manifestPath === undefined) {
    throw new Error(`manifest missing: run vite build (web/vite.config.ts build.manifest=true); expected ${relative(ROOT, candidates[0]!)} or ${relative(ROOT, candidates[1]!)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    throw new Error(`manifest unreadable: ${relative(ROOT, manifestPath)} (${error instanceof Error ? error.message : String(error)})`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('manifest invalid: top-level must be an object');
  const entries: Record<string, ManifestChunk> = {};
  for (const [key, raw] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error(`manifest invalid: chunk ${key} is not an object`);
    const chunk = raw as Record<string, unknown>;
    if (typeof chunk['file'] !== 'string' || chunk['file'] === '') throw new Error(`manifest invalid: chunk ${key} lacks file`);
    for (const field of ['imports', 'dynamicImports', 'css', 'assets'] as const) {
      const value = chunk[field];
      if (value !== undefined && (!Array.isArray(value) || value.some((item) => typeof item !== 'string'))) {
        throw new Error(`manifest invalid: chunk ${key}.${field} must be a string array`);
      }
    }
    entries[key] = chunk as unknown as ManifestChunk;
  }
  return { manifestPath, entries };
}

/** 拒绝越出 dist 的路径（清单是构建生成物，仍按不可信输入校验）。 */
function insideDist(dist: string, relativeFile: string): string {
  if (isAbsolute(relativeFile)) throw new Error(`manifest invalid: absolute asset path ${relativeFile}`);
  const target = resolve(dist, relativeFile);
  const rel = relative(dist, target);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) throw new Error(`manifest invalid: asset escapes dist: ${relativeFile}`);
  return target;
}

/** 按清单计算入口静态闭包（不把动态 import 的懒面板算进首屏）。 */
function computeInitialAssets(entries: Record<string, ManifestChunk>): { entryFiles: string[]; initialFiles: string[] } {
  const entryKeys = Object.keys(entries).filter((key) => entries[key]?.isEntry === true);
  if (entryKeys.length === 0) throw new Error('manifest invalid: no entry chunk marked isEntry');
  const entryFiles: string[] = [];
  const visited = new Set<string>();
  const collect = (key: string): void => {
    if (visited.has(key)) return;
    visited.add(key);
    const chunk = entries[key];
    if (chunk === undefined) throw new Error(`manifest invalid: import target ${key} is not a chunk`);
    for (const child of chunk.imports ?? []) collect(child);
  };
  for (const key of entryKeys) collect(key);
  const initialFiles = new Set<string>();
  for (const key of visited) {
    const chunk = entries[key]!;
    initialFiles.add(chunk.file);
    for (const css of chunk.css ?? []) initialFiles.add(css);
    for (const asset of chunk.assets ?? []) initialFiles.add(asset);
    if (key === entryKeys[0]) entryFiles.push(chunk.file);
  }
  return { entryFiles, initialFiles: [...initialFiles] };
}

/** gzip 口径：固定 zlib 等级与默认 mtime（zlib 写入的 mtime 为 0，结果可复现）。 */
function gzipBytes(content: Buffer): number {
  return gzipSync(content, { level: GZIP_LEVEL }).length;
}

/** 读清单中每个 chunk 引用的全部文件，缺失即失败（清单与产物不一致不能给通过）。 */
function collectAssetFiles(entries: Record<string, ManifestChunk>): string[] {
  const files = new Set<string>();
  for (const chunk of Object.values(entries)) {
    files.add(chunk.file);
    for (const css of chunk.css ?? []) files.add(css);
    for (const asset of chunk.assets ?? []) files.add(asset);
  }
  return [...files];
}

/**
 * 扫描构建目录内全部 JS/CSS；用于补齐主 manifest 不记录的 Worker 及其分块。
 * 跳过 `.vite` 元数据目录；source map 不匹配扩展名，不会计入。
 * @param dist 构建产物根目录
 * @returns 相对 dist 的 JS/CSS 文件路径列表
 */
function collectDistCodeFiles(dist: string): string[] {
  const files: string[] = [];
  const walk = (directory: string): void => {
    for (const dirent of readdirSync(directory, { withFileTypes: true })) {
      const absolute = join(directory, dirent.name);
      if (dirent.isDirectory()) {
        if (dirent.name !== '.vite') walk(absolute);
        continue;
      }
      if (!dirent.isFile()) continue;
      const relativeFile = relative(dist, absolute).replace(/\\/gu, '/');
      if (/\.(?:js|css)$/u.test(relativeFile)) files.push(relativeFile);
    }
  };
  walk(dist);
  return files;
}

function readBudget(path: string): BudgetFile {
  if (!existsSync(path)) throw new Error(`budget missing: ${path}`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(`budget unreadable: ${path} (${error instanceof Error ? error.message : String(error)})`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('budget invalid: expected object');
  const budget = parsed as Record<string, unknown>;
  const allowed = ['$schema', '$comment', 'baseline', 'maxBaselineGrowthBps', 'entryRawBytes', 'entryGzipBytes', 'initialRawBytes', 'initialGzipBytes', 'totalRawBytes', 'totalGzipBytes', 'largestGzipBytes'];
  for (const key of Object.keys(budget)) if (!allowed.includes(key)) throw new Error(`budget invalid: unknown key ${key}`);
  const baseline = budget['baseline'];
  if (baseline !== undefined) {
    if (typeof baseline !== 'object' || baseline === null || Array.isArray(baseline)) throw new Error('budget invalid: baseline must be an object');
    const baselineAllowed = ['measuredAt', 'basis', 'notes', 'entryRawBytes', 'entryGzipBytes', 'initialRawBytes', 'initialGzipBytes', 'totalRawBytes', 'totalGzipBytes', 'largestGzipBytes'];
    for (const key of Object.keys(baseline)) if (!baselineAllowed.includes(key)) throw new Error(`budget invalid: unknown baseline key ${key}`);
    for (const key of ['entryRawBytes', 'entryGzipBytes', 'initialRawBytes', 'initialGzipBytes', 'totalRawBytes', 'totalGzipBytes', 'largestGzipBytes'] as const) {
      const value = (baseline as Record<string, unknown>)[key];
      if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value) || value <= 0)) {
        throw new Error(`budget invalid: baseline.${key} must be a positive number`);
      }
    }
  }
  const growth = budget['maxBaselineGrowthBps'];
  if (growth !== undefined && (typeof growth !== 'number' || !Number.isInteger(growth) || growth < 0)) {
    throw new Error('budget invalid: maxBaselineGrowthBps must be a nonnegative integer');
  }
  for (const key of ['entryRawBytes', 'entryGzipBytes', 'initialRawBytes', 'initialGzipBytes', 'totalRawBytes', 'totalGzipBytes', 'largestGzipBytes'] as const) {
    const value = budget[key];
    if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value) || value <= 0)) {
      throw new Error(`budget invalid: ${key} must be a positive number`);
    }
  }
  return budget as unknown as BudgetFile;
}

/** 生成报告（导出供测试直接调用，不执行进程退出）。 */
function buildReport(dist: string, budgetPath: string | undefined): BundleReport {
  const { manifestPath, entries } = readManifest(dist);
  const { entryFiles, initialFiles } = computeInitialAssets(entries);
  const initialSet = new Set(initialFiles);
  const manifestAssetFiles = new Set(collectAssetFiles(entries));
  for (const file of manifestAssetFiles) {
    const target = insideDist(dist, file);
    if (!existsSync(target) || !statSync(target).isFile()) throw new Error(`manifest asset missing: ${file}`);
  }
  // Worker 及其懒加载分块不在主 manifest 中；总代码预算必须扫描磁盘产物，否则会漏记整块实现。
  const codeFiles = new Set([...manifestAssetFiles, ...collectDistCodeFiles(dist)]);
  // Every referenced file must exist (above). Code/byte budgets count application
  // JavaScript and CSS; fonts and other binary assets are reported separately so they
  // cannot make JS/CSS totals look larger than the same baseline definition.
  const measured: AssetMeasure[] = [...codeFiles].sort().map((file) => {
    const content = readFileSync(insideDist(dist, file));
    return { file, rawBytes: content.byteLength, gzipBytes: gzipBytes(content), initial: initialSet.has(file) };
  });
  const assets = measured.filter((asset) => /\.(?:js|css)$/u.test(asset.file));
  // 辅助资源仍按主 manifest 口径统计；磁盘扫描仅用于补齐 JS/CSS 代码预算。
  const auxiliaryAssets = measured.filter(
    (asset) => manifestAssetFiles.has(asset.file) && !/\.(?:js|css)$/u.test(asset.file),
  );
  const sum = (list: readonly AssetMeasure[], field: 'rawBytes' | 'gzipBytes'): number =>
    list.reduce((total, asset) => total + asset[field], 0);
  const entryAssets = assets.filter((asset) => entryFiles.includes(asset.file));
  const initialAssets = assets.filter((asset) => asset.initial);
  const largest = [...assets].sort((a, b) => b.gzipBytes - a.gzipBytes)[0];
  const totals: BundleReport['totals'] = {
    entryRawBytes: sum(entryAssets, 'rawBytes'),
    entryGzipBytes: sum(entryAssets, 'gzipBytes'),
    initialRawBytes: sum(initialAssets, 'rawBytes'),
    initialGzipBytes: sum(initialAssets, 'gzipBytes'),
    totalRawBytes: sum(assets, 'rawBytes'),
    totalGzipBytes: sum(assets, 'gzipBytes'),
    ...(largest === undefined ? {} : { largestFile: largest.file }),
    largestGzipBytes: largest?.gzipBytes ?? 0,
  };
  const checks: BudgetCheck[] = [];
  const growth: BudgetGrowth[] = [];
  const validatedBudget = budgetPath === undefined ? undefined : readBudget(budgetPath);
  if (validatedBudget !== undefined) {
    for (const metric of ['entryRawBytes', 'entryGzipBytes', 'initialRawBytes', 'initialGzipBytes', 'totalRawBytes', 'totalGzipBytes', 'largestGzipBytes'] as const) {
      const limit = validatedBudget[metric];
      if (limit === undefined) continue;
      checks.push({ metric, actual: totals[metric], limit, pass: totals[metric] <= limit });
    }
    const maxGrowthBps = validatedBudget.maxBaselineGrowthBps;
    if (maxGrowthBps !== undefined) {
      if (validatedBudget.baseline === undefined) throw new Error('budget invalid: maxBaselineGrowthBps requires baseline');
      for (const metric of ['entryRawBytes', 'entryGzipBytes', 'initialRawBytes', 'initialGzipBytes', 'totalRawBytes', 'totalGzipBytes', 'largestGzipBytes'] as const) {
        const baseline = validatedBudget.baseline[metric];
        if (baseline === undefined) continue;
        const increaseBps = Math.floor(((totals[metric] - baseline) / baseline) * 10_000);
        growth.push({ metric, actual: totals[metric], baseline, increaseBps, limitBps: maxGrowthBps, pass: increaseBps <= maxGrowthBps });
      }
    }
  }
  return {
    dist: relative(ROOT, dist) || '.',
    manifest: relative(ROOT, manifestPath),
    generatedAt: new Date().toISOString(),
    compressedWith: `gzip level ${GZIP_LEVEL} (zlib)`,
    entryAssets: entryAssets.map((asset) => asset.file),
    initialAssets: initialAssets.map((asset) => asset.file),
    assets,
    auxiliaryAssets,
    totals,
    ...(budgetPath === undefined ? {} : { budgetFile: relative(ROOT, budgetPath) }),
    checks,
    growth,
    passed: checks.every((check) => check.pass) && growth.every((check) => check.pass),
  };
}

function formatHuman(report: BundleReport): string {
  const kb = (bytes: number): string => `${(bytes / 1024).toFixed(1)} KB`;
  const lines = [
    `W9 web bundle report (${report.manifest}, ${report.compressedWith})`,
    `entry: ${report.entryAssets.join(', ')} — raw ${kb(report.totals.entryRawBytes)}, gzip ${kb(report.totals.entryGzipBytes)}`,
    `initial closure (${String(report.initialAssets.length)} files): raw ${kb(report.totals.initialRawBytes)}, gzip ${kb(report.totals.initialGzipBytes)}`,
    `all JS/CSS assets (${String(report.assets.length)} files): raw ${kb(report.totals.totalRawBytes)}, gzip ${kb(report.totals.totalGzipBytes)}`,
    `auxiliary assets (${String(report.auxiliaryAssets.length)} files, outside code budget): raw ${kb(report.auxiliaryAssets.reduce((n, a) => n + a.rawBytes, 0))}`,
    `largest gzip: ${report.totals.largestFile ?? 'n/a'} (${kb(report.totals.largestGzipBytes)})`,
  ];
  if (report.checks.length === 0) lines.push('budget: no budget file supplied — report only');
  for (const check of report.checks) {
    lines.push(`${check.pass ? 'PASS' : 'FAIL'} ${check.metric}: ${kb(check.actual)} (${String(check.actual)} bytes) / limit ${kb(check.limit)}`);
  }
  for (const check of report.growth) {
    lines.push(`${check.pass ? 'PASS' : 'FAIL'} ${check.metric} growth: ${String(check.increaseBps / 100)}% / baseline ${kb(check.baseline)}; limit ${String(check.limitBps / 100)}%`);
  }
  return lines.join('\n');
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = parseArgs(process.argv.slice(2));
    const report = buildReport(args.dist, args.budget);
    process.stdout.write(args.json ? `${JSON.stringify(report, null, 2)}\n` : `${formatHuman(report)}\n`);
    process.exitCode = report.passed ? 0 : 2;
  } catch (error) {
    process.stderr.write(`web bundle budget check failed: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}

export { buildReport, formatHuman };
