import { test, expect, type Page } from '@playwright/test';
import { setupOpenRepository, setupTauriMocks, initializeRepositoryStore } from '../fixtures/tauri-mock';
import { injectCommandMock } from '../fixtures/test-helpers';

/**
 * E2E tests for the application menu.
 *
 * The native Rust menu is gone — Tower rewrite Task 2 replaced it with the
 * HTML ui-menubar — but the event contract did not change: choosing an item
 * dispatches `app-menu-action` with the item's id, and the app must react
 * exactly as it does when the same action is run from the command palette,
 * including the "open a repository first" guard. The tests choose items by
 * dispatching that DOM event on <ui-shell>, where the bar's own event lands.
 *
 * The bar's own DOM — labels, ordering, the repositoryScoped disabled states
 * and the printed accelerators — needs no per-platform manual verification
 * any more (the menu is HTML on every platform); the state tests below assert
 * it live, and ui-menubar.test.ts pins the component-level contract.
 */

/**
 * Choose a menu item, exactly as the HTML menubar reports it: the bar
 * dispatches `app-menu-action` (bubbling, composed) and the shell listens on
 * itself, so dispatching the same event on <ui-shell> is the arrival the
 * routing sees. (The native Rust menu that used to emit this over the Tauri
 * event channel is gone — Tower rewrite Task 2.)
 */
async function chooseMenuItem(page: Page, id: string): Promise<void> {
  await page.evaluate((menuId) => {
    const shell = document.querySelector('ui-shell');
    if (!shell) throw new Error('ui-shell is not mounted');
    shell.dispatchEvent(
      new CustomEvent('app-menu-action', {
        detail: { id: menuId },
        bubbles: true,
        composed: true,
      })
    );
  }, id);
}

/** Open one of the bar's dropdowns (its items render only while open). */
async function openMenuBarSection(page: Page, section: string): Promise<void> {
  await page.getByRole('button', { name: section, exact: true }).click();
}

test.describe('Application menu — with a repository open', () => {
  test.beforeEach(async ({ page }) => {
    await setupOpenRepository(page);
  });

  test('Repository ▸ Clean opens the same dialog as the palette command', async ({ page }) => {
    await injectCommandMock(page, {
      get_cleanable_files: [
        { path: 'untracked-file.txt', isDirectory: false, isIgnored: false, size: 1024 },
      ],
    });

    await chooseMenuItem(page, 'clean');

    await expect(page.locator('ui-clean-dialog[open] .dialog')).toBeVisible();
    await expect(page.locator('ui-clean-dialog .title')).toContainText('Clean Working Directory');
  });

  test('Repository ▸ Remotes opens the remotes dialog', async ({ page }) => {
    // Fetch, Pull and Push are refused outright for a repository with no
    // remote, and the refusal says "add one first" — but the dialog that adds
    // one was reachable only from the command palette, so the remedy had no
    // route for anyone who did not already know it was there.
    await chooseMenuItem(page, 'remotes');

    await expect(page.locator('ui-remote-dialog')).toBeVisible();
  });

  test('View ▸ Command Palette opens the palette', async ({ page }) => {
    await chooseMenuItem(page, 'command-palette');

    await expect(page.locator('ui-command-palette[open]')).toBeVisible();
  });

  test('Help ▸ Keyboard Shortcuts opens the shortcuts dialog', async ({ page }) => {
    await chooseMenuItem(page, 'keyboard-shortcuts');

    await expect(page.locator('ui-keyboard-shortcuts-dialog[open]')).toBeVisible();
  });

  test('File ▸ Close Repository Tab closes the active repository', async ({ page }) => {
    // The old .tab strip assertion is retired with the strip; the chip label
    // names the open repository instead.
    await expect(page.locator('ui-toolbar .repo-chip .chip-label')).toHaveText('test-repo');

    await chooseMenuItem(page, 'close-repository-tab');

    await expect(page.locator('ui-welcome')).toBeVisible();
    await expect(page.locator('ui-toolbar .repo-chip .chip-label')).toHaveText('Open Repository');
  });

  test('an unroutable menu id is reported rather than ignored', async ({ page }) => {
    await chooseMenuItem(page, 'not-a-real-menu-item');

    await expect(page.locator('ui-toast .toast.error')).toContainText('not available');
  });
});

