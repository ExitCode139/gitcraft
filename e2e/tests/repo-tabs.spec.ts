import { test, expect, type Page } from '@playwright/test';
import { setupOpenRepository } from '../fixtures/tauri-mock';
import {
  startCommandCaptureWithMocks,
  findCommand,
  waitForCommand,
  injectCommandError,
  injectCommandMock,
  openViaCommandPalette,
} from '../fixtures/test-helpers';

/**
 * E2E tests for multi-repository switching.
 *
 * The old `.tab` strip (one tab per repo, right-click context menu,
 * middle-click close) is RETIRED: the tower toolbar keeps the repo list in
 * the repo-chip dropdown. The `.repo-chip` (label = active repo name, title
 * = its full path) opens a `.repo-drop` with one `.repo-row` per repo (the
 * active row carries `.active` + aria-current, the row title is the full
 * path, duplicate names get a parent-directory hint, and each row has a
 * close button), plus the Close Others / Close Tabs to the Right / Close All
 * actions. Keyboard switching survives: Ctrl+Tab / Ctrl+Shift+Tab /
 * Ctrl+1..9 (keyboard.service next-tab / previous-tab / select-tab). The
 * per-tab "open elsewhere" context menu is retired too; Open in Terminal /
 * Reveal in File Manager / Open in Editor are palette entries that target
 * the ACTIVE repo (pinned at unit level by
 * app-shell-palette-open-location.test.ts).
 *
 * setupOpenRepository() opens the default repo (/tmp/test-repo); extra repos
 * are added through the repository store like the welcome/restore flows do.
 */

async function addRepo(page: Page, path: string, name: string): Promise<void> {
  await page.evaluate(
    ({ path, name }) => {
      const stores = (window as unknown as Record<string, unknown>).__GITCRAFT_STORES__ as {
        repositoryStore: {
          getState: () => { addRepository: (repo: unknown) => void };
        };
      };
      stores.repositoryStore.getState().addRepository({
        path,
        name,
        isValid: true,
        isBare: false,
        headRef: 'main',
        state: 'clean',
        isShallow: false,
        isPartialClone: false,
        cloneFilter: null,
      });
    },
    { path, name }
  );
}

/** Open the repo-chip dropdown (the tower's repo-list surface). */
async function openRepoDrop(page: Page): Promise<void> {
  await page.locator('ui-toolbar .repo-chip').click();
  await expect(page.locator('ui-toolbar .repo-drop')).toBeVisible();
}

/** The chip's title attribute carries the active repo's full path. */
const chipTitle = (page: Page) => page.locator('ui-toolbar .repo-chip');

