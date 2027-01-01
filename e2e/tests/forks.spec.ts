import { test, expect } from '@playwright/test';
import { setupOpenRepository } from '../fixtures/tauri-mock';
import { injectCommandError } from '../fixtures/test-helpers';

/**
 * Forks bulk-sync center mode: the account-level fork surface.
 *
 * Clicking the sidebar's Forks row switches the center pane to the Forks
 * view, which lists the account's forks, resolves each one's behind/ahead
 * status against its parent, and syncs the behind forks through the mocked
 * merge-upstream endpoint. The mock backend owns two forks — `tool` is 3
 * behind + 1 ahead of `up/tool`, `docs` is identical — so the assertions
 * pin the whole wiring: sidebar row -> shell mode -> ui-forks -> the three
 * fork commands.
 */

test.describe('Forks center mode', () => {
  test('shows the Forks mode row', async ({ page }) => {
    await setupOpenRepository(page);
    await expect(
      page.locator('ui-sidebar .side-row[data-view="forks"]'),
    ).toBeVisible();
  });

  test('clicking the row lists the forks with their parent and status', async ({ page }) => {
    await setupOpenRepository(page);
    await page.locator('ui-sidebar .side-row[data-view="forks"]').click();

    const forks = page.locator('ui-forks');
    await expect(forks).toBeVisible();
    await expect(forks.locator('[data-testid="fork-row"]')).toHaveCount(2);
    await expect(forks.locator('[data-testid="fork-name"]').first()).toHaveText('test/tool');
    await expect(forks.locator('.parent').first()).toContainText('up/tool');
    await expect(forks.locator('[data-testid="forks-count"]')).toContainText('1 of 2 forks behind');
    await expect(forks.locator('[data-testid="fork-status"]').first()).toContainText('3 behind');
  });

  test('Sync All syncs the behind fork and ends with a tally', async ({ page }) => {
    await setupOpenRepository(page);
    await page.locator('ui-sidebar .side-row[data-view="forks"]').click();

    const forks = page.locator('ui-forks');
    await expect(forks.locator('[data-testid="sync-all-btn"]')).toContainText('Sync All (1)');
    await forks.locator('[data-testid="sync-all-btn"]').click();

    // The mock merge-upstream answers a merge, so the row turns Synced and
    // the header tally lands.
    await expect(forks.locator('[data-testid="sync-outcome"]')).toContainText('Synced');
    await expect(forks.locator('[data-testid="sync-summary"]')).toContainText('1 synced');
    // The win zeroes the behind count, so nothing is left to sync.
    await expect(forks.locator('[data-testid="forks-count"]')).toContainText('All forks up to date');
  });

  test('a MERGE_CONFLICT turns the row into Resolve on GitHub', async ({ page }) => {
    await setupOpenRepository(page);
    await injectCommandError(
      page,
      'sync_fork_branch',
      'The fork branch has diverged and conflicts with the parent.',
      'MERGE_CONFLICT',
    );
    await page.locator('ui-sidebar .side-row[data-view="forks"]').click();

    const forks = page.locator('ui-forks');
    await expect(forks.locator('[data-testid="sync-all-btn"]')).toContainText('Sync All (1)');
    await forks.locator('[data-testid="sync-all-btn"]').click();

    await expect(forks.locator('[data-testid="resolve-btn"]')).toBeVisible();
    await expect(forks.locator('[data-testid="sync-summary"]')).toContainText('1 conflicts');
    // GitCraft stops short of force-overwriting: the fork still needs sync.
    await expect(forks.locator('[data-testid="forks-count"]')).toContainText('1 of 2 forks behind');
  });

  test('leaving the mode unmounts the surface (conditional mount)', async ({ page }) => {
    await setupOpenRepository(page);
    await page.locator('ui-sidebar .side-row[data-view="forks"]').click();
    await expect(page.locator('ui-forks')).toBeVisible();

    await page.locator('ui-sidebar .side-row[data-view="working-copy"]').click();
    await expect(page.locator('ui-forks')).toHaveCount(0);
  });

  test('the sidebar carries a GitHub section label above the Forks row', async ({ page }) => {
    await setupOpenRepository(page);
    const label = page.locator('ui-sidebar .sec-label', { hasText: 'GitHub' });
    await expect(label).toBeVisible();
    const row = page.locator('ui-sidebar .side-row[data-view="forks"]');
    await expect(row).toBeVisible();
  });

  test('the not-connected state offers a direct Connect GitHub button', async ({ page }) => {
    await setupOpenRepository(page);
    await injectCommandError(
      page,
      'list_github_forks',
      'GitHub token not configured',
      'NO_CREDENTIAL',
    );
    await page.locator('ui-sidebar .side-row[data-view="forks"]').click();

    const forks = page.locator('ui-forks');
    await expect(forks.locator('[data-testid="not-connected"]')).toBeVisible();
    await expect(forks.locator('[data-testid="connect-github-btn"]')).toBeVisible();
  });
});