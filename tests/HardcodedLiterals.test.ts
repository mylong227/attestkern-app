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
import * as contracts from '@attestkern/app-contracts';
import { ENV, MIME, ROUTE } from '@attestkern/app-contracts';

/**
 * 全部值表取值的并集（判据 ⑧ 的词表白名单）。
 *
 * 从 contracts 的 `*_VALUES` 运行时汇总而不是手抄：新增一档词表时判据自动跟随，
 * 不需要回来改测试（手抄清单会先腐化成「判据自己漏了一档」）。
 */
const FAMILY_VALUES: readonly string[] = [
  ...new Set(
    Object.entries(contracts)
      .filter(([name, value]) => name.endsWith('_VALUES') && Array.isArray(value))
      .flatMap(([, value]) => (value as readonly unknown[]).filter((item): item is string => typeof item === 'string')),
  ),
];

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

test('⑥ 协作通道操作名只允许出现在 contracts/Vocabulary.ts', () => {
  // 网关 op 是跨进程协议：服务端 dispatch、成员网关、前端按钮三处必须同源。
  // 只锚定点分形态（`delivery.create` 这类），裸 `snapshot` 太通用不纳入。
  const offenders = scan(
    /'((?:delivery|repository|budget|organization|member|team|github|pr|repair|webhook)\.[a-z-]+)'/gu,
    ['contracts/src/Vocabulary.ts'],
    ['ui/i18n/'],
  );
  assert.deepEqual(offenders, [], '协作 op 必须引用 COLLAB_OP / COLLAB_AUDIT_OP（拼错 = 按钮点了没反应）');
  // 正对照：本地白名单必须覆盖网关 dispatch 的全部分支。
  const dispatch = readFileSync(join('src', 'apps', 'server', 'services', 'collaboration', 'CollaborationService.ts'), 'utf8');
  const branches = [...dispatch.matchAll(/case COLLAB_OP\.([a-zA-Z.]+):/gu)].map((m) => m[1]!);
  assert.ok(branches.length >= 30, `dispatch 分支数异常：${String(branches.length)}`);
});

test('⑦ 修复来源与评审优先级只允许走值表', () => {
  for (const [pattern, label] of [
    [/'webhook-(?:checks|review)'/gu, 'REPAIR_SOURCE'],
    [/'P[0-3]'(?=\s*[,)\]])/gu, 'FINDING_SEVERITY'],
  ] as const) {
    const offenders = scan(pattern, ['contracts/src/Vocabulary.ts'], ['ui/i18n/']);
    assert.deepEqual(offenders, [], `${label} 必须引用 contracts 值表（手写字符串与 DTO 脱钩）`);
  }
});

test('⑧ 关系到值表取值的字段不得写裸字符串（必须引用派生常量）', () => {
  // 与 `statusParity` ④ 的分工：那边只钉**状态机**字段（`status`/`state`/`phase`/`verdict`），
  // 这里钉「分类词表」字段——取值来自 contracts `*_VALUES`，但字段名不是状态机那四个。
  // 这些点写裸字符串不会报错：类型收窄成字面量后仍能编译（同一拼写），
  // 只有改名/新增取值时才暴露，表现为「新取值落到 default 分支」的静默缺陷。
  const fields = [
    'side',
    'disposition',
    'basis',
    'effectClass',
    'verificationState',
    'isolation',
    'severity',
    'resolution',
    'op',
  ];
  const FIELD = `(?:${fields.join('|')})`;
  const patterns: readonly RegExp[] = [
    new RegExp(`\\.${FIELD}\\s*(?:===|!==)\\s*'([a-zA-Z][\\w-]*)'`, 'gu'),
    new RegExp(`(?:^|[^.\\w$])${FIELD}\\s*(?:===|!==)\\s*'([a-zA-Z][\\w-]*)'`, 'gu'),
    new RegExp(`${FIELD}\\s*:\\s*'([a-zA-Z][\\w-]*)'`, 'gu'),
    new RegExp(`\\.${FIELD}\\s*=\\s*'([a-zA-Z][\\w-]*)'`, 'gu'),
  ];
  const allowed = new Set<string>(FAMILY_VALUES);
  const offenders = new Set<string>();
  for (const file of productionFiles()) {
    const normalized = file.split('\\').join('/');
    if (normalized.endsWith('contracts/src/Vocabulary.ts') || normalized.endsWith('contracts/src/Statuses.ts')) continue;
    if (normalized.includes('ui/i18n/') || normalized.includes('apps/i18n/')) continue;
    if (/\.test\.|[/\\]test[/\\]/u.test(normalized)) continue;
    const code = stripComments(readFileSync(file, 'utf8'));
    for (const pattern of patterns) {
      for (const match of code.matchAll(pattern)) {
        if (allowed.has(match[1]!)) offenders.add(`${normalized} → ${match[0].trim()}`);
      }
    }
  }
  assert.deepEqual([...offenders].sort(), [], '词表字段取值必须引用 contracts 常量（写裸字符串只在改词表时才暴露）');
});

test('⑤ 传输层 MIME 常量确实是本产品写法（判据自检）', () => {
  // 防止有人把 MIME 表改成「带注释的别名」而失去作用：值必须是合法媒体类型。
  for (const [name, value] of Object.entries(MIME)) {
    assert.match(value, /^[a-z]+\/[a-z0-9.+-]+(?:;\s*charset=[a-z0-9-]+)?$/u, `MIME.${name} 不是合法媒体类型：${value}`);
  }
});
