import { defineConfig } from 'vitest/config';

// Deliberately named, zero-browser pure-logic tests. Other UI/browser suites stay in the web layer.
export default defineConfig({
  test: {
    include: ['web/test/Models.test.ts', 'web/test/EventFields.test.ts', 'web/test/DurationFormat.test.ts'],
    environment: 'node',
    fileParallelism: true,
    maxWorkers: 4,
    testTimeout: 30000,
  },
});
