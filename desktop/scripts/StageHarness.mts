#!/usr/bin/env node
/**
 * Stage 打包用的 Harness：dist + web/dist + defaults + native + 生产依赖。
 *
 * 打包态 electron-builder 把 `.desktop-stage/harness`
 * 复制到 `resources/harness`，布局必须保持 `dist`/`web`/`native`/`defaults` 同级
 * （这是 NativeKernel、runHttpServe、ConfigFactory 三处路径解析的共同前提）。
 *
 * ## 两个根目录
 *
 *   · `appRoot`   = 本仓库根：提供 `web/dist`（前端产物）、`dist` / `defaults` / `native`
 *     与 `.desktop-stage`（后端源码与产物都在本仓库，2026-11-04 整合后）；
 *   · `backendRoot` = 后端工作树根，**缺省即 appRoot**；用 `ATTESTKERN_BACKEND_ROOT` 指向另一份
 *     后端（上游 `attestkern` 或内核宿主）时，`dist`/`defaults`/`native`/`package.json`
 *     从那边取，`web/dist` 仍取本仓库。
 *
 * 依赖安装用后端的 package-lock，剔除前端库与重型可选包；`node_modules` 体积大时
 * 可先只做 `SKIP_DEPS=1` 的产物复制用于本地验证。
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { PackagedPayloadCheck } from './lib/PayloadCheck.mts';
import { StagePackageLock } from './lib/StagePackageLock.mts';

const desktopRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const appRoot = resolve(desktopRoot, '..');
/** 后端工作树根（缺省 = 本仓库；可用 ATTESTKERN_BACKEND_ROOT 指向另一份后端）。 */
const backendRoot = (process.env.ATTESTKERN_BACKEND_ROOT ?? '').trim()
  ? resolve((process.env.ATTESTKERN_BACKEND_ROOT ?? '').trim())
  : appRoot;
const stage = join(appRoot, '.desktop-stage', 'harness');
const skipDeps = process.env.SKIP_DEPS === '1';

/** 断言输入存在。 */
function need(path: string, label: string): void {
  if (!existsSync(path))
    throw new Error(`缺少 ${label}：${path}（先运行根目录 npm run web:build / 后端 npm run build）`);
}

need(join(backendRoot, 'dist', 'src', 'apps', 'cli', 'exec.js'), 'dist/src/apps/cli/exec.js');
need(join(appRoot, 'web', 'dist', 'index.html'), 'web/dist/index.html');
need(join(backendRoot, 'native', 'attestkern_napi.node'), 'native/attestkern_napi.node');
// 离线插件市场 catalog 是打包态的**活数据**：`createRegistry` 把 catalog 指到
// `<pkgRoot>/examples/catalog/registry.json`（serve 与 CLI 同一路径），不 stage 的后果是
// 打包应用里 plugins.list/search 永远空表（fileRegistrySource 对缺文件 fail-open 静默降级，
// 2026-11-06 审计 P1）——所以这里 need() 断言而不是可选拷贝。
need(join(backendRoot, 'examples', 'catalog', 'registry.json'), 'examples/catalog/registry.json');

rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
for (const name of ['dist', 'defaults', 'native']) {
  cpSync(join(backendRoot, name), join(stage, name), { recursive: true });
}
cpSync(join(backendRoot, 'examples'), join(stage, 'examples'), { recursive: true });
cpSync(join(appRoot, 'web', 'dist'), join(stage, 'web'), { recursive: true });
cpSync(join(backendRoot, 'attestkern.json.example'), join(stage, 'attestkern.json.example'));
cpSync(join(backendRoot, 'package.json'), join(stage, 'package.json'));
cpSync(join(backendRoot, 'package-lock.json'), join(stage, 'package-lock.json'));
new StagePackageLock(stage).write();
// 内核包是 vendored tarball（`file:vendor/...`）：stage 里的 `npm ci` 必须能解析同一路径，
// 否则打包态会在安装依赖这一步失败（2026-11-04 切到 kernel 包后的新增前提）。
// 2026-11-06 审计：此前是 existsSync 静默跳过——缺 vendor 会拖到 npm ci 才以
// 难懂的 tarball ENOENT 爆掉，改成 fail-closed 断言（与上方 need() 同口径）。
need(join(backendRoot, 'vendor'), 'vendor/（vendored 内核 tarball）');
cpSync(join(backendRoot, 'vendor'), join(stage, 'vendor'), { recursive: true });
// 共享契约是 `file:packages/contracts`：stage 的 `npm ci` 必须能找到同一个相对路径，
// 否则打包态在安装依赖时报 ENOENT（与 vendor 同一类前提）。
need(join(backendRoot, 'packages', 'contracts', 'package.json'), 'packages/contracts');
cpSync(join(backendRoot, 'packages', 'contracts'), join(stage, 'packages', 'contracts'), {
  recursive: true,
});

// 侧车 Node 运行时：优先显式指定，否则用当前 node；必须是真的 node 可执行文件。
const nodeSource = (process.env.ATTESTKERN_NODE_BIN ?? '').trim() || process.execPath;
if (!/^node(?:\.exe)?$/iu.test(basename(nodeSource))) {
  throw new Error(`ATTESTKERN_NODE_BIN 不是 Node 可执行文件：${nodeSource}`);
}
const nodeName = process.platform === 'win32' ? 'node.exe' : 'node';
cpSync(nodeSource, join(stage, nodeName));