test.describe('Repository switching - multiple repos', () => {
  test.beforeEach(async ({ page }) => {
    await setupOpenRepository(page);
    await addRepo(page, '/work/client-a/api', 'api');
    await addRepo(page, '/work/client-b/api', 'api');
  });

  test('renders one dropdown row per open repo with full-path tooltips', async ({ page }) => {
    await openRepoDrop(page);
    const rows = page.locator('ui-toolbar .repo-drop .repo-row');
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(1)).toHaveAttribute('title', '/work/client-a/api');
    await expect(rows.nth(2)).toHaveAttribute('title', '/work/client-b/api');
  });

  test('disambiguates duplicate repo names with the parent directory', async ({ page }) => {
    await openRepoDrop(page);
    // The two "api" clones carry their parent directory as a hint -- the
    // same rule the old tab strip's .tab-hint used (ui-toolbar rowHint).
    const hints = page.locator('ui-toolbar .repo-drop .repo-name .repo-path');
    await expect(hints).toHaveCount(2);
    await expect(hints.nth(0)).toHaveText('(client-a)');
    await expect(hints.nth(1)).toHaveText('(client-b)');
  });

  test('clicking a dropdown row activates that repo and updates the chip', async ({ page }) => {
    // Last added repo is active -- the chip title carries its path.
    await expect(chipTitle(page)).toHaveAttribute('title', '/work/client-b/api');

    await openRepoDrop(page);
    await page.locator('ui-toolbar .repo-drop .repo-row').first().click();

    // The dropdown closes and the first repo is active (chip title + label).
    await expect(page.locator('ui-toolbar .repo-drop')).toHaveCount(0);
    await expect(chipTitle(page)).toHaveAttribute('title', '/tmp/test-repo');
    await expect(page.locator('ui-toolbar .repo-chip .chip-label')).toHaveText('test-repo');
  });

  test('the repo dropdown lists every repo and switches the active repo', async ({ page }) => {
    await openRepoDrop(page);

    const rows = page.locator('ui-toolbar .repo-drop .repo-row');
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0).locator('.repo-path').last()).toContainText('/tmp/test-repo');

    await rows.nth(0).click();

    // The dropdown closes and the first repo becomes active.
    await expect(page.locator('ui-toolbar .repo-drop')).toHaveCount(0);
    await expect(chipTitle(page)).toHaveAttribute('title', '/tmp/test-repo');
  });

  // RETIRED with tombstone: "middle-click closes a tab" -- the tab strip is
  // gone; a repo is closed through its row's close button (pinned by
  // toolbar.spec.ts "Close Repository Tab") or the dropdown's Close actions.

  test('dropdown Close Others keeps the active repo', async ({ page }) => {
    // There is no per-row context menu any more: Close Others acts on the
    // ACTIVE repo (client-b, the last added) and closes the rest.
    await openRepoDrop(page);
    await page
      .locator('ui-toolbar .repo-drop .drop-action', { hasText: 'Close Others' })
      .click();

    await expect(page.locator('ui-toolbar .repo-drop')).toHaveCount(0);
    await openRepoDrop(page);
    const rows = page.locator('ui-toolbar .repo-drop .repo-row');
    await expect(rows).toHaveCount(1);
    await expect(rows.nth(0)).toHaveAttribute('title', '/work/client-b/api');
  });

  test('dropdown Close Tabs to the Right closes the repos after the active one', async ({
    page,
  }) => {
    // Make test-repo (first) active, then close everything to its right.
    await openRepoDrop(page);
    await page.locator('ui-toolbar .repo-drop .repo-row').first().click();

    await openRepoDrop(page);
    await page
      .locator('ui-toolbar .repo-drop .drop-action', { hasText: 'Close Tabs to the Right' })
      .click();

    await expect(page.locator('ui-toolbar .repo-drop')).toHaveCount(0);
    await openRepoDrop(page);
    const rows = page.locator('ui-toolbar .repo-drop .repo-row');
    await expect(rows).toHaveCount(1);
    await expect(rows.nth(0)).toHaveAttribute('title', '/tmp/test-repo');
  });

  test('dropdown Close All empties the repo list', async ({ page }) => {
    await openRepoDrop(page);
    await page.locator('ui-toolbar .repo-drop .drop-action', { hasText: 'Close All' }).click();

    await expect(page.locator('ui-toolbar .repo-drop')).toHaveCount(0);
    // The chip falls back to its "no repo" label.
    await expect(chipTitle(page)).toHaveAttribute('title', 'Open a repository');
    await expect(page.locator('ui-toolbar .repo-chip .chip-label')).toHaveText('Open Repository');

    await openRepoDrop(page);
    await expect(page.locator('ui-toolbar .repo-drop .repo-row')).toHaveCount(0);
  });

  test('Ctrl+Tab cycles to the next repo and wraps', async ({ page }) => {
    // Active: client-b (index 2). Ctrl+Tab wraps to index 0.
    await page.keyboard.press('Control+Tab');
    await expect(chipTitle(page)).toHaveAttribute('title', '/tmp/test-repo');

    await page.keyboard.press('Control+Tab');
    await expect(chipTitle(page)).toHaveAttribute('title', '/work/client-a/api');

    await page.keyboard.press('Control+Shift+Tab');
    await expect(chipTitle(page)).toHaveAttribute('title', '/tmp/test-repo');
  });

  test('Ctrl+digit jumps directly to that repo', async ({ page }) => {
    await page.keyboard.press('Control+1');
    await expect(chipTitle(page)).toHaveAttribute('title', '/tmp/test-repo');

    await page.keyboard.press('Control+3');
    await expect(chipTitle(page)).toHaveAttribute('title', '/work/client-b/api');
  });
});

