// 应用错误目录的唯一真源判据：码位、类别、重试语义与副作用状态必须一起稳定。
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import {
  APP_ERROR_CATALOG,
  APP_ERROR_CODES,
  FORBIDDEN_CODE,
  INVALID_PARAMS_CODE,
  PARSE_ERROR_CODE,
  SERVER_WAIT_TIMEOUT_CODE,
  UNAUTHORIZED_CODE,
  isRetryableRpcError,
  jsonRpcCodeForAppError,
} from '../src/apps/server/core/RpcErrorCodes.ts';

test('错误目录覆盖每个稳定码，字段完整且 JSON-RPC 兼容码唯一映射', () => {
  for (const code of APP_ERROR_CODES) {
    const definition = APP_ERROR_CATALOG[code];
    assert.match(definition.category, /^[a-z]+$/u, code);
    assert.match(definition.messageKey, /^error\./u, code);
    assert.equal(typeof definition.retryable, 'boolean', code);
    assert.equal(['none', 'possible', 'committed'].includes(definition.effect), true, code);
    assert.equal(jsonRpcCodeForAppError(code), definition.jsonRpcCode, code);
  }
  assert.equal(PARSE_ERROR_CODE, -32700);
  assert.equal(INVALID_PARAMS_CODE, -32602);
  assert.equal(UNAUTHORIZED_CODE, -32001);
  assert.equal(SERVER_WAIT_TIMEOUT_CODE, -32002);
  assert.equal(FORBIDDEN_CODE, -32003);
});

test('副作用与重试语义由错误码决定，不由文案决定', () => {
  assert.deepEqual(APP_ERROR_CATALOG.timeout, {
    category: 'availability',
    messageKey: 'error.availability.timeout',
    retryable: true,
    effect: 'possible',
    jsonRpcCode: SERVER_WAIT_TIMEOUT_CODE,
  });
  assert.equal(APP_ERROR_CATALOG.validation_failed.effect, 'none');
  assert.equal(APP_ERROR_CATALOG.internal.effect, 'possible');
  assert.equal(isRetryableRpcError(SERVER_WAIT_TIMEOUT_CODE), true);
  assert.equal(isRetryableRpcError(PARSE_ERROR_CODE), false);
  assert.equal(isRetryableRpcError(-32000), false, '共享兜底码不能因某个可重试错误而整体判为可重试');
});

test('生产分发链不再存在按自然语言错误文案猜码的分类器', () => {
  const sources = [
    'packages/contracts/src/Errors.ts',
    'src/apps/server/core/AppServer.ts',
    'src/apps/server/transport/HttpBridgeTransport.ts',
    'src/apps/server/transport/HttpServer.ts',
  ].map((file) => readFileSync(file, 'utf8'));
  const source = sources.join('\n');
  assert.doesNotMatch(source, /\brpcErrorCodeFor\b|\bCALLER_FAULT_RE\b|startsWith\(['"]RPC 超时/u);
});

test('RPC 运行域不得回退到裸 Error；仅启动/绑定边界保留显式白名单', () => {
  const allowlist = new Set([
    'src/apps/server/core/ServerModule.ts',
    'src/apps/server/transport/HttpServer.ts',
    'src/apps/server/transport/PreviewServer.ts',
    'src/apps/server/transport/ServerAuthGuard.ts',
  ]);
  const offenders: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) {
        walk(full);
      } else if (name.endsWith('.ts')) {
        const source = readFileSync(full, 'utf8');
        if (/\bthrow new Error\(/u.test(source)) offenders.push(full.replaceAll('\\', '/'));
      }
    }
  };
  walk('src/apps/server');
  assert.deepEqual(
    [...new Set(offenders)].sort(),
    [...allowlist].sort(),
    'RPC/领域代码必须抛 AppError；新增启动边界例外需在判据里说明原因',
  );
});
