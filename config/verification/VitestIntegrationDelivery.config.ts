import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/DeliveryOrderMigrationContract.test.ts', 'tests/DeliveryCenter.test.ts', 'tests/DeliveryRequirements.test.ts', 'tests/W8RecoveryLoopback.test.ts'],
    environment: 'node',
    testTimeout: 120000,
    hookTimeout: 60000,
    fileParallelism: false,
    maxWorkers: 1,
  },
});
