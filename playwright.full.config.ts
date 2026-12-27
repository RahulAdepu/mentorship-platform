import { defineConfig, devices } from '@playwright/test';

/**
 * Full end-to-end suite: real Chromium against the real API Worker on a fresh local D1 database.
 *
 *   mail sink (8794) <- Worker emails (OTP codes, notifications)
 *   Worker    (8793) `wrangler dev --env dev --local`, migrations applied to a wiped persist dir
 *   Vite      (5173) app in d1 mode, proxying /api, /auth, /health to the Worker (same origin, like Vercel)
 *
 * Tests share one story (founder invites people, candidates book, interviewers score...), so they run
 * in file order on a single worker. `auth.setup.ts` signs everyone in once and saves their sessions.
 * Set E2E_REUSE=1 to reuse servers you already started (the database is then not fresh).
 */
const reuse = process.env.E2E_REUSE === '1';

export default defineConfig({
  testDir: './e2e/full',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  outputDir: 'test-results/full',
  use: {
    baseURL: 'http://localhost:5173',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    // Deterministic, and like the owner (Canada): local times differ from IST, so both paths are tested.
    timezoneId: 'America/Toronto',
    locale: 'en-US',
    // Skip CSS animations/transitions so screenshots and clicks are stable.
    reducedMotion: 'reduce',
  },
  projects: [
    { name: 'setup', testMatch: /auth\.setup\.ts/ },
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } },
      dependencies: ['setup'],
      testMatch: /\d\d-.*\.spec\.ts/,
    },
  ],
  webServer: [
    {
      command: 'node e2e/full/mail-sink.mjs',
      url: 'http://127.0.0.1:8794/health',
      reuseExistingServer: reuse,
      timeout: 30_000,
    },
    {
      command: 'node e2e/full/start-worker.mjs',
      url: 'http://127.0.0.1:8793/health',
      reuseExistingServer: reuse,
      timeout: 240_000,
    },
    {
      command: 'npx vite --config vite.e2e.config.ts',
      url: 'http://localhost:5173',
      reuseExistingServer: reuse,
      timeout: 120_000,
      env: { VITE_API_MODE: 'd1', VITE_API_URL: '', VITE_APP_ENV: 'development' },
    },
  ],
});
