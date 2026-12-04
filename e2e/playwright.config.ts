import { defineConfig, devices } from '@playwright/test';

/**
 * Runs against an already running stack (it doesn't start one):
 *   - isolated test stack (default): http://localhost:8180, see docker-compose.test.yml
 *   - CI's Docker stack:             E2E_BASE_URL=http://localhost:8080
 *   - your dev servers:              E2E_BASE_URL=http://localhost:5173
 *   - a staging copy of deploy/:     E2E_BASE_URL=https://localhost:8643 E2E_IGNORE_HTTPS_ERRORS=true
 *     (Caddy's local certificate isn't publicly trusted; never needed for a real domain)
 */
export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : [['list']],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:8180',
    ignoreHTTPSErrors: process.env.E2E_IGNORE_HTTPS_ERRORS === 'true',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
