import { test, expect } from '@playwright/test';
import { setupOpenRepository } from '../fixtures/tauri-mock';

/**
 * §12 wrap-up: the Branches Review center mode.
 *
 * Clicking the sidebar's Branches Review row switches the center pane to the
 * branch-comparison surface. It loads the branch list, defaults base = HEAD and
 * compare = the first other branch, auto-compares once, and renders the summary
 * plus the commits/files that `compare_branches` returns. The mock backend's
 * compare_branches answers ahead 1 with an "Add the feature" commit and a
 * "src/feature.ts" change, so the assertions below pin the whole wiring:
 * sidebar row -> shell mode -> center component -> mocked comparison.
 */

test.describe('Branches Review center mode', () => {
  test('shows the Branches Review mode row', async ({ page }) => {
    await setupOpenRepository(page);
    await expect(
      page.locator('ui-sidebar .side-row[data-view="branches-review"]'),
    ).toBeVisible();
  });

  test('clicking the row opens the comparison surface and auto-compares', async ({ page }) => {
    await setupOpenRepository(page);
    await page.locator('ui-sidebar .side-row[data-view="branches-review"]').click();

    const review = page.locator('ui-branches-review');
    await expect(review).toBeVisible();

    // The defaults (base = HEAD 'main', compare = 'feature/test') auto-compare;
    // the mock answers with a summary, one ahead-commit and one changed file.
    await expect(review.locator('[data-testid="comparison-summary"]')).toBeVisible();
    await expect(review.locator('[data-testid="commits-ahead"]')).toContainText('Add the feature');
    await expect(review.locator('[data-testid="files-changed"]')).toContainText('src/feature.ts');
  });

  test('the ahead-commit row carries the short oid and is a real button', async ({ page }) => {
    await setupOpenRepository(page);
    await page.locator('ui-sidebar .side-row[data-view="branches-review"]').click();

    const review = page.locator('ui-branches-review');
    const commitRow = review.locator('[data-testid="commits-ahead"] button.row').first();
    await expect(commitRow).toBeVisible();
    await expect(commitRow).toContainText('def456a');
  });

  test('leaving the mode unmounts the surface (conditional mount)', async ({ page }) => {
    await setupOpenRepository(page);
    await page.locator('ui-sidebar .side-row[data-view="branches-review"]').click();
    await expect(page.locator('ui-branches-review')).toBeVisible();

    await page.locator('ui-sidebar .side-row[data-view="working-copy"]').click();
    await expect(page.locator('ui-branches-review')).toHaveCount(0);
  });
});