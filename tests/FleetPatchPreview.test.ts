import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { FleetPatchReader } from '../src/apps/server/services/fleet/FleetPatchReader.ts';
import { FleetPatchApplier } from '../src/apps/server/services/fleet/FleetPatchApplier.ts';
import { rmRfSync } from './helpers/RmRfSync.ts';

const REL = '.attestkern/subagent-patches/';
const LIMIT = 512 * 1024;

function withPatches(run: (root: string, write: (name: string, value: string | Buffer) => void) => void | Promise<void>): Promise<void> | void {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-patch-preview-'));
  const patches = join(root, REL);
  mkdirSync(patches, { recursive: true });
  const write = (name: string, value: string | Buffer): void => { writeFileSync(join(patches, name), value); };
  const cleanup = (): void => rmRfSync(root);
  try {
    const result = run(root, write);
    if (result instanceof Promise) return result.finally(cleanup);
  } catch (error) {
    cleanup();
    throw error;
  }
  cleanup();
}

test('patch preview rejects malformed UTF-8 rather than substituting replacement characters', () => {
  const malformed: readonly (readonly [string, Buffer])[] = [
    ['ff-scalar.patch', Buffer.from([0x64, 0x69, 0x66, 0x66, 0x20, 0xff, 0xfe, 0x0a])],
    ['lone-continuation.patch', Buffer.from([0x64, 0x69, 0x66, 0x66, 0x20, 0x80, 0x0a])],
    ['truncated-3byte.patch', Buffer.from([0x64, 0x69, 0x66, 0x66, 0x20, 0xe2, 0x28, 0xa1, 0x0a])],
    ['overlong.patch', Buffer.from([0x64, 0x69, 0x66, 0x66, 0x20, 0xc0, 0xaf, 0x0a])],
    ['surrogate.patch', Buffer.from([0x64, 0x69, 0x66, 0x66, 0x20, 0xed, 0xa0, 0x80, 0x0a])],
    ['above-max.patch', Buffer.from([0x64, 0x69, 0x66, 0x66, 0x20, 0xf4, 0x90, 0x80, 0x80, 0x0a])],
  ];
  return withPatches((root, write) => {
    const reader = new FleetPatchReader({ workspaceRoot: () => root });
    for (const [name, value] of malformed) {
      write(name, value);
      const result = reader.read(REL + name);
      assert.equal(result.ok, false, name);
      if (!result.ok) {
        assert.equal(result.code, 'patch_not_text');
        assert.match(result.message, /非法 UTF-8/u);
        assert.equal(result.message.includes('补丁不可读'), false);
      }
    }
  });
});

test('patch preview strips only an incomplete trailing multibyte sequence in a genuinely truncated file', () => {
  return withPatches((root, write) => {
    const reader = new FleetPatchReader({ workspaceRoot: () => root });
    // Two-byte code point with its last byte on the other side of the preview boundary.
    write('cut-two.patch', Buffer.concat([Buffer.alloc(LIMIT - 1, 0x61), Buffer.from('é'), Buffer.from('tail')]));
    const two = reader.read(REL + 'cut-two.patch');
    assert.equal(two.ok, true);
    if (two.ok) {
      assert.equal(two.truncated, true);
      assert.equal(two.bytes, LIMIT - 1 + Buffer.byteLength('étail'), 'total bytes describe the full file, not the preview');
      assert.equal(two.content.length, LIMIT - 1);
      assert.equal(two.content.includes('\uFFFD'), false);
    }
    // Three-byte code point split after one and two bytes at the read boundary.
    for (const preserved of [LIMIT - 1, LIMIT - 2]) {
      const bytes = Buffer.concat([Buffer.alloc(preserved, 0x61), Buffer.from('中'), Buffer.from('tail')]);
      write('cut.patch', bytes);
      const cut = reader.read(REL + 'cut.patch');
      assert.equal(cut.ok, true);
      if (cut.ok) {
        assert.equal(cut.bytes, bytes.length);
        assert.equal(cut.truncated, true);
        assert.equal(cut.content, 'a'.repeat(preserved));
        assert.equal(cut.content.includes('\uFFFD'), false);
      }
    }
    // Four-byte code point split in each incomplete state.
    for (const preserved of [LIMIT - 1, LIMIT - 2, LIMIT - 3]) {
      write('cut-four.patch', Buffer.concat([Buffer.alloc(preserved, 0x62), Buffer.from('😀'), Buffer.from('tail')]));
      const cut = reader.read(REL + 'cut-four.patch');
      assert.equal(cut.ok, true);
      if (cut.ok) assert.equal(cut.content, 'b'.repeat(preserved));
    }
    // A complete buffer of exactly the limit must not discard a trailing complete code point.
    const exact = Buffer.concat([Buffer.alloc(LIMIT - 3, 0x61), Buffer.from('中')]);
    write('exact.patch', exact);
    const full = reader.read(REL + 'exact.patch');
    assert.equal(full.ok, true);
    if (full.ok) {
      assert.equal(full.truncated, false);
      assert.equal(full.content.endsWith('中'), true);
      assert.equal(full.content.length, LIMIT - 2);
    }
    // A complete file ending in malformed UTF-8 must never be excused by the preview truncation logic.
    write('complete-bad.patch', Buffer.concat([Buffer.alloc(LIMIT - 4, 0x61), Buffer.from('中').subarray(0, 2)]));
    const bad = reader.read(REL + 'complete-bad.patch');
    assert.equal(bad.ok, false);
    if (!bad.ok) assert.equal(bad.code, 'patch_not_text');
  });
});

test('strict UTF-8 preview preserves valid multibyte text, BOM and NUL refusal without applying an invalid patch', async () => {
  await withPatches(async (root, write) => {
    const reader = new FleetPatchReader({ workspaceRoot: () => root });
    const patch = ['diff --git a/added.txt b/added.txt', 'new file mode 100644', '--- /dev/null', '+++ b/added.txt', '@@ -0,0 +1 @@', '+中文 😀', ''].join('\n');
    write('unicode.patch', patch);
    const utf8 = reader.read(REL + 'unicode.patch');
    assert.equal(utf8.ok, true);
    if (utf8.ok) {
      assert.equal(utf8.content, patch);
      assert.equal(utf8.truncated, false);
    }
    const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(patch)]);
    write('bom.patch', bom);
    const withBom = reader.read(REL + 'bom.patch');
    assert.equal(withBom.ok, true);
    if (withBom.ok) assert.equal(withBom.content.charCodeAt(0), 0xfeff);
    write('binary.patch', Buffer.concat([Buffer.from('diff\n'), Buffer.from([0, 0x61, 0x0a])]));
    const nul = reader.read(REL + 'binary.patch');
    assert.equal(nul.ok, false);
    if (!nul.ok) {
      assert.equal(nul.code, 'patch_not_text');
      assert.match(nul.message, /NUL/u);
    }
    // Application uses the validated preview; invalid UTF-8 is refused before Git can mutate the worktree.
    const applier = new FleetPatchApplier({ workspaceRoot: () => root, reader });
    const refused = await applier.apply(REL + 'binary.patch', true);
    assert.equal(refused.ok, false);
    if (!refused.ok) assert.equal(refused.code, 'patch_not_text');
    write('invalid-text.patch', Buffer.from([0x64, 0x69, 0x66, 0x66, 0x20, 0xff, 0x0a]));
    const invalid = await applier.apply(REL + 'invalid-text.patch', true);
    assert.equal(invalid.ok, false);
    if (!invalid.ok) assert.equal(invalid.code, 'patch_not_text');
  });
});
