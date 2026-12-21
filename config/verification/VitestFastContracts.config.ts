import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/ContractsParity.test.ts'],
    environment: 'node',
    fileParallelism: false,
    maxWorkers: 1,
    testTimeout: 60000,
  },
});
