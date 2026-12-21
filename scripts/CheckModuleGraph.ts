#!/usr/bin/env node
/** Layering gate backed by the TypeScript compiler's parsed AST, not source-text regexes. */
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ModuleGraphAnalyzer } from './release/ModuleGraph.ts';

const args = process.argv.slice(2);
const rootIndex = args.indexOf('--root');
const root = rootIndex >= 0 && args[rootIndex + 1] !== undefined
  ? resolve(args[rootIndex + 1]!)
  : resolve(dirname(fileURLToPath(import.meta.url)), '..');
const report = new ModuleGraphAnalyzer(root).inspect();
if (args.includes('--json')) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
for (const problem of report.parserErrors) process.stderr.write(`module graph parse: ${problem}\n`);
for (const violation of report.violations) {
  process.stderr.write(`module graph ${violation.rule}: ${violation.source} → ${violation.specifier}\n  ${violation.reason}\n`);
}
if (!report.ok) process.exit(1);
process.stdout.write(
  `module graph OK: ${String(report.files.length)} files, ${String(report.edges.length)} imports, ` +
    `${String(new Set(report.files.filter((file) => ModuleGraphAnalyzer.isDomainModule(file))).size)} domain modules\n`,
);