test.describe('Application menu — with no repository open', () => {
  test.beforeEach(async ({ page }) => {
    await setupTauriMocks(page);
    await page.goto('/');
    await page.waitForLoadState('domcontentloaded');
    await expect(page.locator('ui-welcome')).toBeVisible();
  });

  test('a repository action explains why nothing happened', async ({ page }) => {
    await chooseMenuItem(page, 'clean');

    await expect(page.locator('ui-toast .toast.warning')).toContainText(
      'open a repository'
    );
    await expect(page.locator('ui-clean-dialog[open] .dialog')).toHaveCount(0);
  });

  test('actions that need no repository still work', async ({ page }) => {
    await chooseMenuItem(page, 'command-palette');

    await expect(page.locator('ui-command-palette[open]')).toBeVisible();
    await expect(page.locator('ui-toast .toast.warning')).toHaveCount(0);
  });

  test('File ▸ Clone Repository opens the clone dialog', async ({ page }) => {
    await chooseMenuItem(page, 'clone-repository');

    await expect(page.locator('ui-clone-dialog ui-modal[open]')).toBeVisible();
  });
});

test.describe('Application menu — enabled state follows the open repository', () => {
  // The sync_app_menu push is gone with the native menu: the HTML bar renders
  // the repositoryScoped disabled states and the accelerators itself, straight
  // from the repository store and keyboard.service. The old assertions are
  // re-pointed at the bar's live DOM (the component-level contract is pinned
  // by ui-menubar.test.ts).

  test('every repository item is enabled once a repository opens', async ({ page }) => {
    await setupTauriMocks(page);
    await page.goto('/');
    await page.waitForLoadState('domcontentloaded');
    await expect(page.locator('ui-welcome')).toBeVisible();

    await initializeRepositoryStore(page);

    await openMenuBarSection(page, 'Repository');
    for (const id of ['fetch', 'remotes', 'repository-health']) {
      await expect(page.locator(`ui-menubar .menu-item[data-id="${id}"]`)).toBeEnabled();
    }
    await page.keyboard.press('Escape');

    // Close Repository Tab lives in the File menu.
    await openMenuBarSection(page, 'File');
    await expect(
      page.locator('ui-menubar .menu-item[data-id="close-repository-tab"]')
    ).toBeEnabled();
  });

  test('repository items are disabled again when the last repository closes', async ({
    page,
  }) => {
    await setupOpenRepository(page);

    await chooseMenuItem(page, 'close-repository-tab');
    await expect(page.locator('ui-welcome')).toBeVisible();

    await openMenuBarSection(page, 'Repository');
    await expect(page.locator('ui-menubar .menu-item[data-id="fetch"]')).toBeDisabled();
    await expect(
      page.locator('ui-menubar .menu-item[data-id="repository-health"]')
    ).toBeDisabled();
    await page.keyboard.press('Escape');

    // Items that work without a repository stay clickable.
    await openMenuBarSection(page, 'View');
    await expect(page.locator('ui-menubar .menu-item[data-id="command-palette"]')).toBeEnabled();
    await page.keyboard.press('Escape');
    await openMenuBarSection(page, 'File');
    await expect(page.locator('ui-menubar .menu-item[data-id="open-repository"]')).toBeEnabled();
  });

  test('menu items carry the keyboard shortcut they are bound to', async ({ page }) => {
    await setupOpenRepository(page);

    // The bar prints each item's CURRENT accelerator (custom rebinds included)
    // next to the label with platform glyphs — ⌘⇧ on macOS, Ctrl+Shift
    // elsewhere — never the portable "CmdOrCtrl" notation.
    const isMac = await page.evaluate(() => navigator.platform.toLowerCase().includes('mac'));
    const fetchAccel = isMac ? '⌘⇧F' : 'Ctrl+Shift+F';
    const toggleLeftAccel = isMac ? '⌘B' : 'Ctrl+B';

    await openMenuBarSection(page, 'Repository');
    await expect(page.locator('ui-menubar .menu-item[data-id="fetch"] .key')).toHaveText(
      fetchAccel
    );
    // Nothing invented for an action with no binding.
    await expect(page.locator('ui-menubar .menu-item[data-id="bisect"] .key')).toHaveCount(0);
    await page.keyboard.press('Escape');

    await openMenuBarSection(page, 'View');
    await expect(
      page.locator('ui-menubar .menu-item[data-id="toggle-left-panel"] .key')
    ).toHaveText(toggleLeftAccel);
  });
});
