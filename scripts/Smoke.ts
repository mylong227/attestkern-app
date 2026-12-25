#!/usr/bin/env node
/**
 * 端到端冒烟：**真起 serve，真发 HTTP**。
 *
 * 判据（任一不满足即退出码 1，且打印实际拿到的东西，不粉饰）：
 *   1. `serve` 启动横幅里的 UI URL 只含 fragment 一次性 bootstrap（查询串无 token）；
 *   2. `GET /healthz` → 200 + JSON（公开，免鉴权）；
 *   3. `GET /readyz` → 200（公开，免鉴权）；
 *   4. 公开静态工作台壳 → 200 + HTML 含 `id="root"`；
 *   5. bootstrap 只交换一次 → 204 + HttpOnly 会话 Cookie，重放拒绝；
 *   6. `POST /rpc config.get`（Cookie）→ JSON-RPC `result` 对象（RPC 分发与会话装配可用）；
 *   7. `POST /rpc sessions.list`（Cookie）→ `result.sessions` 是数组；
 *   8. `POST /rpc kernel.health`（Cookie）→ `result.sections` 是七分区数组；
 *   9. `@attestkern/kernel` 的 `NativeKernel.available()` 为真且 `ping()` 通过（原生内核随包可加载）。
 *
 * 用法：`npm run smoke`（可选 `--keep` 保留工作区目录便于排查）。
 * 退出码：0 全过 / 1 断言失败 / 2 启动超时。
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AUTH, ENV, HEADER, JSONRPC_VERSION, RPC, ROUTE } from '@attestkern/app-contracts';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const ENTRY = join(ROOT, 'dist', 'src', 'apps', 'cli', 'exec.js');
const keep = process.argv.includes('--keep');
const workspace = mkdtempSync(join(tmpdir(), 'attestkern-app-smoke-'));

const failures: string[] = [];
/** 记录一条判据结果（失败不中断，最后统一退出）。 */
function check(name: string, ok: boolean, detail?: string): void {
  process.stdout.write(`${ok ? '✓' : '✗'} ${name}${detail === undefined ? '' : `：${detail}`}\n`);
  if (!ok) failures.push(name);
}

const child = spawn(
  process.execPath,
  [
    ENTRY,
    'serve',
    '--port',
    '0',
    '--workspace',
    workspace,
    // 2026-11-08：冒烟必须**与用户级配置无关**。此前继承 ~/.attestkern 的
    // modelAdapter=openai，于是没有可用 OPENAI_API_KEY 的机器上 serve 启动即失败
    //（默认配置被污染时判据假红）。显式钉 mock 适配器/模型，只验证 serve+RPC+原生内核。
    '--model-adapter',
    'mock',
    '--model',
    'mock',
    // 2026-11-21 补同一保证的第二处：用户级 modelRouter（openai 条目等）也会 fail-closed
    // 拦下 serve（缺 env 密钥）——CLI 参数覆盖语义（args 优先）显式钉 mock 路由。
    '--model-router',
    '{"strategy":"round-robin","entries":[{"model":"mock","adapter":"mock"}]}',
  ],
  {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      [ENV.noOpen]: '1',
      [ENV.home]: join(workspace, '.home'),
      [ENV.maintenance]: 'off',
    },
  },
);

let banner = '';
child.stdout.on('data', (chunk) => {
  banner += chunk.toString('utf8');
  process.stdout.write(chunk.toString('utf8'));
});
child.stderr.on('data', (chunk) => process.stderr.write(chunk.toString('utf8')));