test.describe('Repository switching - single repo', () => {
  test.beforeEach(async ({ page }) => {
    await setupOpenRepository(page);
  });

  test('shows no disambiguation hint for a unique name', async ({ page }) => {
    await openRepoDrop(page);
    await expect(page.locator('ui-toolbar .repo-drop .repo-row')).toHaveCount(1);
    // The hint span only renders when several open repos share a name.
    await expect(page.locator('ui-toolbar .repo-drop .repo-name .repo-path')).toHaveCount(0);
  });

  test('Ctrl+Tab with a single repo keeps it active', async ({ page }) => {
    await page.keyboard.press('Control+Tab');
    await expect(chipTitle(page)).toHaveAttribute('title', '/tmp/test-repo');
  });

  test('dropdown disables Close Others and Close Tabs to the Right', async ({ page }) => {
    await openRepoDrop(page);
    await expect(
      page.locator('ui-toolbar .repo-drop .drop-action', { hasText: 'Close Others' })
    ).toBeDisabled();
    await expect(
      page.locator('ui-toolbar .repo-drop .drop-action', { hasText: 'Close Tabs to the Right' })
    ).toBeDisabled();
  });
});

test.describe('Repository switching - open elsewhere (palette)', () => {
  test.beforeEach(async ({ page }) => {
    await setupOpenRepository(page);
    await addRepo(page, '/work/client-a/api', 'api');
    await addRepo(page, '/work/client-b/api', 'api');
    // The editor command resolves with an OpenResult payload; the unmocked
    // default (null) is not treated as a failure by the shell (the unit
    // suite pins null as success for terminal/file manager too).
    await startCommandCaptureWithMocks(page, {
      open_terminal: null,
      open_file_manager: null,
      open_in_configured_editor: { success: true, message: 'Opened in code' },
    });
  });

  test('Open in Terminal acts on the active repository', async ({ page }) => {
    // The per-tab context menu is retired; the palette entry targets the
    // ACTIVE repo (client-b, the last added).
    await expect(chipTitle(page)).toHaveAttribute('title', '/work/client-b/api');

    await openViaCommandPalette(page, 'Open in Terminal');

    await waitForCommand(page, 'open_terminal');
    const calls = await findCommand(page, 'open_terminal');
    expect(calls[0].args).toMatchObject({ path: '/work/client-b/api' });

    // Success is silent: no error toast.
    await expect(page.locator('ui-toast .toast.error')).toHaveCount(0);
  });

  test('Reveal in File Manager opens the active repository directory', async ({ page }) => {
    await openViaCommandPalette(page, 'Reveal in File Manager');

    await waitForCommand(page, 'open_file_manager');
    const calls = await findCommand(page, 'open_file_manager');
    expect(calls[0].args).toMatchObject({ path: '/work/client-b/api' });
    await expect(page.locator('ui-toast .toast.error')).toHaveCount(0);
  });

  test('Open in Editor targets the active repository root', async ({ page }) => {
    await openViaCommandPalette(page, 'Open in Editor');

    await waitForCommand(page, 'open_in_configured_editor');
    const calls = await findCommand(page, 'open_in_configured_editor');
    expect(calls[0].args).toMatchObject({
      path: '/work/client-b/api',
      filePath: '/work/client-b/api',
    });
    await expect(page.locator('ui-toast .toast.error')).toHaveCount(0);
  });

  test('a terminal that cannot be launched is reported to the user', async ({ page }) => {
    await injectCommandError(
      page,
      'open_terminal',
      'Operation failed: No terminal emulator found',
      'OPERATION_FAILED'
    );

    await openViaCommandPalette(page, 'Open in Terminal');

    await expect(page.locator('ui-toast .toast.error')).toContainText(
      'No terminal emulator found'
    );
  });

  test('an editor that reports failure is not silently swallowed', async ({ page }) => {
    await injectCommandMock(page, {
      open_in_configured_editor: { success: false, message: 'No editor configured' },
    });

    await openViaCommandPalette(page, 'Open in Editor');

    await expect(page.locator('ui-toast .toast.error')).toContainText('No editor configured');
  });
});
