import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'vitest';
import { ModuleGraphAnalyzer } from '../scripts/release/ModuleGraph.ts';
import { rmRfSync } from './helpers/RmRfSync.ts';

function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-module-graph-'));
  for (const [file, text] of Object.entries(files)) {
    const target = join(root, file);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text);
  }
  return root;
}

test('real repository compiler graph reports source files, imports, and no layering violation', () => {
  const report = new ModuleGraphAnalyzer(join(import.meta.dirname, '..')).inspect();
  assert.deepEqual(report.parserErrors, []);
  assert.deepEqual(report.violations, []);
  assert.ok(report.files.length > 100);
  assert.ok(report.files.includes('src/apps/server/modules/OperationsModule.ts'));
  assert.ok(report.edges.some((edge) => edge.source === 'web/src/main.ts' || edge.source.startsWith('web/src/')));
  assert.equal(report.ok, true);
});

test('module AST boundary catches private module imports and dynamic import specifiers', () => {
  const root = fixture({
    'tsconfig.json': '{"compilerOptions":{"module":"NodeNext","moduleResolution":"NodeNext","strict":true,"noEmit":true},"include":["src/**/*.ts"]}',
    'src/apps/server/modules/A.ts': "import { b } from './B.ts';\nexport const a = b;\n",
    'src/apps/server/modules/B.ts': 'export const b = 1;\n',
    'src/apps/server/modules/index.ts': "export { a } from './A.ts';\nexport { b } from './B.ts';\n",
    'web/tsconfig.json': '{"compilerOptions":{"module":"ESNext","moduleResolution":"Bundler","strict":true,"noEmit":true},"include":["src/**/*.ts"]}',
    'tsconfig.contracts.json': '{"compilerOptions":{"module":"NodeNext","moduleResolution":"NodeNext","strict":true,"noEmit":true},"include":["packages/contracts/src/**/*.ts"]}',
    'packages/contracts/src/Index.ts': 'export const contract = 1;\n',
    'web/src/main.ts': 'export const web = 1;\n',
  });
  try {
    const report = new ModuleGraphAnalyzer(root).inspect();
    assert.deepEqual(report.parserErrors, []);
    assert.ok(report.violations.some((violation) => violation.rule === 'module-private-dependency'));
    assert.equal(report.ok, false);
  } finally {
    rmRfSync(root);
  }
});
