import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts', 'tests/RuntimeConfig.test.ts', 'tests/AppTextCoverage.test.ts',
      'tests/RpcErrorCodes.test.ts', 'tests/ProtocolContract.test.ts', 'tests/TypeParity.test.ts',
      'tests/ReleaseMetadata.test.ts', 'tests/CheckModuleGraph.test.ts', 'tests/UpgradeSoak.test.ts'],
    environment: 'node',
    fileParallelism: true,
    maxWorkers: 2,
    testTimeout: 30000,
  },
});
