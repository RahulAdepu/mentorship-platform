import { defineConfig, devices } from '@playwright/test';

const PORT = 4321;

// Smoke tests run against the in-memory local demo backend (VITE_API_MODE=local), so no network or
// credentials are needed. The OTP code is read from the "Local dev OTP preview" the login page shows.
export default defineConfig({
  testDir: './e2e',
  // e2e/full is the real-backend suite (playwright.full.config.ts).
  testIgnore: ['full/**'],
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
    // Fixed zone and locale so displayed times are deterministic on any machine.
    timezoneId: 'America/Toronto',
    locale: 'en-US',
    // Skip CSS animations/transitions so screenshots and clicks are stable.
    reducedMotion: 'reduce',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    // A production build (in local mode) is closer to what ships and avoids slow first-load compiles.
    command: `npx vite build --outDir dist-e2e --emptyOutDir && npx vite preview --outDir dist-e2e --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
    env: { VITE_API_MODE: 'local', VITE_APP_ENV: 'development' },
  },
});
