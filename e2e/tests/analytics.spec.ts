import { test, expect } from '@playwright/test';
import { setupOpenRepository } from '../fixtures/tauri-mock';
import { injectCommandMock, injectCommandError, openAppDialog } from '../fixtures/test-helpers';

/** Mock statistics data returned by get_repo_statistics */
const mockStatistics = {
  totalCommits: 256,
  totalBranches: 8,
  totalTags: 5,
  totalContributors: 6,
  totalFiles: 120,
  repoSizeBytes: 4_200_000,
  firstCommitDate: 1609459200,
  lastCommitDate: 1704067200,
  repoAgeDays: 1096,
  activityByMonth: [
    { year: 2023, month: 10, commits: 30, authors: 3 },
    { year: 2023, month: 11, commits: 45, authors: 4 },
    { year: 2023, month: 12, commits: 18, authors: 2 },
  ],
  activityByWeekday: [
    { day: 'Sunday', commits: 10 },
    { day: 'Monday', commits: 55 },
    { day: 'Tuesday', commits: 50 },
    { day: 'Wednesday', commits: 48 },
    { day: 'Thursday', commits: 42 },
    { day: 'Friday', commits: 35 },
    { day: 'Saturday', commits: 16 },
  ],
  activityByHour: Array.from({ length: 24 }, (_, i) => ({
    hour: i,
    commits: i >= 9 && i <= 17 ? 15 + i : 3,
  })),
  topContributors: [
    { name: 'Alice', email: 'alice@test.com', commits: 100, linesAdded: 8000, linesDeleted: 2000, firstCommit: 1609459200, lastCommit: 1704067200 },
    { name: 'Bob', email: 'bob@test.com', commits: 80, linesAdded: 5000, linesDeleted: 1500, firstCommit: 1622505600, lastCommit: 1700000000 },
    { name: 'Charlie', email: 'charlie@test.com', commits: 40, linesAdded: 2000, linesDeleted: 800, firstCommit: 1640995200, lastCommit: 1690000000 },
  ],
  fileTypes: [
    { extension: '.ts', fileCount: 50, totalLines: 12000 },
    { extension: '.rs', fileCount: 30, totalLines: 8000 },
    { extension: '.json', fileCount: 15, totalLines: 1000 },
    { extension: '.md', fileCount: 10, totalLines: 500 },
    { extension: '.css', fileCount: 15, totalLines: 2500 },
  ],
  totalLinesAdded: 15000,
  totalLinesDeleted: 4300,
};

/**
 * Force the analytics panel to reload data.
 * The component lives deep in shadow DOM (ui-shell > .analytics-overlay-container > ui-analytics-panel).
 * We traverse shadow roots to find it, reset its cache, and trigger loadStats().
 */
async function reloadAnalyticsPanel(page: import('@playwright/test').Page): Promise<void> {
  await page.evaluate(() => {
    function deepQuerySelector(root: ParentNode, selector: string): Element | null {
      const el = root.querySelector(selector);
      if (el) return el;
      const allElements = root.querySelectorAll('*');
      for (const elem of allElements) {
        if (elem.shadowRoot) {
          const found = deepQuerySelector(elem.shadowRoot, selector);
          if (found) return found;
        }
      }
      return null;
    }

    const panel = deepQuerySelector(document, 'ui-analytics-panel');
    if (!panel) return;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const ap = panel as any;
    // Reset lastLoadedPath so loadStats() will actually fetch again
    ap.lastLoadedPath = null;
    ap.loadStats();
  });
}

/**
 * Choose a menu item the way the HTML menubar reports it: `app-menu-action`
 * on <ui-shell> (the same DOM-event contract app-menu.spec.ts pins).
 */
async function chooseMenuItem(page: import('@playwright/test').Page, id: string): Promise<void> {
  await page.evaluate((menuId) => {
    const shell = document.querySelector('ui-shell');
    if (!shell) throw new Error('ui-shell is not mounted');
    shell.dispatchEvent(
      new CustomEvent('app-menu-action', { detail: { id: menuId }, bubbles: true, composed: true })
    );
  }, id);
}

/** Open the analytics dialog (the tower's panel surface) and wait for the panel. */
async function openAnalytics(page: import('@playwright/test').Page): Promise<void> {
  await openAppDialog(page, 'analytics');
  await expect(page.locator('ui-analytics-panel')).toBeVisible();
}

