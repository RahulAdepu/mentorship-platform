import { defineWorkspace } from 'vitest/config';

export default defineWorkspace([
  {
    extends: './vite.config.ts',
    test: {
      name: 'web',
      include: ['tests/**/*.test.{ts,tsx}'],
    },
  },
  {
    test: {
      name: 'api',
      globals: true,
      environment: 'node',
      include: ['api/src/**/*.test.ts'],
      testTimeout: 10000,
      pool: 'forks',
      poolOptions: { forks: { singleFork: true } },
    },
  },
]);
