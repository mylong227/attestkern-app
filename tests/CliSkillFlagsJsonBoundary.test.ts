import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { CliSkillFlags } from '../src/apps/cli/CliSkillFlags.ts';
import { ConfigError } from '../src/host/kernel/config.ts';

test('CLI skill files reject malformed JSON with a fixed configuration error and retain source bytes', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-skill-flags-json-'));
  try {
    const marker = 'skill-file-secret-marker';
    const cases: readonly [string, string][] = [
      ['plain', `unexpected-${marker}`],
      ['truncated', `{"skills":[{"name":"${marker}"`],
      ['trailing', `{"skills":[]} ${marker}`],
      ['bad escape', `"${marker}\\q"`],
      ['BOM prefix', `\ufeff{"skills":[]}`],
      ['empty', ''],
    ];
    const file = join(root, 'skills.json');
    for (const [label, raw] of cases) {
      writeFileSync(file, raw, 'utf8');
      assert.throws(
        () => CliSkillFlags.resolve({ skills: [], skillsFile: [file] }),
        (error: unknown) => {
          assert.ok(error instanceof ConfigError, `${label}: JSON parse failure must be a ConfigError`);
          assert.equal(error.message, `配置错误: --skills ${file}: JSON 解析失败`);
          assert.equal(error.message.includes(marker), false, label);
          assert.equal(/Unexpected|position|token|escape|JSON at/iu.test(error.message), false, label);
          return true;
        },
      );
      assert.equal(readFileSync(file, 'utf8'), raw, `${label}: rejected input must not be rewritten`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('CLI skill files retain array and wrapped formats, inline override merge, and non-JSON parse behavior', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-skill-flags-valid-'));
  try {
    const arrayFile = join(root, 'array.json');
    const wrappedFile = join(root, 'wrapped.json');
    const inline = { name: 'inline', description: 'Inline skill', instructions: 'Keep inline minimal.' };
    const first = { name: 'first', description: 'First skill', instructions: 'Use first.' };
    const second = { name: 'second', description: 'Second skill', instructions: 'Use second.' };
    const override = { name: 'second', description: 'Replacement', instructions: 'Use replacement.' };
    writeFileSync(arrayFile, JSON.stringify([first]), 'utf8');
    writeFileSync(wrappedFile, JSON.stringify({ skills: [inline, second] }), 'utf8');
    assert.deepEqual(CliSkillFlags.resolve({ skills: [inline], skillsFile: [arrayFile] }), [inline, first]);
    assert.deepEqual(CliSkillFlags.resolve({ skills: [inline], skillsFile: [arrayFile, wrappedFile] }), [inline, first, second]);
    writeFileSync(wrappedFile, JSON.stringify({ skills: [override] }), 'utf8');
    assert.deepEqual(CliSkillFlags.resolve({ skills: [inline], skillsFile: [arrayFile, wrappedFile] }), [inline, first, override]);
    const emptyFile = join(root, 'empty.json');
    writeFileSync(emptyFile, '[]', 'utf8');
    assert.deepEqual(CliSkillFlags.resolve({ skills: [], skillsFile: [emptyFile] }), []);
    // Validation stays a configuration error after successful decoding.
    const invalidShape = join(root, 'invalid-shape.json');
    writeFileSync(invalidShape, JSON.stringify({ skills: [{ name: 'missing-fields' }] }), 'utf8');
    assert.throws(
      () => CliSkillFlags.resolve({ skills: [], skillsFile: [invalidShape] }),
      (error: unknown) => error instanceof ConfigError && /skills\[0\]\./.test(error.message),
    );
    // JSON paths remain distinct from markdown parsing and existing read-failure diagnostics.
    const invalidMarkdown = join(root, 'invalid.md');
    writeFileSync(invalidMarkdown, 'not frontmatter', 'utf8');
    assert.throws(
      () => CliSkillFlags.resolve({ skills: [], skillsFile: [invalidMarkdown] }),
      (error: unknown) => error instanceof Error && error.message.includes('SKILL.md 解析失败') && error.message.includes('frontmatter'),
    );
    const missing = join(root, 'missing.json');
    assert.throws(
      () => CliSkillFlags.resolve({ skills: [], skillsFile: [missing] }),
      (error: unknown) => error instanceof Error && error.message.includes('无法读取技能包文件') && error.message.includes(missing),
    );
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