/**
 * 生成打包态的 @attestkern/app-contracts 运行时包。
 *
 * 开发态 Node 直接从工作区 packages/contracts/src 剥类型；打包后该包会被复制到
 * node_modules/@attestkern/app-contracts，Node 禁止在 node_modules 内剥 TypeScript 类型，
 * 会导致安装版侧车 ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING。这里把契约编译为
 * 原生 ESM JavaScript + JSON 伴随资源，只将 exports 重写为 .js（开发工作区不改）。
 * @returns 无返回值。
 */
function stageContractsRuntime(): void {
  const sourceDir = join(backendRoot, 'packages', 'contracts', 'src');
  const sourceManifest = join(backendRoot, 'packages', 'contracts', 'package.json');
  const runtimeDir = join(stage, '.contracts-runtime');
  const configFile = join(stage, '.contracts-tsconfig.json');
  const files: string[] = [];
  const collect = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) collect(full);
      else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) files.push(full.replace(/\\/gu, '/'));
    }
  };
  collect(sourceDir);
  if (files.length === 0) throw new Error('缺少共享契约源文件');
  const tsc = join(appRoot, 'node_modules', 'typescript', 'bin', 'tsc');
  if (!existsSync(tsc)) throw new Error('缺少 TypeScript 编译器（先 npm install）');
  rmSync(runtimeDir, { recursive: true, force: true });
  writeFileSync(configFile, JSON.stringify({
    compilerOptions: {
      target: 'ES2023', module: 'NodeNext', moduleResolution: 'NodeNext',
      rewriteRelativeImportExtensions: true, resolveJsonModule: true, skipLibCheck: true,
      rootDir: sourceDir, outDir: runtimeDir, types: ['node'],
    },
    files,
  }, null, 2));
  const compiled = spawnSync(process.execPath, [tsc, '-p', configFile], { cwd: appRoot, stdio: 'inherit' });
  rmSync(configFile, { force: true });
  if (compiled.status !== 0) throw new Error(`契约运行时编译失败（${String(compiled.status)}）`);
  if (!existsSync(join(runtimeDir, 'index.js'))) throw new Error('契约运行时编译产物缺少 index.js');

  const target = join(stage, 'packages', 'contracts');
  rmSync(target, { recursive: true, force: true });
  mkdirSync(join(target, 'src'), { recursive: true });
  cpSync(runtimeDir, join(target, 'src'), { recursive: true });
  rmSync(runtimeDir, { recursive: true, force: true });
  // JSON 资产不参与 tsc 输出；按原相对路径补回（只在 src 内，且最多数千字节）。
  cpSync(sourceDir, join(target, 'src'), {
    recursive: true,
    filter: (from) => statSync(from).isDirectory() || from.toLowerCase().endsWith('.json'),
  });

  const manifest = JSON.parse(readFileSync(sourceManifest, 'utf8')) as Record<string, unknown>;
  const rewrite = (value: unknown): unknown => {
    if (typeof value === 'string') {
      if (value.endsWith('.ts')) return value.slice(0, -3) + '.js';
      if (value.endsWith('/*')) return value + '.js';
      return value;
    }
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      const result: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(value as Record<string, unknown>)) result[key] = rewrite(item);
      return result;
    }
    return value;
  };
  if (manifest['exports'] !== undefined) manifest['exports'] = rewrite(manifest['exports']);
  writeFileSync(join(target, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
}

if (!skipDeps) {
  // 只装生产依赖；随后删除前端库（它们已经打进 web/dist）与 ONNX 缓存/重型可选包。
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const result = spawnSync(
    npm,
    ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'],
    {
      cwd: stage,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    },
  );
  if (result.status !== 0) throw new Error(`npm ci 失败（${String(result.status)}）`);
  for (const name of [
    'react',
    'react-dom',
    'markdown-it',
    'katex',
    'highlight.js',
    '@huggingface',
    'onnxruntime-node',
    'onnxruntime-common',
    // 2026-10-25：`@huggingface` 删掉后它的传递依赖 onnxruntime-web（128.2 MB）仍会被
    // npm ci 装上；不删就是「删了模型、留着 128 MB 推理运行时」的死重量。
    'onnxruntime-web',
    // 纯类型包不应出现在运行时；实测 stage 里 2.3 MB。
    '@types',
  ]) {
    rmSync(join(stage, 'node_modules', name), { recursive: true, force: true });
  }
  const hfCache = join(stage, 'node_modules', '@huggingface', 'transformers', '.cache');
  rmSync(hfCache, { recursive: true, force: true });
}
stageContractsRuntime();
// 旧版原生内核产物（`.old.node`，5.4 MB）只用于回滚，不应进安装包。
const nativeDir = join(stage, 'native');
if (existsSync(nativeDir)) {
  for (const name of readdirSync(nativeDir)) {
    if (name.endsWith('.old.node')) rmSync(join(nativeDir, name), { force: true });
  }
}

// 构建信息（2026-11-14 用户报障后加）：把这份 stage 对应的版本/内核/产物哈希写进载荷。
// `verifyPackage.mts` 与 `buildInstaller.mts` 用它证明「安装包里的侧车确实是当前工作树」，
// 避免再次出现「NSIS 外观是新的、侧车还是 6 天前旧 dist」的静默组合。
const buildInfo = PackagedPayloadCheck.buildInfo({ backendRoot, webRoot: appRoot });
writeFileSync(join(stage, 'BUILD_INFO.json'), `${JSON.stringify(buildInfo, null, 2)}\n`, 'utf8');
console.log(
  `[desktop] staged harness -> ${stage}（version=${buildInfo.version} kernel=${buildInfo.kernel ?? 'unknown'}）`,
);
