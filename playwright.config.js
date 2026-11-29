import { defineConfig } from '@playwright/test';

const port = Number(process.env.REKONIME_E2E_PORT || 4173);
const isCI = Boolean(process.env.CI);

export default defineConfig({
  testDir: 'test/e2e',
  testIgnore: /production-smoke\.spec\.js/,
  timeout: 60000,
  // One retry on CI. Playwright still reports a test that needed it as flaky.
  retries: isCI ? 1 : 0,
  reporter: isCI ? [['github'], ['list'], ['html', { open: 'never' }]] : 'list',
  expect: {
    timeout: 10000
  },
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    headless: true,
    viewport: { width: 1280, height: 720 },
    // Evidence for CI failures, uploaded with the Playwright reports.
    screenshot: isCI ? 'only-on-failure' : 'off',
    trace: isCI ? 'retain-on-failure' : 'off'
  },
  webServer: {
    command: `node node_modules/vite/bin/vite.js --host 127.0.0.1 --port ${port} --strictPort`,
    port,
    reuseExistingServer: false,
    timeout: 120000
  }
});
