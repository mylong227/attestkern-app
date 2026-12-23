/**
 * GUI 冒烟启动器（真实桌面会话专用）：带 `ATTESTKERN_SMOKE=1` 拉起 Electron，
 * 结论由主进程判定并经退出码回传（0 = 全过 / 1 = 断言失败 / 2 = 冒烟超时（默认 90s，ATTESTKERN_SMOKE_TIMEOUT_MS 可放宽））。
 *
 * 为什么不经 `npm start`：`npm start` 会先跑一次构建再启动，且不透传环境变量语义；
 * 本脚本假定 `npm run build` 已完成（或开发态直接可用），把额外 CLI 参数原样透传给应用
 * （如 `--workspace D:\ws`，跳过首次目录选择框）。
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

const desktopRoot = process.cwd();
const appRoot = dirname(desktopRoot);
const electronCli = [join(appRoot, 'node_modules'), join(desktopRoot, 'node_modules')]
  .map((base) => join(base, 'electron', 'cli.js'))
  .find((file) => existsSync(file)) ?? join(appRoot, 'node_modules', 'electron', 'cli.js');
if (!existsSync(electronCli)) {
  process.stderr.write('✗ 找不到 electron（先在 desktop/ 下 npm install）\n');
  process.exit(1);
}

const env: NodeJS.ProcessEnv = { ...process.env, ATTESTKERN_SMOKE: '1' };
// 受限/自动化会话可能带 `ELECTRON_RUN_AS_NODE=1`（Electron 会退化成纯 Node，不建 GUI）。
// 冒烟要验的正是**真实桌面窗口**，故显式摘掉；普通桌面会话本来就没有这个变量。
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(process.execPath, [electronCli, '.', ...process.argv.slice(2)], {
  cwd: process.cwd(),
  stdio: 'inherit',
  env,
});
child.on('exit', (code, signal) => {
  if (signal !== null) process.exit(1);
  process.exit(code ?? 1);
});
