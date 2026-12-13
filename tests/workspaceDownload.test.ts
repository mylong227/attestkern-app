import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { createAttestKernel } from '../src/apps/embed/createAttestKernel.ts';

test('工作区下载正确处理中文、百分号和 RFC 5987 特殊字符，并保持路径边界', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workspace-download-'));
  const workspace = join(root, 'workspace');
  await mkdir(workspace);
  const fixtures = new Map([
    ['结果.txt', 'unicode'], ['100%done.txt', 'percent'],
    ['report%20draft.txt', 'literal-percent'], ['report draft.txt', 'space-name'],
    ["a'(b).txt", 'attr-char'],
  ]);
  for (const [name, content] of fixtures) await writeFile(join(workspace, name), content);
  await writeFile(join(root, 'outside.txt'), 'outside-workspace');
  const token = 'local-download-test';
  const harness = await createAttestKernel({ workspace, pluginsDir: join(root, 'empty-plugins'), transport: { http: { port: 0, token } } });
  try {
    for (const [name, content] of fixtures) {
      const response = await fetch(new URL('/files?path=' + encodeURIComponent(name), harness.url), { headers: { authorization: 'Bearer ' + token } });
      assert.equal(response.status, 200, name);
      assert.equal(await response.text(), content, name);
      const disposition = response.headers.get('content-disposition')!;
      assert.match(disposition, /^[\x20-\x7e]+$/u);
      assert.equal(decodeURIComponent(disposition.split("filename*=UTF-8''")[1]!), name);
    }
    for (const attempt of ['../outside.txt', '..\\outside.txt', '%2e%2e/outside.txt']) {
      const outside = await fetch(new URL('/files?path=' + attempt, harness.url), {
        headers: { authorization: 'Bearer ' + token },
      });
      assert.equal(outside.status, 403, attempt);
    }
    // symlink/junction 逃逸：词法仍在工作区内，真实路径在工作区外（Windows 用 junction，
    // 无需管理员权限；创建失败时跳过——CI 的 runner 具备该能力）。
    try {
      const { symlinkSync } = await import('node:fs');
      symlinkSync(root, join(workspace, 'escape'), 'junction');
      const escaped = await fetch(
        new URL('/files?path=' + encodeURIComponent('escape/outside.txt'), harness.url),
        { headers: { authorization: 'Bearer ' + token } },
      );
      assert.equal(escaped.status, 403, 'junction 逃逸必须拒绝');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EPERM' && code !== 'EEXIST' && code !== 'ENOTSUP') throw error;
    }
  } finally {
    await harness.close();
  }
});
