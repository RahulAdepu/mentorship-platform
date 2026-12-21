import { defineConfig, mergeConfig } from 'vite';
import baseConfig from './vite.config';

// Dev server for the full end-to-end suite (playwright.full.config.ts). It serves the app and proxies
// /api, /auth and /health to the local Worker, so the browser talks to one origin like it does
// behind the Vercel rewrites in production (the session cookie is SameSite=Lax).
const WORKER = process.env.E2E_WORKER_URL ?? 'http://127.0.0.1:8793';

export default mergeConfig(
  baseConfig,
  defineConfig({
    server: {
      host: 'localhost',
      port: 5173,
      strictPort: true,
      proxy: {
        '/api': WORKER,
        '/auth': WORKER,
        '/health': WORKER,
      },
    },
  }),
);