test.describe('Analytics Panel', () => {
  test.beforeEach(async ({ page }) => {
    await setupOpenRepository(page);
    // Inject mock before any analytics interaction
    await injectCommandMock(page, { get_repo_statistics: mockStatistics });
  });

  // The old right-panel Analytics TAB is retired: the tower hosts the panel
  // behind the 'analytics' DIALOG (View ▸ 'Show Repository Analytics' →
  // showAnalytics → dialogs.open('analytics'), ui-shell.ts:5928).

  test('should open the analytics dialog from the View menu action', async ({ page }) => {
    await chooseMenuItem(page, 'show-analytics');
    await expect(page.locator('.analytics-overlay-title')).toHaveText('Repository Analytics');
    await expect(page.locator('ui-analytics-panel')).toBeVisible();
  });

  test('should show the analytics panel when the dialog is opened', async ({ page }) => {
    await openAnalytics(page);
    await expect(page.locator('ui-analytics-panel')).toBeVisible();
  });

  test('should display overview cards with summary statistics', async ({ page }) => {
    await openAnalytics(page);
    await reloadAnalyticsPanel(page);

    await page.locator('ui-analytics-panel .stat-card').first().waitFor({ state: 'visible', timeout: 5000 });

    const cards = page.locator('ui-analytics-panel .stat-card');
    await expect(cards).toHaveCount(9);

    // Verify commits count is displayed
    const values = page.locator('ui-analytics-panel .stat-value');
    await expect(values.first()).toHaveText('256');
  });

  test('should display commit activity timeline chart', async ({ page }) => {
    await openAnalytics(page);
    await reloadAnalyticsPanel(page);

    const activityBars = page.locator('ui-analytics-panel .section:has-text("Commit Activity") .chart-bar');
    await activityBars.first().waitFor({ state: 'visible', timeout: 5000 });

    // Should have 3 bars (one per month)
    await expect(activityBars).toHaveCount(3);
  });

  test('should display activity patterns section', async ({ page }) => {
    await openAnalytics(page);
    await reloadAnalyticsPanel(page);

    const patternsSection = page.locator('ui-analytics-panel .section:has-text("Activity Patterns")');
    await expect(patternsSection).toBeVisible({ timeout: 5000 });

    await expect(patternsSection.locator('.chart-sub-title:has-text("Day of Week")')).toBeVisible();
    await expect(patternsSection.locator('.chart-sub-title:has-text("Hour")')).toBeVisible();
  });

  test('should display top contributors', async ({ page }) => {
    await openAnalytics(page);
    await reloadAnalyticsPanel(page);

    const contribSection = page.locator('ui-analytics-panel .section:has-text("Top Contributors")');
    await expect(contribSection).toBeVisible({ timeout: 5000 });

    const rows = contribSection.locator('.contributor-row');
    await expect(rows).toHaveCount(3);

    await expect(contribSection.locator('.contributor-name').first()).toHaveText('Alice');
  });

  test('should display file type distribution', async ({ page }) => {
    await openAnalytics(page);
    await reloadAnalyticsPanel(page);

    const fileSection = page.locator('ui-analytics-panel .section:has-text("File Types")');
    await expect(fileSection).toBeVisible({ timeout: 5000 });

    await expect(fileSection.locator('.donut-container svg')).toBeVisible();

    const fileRows = fileSection.locator('.file-type-row');
    await expect(fileRows).toHaveCount(5);
  });

  test('should show error state when command fails', async ({ page }) => {
    // Inject error mock — this replaces the success mock from beforeEach
    await injectCommandError(page, 'get_repo_statistics', 'Statistics unavailable');

    await openAnalytics(page);
    await reloadAnalyticsPanel(page);

    const errorEl = page.locator('ui-analytics-panel .error');
    await expect(errorEl).toBeVisible({ timeout: 5000 });
    await expect(errorEl).toContainText('Statistics unavailable');
  });

  test('should show retry button on error', async ({ page }) => {
    await injectCommandError(page, 'get_repo_statistics', 'Temporary failure');

    await openAnalytics(page);
    await reloadAnalyticsPanel(page);

    const retryBtn = page.locator('ui-analytics-panel .retry-btn');
    await expect(retryBtn).toBeVisible({ timeout: 5000 });
  });

  test('should re-read statistics when the dialog is reopened after a repository change', async ({ page }) => {
    await openAnalytics(page);
    await reloadAnalyticsPanel(page);

    const values = page.locator('ui-analytics-panel .stat-value');
    await expect(values.first()).toHaveText('256');

    // A commit lands while the dialog is CLOSED — the old 'Changes tab' detour
    // is retired with the tab strip, and closing the dialog unmounts the panel
    // (which stops the background statistics walk, ui-shell.ts:7019).
    await injectCommandMock(page, {
      get_repo_statistics: { ...mockStatistics, totalCommits: 257 },
    });
    await page.locator('.analytics-overlay-close').click();
    await expect(page.locator('ui-analytics-panel')).toHaveCount(0);

    await openAnalytics(page);

    // Reopening must show the post-commit numbers, not the ones captured when
    // the repository was opened.
    await expect(values.first()).toHaveText('257');
  });

  test('should re-read statistics when the manual refresh button is clicked', async ({ page }) => {
    await openAnalytics(page);
    await reloadAnalyticsPanel(page);

    const values = page.locator('ui-analytics-panel .stat-value');
    await expect(values.first()).toHaveText('256');

    await injectCommandMock(page, {
      get_repo_statistics: { ...mockStatistics, totalCommits: 300 },
    });

    await page.locator('ui-analytics-panel .refresh-btn').click();

    await expect(values.first()).toHaveText('300');
  });
});
