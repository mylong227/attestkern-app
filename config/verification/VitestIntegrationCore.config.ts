import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/StorageRecoveryContract.test.ts', 'tests/OperationsLedgerContract.test.ts',
      'tests/WorkspaceMetadataMigrationContract.test.ts', 'tests/EmbedApi.test.ts',
      'tests/ErrorLifecycle.test.ts', 'tests/HttpRequestIsolation.test.ts'],
    environment: 'node',
    testTimeout: 120000,
    hookTimeout: 60000,
    maxWorkers: 2,
  },
});
