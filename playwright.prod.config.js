import { defineConfig } from '@playwright/test';

const isCI = Boolean(process.env.CI);

export default defineConfig({
  testDir: 'test/e2e',
  testMatch: /production-smoke\.spec\.js/,
  timeout: 90000,
  retries: isCI ? 1 : 0,
  reporter: isCI ? [['github'], ['list'], ['html', { open: 'never', outputFolder: 'playwright-report-prod' }]] : 'list',
  expect: {
    timeout: 15000
  },
  use: {
    baseURL: 'http://127.0.0.1:4174',
    headless: true,
    viewport: { width: 1280, height: 720 },
    screenshot: isCI ? 'only-on-failure' : 'off',
    trace: isCI ? 'retain-on-failure' : 'off'
  },
  webServer: {
    command: 'node node_modules/vite/bin/vite.js preview --host 127.0.0.1 --port 4174',
    port: 4174,
    reuseExistingServer: false,
    timeout: 120000
  }
});
