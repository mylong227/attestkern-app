#!/usr/bin/env node
/**
 * 原子化产物构建：**先建到暂存目录，再换入 `dist`**——绝不"先删 dist 再编译"。
 *
 * ## 为什么改（2026-10-11 本机实测的真实故障）
 *
 * 旧顺序是 `cleanDist dist && tsc && copyAssets`。本机有一个从本仓库 `dist/` 启动的
 * `serve` 在跑时，`cleanDist` 的 `rmSync` 会在**删到一半**（`dist/src/adapters`）抛
 * `ENOTEMPTY`，5 次退避重试后仍失败 ⇒ 留下一个**半删的 dist**：
 * `--version` 还能跑，`doctor` 直接报 `Cannot find module dist/src/kernel/core/agent.js`；
 * 而 **tsc 从未开始**（`&&` 短路）。也就是说：一次构建失败把工作树弄成了"比构建前更糟"的状态。
 *
 * ## 新顺序
 *
 * 1. `tsc -p tsconfig.json --outDir dist.next`（+ 伴生资源镜像进 `dist.next`）；
 * 2. **换入**：优先 `rename(dist → dist.old)` + `rename(dist.next → dist)`（真原子，Windows 上
 *    被占用的目录会失败）；失败即**回滚并以 1 退出**（不再退化覆盖，见下方边界）；
 * 3. 删 `dist.old`（尽力而为：被占用则如实报告残留，不影响本次构建的可用性）；
 * 4. 删 `dist.next`。
 *
 * ## 诚实边界
 *
 * - **不再退化覆盖**：目标被占用时直接以 1 退出并要求停服。逐文件覆盖会让已启动的 serve 在
 *   上千个文件写入期间 require 到「新入口 + 旧模块」的混合版本，比构建失败危险得多。
 */
import {
  existsSync,
  readFileSync,
  writeFileSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WorkspaceLease } from './WorkspaceLease.ts';
import { ENV } from '@attestkern/app-contracts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// 默认仍构建到 dist；`ATTESTKERN_DIST_DIR` 供 CI/并行验证构建到独立目录（不碰运行中的 dist）。
const TARGET = resolve(process.env[ENV.distDir] ?? join(ROOT, 'dist'));
const STAGING = TARGET + '.next';
const BACKUP = TARGET + '.old';

// 构建/测试共享租约：同一工作区内 build 与 vitest 互斥，避免 dist 换入窗口里另一个
// 进程 spawn `dist/src/...` 看到半成品（2026-10-26 实测的假红来源）。
const lease = new WorkspaceLease(ROOT, { name: 'workspace' });
await lease.acquire({ timeoutMs: 30 * 60_000, label: 'buildDist' });
process.on('exit', () => lease.release());

/** 尽力删除（失败返回错误码，不抛）。 */
function tryRemove(abs: string): string | number | undefined {
  try {
    rmSync(abs, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    return undefined;
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code ?? String(error);
  }
}

/**
 * Windows 目录 rename 会在杀毒/索引/子进程句柄尚未完全释放时短暂返回 EPERM。
 * 有界重试只覆盖原子换名本身，不退化到逐文件覆盖。
 */
function renameWithRetry(from: string, to: string): void {
  let last: unknown;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      renameSync(from, to);
      return;
    } catch (error) {
      last = error;
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50 * (attempt + 1));
    }
  }
  throw last;
}

/** 跑一步子命令，失败即清理暂存并退出（绝不触碰 dist；保留子进程输出便于定位）。 */
function run(label: string, file: string, args: readonly string[]): void {
  process.stdout.write(`[build] ${label} ...\n`);
  const result = spawnSync(file, [...args], { cwd: ROOT, stdio: 'inherit' });
  if (result.status !== 0) {
    tryRemove(STAGING);
    process.stderr.write(
      `[build] ✗ ${label} 失败（退出码 ${String(result.status)}）——` +
        '**dist 未被触碰**（旧实现此处已把 dist 删到一半）\n',
    );
    process.exit(result.status ?? 1);
  }
}

