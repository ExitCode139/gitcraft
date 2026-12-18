import { test, expect } from '@playwright/test';
import { setupOpenRepository } from '../fixtures/tauri-mock';
import { startCommandCapture, findCommand } from '../fixtures/test-helpers';

/**
 * P3-a K7: e2e coverage for the keyboard layer — the s/u happy paths that
 * only had a behind-modal negative test before, and the three new bindings
 * (Ctrl+Shift+T tag dialog, Ctrl+Shift+B prefilled switch-branch palette,
 * Ctrl+B left-panel toggle). Real key events through the real shell.
 *
 * The service-level semantics (hashing, guards, rebind persistence) are
 * pinned by keyboard.service.test.ts; the wiring by
 * app-shell-keyboard-p3a.test.ts; this spec proves the user-facing chain.
 */

test.describe('keyboard P3-a bindings (e2e)', () => {
  test('pressing s stages all changes from the keyboard', async ({ page }) => {
    await setupOpenRepository(page);

    // The working-copy pane is the landing mode; the Changes rows are visible.
    await expect(
      page.locator('ui-working-copy .wc-group[data-group="changes"] .wc-file').first(),
    ).toBeVisible();

    await startCommandCapture(page);
    await page.keyboard.press('s');

    const stages = await findCommand(page, 'stage_files');
    expect(stages, 'stage_files ran exactly once').toHaveLength(1);

    // The optimistic flip already moved the row.
    await expect(
      page
        .locator('ui-working-copy .wc-group[data-group="staged"] .wc-file')
        .first(),
      'a file landed in Staged',
    ).toBeVisible();
  });

  test('pressing u unstages everything back', async ({ page }) => {
    await setupOpenRepository(page);

    // Stage first via the button path so there is something to unstage.
    await startCommandCapture(page);
    const stageButton = page
      .locator('ui-working-copy button')
      .filter({ hasText: /stage all/i })
      .first();
    if (await stageButton.isVisible()) {
      await stageButton.click();
    } else {
      await page.keyboard.press('s');
    }

    await page.keyboard.press('u');
    const unstages = await findCommand(page, 'unstage_files');
    expect(unstages.length, 'unstage_files ran at least once').toBeGreaterThan(0);
  });

  test('Ctrl+Shift+T opens the create-tag dialog', async ({ page }) => {
    await setupOpenRepository(page);

    await page.keyboard.press('Control+Shift+T');

    await expect(
      page.locator('ui-create-tag-dialog ui-modal[open]'),
      'the tag dialog opened',
    ).toBeVisible();
  });

  test('Ctrl+Shift+B opens the palette prefilled for branch switching', async ({ page }) => {
    await setupOpenRepository(page);

    await page.keyboard.press('Control+Shift+B');

    const palette = page.locator('ui-command-palette[open]');
    await expect(palette, 'the palette opened').toBeVisible();
    await expect(
      palette.locator('.search-input'),
      'prefilled with the switch-branch query',
    ).toHaveValue('Switch to ');
  });

  test('Ctrl+B toggles the left panel', async ({ page }) => {
    await setupOpenRepository(page);

    // Two .left-panel nodes exist in the pierced tree; the shell's is first.
    const leftPanel = page.locator('.left-panel').first();
    await expect(leftPanel).toBeVisible();
    await expect(leftPanel, 'starts visible').not.toHaveClass(/hidden/);

    await page.keyboard.press('Control+b');
    await expect(leftPanel, 'hides on Ctrl+B').toHaveClass(/hidden/);

    await page.keyboard.press('Control+b');
    await expect(leftPanel, 'and shows again').not.toHaveClass(/hidden/);
  });
});