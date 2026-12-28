// 草图产物判据：Mermaid 实现只存在于专用 Worker 的分块中；主线程初始闭包不得包含 Mermaid 源码。
// 前置：需要先 npm run web:build（BrowserHarness 测试同层已保证）。
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIST = join(REPO, 'web', 'dist');
const ASSETS = join(DIST, 'assets');

/** manifest 中一个入口的最小形状。 */
interface ManifestEntry {
  readonly file?: string;
  readonly imports?: readonly string[];
}

/** Source map 中判定 Mermaid 实现来源所需的最小形状。 */
interface SourceMapShape {
  readonly sources?: readonly string[];
}

const manifest = JSON.parse(
  readFileSync(join(DIST, '.vite', 'manifest.json'), 'utf8'),
) as Record<string, ManifestEntry>;

/**
 * 读取某个构建产物的 source map 中的原始模块列表；没有 map（如虚拟运行时块）时返回空数组。
 * @param assetFile 相对 dist 的 js/css 文件路径
 * @returns 原始模块路径列表
 */
function mapSourcesOf(assetFile: string): string[] {
  const mapFile = join(DIST, assetFile + '.map');
  if (!existsSync(mapFile)) return [];
  const map = JSON.parse(readFileSync(mapFile, 'utf8')) as SourceMapShape;
  return [...(map.sources ?? [])];
}

/**
 * 统计模块路径中引用的 Mermaid 包。
 * @param sources source map 的 sources
 * @returns 去重后的 @mermaid-js 包名
 */
function mermaidPackagesOf(sources: readonly string[]): string[] {
  const packages = new Set<string>();
  for (const source of sources) {
    const matched = /node_modules\/(@mermaid-js\/[^/]+)\//u.exec(source);
    if (matched?.[1] !== undefined) packages.add(matched[1]);
  }
  return [...packages];
}

test('Mermaid 实现只在 Worker 分块中，主线程初始闭包不含 Mermaid 源码', () => {
  const initial = new Set<string>();
  const visit = (key: string): void => {
    if (initial.has(key)) return;
    initial.add(key);
    const entry = manifest[key];
    if (entry === undefined) return;
    for (const imported of entry.imports ?? []) visit(imported);
  };
  visit('index.html');
  const initialFiles = new Set<string>();
  for (const key of initial) {
    const entry = manifest[key];
    if (entry?.file !== undefined) initialFiles.add(entry.file);
  }
  assert.ok(initialFiles.size > 0, 'manifest 初始闭包为空：构建产物不完整');

  // 主线程若静态导入任何 Mermaid 包，Vite 会把对应模块记进主构建 manifest。
  const mermaidKeys = Object.keys(manifest).filter((key) => key.includes('@mermaid-js/'));
  assert.deepEqual(mermaidKeys, [], `Mermaid 模块进入主线程模块图：${mermaidKeys.join(', ')}`);

  // 更强判据：初始闭包内每个 chunk 的 source map 都不得含 Mermaid 源码。
  const initialMermaidSources: string[] = [];
  for (const file of initialFiles) {
    const packages = mermaidPackagesOf(mapSourcesOf(file));
    for (const name of packages) initialMermaidSources.push(`${file} → ${name}`);
  }
  assert.deepEqual(
    initialMermaidSources,
    [],
    `主线程初始闭包含 Mermaid 实现：${initialMermaidSources.join(', ')}`,
  );

  const entryFile = manifest['index.html']?.file;
  assert.ok(entryFile !== undefined, 'manifest 缺少 index.html 入口');
  const entryText = readFileSync(join(DIST, entryFile), 'utf8');
  assert.doesNotMatch(entryText, /mermaid-flowchart|diagram-flowchart|MermaidError/u, '主入口脚本含 Mermaid 实现');

  // Worker 产物必须存在，并且主线程产物中要能引用到它（否则运行时会加载不到隔离线程）。
  const workerFiles = readdirSync(ASSETS).filter((name) => /^MermaidWorker-.*\.js$/u.test(name));
  assert.equal(workerFiles.length, 1, `期望唯一 Mermaid Worker 产物，实际：${workerFiles.join(', ')}`);
  const workerFile = workerFiles[0];
  assert.ok(workerFile !== undefined);
  const allInitialText = [...initialFiles]
    .map((file) => readFileSync(join(DIST, file), 'utf8'))
    .join('\n');
  assert.ok(
    allInitialText.includes(workerFile),
    '主线程初始闭包没有引用 Mermaid Worker 脚本，无法确认运行时使用了 Worker',
  );

  const workerText = readFileSync(join(ASSETS, workerFile), 'utf8');
  for (const diagram of ['flowchart', 'sequence', 'state', 'class', 'er']) {
    assert.match(
      workerText,
      new RegExp(`id:\\s*[\`"']${diagram}[\`"']`, 'u'),
      `Worker 未登记 Mermaid 图型：${diagram}`,
    );
  }
  const importedChunks = [...workerText.matchAll(/import\(\s*[`"']\.\/([^`"']+)[`"']\s*\)/gu)]
    .map((match) => match[1])
    .filter((name): name is string => name !== undefined);
  assert.ok(importedChunks.length >= 6, `Worker 内动态分块不足：${importedChunks.join(', ')}`);

  const workerSources: string[] = [];
  for (const chunk of importedChunks) {
    assert.equal(existsSync(join(ASSETS, chunk)), true, `Worker 引用的分块不存在：${chunk}`);
    workerSources.push(...mapSourcesOf(`assets/${chunk}`));
  }
  const workerPackages = new Set(mermaidPackagesOf(workerSources));
  assert.ok(workerPackages.has('@mermaid-js/mermaid-base'), 'Worker 分块缺少 Mermaid base 实现');
  for (const diagram of ['flowchart', 'sequence', 'state', 'class', 'er']) {
    assert.ok(
      workerPackages.has(`@mermaid-js/diagram-${diagram}`),
      `Worker 分块缺少 Mermaid 图型实现：${diagram}`,
    );
  }
});
