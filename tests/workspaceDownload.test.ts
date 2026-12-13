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
    const outside = await fetch(new URL('/files?path=' + encodeURIComponent('../outside.txt'), harness.url), { headers: { authorization: 'Bearer ' + token } });
    assert.equal(outside.status, 403);
  } finally {
    await harness.close();
  }
});
