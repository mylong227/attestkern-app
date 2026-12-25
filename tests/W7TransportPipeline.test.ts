import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { ROUTE } from '@attestkern/app-contracts';
import { jsonRpc } from '../src/host/kernel/runtime.ts';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HttpServer } from '../src/apps/server/transport/HttpServer.ts';
import { HttpBridgeTransport } from '../src/apps/server/transport/HttpBridgeTransport.ts';
import { HttpErrorWriter } from '../src/apps/server/transport/HttpErrorWriter.ts';
import { StaticFiles } from '../src/apps/server/transport/StaticFiles.ts';
import { AppError } from '../src/apps/server/runtime/AppError.ts';
import { AppText } from '../src/apps/i18n/AppText.ts';
import type { AppServer } from '../src/apps/server/core/AppServer.ts';
import { LifecycleController } from '../src/apps/server/runtime/LifecycleController.ts';
import { RequestContext } from '../src/apps/server/runtime/RequestContext.ts';
import type { ServerResponse } from 'node:http';

describe('W7 HTTP component boundaries', () => {
  it('error writer preserves structured response and status classification', () => {
    assert.equal(HttpErrorWriter.httpStatusFor(AppError.validation('bad')), 400);
    assert.equal(HttpErrorWriter.httpStatusFor(AppError.forbidden('no')), 403);
    assert.equal(HttpErrorWriter.httpStatusFor(AppError.timeout('slow')), 504);
    assert.equal(HttpErrorWriter.httpStatusFor(AppError.internal('boom')), 500);
    let status = 0;
    let value = '';
    const response: unknown = {
      destroyed: false, headersSent: false, writableEnded: false,
      writeHead: (code: number) => { status = code; return response; },
      end: (chunk: string) => { value = chunk; return response; },
    };
    const sink = response as ServerResponse;
    const context = RequestContext.create({ requestId: 'req-7' });
    new HttpErrorWriter().write(sink, AppError.conflict('busy'), context);
    assert.equal(status, 409);
    assert.equal((JSON.parse(value) as { error: { code: string } }).error.code, 'conflict');
    assert.equal(JSON.parse(value).error.requestId, 'req-7');
  });

  it('static helper redacts tokens and builds RFC 5987 disposition', () => {
    assert.equal(StaticFiles.redactUrlToken('/rpc?token=secret&x=1'), '/rpc?token=***&x=1');
    assert.equal(StaticFiles.redactUrlToken('/rpc?x=1&token=secret'), '/rpc?x=1&token=***');
    assert.match(StaticFiles.attachmentDisposition('summary 报告.txt'), /filename\*=UTF-8''summary%20%E6%8A%A5%E5%91%8A.txt/u);
  });

  it('HttpServer facade composes readiness and RPC endpoint components', async () => {
    AppText.setLocale('zh');
    const reported: string[] = [];
    const makeApp = (): { app: AppServer; lifecycle: LifecycleController } => {
      const lifecycle = new LifecycleController();
      lifecycle.registerComponent('storage', () => true);
      lifecycle.registerComponent('workspaceOwner', () => true);
      lifecycle.markStarting();
      lifecycle.markReady();
      return {
        lifecycle,
        app: {
          lifecycle,
          ownershipStatus: () => ({ role: 'owner', held: true }),
        } as unknown as AppServer,
      };
    };
    const first = makeApp();
    const { app, lifecycle } = first;
    const base = mkdtempSync(join(tmpdir(), 'w7-transport-'));
    const webDir = join(base, 'web');
    mkdirSync(join(webDir, 'dist'), { recursive: true });
    const bridge = new HttpBridgeTransport(undefined, { normalMs: 1000 });
    bridge.onMessageWithContext((message) => {
      if ('method' in message) reported.push(message.method);
      bridge.send(jsonRpc.response(1, { components: true }));
    });
    const server = new HttpServer({
      app, bridge, webDir, host: '127.0.0.1',
      authToken: 'w7-transport-token', preview: false,
      workspaceRoot: () => process.cwd(),
    });
    const port = await server.start(0);
    try {
      const health = await fetch(`http://127.0.0.1:${port}${ROUTE.readyz}`);
      assert.equal(health.status, 200);
      assert.ok(health.headers.get('x-request-id'));
      const body = await health.json() as { status: string; checks: { accepting: boolean } };
      assert.equal(body.status, 'ok');
      assert.equal(body.checks.accepting, true);

      const unauthorized = await fetch(`http://127.0.0.1:${port}${ROUTE.rpc}`, { method: 'POST' });
      assert.equal(unauthorized.status, 401);

      const rpc = await fetch(`http://127.0.0.1:${port}${ROUTE.rpc}`, {
        method: 'POST', headers: { authorization: 'Bearer w7-transport-token' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'config.get', params: {} }),
      });
      assert.equal(rpc.status, 200);
      assert.deepEqual(await rpc.json(), { jsonrpc: '2.0', id: 1, result: { components: true } });
      assert.deepEqual(reported, ['config.get']);
    } finally {
      await server.close();
      server.stopAccepting();
    }
    assert.equal(lifecycle.accepting, false);
    assert.equal(lifecycle.current, 'draining');
    rmSync(base, { recursive: true, force: true });
    const lifecycleAfter = new HttpServer({
      app: makeApp().app, bridge, webDir, host: '127.0.0.1', authToken: 'w7-transport-token', preview: false,
    });
    try {
      const portAfter = await lifecycleAfter.start(0);
      const ready = await fetch(`http://127.0.0.1:${portAfter}${ROUTE.readyz}`);
      assert.equal(ready.status, 200, 'fresh listener is ready');
      lifecycleAfter.stopAccepting();
      const draining = await fetch(`http://127.0.0.1:${portAfter}${ROUTE.readyz}`);
      assert.equal(draining.status, 503, 'draining listener must fail readiness');
    } finally {
      await lifecycleAfter.close();
      rmSync(base, { recursive: true, force: true });
    }
  });
});

