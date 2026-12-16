import { test, expect } from '@playwright/test';
import { setupOpenRepository } from '../fixtures/tauri-mock';
import {
  startCommandCaptureWithMocks,
  findCommand,
  injectCommandError,
  openViaCommandPalette,
} from '../fixtures/test-helpers';

/**
 * E2E tests for the Describe Commit dialog.
 *
 * Covers the command-palette entry point (the only live one after the tower
 * rewrite retired the commit context menu) and all three answers describe can
 * give: a name, no reachable tag (an empty state, not a failure), and a real
 * error.
 */

// ---------------------------------------------------------------------------
// The commit context menu entry is RETIRED with the tower rewrite (the old
// canvas dispatched `commit-context-menu`; the DOM list has no context-menu
// gesture — see the tombstone in context-menus.spec.ts). The command palette
// ("Describe commit (git describe)") is the only live entry and describes
// HEAD, so the entry-specific test ("describes the commit the context menu
// was opened on", which pinned the `commitish` argument of a right-clicked
// commit) is retired with it. The behavior tests below open the dialog from
// the palette instead — every assertion there is entry-independent.
// ---------------------------------------------------------------------------

/** Open the describe dialog from the command palette (describes HEAD). */
async function describeFromPalette(page: import('@playwright/test').Page): Promise<void> {
  await openViaCommandPalette(page, 'Describe commit');
  await expect(page.locator('ui-describe-dialog ui-modal[open]')).toBeAttached();
}

test.describe('Describe Commit Dialog', () => {
  test.beforeEach(async ({ page }) => {
    await setupOpenRepository(page);
    await page.waitForLoadState('domcontentloaded');
    await startCommandCaptureWithMocks(page, {});
  });

  test('describes HEAD from the command palette', async ({ page }) => {
    await describeFromPalette(page);
    await expect(page.locator('ui-describe-dialog .description')).toHaveText('v1.0.0-2-gabc123d');

    const calls = await findCommand(page, 'describe');
    expect(calls.length).toBeGreaterThan(0);
    expect((calls[calls.length - 1].args as { commitish?: string }).commitish).toBeFalsy();
  });

  test('shows an empty state, not an error, when no tag reaches the commit', async ({ page }) => {
    await injectCommandError(
      page,
      'describe',
      'No tags reachable from HEAD',
      'NO_TAGS_REACHABLE'
    );

    await describeFromPalette(page);

    const empty = page.locator('ui-describe-dialog .empty-state');
    await expect(empty).toBeVisible();
    await expect(empty).toContainText('No tags reachable from this commit');
    await expect(empty).toContainText('lightweight');
    await expect(page.locator('ui-describe-dialog .error-message')).toHaveCount(0);
  });

  test('empty state leads into creating a tag on that commit', async ({ page }) => {
    await injectCommandError(page, 'describe', 'No tags reachable', 'NO_TAGS_REACHABLE');

    await describeFromPalette(page);
    await page.locator('ui-describe-dialog .empty-state .btn').click();

    // Describe steps aside and the create-tag dialog takes over, aimed at the
    // same commit — the empty state is not a dead end.
    await expect(page.locator('ui-describe-dialog ui-modal[open]')).toHaveCount(0);
    await expect(page.locator('ui-create-tag-dialog ui-modal[open]')).toBeAttached();
  });

  test('shows a real failure inline with a retry', async ({ page }) => {
    await injectCommandError(page, 'describe', 'git describe failed: bad revision');

    await describeFromPalette(page);

    const error = page.locator('ui-describe-dialog .error-message');
    await expect(error).toBeVisible();
    await expect(error).toContainText('bad revision');
    await expect(page.locator('ui-describe-dialog .empty-state')).toHaveCount(0);
    await expect(
      page.locator('ui-describe-dialog .btn').filter({ hasText: 'Try again' })
    ).toBeVisible();
  });

  test('including lightweight tags re-runs describe with --tags', async ({ page }) => {
    await describeFromPalette(page);

    await page.locator('ui-describe-dialog input[type="checkbox"]').check();

    await expect
      .poll(async () => {
        const calls = await findCommand(page, 'describe');
        return (calls[calls.length - 1]?.args as { tags?: boolean } | undefined)?.tags;
      })
      .toBe(true);
    await expect(page.locator('ui-describe-dialog .description')).toBeVisible();
  });

  test('closes on the Close button', async ({ page }) => {
    await describeFromPalette(page);

    await page.locator('ui-describe-dialog .btn').filter({ hasText: 'Close' }).click();

    await expect(page.locator('ui-describe-dialog ui-modal[open]')).toHaveCount(0);
  });
});
