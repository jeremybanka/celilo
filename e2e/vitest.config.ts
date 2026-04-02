import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    testTimeout: 300_000, // 5 minutes — E2E tests are slow
    hookTimeout: 120_000,
    pool: 'forks',
    poolOptions: {
      forks: {
        singleFork: true, // Sequential — fixed CIDRs prevent parallelism
      },
    },
  },
});
