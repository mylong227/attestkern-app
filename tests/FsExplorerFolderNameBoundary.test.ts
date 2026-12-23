import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test, vi } from 'vitest';
import { FsExplorer } from '../src/apps/server/services/FsExplorer.ts';
import { AppText } from '../src/apps/i18n/AppText.ts';

let root = '';
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'attestkern-folder-name-'));
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test('fs.mkdir rejects invalid or Windows-reserved names without creating redirected directories', async () => {
  const explorer = new FsExplorer();
  mkdirSync(join(root, 'already'));
  const rejected = [
    '.', '..', '...', '../outside', '../../outside', 'src/main.ts', 'src\\main.ts',
    'a:b', 'wild*card', 'angle<name', 'pipe|name', 'quote"name', 'question?name',
    'line\nbreak', 'tab\tname', 'escape\u001bname', 'delete\u007fname',
    'CON', 'con.txt', 'Con .txt', 'PRN.log', 'aux.', 'NUL', 'COM1', 'com9.archive', 'LPT1.txt', 'lpt9 .bak',
    'directory.', 'directory... ', 'already',
    'x'.repeat(256), ` ${'x'.repeat(256)} `,
  ];
  for (const name of rejected) {
    await assert.rejects(explorer.mkdir({ parent: ` ${root} `, name }) as Promise<unknown>,
      /非法的文件夹名称|该文件夹已存在/u, JSON.stringify(name));
  }
  assert.deepEqual(readdirSync(root), ['already'], 'no sibling or partially redirected folder may be created');
  assert.equal(existsSync(join(root, 'hidden')), false);
  assert.equal(existsSync(join(root, 'foobar')), false);
  assert.equal(existsSync(join(root, 'outside')), false);
});

test('fs.mkdir creates exactly the requested valid child and preserves existing-name conflicts', async () => {
  const explorer = new FsExplorer();
  for (const [input, created] of [
    ['notes', 'notes'], ['  research notes  ', 'research notes'], ['2026.12-plan', '2026.12-plan'],
    ['O\'Reilly', 'O\'Reilly'], ['调研 2026', '调研 2026'], ['emoji 😀', 'emoji 😀'], ['a,b', 'a,b'],
    ['.hidden', '.hidden'], ['...leading', '...leading'], ['compute', 'compute'],
    ['x'.repeat(255), 'x'.repeat(255)],
  ] as const) {
    const result = await explorer.mkdir({ parent: root, name: input }) as { path: string };
    assert.equal(result.path, join(root, created));
    assert.equal(readdirSync(root).includes(created), true);
  }
  await assert.rejects(explorer.mkdir({ parent: root, name: 'notes' }) as Promise<unknown>, /该文件夹已存在/u);
  const before = readdirSync(root).sort();
  await assert.rejects(explorer.mkdir({ parent: join(root, 'missing'), name: 'notes' }) as Promise<unknown>,
    /父目录不存在/u);
  assert.deepEqual(readdirSync(root).sort(), before);
});

test('folder-name rejection leaves a localized message and valid parent handling unchanged', async () => {
  const explorer = new FsExplorer();
  for (const name of ['', '  ', 'a/b']) {
    await assert.rejects(explorer.mkdir({ parent: root, name }) as Promise<unknown>, /文件夹名称|非法的文件夹名称/u);
  }
  await assert.rejects(explorer.mkdir({ parent: root, name: 'nul.txt' }) as Promise<unknown>,
    (error: unknown) => (error as { message?: string }).message === AppText.t('非法的文件夹名称：') + 'nul.txt');
  await assert.rejects(explorer.mkdir({ parent: ' ', name: 'ok' }) as Promise<unknown>, /请先进入一个目录/u);
  const result = await explorer.mkdir({ parent: root, name: 'plain' }) as { path: string };
  assert.equal(result.path, join(root, 'plain'));
});
