import { defineConfig, devices, type ReporterDescription } from '@playwright/test';

import { managedBrowserOptions } from './scripts/managed-browser-origin';
import { BASE_URL } from './test/e2e/_helpers/stack';

const isCi = Boolean(process.env['CI']);
// A gate run (`scripts/check-all.sh`, `scripts/check.sh`) keeps every suite's JSON report in one
// folder per run, for `scripts/gate-inventory.sh` and the test budget.
const reportDir = process.env['ROGO_REPORT_DIR'];
const consoleReporter: ReporterDescription[] = isCi
  ? [['html', { open: 'never' }], ['list']]
  : [['list']];

export default defineConfig({
  testDir: './test/e2e',
  testMatch: '**/*.spec.ts',
  timeout: 30_000,
  expect: { timeout: 5000 },
  fullyParallel: false,
  forbidOnly: isCi,
  retries: isCi ? 2 : 0,
  workers: 1,
  reporter: reportDir
    ? [...consoleReporter, ['json', { outputFile: `${reportDir}/web-e2e.json` }]]
    : consoleReporter,
  use: {
    baseURL: BASE_URL,
    ...managedBrowserOptions(BASE_URL),
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    // The CR page opens on its overview when no view is stored; the specs drive the steps, so
    // every browser starts on the Steps view. The overview's own spec clears it.
    storageState: {
      cookies: [],
      origins: [
        {
          origin: new URL(BASE_URL).origin,
          localStorage: [{ name: 'rogo.cr.view', value: 'rail' }],
        },
      ],
    },
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  globalSetup: './test/e2e/_setup/global-setup.ts',
});