// ---- 1. 建到暂存目录 ----
tryRemove(STAGING);
const tsc = join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
run('tsc → 暂存目录', process.execPath, [tsc, '-p', 'tsconfig.json', '--outDir', STAGING]);
run('伴生资源 → 暂存目录', process.execPath, [
  join(ROOT, 'scripts', 'CopyAssets.ts'),
  STAGING,
]);

// ---- 1.5 bin 入口补 shebang（POSIX 发布正确性，2026-11-01）----
// npm 在 POSIX 全局安装时对 bin 符号链接直接 exec；dist 产物由 tsc 直出、首行是普通注释，
// 没有 shebang 就无法直接执行（Windows cmd-shim 能兜住，POSIX 不能）。注入幂等：已有则跳过。
const binEntry = join(STAGING, 'src', 'apps', 'cli', 'exec.js');
if (existsSync(binEntry) && !readFileSync(binEntry, 'utf8').startsWith('#!')) {
  const body = readFileSync(binEntry, 'utf8');
  writeFileSync(binEntry, '#!/usr/bin/env node\n' + body);
}

// ---- 2. 换入（优先原子换名，失败回滚后退化为覆盖同步） ----
const hadTarget = existsSync(TARGET);
let swapped = false;
try {
  tryRemove(BACKUP);
  if (hadTarget) renameWithRetry(TARGET, BACKUP);
  renameWithRetry(STAGING, TARGET);
  swapped = true;
  process.stdout.write('[build] ✓ 已原子换入 dist\n');
} catch (error) {
  // 回滚：把旧 dist 放回去（若已被移走），保证"构建失败不改变现状"
  if (existsSync(BACKUP) && !existsSync(TARGET)) {
    try {
      renameWithRetry(BACKUP, TARGET);
    } catch {
      process.stderr.write('[build] ⚠ 回滚失败：dist.old 未能放回 dist，请手工处理\n');
    }
  }
  process.stdout.write(
    `[build] 目标被占用（${String((error as NodeJS.ErrnoException)?.code ?? String(error))}）⇒ 退化为逐文件覆盖同步（非原子）\n`,
  );
}

if (!swapped) {
  // 非原子逐文件覆盖会让已启动的 serve 在 1107 个文件写入期间 require 到「新入口 + 旧模块」
  // 的混合版本——比构建失败危险得多。这里显式失败并要求停服，不再静默退化。
  process.stderr.write(
    '[build] ✗ 无法原子换入 dist：目标被运行中的进程占用（Windows 常见于正在跑的 serve）。\n' +
      '[build] 请先停止占用 dist 的进程（例如 `attestkern serve`），再重跑 npm run build。\n' +
      `[build] 本次产物保留在 ${STAGING} 供检查。\n`
  );
  process.exit(1);
}

// ---- 3. 清理备份（尽力而为：被占用则如实报告） ----
if (existsSync(BACKUP)) {
  const code = tryRemove(BACKUP);
  if (code === undefined) {
    process.stdout.write('[build] ✓ 已清理上一版产物 dist.old\n');
  } else {
    process.stderr.write(
      `[build] ⚠ dist.old 未能删除（${String(code)}）——它只是上一版副本，不影响本次构建；` +
        '停掉占用进程后重跑本脚本即会清掉。\n',
    );
  }
}
if (existsSync(STAGING)) tryRemove(STAGING);
if (!existsSync(join(TARGET, 'src'))) {
  process.stderr.write('[build] ✗ dist/src 不存在 ⇒ 本次构建未产出可用产物\n');
  process.exit(1);
}
if (statSync(join(TARGET, 'src')).isDirectory()) {
  process.stdout.write('[build] ✓ dist 已就绪\n');
}
lease.release();
