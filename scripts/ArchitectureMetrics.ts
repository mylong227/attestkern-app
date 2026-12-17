#!/usr/bin/env node
/**
 * 架构基线指标采集（P0）。
 *
 * 输出稳定 JSON，供整改前后对比：源码体量、RPC 契约覆盖、首屏产物大小、判据文件数。
 * `--write` 写入 `docs/metrics/architecture-baseline.json`；默认打印到 stdout。
 *
 * 用法：`node scripts/architectureMetrics.ts [--write]`
 */
import { readFileSync, readdirSync, statSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** 递归统计文件数与行数（跳过 node_modules/dist）。 */
function measure(dir: string, exts: readonly string[]): { files: number; lines: number } {
  let files = 0;
  let lines = 0;
  const walk = (current: string): void => {
    for (const name of readdirSync(current)) {
      if (name === 'node_modules' || name === 'dist') continue;
      const full = join(current, name);
      if (statSync(full).isDirectory()) {
        walk(full);
      } else if (exts.some((ext) => name.endsWith(ext))) {
        files += 1;
        lines += readFileSync(full, 'utf8').split('\n').length;
      }
    }
  };
  walk(join(ROOT, dir));
  return { files, lines };
}

/** 统计目录下 .test.ts/.test.tsx 文件数。 */
function testFiles(dir: string): number {
  let count = 0;
  const walk = (current: string): void => {
    for (const name of readdirSync(current)) {
      if (name === 'node_modules' || name === 'dist') continue;
      const full = join(current, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.test\.(?:ts|tsx)$/u.test(name)) count += 1;
    }
  };
  if (existsSync(join(ROOT, dir))) walk(join(ROOT, dir));
  return count;
}

const manifest = JSON.parse(
  readFileSync(join(ROOT, 'packages', 'contracts', 'src', 'rpc-manifest.json'), 'utf8'),
) as { methods: unknown[] };
const protocol = readFileSync(
  join(ROOT, 'src', 'host', 'extensions', 'contracts', 'schema', 'ProtocolSchema.ts'),
  'utf8',
);
// 方法名在 ProtocolSchema 里是 `name: RPC.<域>.<方法>` 常量引用；旧正则只认字符串字面量会把 8 条真实 schema 误计为 0。
const protocolMethods = [...protocol.matchAll(/name:\s*(?:RPC\.([A-Za-z0-9_.]+)|'([^']+)')/gu)].map(
  (match) => match[1] ?? match[2]!,
);

const assetsDir = join(ROOT, 'web', 'dist', 'assets');
const assets: { name: string; bytes: number }[] = [];
if (existsSync(assetsDir)) {
  for (const name of readdirSync(assetsDir)) {
    if (!name.endsWith('.js')) continue;
    assets.push({ name, bytes: statSync(join(assetsDir, name)).size });
  }
}

const report = {
  generatedAt: new Date().toISOString(),
  source: {
    server: measure('src', ['.ts']),
    web: measure(join('web', 'src'), ['.ts', '.tsx']),
    desktop: measure(join('desktop', 'src'), ['.ts', '.tsx']),
    contracts: measure(join('packages', 'contracts', 'src'), ['.ts']),
  },
  tests: {
    backendFiles: testFiles('tests'),
    webFiles: testFiles(join('web', 'test')),
  },
  rpc: {
    registered: manifest.methods.length,
    protocolSchema: protocolMethods.length,
    coverage: Number((protocolMethods.length / manifest.methods.length).toFixed(4)),
  },
  webAssets: {
    totalBytes: assets.reduce((sum, asset) => sum + asset.bytes, 0),
    largest: assets.sort((left, right) => right.bytes - left.bytes).slice(0, 12),
  },
};

const text = `${JSON.stringify(report, null, 2)}\n`;
if (process.argv.includes('--write')) {
  const target = join(ROOT, 'docs', 'metrics', 'architecture-baseline.json');
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text, 'utf8');
  process.stdout.write(
    `architecture metrics → ${relative(ROOT, target)}（${String(manifest.methods.length)} RPC / ${String(protocolMethods.length)} 有 schema）\n`,
  );
} else {
  process.stdout.write(text);
}
