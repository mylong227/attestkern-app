#!/usr/bin/env node
/** Run a real bounded soak. For the opt-in long run: W12_SOAK_DURATION_MS=86400000 W12_SOAK_INTERVAL_MS=1000. */
import { SoakRunner } from './release/SoakRunner.ts';

function numberOption(name: string, flag: string): number | undefined {
  const index = process.argv.indexOf(flag);
  const raw = index >= 0 ? process.argv[index + 1] : process.env[name];
  if (raw === undefined || raw === '') return undefined;
  if (!/^\d+$/u.test(raw)) throw new Error(`${flag} / ${name} must be a non-negative integer`);
  return Number(raw);
}

try {
  const iterations = numberOption('W12_SOAK_ITERATIONS', '--iterations');
  const durationMs = numberOption('W12_SOAK_DURATION_MS', '--duration-ms');
  const intervalMs = numberOption('W12_SOAK_INTERVAL_MS', '--interval-ms');
  const maxSessions = numberOption('W12_SOAK_MAX_SESSIONS', '--max-sessions');
  const report = await new SoakRunner().run({ iterations, durationMs, intervalMs, maxSessions });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exitCode = 1;
}
