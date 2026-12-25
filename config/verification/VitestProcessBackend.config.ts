import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/WorkspaceOwnership.test.ts', 'tests/WorkspaceDownload.test.ts',
      'tests/SessionExecutionIsolation.test.ts', 'tests/ErrorLifecycle.test.ts', 'tests/OtlpDiagnosticsExport.test.ts', 'tests/W11PluginWorkerIsolation.test.ts',
      'tests/CollaborativeDelivery.test.ts', 'tests/ControlDelivery.test.ts'],
    environment: 'node',
    testTimeout: 120000,
    hookTimeout: 60000,
    fileParallelism: false,
    maxWorkers: 1,
  },
});
