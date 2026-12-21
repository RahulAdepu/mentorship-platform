import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

// Run through api-e2e/run.ps1, which starts the Worker and the mail sink first.
// Kept out of vitest.workspace.ts on purpose: these tests need the running stack.
export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  test: {
    name: 'api-e2e',
    include: ['**/*.e2e.test.ts'],
    environment: 'node',
    testTimeout: 60_000,
    hookTimeout: 120_000,
    fileParallelism: false,
    sequence: { concurrent: false },
  },
});
