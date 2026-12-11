import { defineConfig, devices } from '@playwright/test';
const port = Number(process.env.DEMO_TEST_PORT || 4182);
export default defineConfig({
  testDir: './tests/demo-e2e', testMatch: '**/*.spec.js', timeout: 30000,
  fullyParallel: false, workers: 1, forbidOnly: Boolean(process.env.CI), retries: 0,
  outputDir: 'test-results/demo', reporter: [['list']],
  use: { baseURL: `http://127.0.0.1:${port}`, locale: 'en-US', trace: 'retain-on-failure' },
  projects: [{ name: 'demo-chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: { command: 'node scripts/demo-test-server.mjs --fixture-only',
    url: `http://127.0.0.1:${port}/healthz`, reuseExistingServer: false, timeout: 15000 },
});