describe('W7 packaged workbench static root', () => {
  it('serves packaged web/ without appending dist twice while still preferring web/dist in development', async () => {
    const base = mkdtempSync(join(tmpdir(), 'w7-static-root-'));
    const webRoot = join(base, 'web');
    mkdirSync(join(webRoot, 'assets'), { recursive: true });
    writeFileSync(join(webRoot, 'index.html'), '<h1>packaged-ui</h1>', 'utf8');
    writeFileSync(join(webRoot, 'assets', 'entry.js'), 'console.log("packaged-asset")', 'utf8');
    const lifecycle = new LifecycleController();
    lifecycle.markStarting();
    lifecycle.markReady();
    const app = { lifecycle } as unknown as AppServer;
    const direct = new StaticFiles(webRoot, () => base, { http: {} } as never, new HttpErrorWriter());
    assert.equal(direct.root(), webRoot, 'packaged web/index.html must be served from web/ itself');
    try {
      // Development layout: prefer web/dist when it carries an index; never fall back to source index.
      mkdirSync(join(webRoot, 'dist', 'assets'), { recursive: true });
      writeFileSync(join(webRoot, 'dist', 'index.html'), '<h1>built-ui</h1>', 'utf8');
      writeFileSync(join(webRoot, 'dist', 'assets', 'entry.js'), 'console.log("built-asset")', 'utf8');
      const built = new StaticFiles(webRoot, () => base, { http: {} } as never, new HttpErrorWriter());
      assert.equal(built.root(), join(webRoot, 'dist'));
      const bridge = new HttpBridgeTransport(undefined, { normalMs: 1000 });
      const server = new HttpServer({
        app, bridge, webDir: webRoot, host: '127.0.0.1', authToken: 'static-root-token',
        preview: false, workspaceRoot: () => base,
      });
      const port = await server.start(0);
      try {
        const page = await fetch(`http://127.0.0.1:${port}/`);
        assert.equal(page.status, 200);
        assert.match(await page.text(), /built-ui/u);
        const asset = await fetch(`http://127.0.0.1:${port}/assets/entry.js`);
        assert.equal(asset.status, 200);
        assert.match(await asset.text(), /built-asset/u);
      } finally {
        await server.close();
      }
      // Packaged layout has only web/index.html and web/assets (no nested dist).
      rmSync(join(webRoot, 'dist'), { recursive: true, force: true });
      const packagedBridge = new HttpBridgeTransport(undefined, { normalMs: 1000 });
      const packagedServer = new HttpServer({
        app, bridge: packagedBridge, webDir: webRoot, host: '127.0.0.1', authToken: 'static-root-token',
        preview: false, workspaceRoot: () => base,
      });
      const packagedPort = await packagedServer.start(0);
      try {
        const page = await fetch(`http://127.0.0.1:${packagedPort}/`);
        assert.equal(page.status, 200, 'packaged shape must not 404 by appending dist to web/');
        assert.match(await page.text(), /packaged-ui/u);
        const asset = await fetch(`http://127.0.0.1:${packagedPort}/assets/entry.js`);
        assert.equal(asset.status, 200);
        assert.match(await asset.text(), /packaged-asset/u);
      } finally {
        await packagedServer.close();
      }
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
