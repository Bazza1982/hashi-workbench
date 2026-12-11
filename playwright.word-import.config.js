import { defineConfig, devices } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const stateDirectory = mkdtempSync(join(tmpdir(), 'hashi-word-import-e2e-'));
process.env.HASHI_WORKBENCH_WORD_IMPORT_E2E_STATE_DIR = stateDirectory;

export default defineConfig({
  testDir: './src/test/e2e',
  testMatch: 'word-import.spec.js',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: 'line',
  use: {
    baseURL: 'http://127.0.0.1:5173',
    screenshot: 'only-on-failure',
    trace: 'on-first-retry',
  },
  projects: [{
    name: 'chromium',
    use: {
      ...devices['Desktop Chrome'],
      launchOptions: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
        ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH }
        : {},
    },
  }],
  webServer: [
    {
      command: 'node server/index.js',
      env: {
        ...process.env,
        HASHI_WORKBENCH_STATE_DIR: stateDirectory,
      },
      url: 'http://127.0.0.1:3001/api/config',
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: 'vite --host 127.0.0.1',
      url: 'http://127.0.0.1:5173',
      reuseExistingServer: false,
      timeout: 30_000,
    },
  ],
});
