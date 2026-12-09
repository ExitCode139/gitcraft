import { defineConfig, devices } from '@playwright/test';
import path from 'path';
import { fileURLToPath } from 'url';

const e2eDir = path.dirname(fileURLToPath(import.meta.url));

/**
 * Perf-only Playwright config (P1-S3b graph profiling).
 *
 * Runs just the perf specs under e2e/tests against the synthetic large-repo
 * dataset: long timeouts, a single worker (stable measurements), and separate
 * result folders so reports never mix with the default suite. The default
 * config ignores the perf directory, so the two suites never overlap.
 */
export default defineConfig({
  testDir: path.join(e2eDir, 'tests'),
  testMatch: '**/perf/*.spec.ts',
  outputDir: path.join(e2eDir, 'test-results-perf'),
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: 1,
  reporter: process.env.CI
    ? [['github'], ['html', { outputFolder: path.join(e2eDir, 'playwright-report-perf'), open: 'never' }]]
    : [['html', { outputFolder: path.join(e2eDir, 'playwright-report-perf') }]],
  // Headroom for the combined baseline test: T1 waits (30+30+120s) + T2 cap
  // (240s) + dataset build/mock injection — the test's internal T2 cap must
  // fire before Playwright kills it, so partial metrics still get written.
  timeout: 540_000,

  use: {
    baseURL: 'http://localhost:1420',
    trace: 'off',
    screenshot: 'only-on-failure',
    video: 'off',
  },

  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        ...(process.env.PW_CHROMIUM_PATH
          ? { launchOptions: { executablePath: process.env.PW_CHROMIUM_PATH } }
          : {}),
      },
    },
  ],

  webServer: {
    command: 'npm run dev',
    url: 'http://localhost:1420',
    reuseExistingServer: !process.env.CI,
    timeout: 120000,
  },
});