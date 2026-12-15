/**
 * 通知事件名单源门禁（2026-12-15）：RPC 方法名与 SSE 通知事件名都不再允许手写裸字符串。
 *
 * 背景：通知事件名此前在服务端发送点与前端路由点各写一遍字符串；任一侧改名就是静默丢事件
 * （前端 `case` 匹配不到，或服务端发了没人接）。现在唯一出处是：
 *   · RPC 方法名 → `@attestkern/app-contracts` 的 `RPC.<domain>.<method>`（生成物）；
 *   · 通知事件名 → `NOTIFY.<domain>.<event>`（`packages/contracts/src/NotifyEvents.ts`）。
 *
 * 本判据做三件事：
 *  ① 扫描发送/路由点，出现裸字面量即红（注释里的说明文字不计）；
 *  ② 前端路由的 `case` 值域必须被 `NOTIFY_EVENTS` 覆盖（新增事件要登记）；
 *  ③ 生成物 `RPC` 常量与 `RPC_METHODS` 清单一一对应（防止分段渲染漏方法）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { NOTIFY_EVENTS, RPC, RPC_METHODS } from '@attestkern/app-contracts';

/** 递归收集 .ts/.tsx（跳过 node_modules/dist）。 */
function collect(dir: string, out: string[] = []): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of entries) {
    if (name === 'node_modules' || name === 'dist') continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) collect(full, out);
    else if (/\.tsx?$/u.test(name)) out.push(full);
  }
  return out;
}

/** 抹掉注释（判据只认代码里的字面量，注释/文档里的示例不算）。 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/^\s*\/\/.*$/gmu, '');
}

const NOTIFY_SET = new Set<string>(NOTIFY_EVENTS);

test('通知发送点不得再写裸事件名字面量（必须用 NOTIFY.*）', () => {
  const offenders: string[] = [];
  // 发送面：服务端 ctx/deps/jsonRpc/broadcaster/this 的 notify(...)，以及直接构造 method 的通知帧
  for (const file of [...collect('src'), ...collect(join('web', 'src'))]) {
    const code = stripComments(readFileSync(file, 'utf8'));
    const re = /\bnotify\(\s*'([a-z][a-zA-Z.]*)'/gu;
    let match: RegExpExecArray | null;
    while ((match = re.exec(code)) !== null) {
      if (NOTIFY_SET.has(match[1]!)) offenders.push(`${file} → notify('${match[1]!}')`);
    }
    const frame = /method:\s*'([a-z][a-zA-Z.]*)'/gu;
    while ((match = frame.exec(code)) !== null) {
      if (NOTIFY_SET.has(match[1]!)) offenders.push(`${file} → method: '${match[1]!}'`);
    }
  }
  assert.deepEqual(offenders, [], '通知事件名必须用 NOTIFY.<domain>.<event>（禁止裸字符串）');
});

test('前端路由 case 的事件名必须登记在 NOTIFY_EVENTS', () => {
  const source = stripComments(readFileSync(join('web', 'src', 'ui', 'controllers', 'StreamEventRouter.ts'), 'utf8'));
  const cases = [...source.matchAll(/case\s+(?:NOTIFY\.([A-Za-z0-9_.]+)|'([a-z][a-zA-Z.]*)'):/gu)].map(
    (match) => (match[1] === undefined ? match[2]! : match[1]!.slice()),
  );
  assert.ok(cases.length > 0, 'StreamEventRouter 必须仍有事件路由');
  // 裸字面量（未走 NOTIFY）单独报出
  const bare = [...source.matchAll(/case\s+'([a-z][a-zA-Z.]*)':/gu)].map((match) => match[1]!);
  const unregistered = bare.filter((name) => NOTIFY_SET.has(name));
  assert.deepEqual(unregistered, [], '路由 case 用了未登记的事件名（或仍在写裸字面量）');
  // 每个 case 的路径必须在 NOTIFY 里存在（`NOTIFY.` 前缀被剥离后与事件名同构）
  const missing = cases.filter((name) => !NOTIFY_SET.has(name));
  assert.deepEqual(missing, [], '路由 case 引用了 NOTIFY 里不存在的事件名');
});

test('生成的 RPC 常量与 RPC_METHODS 清单一一对应（分段渲染无遗漏）', () => {
  const leaves: string[] = [];
  const walk = (node: unknown): void => {
    if (typeof node === 'string') {
      leaves.push(node);
      return;
    }
    for (const value of Object.values(node as Record<string, unknown>)) walk(value);
  };
  walk(RPC);
  assert.deepEqual([...leaves].sort(), [...RPC_METHODS].sort(), 'RPC 常量叶子必须与 RPC_METHODS 完全一致');
});

test('服务端 register 与前端域 API 不得再写 RPC 方法名字面量', () => {
  const offenders: string[] = [];
  const targets = [
    ...collect(join('src', 'apps', 'server', 'modules')),
    ...collect(join('web', 'src', 'core', 'api')),
  ];
  for (const file of targets) {
    const code = stripComments(readFileSync(file, 'utf8'));
    const re = /\.rpc(?:<[^>]*>)?\(\s*'([a-z]+\.[a-zA-Z.]+)'/gu;
    let match: RegExpExecArray | null;
    while ((match = re.exec(code)) !== null) offenders.push(`${file} → '${match[1]!}'`);
  }
  assert.deepEqual(offenders, [], 'RPC 方法名必须用 RPC.<domain>.<method> 常量');
});
