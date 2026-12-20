import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    include: ['api/src/**/*.test.ts'],
    testTimeout: 10000,
    pool: 'forks',
    poolOptions: {
      forks: { singleFork: true },
    },
  },
});
