/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

export default defineConfig({
  base: '/',
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    rollupOptions: {
      treeshake: {
        // shared/profile.ts only builds zod schemas at the top level (no real side effects). Saying so
        // lets Rollup drop it, and zod, from the entry chunk when only lazy pages use it (in d1 mode
        // the demo adapter that also imports it is tree-shaken away).
        moduleSideEffects: (id) => !/[\\/]shared[\\/]profile\.ts$/.test(id),
      },
      output: {
        manualChunks: {
          vendor: ['react', 'react-dom', 'react-router-dom'],
          // Shared validation for the profile form (and the API); cached separately from app code.
          zod: ['zod'],
        },
      },
    },
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./tests/setup.ts'],
    css: false,
    // Above the 5s asyncUtilTimeout in tests/setup.ts, so a missing element fails with its own message.
    testTimeout: 15000,
  },
});
