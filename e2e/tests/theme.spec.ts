import { test, expect } from '@playwright/test';
import { setupOpenRepository } from '../fixtures/tauri-mock';

/**
 * Theme-switch regressions (2026-12-17).
 *
 * The Settings dialog has always carried a Theme select (Dark/Light/System),
 * but the retired themeService (gitcraft-theme key) ran at startup AFTER the
 * settings store rehydrated and clobbered <html data-theme> with light on
 * EVERY launch — so a stored choice reset on restart and the control looked
 * broken. The store is now the single source of truth; these tests pin both
 * halves of the contract: the startup path is not overwritten, and the select
 * round-trips through localStorage.
 */

/** Open Settings with the keyboard shortcut — works without a repository. */
async function openSettings(page: import('@playwright/test').Page): Promise<void> {
  await page.keyboard.press('Meta+,');
  await expect(page.locator('ui-settings-dialog')).toBeVisible();
}

test.describe('Theme switching', () => {
  test('a fresh install starts dark and nothing overwrites it at startup', async ({
    page,
  }) => {
    // No persisted settings: the settings store default (dark) must reach
    // <html> before first paint.
    await page.goto('/');
    await page.waitForLoadState('domcontentloaded');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  });

  test('the theme select applies immediately and survives a restart', async ({
    page,
  }) => {
    await setupOpenRepository(page);
    await openSettings(page);

    const select = page.locator('ui-settings-dialog #theme-select');
    await expect(select).toHaveValue('dark');

    await select.selectOption('light');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

    await page.keyboard.press('Escape');
    await page.reload();
    await page.waitForLoadState('domcontentloaded');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

    await openSettings(page);
    await expect(select).toHaveValue('light');
  });
});