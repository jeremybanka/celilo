import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['src/**/*.test.ts', 'test-integration/**/*.test.ts'],
    exclude: [
      'node_modules',
      'dist',
      'build',
      '.cache',
      'test-integration/plugin/zero-config.test.ts',
    ],
    testTimeout: 60000, // 60 seconds (integration tests can be slow)
    hookTimeout: 60000, // 60 seconds for beforeEach/afterEach

    // Parallel execution for faster test runs
    pool: 'forks', // Use forks for better isolation
    poolOptions: {
      forks: {
        minForks: 1,
        maxForks: 4, // Run up to 4 tests in parallel
      },
    },

    // Test isolation
    isolate: true, // Each test file runs in isolated environment

    // Reporters
    reporters: ['default'],

    // Sequence
    sequence: {
      shuffle: false, // Run tests in order for now
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
});