// 2026-11-06 审计 P2 修：横幅等待此前在 try/finally **之外**——超时/serve 提前退出时
// 顶层 reject 直接终止脚本，serve 子进程与临时工作区双双泄漏（孤儿进程 + attestkern-app-smoke-* 残目录）。
// 现在整段收纳进 try/finally，任何失败路径都会走同一份清理。
try {
  /** 横幅解析出的 UI 地址与一次性 bootstrap。 */
  interface BannerInfo {
    /** UI 地址（fragment 含一次性 bootstrap）。 */
    url: string;
    /** 一次性 bootstrap 交换码。 */
    bootstrap: string;
  }
  /** 等横幅出现（最多 90s；serve 首次启动要读默认策略表）。 */
  const uiUrl = await new Promise<BannerInfo>((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => rejectPromise(new Error('等待 serve 启动横幅超时')), 90_000);
    const tick = setInterval(() => {
      const match = banner.match(/AttestKernel UI:\s*(https?:\/\/\S+#bootstrap=([A-Za-z0-9_-]+))/u);
      if (match !== null) {
        clearTimeout(timer);
        clearInterval(tick);
        resolvePromise({ url: match[1]!, bootstrap: match[2]! });
      }
    }, 100);
    child.on('exit', (code) => {
      clearTimeout(timer);
      clearInterval(tick);
      rejectPromise(new Error(`serve 提前退出（code ${String(code)}）`));
    });
  });

  const origin = new URL(uiUrl.url).origin;
  const fragmented = new URL(uiUrl.url);
  check(
    '启动横幅只含 fragment bootstrap',
    fragmented.searchParams.get('token') === null && uiUrl.bootstrap.length >= 32,
    `bootstrap 长度 ${String(uiUrl.bootstrap.length)}`,
  );

  // 全局 deadline：任何一次探测卡住都不能让冒烟无限挂起（CI 60 分钟超时会掩盖真实结论）。
  const deadline = AbortSignal.timeout(120_000);
  const health = await fetch(`${origin}/healthz`, { signal: deadline });
  const healthBody = await health.text();
  check('GET /healthz 200', health.status === 200, `HTTP ${String(health.status)}`);
  check('healthz 是 JSON', healthBody.trimStart().startsWith('{'), healthBody.slice(0, 80));
  const healthJson = JSON.parse(healthBody) as {
    runtimeRole?: unknown;
    workspaceOwner?: unknown;
  };
  check(
    'serve 默认持有工作区写权',
    healthJson.runtimeRole === 'owner' && healthJson.workspaceOwner === true,
    `role=${String(healthJson.runtimeRole)} owner=${String(healthJson.workspaceOwner)}`,
  );

  const ready = await fetch(`${origin}/readyz`, { signal: deadline });
  check('GET /readyz 200', ready.status === 200, `HTTP ${String(ready.status)}`);

  const page = await fetch(origin, { signal: deadline });
  const html = await page.text();
  check('GET / 返回工作台 HTML', page.status === 200 && html.includes('id="root"'), `HTTP ${String(page.status)}`);

  const exchange = await fetch(`${origin}${ROUTE.authSession}`, {
    method: 'POST',
    headers: { [AUTH.bootstrapHeader]: uiUrl.bootstrap },
    signal: deadline,
  });
  const cookie = exchange.headers.get('set-cookie')?.split(';')[0] ?? '';
  check(
    'bootstrap 交换 HttpOnly 会话',
    exchange.status === 204 && cookie.startsWith(`${AUTH.sessionCookieName}=`),
    `HTTP ${String(exchange.status)}`,
  );
  const replay = await fetch(`${origin}${ROUTE.authSession}`, {
    method: 'POST',
    headers: { [AUTH.bootstrapHeader]: uiUrl.bootstrap },
    signal: deadline,
  });
  check('bootstrap 重放被拒绝', replay.status === 401, `HTTP ${String(replay.status)}`);

  const rpc = await fetch(`${origin}/rpc`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: cookie,
      [HEADER.requestId]: 'smoke-rpc-1',
    },
    body: JSON.stringify({ jsonrpc: JSONRPC_VERSION, id: 1, method: RPC.config.get, params: {} }),
    signal: deadline,
  });
  const rpcBody = (await rpc.json().catch(() => ({}))) as unknown;
  check(
    'POST /rpc config.get 有 result',
    rpc.status === 200 && rpcBody !== null && typeof rpcBody === 'object' && 'result' in rpcBody,
    `HTTP ${String(rpc.status)}${typeof rpcBody === 'object' && rpcBody !== null && 'error' in rpcBody ? ` error=${JSON.stringify(rpcBody.error)}` : ''}`,
  );
  check(
    'POST /rpc 回传 X-Request-Id 与 X-Trace-Id',
    rpc.headers.get(HEADER.requestId) === 'smoke-rpc-1' &&
      (rpc.headers.get(HEADER.traceId)?.length ?? 0) >= 16,
    `requestId=${String(rpc.headers.get(HEADER.requestId))} traceId=${String(rpc.headers.get(HEADER.traceId))}`,
  );

  /** JSON-RPC 响应的宽松形状（冒烟只判形状，不判语义）。 */
  interface RpcShape {
    result?: {
      sessions?: unknown[];
      sections?: unknown[];
      summary?: unknown;
    };
    error?: unknown;
  }
  const sessionsRpc = await fetch(`${origin}/rpc`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ jsonrpc: JSONRPC_VERSION, id: 2, method: RPC.sessions.list, params: {} }),
    signal: deadline,
  });
  const sessionsBody = (await sessionsRpc.json().catch(() => ({}))) as RpcShape | null;
  check(
    'POST /rpc sessions.list 有数组',
    sessionsRpc.status === 200 &&
      Array.isArray(sessionsBody?.result?.sessions),
    `HTTP ${String(sessionsRpc.status)} count=${String(sessionsBody?.result?.sessions?.length ?? '?')}`,
  );

  const healthRpc = await fetch(`${origin}/rpc`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ jsonrpc: JSONRPC_VERSION, id: 3, method: RPC.kernel.health, params: {} }),
    signal: deadline,
  });
  const healthBodyJson = (await healthRpc.json().catch(() => ({}))) as RpcShape | null;
  const sections = healthBodyJson?.result?.sections;
  check(
    'POST /rpc kernel.health 有七分区',
    healthRpc.status === 200 &&
      Array.isArray(sections) &&
      sections.length === 7 &&
      typeof healthBodyJson?.result?.summary === 'string',
    `HTTP ${String(healthRpc.status)} sections=${String(Array.isArray(sections) ? sections.length : '?')}`,
  );

  const unknownRpc = await fetch(`${origin}/rpc`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ jsonrpc: JSONRPC_VERSION, id: 4, method: 'smoke.unknown', params: {} }),
    signal: deadline,
  });
  const unknownBody = (await unknownRpc.json().catch(() => ({}))) as {
    error?: {
      code?: number;
      data?: { appError?: { code?: string; category?: string; effect?: string } };
    };
  };
  check(
    '未知 RPC 回结构化 method_not_found',
    unknownRpc.status === 200 &&
      unknownBody.error?.code === -32601 &&
      unknownBody.error.data?.appError?.code === 'method_not_found' &&
      unknownBody.error.data.appError.category === 'protocol' &&
      unknownBody.error.data.appError.effect === 'none',
    JSON.stringify(unknownBody.error ?? {}),
  );

  const { NativeKernel } = await import('@attestkern/kernel/runtime');
  const native = new NativeKernel();
  const pong = native.available() ? native.ping() : { ok: false, native: false };
  check(
    '原生内核实载',
    native.available() && pong.ok === true && pong.native === true,
    `${native.modulePath()} ping=${JSON.stringify(pong)}`,
  );
} catch (error) {
  const message = (error as { message?: unknown } | undefined)?.message;
  process.stderr.write(`✗ 冒烟异常：${String(message ?? error)}\n`);
  failures.push('exception');
} finally {
  // Windows releases the child's SQLite/log handles asynchronously after kill.  Wait for exit
  // before deleting the scratch tree so a fully passing smoke cannot fail in cleanup with EPERM.
  const exited = child.exitCode !== null
    ? Promise.resolve(true)
    : new Promise<boolean>((resolveExit) => {
        const timer = setTimeout(() => resolveExit(false), 15_000);
        child.once('exit', () => { clearTimeout(timer); resolveExit(true); });
      });
  if (child.exitCode === null) child.kill();
  if (!(await exited)) {
    process.stderr.write('✗ 冒烟清理：serve 子进程在 15 秒内未退出\n');
    failures.push('cleanup');
  }
  if (!keep) {
    try {
      rmSync(workspace, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? String(error);
      process.stderr.write(`✗ 冒烟清理：无法删除 ${workspace}（${code}）\n`);
      failures.push('cleanup');
    }
  } else process.stdout.write(`工作区保留在：${workspace}\n`);
}

process.stdout.write(failures.length === 0 ? '\n✓ 冒烟全过\n' : `\n✗ ${failures.length} 项失败\n`);
process.exit(failures.length === 0 ? 0 : 1);
