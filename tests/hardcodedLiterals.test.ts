/**
 * 字面量集中化门禁（2026-12-15 硬编码清理批次）。
 *
 * 判据只钉「**跨模块的隐式契约**」——拼错不报错、只在运行时表现为「设了没生效」的那类：
 *
 *  ① 自有 HTTP 路由（`/rpc` `/events` …）：服务端分发、鉴权白名单、前端客户端、Vite 代理
 *     四处必须同源，漏改一处就是代理把 `/events` 转丢；
 *  ② `ATTESTKERN_*` 环境变量名：对外接口（文档/CLI/部署脚本都在写），拼错 = 旋钮失效；
 *  ③ localStorage 键：改键名漏一处 = 用户设置每次重置；
 *  ④ `attestkern:*` 自定义 DOM 事件：生产点与订阅点名字不一致 = 横幅永远不弹。
 *
 * 不覆盖的（有意）：事件类型（`'tool_call'` 等）已由内核导出的 `EventType` 联合约束，
 * 比较点写错是**编译错误**；消息键由中文原文当键 + `i18nCoverage` 判据覆盖。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { ENV, MIME, ROUTE } from '@attestkern/app-contracts';

/** 递归收集 .ts/.tsx/.mts（跳过 node_modules/dist）。 */
function collect(dir: string, out: string[] = []): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of entries) {
    if (name === 'node_modules' || name === 'dist' || name === '.tmp') continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) collect(full, out);
    else if (/\.(?:ts|tsx|mts)$/u.test(name)) out.push(full);
  }
  return out;
}

/** 生产代码范围（判据对象）。 */
function productionFiles(): string[] {
  const out: string[] = [];
  for (const root of ['src', join('web', 'src'), join('desktop', 'src'), 'scripts']) collect(root, out);
  return out;
}

/**
 * 抹掉注释（判据只认代码）：注释里出现键名是**说明**，不是硬编码。
 * @param source 源文本
 * @returns 等长文本，注释替换为空格
 */
function stripComments(source: string): string {
  const chars = [...source];
  let i = 0;
  while (i < chars.length) {
    if (chars[i] === '/' && chars[i + 1] === '/') {
      while (i < chars.length && chars[i] !== '\n') {
        chars[i] = ' ';
        i += 1;
      }
      continue;
    }
    if (chars[i] === '/' && chars[i + 1] === '*') {
      while (i < chars.length && !(chars[i] === '*' && chars[i + 1] === '/')) {
        if (chars[i] !== '\n') chars[i] = ' ';
        i += 1;
      }
      chars[i] = ' ';
      chars[i + 1] = ' ';
      i += 2;
      continue;
    }
    i += 1;
  }
  return chars.join('');
}

/**
 * 扫描字面量残留。
 * @param pattern 匹配「不该出现的字面量」的正则（需带 g 标志）
 * @param allowed 允许出现的文件（后缀匹配）
 * @param skip 额外跳过（后缀/片段匹配）
 * @returns 违规列表（`文件 → 命中` 去重）
 */
function scan(pattern: RegExp, allowed: readonly string[], skip: readonly string[] = []): string[] {
  const offenders = new Set<string>();
  for (const file of productionFiles()) {
    const normalized = file.replace(/\\/gu, '/');
    if (allowed.some((item) => normalized.endsWith(item))) continue;
    if (skip.some((item) => normalized.includes(item))) continue;
    if (/\.test\.|[/\\]test[/\\]/u.test(normalized)) continue;
    const code = stripComments(readFileSync(file, 'utf8'));
    for (const match of code.matchAll(pattern)) offenders.add(`${normalized} → ${match[1] ?? match[0]}`);
  }
  return [...offenders].sort();
}

test('① 自有 HTTP 路由只允许出现在 contracts/Protocol.ts', () => {
  const literals = Object.values(ROUTE)
    .map((route) => route.replace(/[/]/gu, '\\/'))
    .join('|');
  const offenders = scan(
    new RegExp(`'(${literals})'`, 'gu'),
    ['packages/contracts/src/Protocol.ts'],
    ['apps/i18n/', 'ui/i18n/'],
  );
  assert.deepEqual(offenders, [], '路由字面量必须引用 contracts 的 ROUTE（代理/客户端/服务端同源）');
});

test('② 环境变量名只允许出现在 contracts/EnvKeys.ts', () => {
  const offenders = scan(/'ATTESTKERN_[A-Z0-9_]+'/gu, ['contracts/src/EnvKeys.ts'], ['apps/i18n/', 'ui/i18n/']);
  assert.deepEqual(offenders, [], 'ATTESTKERN_* 变量名必须引用 ENV.*（拼错不会报错，只会让旋钮失效）');
  // 正对照：`ENV` 表本身必须覆盖判据里的名字清单（值表漏项时本判据仍然有意义）。
  const known = new Set<string>(Object.values(ENV));
  for (const key of ['ATTESTKERN_SERVE_TOKEN', 'ATTESTKERN_AUDIT_DIR', 'ATTESTKERN_CONTEXT_WINDOW']) {
    assert.ok(known.has(key), `ENV 表缺 ${key}（新增变量时同步 EnvKeys.ts）`);
  }
});

test('③ localStorage/sessionStorage 键只允许出现在 web StorageKeys.ts', () => {
  // 只锚定实际读写存储的形态：`localStorage.getItem('attestkern-x')` 这类。
  // 纯 `attestkern-*` 字符串还有别的合法用途（DOM id、临时目录前缀、资产包标记、二进制名），
  // 那些不是「存储键」，按前缀一刀切会把它们误报成违规。
  const offenders: string[] = [];
  const allowed = 'web/src/ui/models/StorageKeys.ts';
  for (const file of productionFiles()) {
    const normalized = file.split('\\').join('/');
    const isTestPath = normalized.includes('.test.') || normalized.includes('/test/');
    if (normalized.endsWith(allowed) || normalized.includes('ui/i18n/') || isTestPath) continue;
    const code = stripComments(readFileSync(file, 'utf8'));
    const pattern = /(?:local|session)Storage\s*\.\s*(?:getItem|setItem|removeItem)\s*\(\s*'(attestkern-[a-z-]+)'/gu;
    for (const match of code.matchAll(pattern)) offenders.push(`${normalized} → ${match[1]}`);
  }
  assert.deepEqual(offenders.sort(), [], '浏览器存储键必须引用 StorageKeys（改键名漏一处 = 用户设置重置）');
});

test('④ attestkern:* 自定义事件名与 Electron IPC 通道名只允许在各自注册表里', () => {
  // 浏览器侧：window.dispatchEvent / addEventListener 的名字
  // 桌面侧：ipcMain.handle / ipcRenderer.invoke / webContents.send 的通道名
  const offenders = scan(
    /'attestkern:[a-zA-Z:]+'/gu,
    ['web/src/core/DomEvents.ts', 'desktop/src/shared/IpcChannels.ts'],
    ['ui/i18n/'],
  );
  assert.deepEqual(
    offenders,
    [],
    '事件/通道名必须引用 DOM_EVENT 或 IPC（生产点与订阅点名字不一致 = 静默不触发）',
  );
});

test('⑤ 传输层 MIME 常量确实是本产品写法（判据自检）', () => {
  // 防止有人把 MIME 表改成「带注释的别名」而失去作用：值必须是合法媒体类型。
  for (const [name, value] of Object.entries(MIME)) {
    assert.match(value, /^[a-z]+\/[a-z0-9.+-]+(?:;\s*charset=[a-z0-9-]+)?$/u, `MIME.${name} 不是合法媒体类型：${value}`);
  }
});
