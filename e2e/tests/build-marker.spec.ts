import { test, expect } from '@playwright/test';

/**
 * The window title carries the build marker (spec 2026-12-21-build-marker).
 *
 * The e2e dev server generates the marker at predev time, so the title shows
 * the real version + sub-version. The regex tolerates the dirty flag and the
 * "(dev)" suffix that this context always carries.
 */
test('the window title carries the build marker', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('ui-shell', { timeout: 15000 });
  await expect(page).toHaveTitle(
    /^GitCraft \d+\.\d+\.\d+\+\d+\.g[0-9a-f]+(\.dirty)?( · \d{4}-\d{2}-\d{2} \d{2}:\d{2})?( \(dev\))?$/
  );
});