import { test, expect } from '@playwright/test';
import { setupTauriMocks, initializeRepositoryStore, setupOpenRepository } from '../fixtures/tauri-mock';

/**
 * Panel-layout regressions for the windowed-mode squash.
 *
 * Persisted panel widths are pixel values captured on large screens
 * (gn-left-panel-width, gn-detail-dock-width). When the app opens in a
 * smaller window — un-maximizing a maximized session, a laptop monitor —
 * the three columns' stored widths overflow .main-content and flex-shrink
 * spreads the overflow across them. The detail dock has a 240px floor and
 * the center column a 400px floor, but the left panel had NO floor at all:
 * with the real-world stored pair (343 left + 1858 dock) a 1280px window
 * squashed it to ~137px — far below its own 200px drag floor — truncating
 * branch/tag text to unreadability.
 *
 * The fix (.left-panel min-width: 200px) makes the overflow land on the
 * dock first; these tests pin the resulting invariant: no column renders
 * below its own drag floor. jsdom does no layout, so this mechanism can
 * only be verified in a real browser.
 */

/** Open a repository with the user's real-world wide-screen stored widths. */
async function openRepositoryWithWideStoredWidths(
  page: import('@playwright/test').Page
): Promise<void> {
  await setupTauriMocks(page);
  // Seed BEFORE any app script runs: the shell reads both widths in field
  // initializers at construction, so writing them after load is too late.
  // These are the real values from a 2560px maximized session.
  await page.addInitScript(() => {
    localStorage.setItem('gn-left-panel-width', '343');
    localStorage.setItem('gn-detail-dock-width', '1858');
  });
  await page.goto('/');
  await page.waitForLoadState('domcontentloaded');
  await expect(page.locator('ui-welcome')).toBeVisible();
  await initializeRepositoryStore(page);
}

test.describe('Panel layout — windowed mode with wide-screen stored widths', () => {
  test('the left panel keeps its 200px drag floor when the stored dock width overflows', async ({
    page,
  }) => {
    await openRepositoryWithWideStoredWidths(page);
    // 1280px is the Tauri default window width (and the Desktop Chrome
    // default viewport): 343 + 400 + 1858 + handles > 1280, so something
    // must give — it must NOT be the left panel.
    await page.setViewportSize({ width: 1280, height: 800 });

    // The dialog's own .left-panel div is mounted inside ui-shell too, so
    // target the aside that is .main-content's direct child (the shell's
    // only aside; the CSS engine pierces shadow roots for both).
    const leftPanel = page.locator('ui-shell .main-content > aside');
    await expect(leftPanel).toBeVisible();
    await expect
      .poll(async () => (await leftPanel.boundingBox())?.width ?? -1, {
        message: 'left panel width settles at or above its 200px drag floor',
      })
      .toBeGreaterThanOrEqual(200);

    // The overflow lands on the detail dock, which keeps its own 240px floor.
    const dock = page.locator('ui-shell .main-content > ui-right-pane');
    await expect(dock).toBeVisible();
    const dockBox = await dock.boundingBox();
    expect(dockBox).not.toBeNull();
    expect(dockBox!.width).toBeGreaterThanOrEqual(240);
  });

  test('the center column keeps its 400px floor under the same pressure', async ({ page }) => {
    await openRepositoryWithWideStoredWidths(page);
    await page.setViewportSize({ width: 1280, height: 800 });

    const center = page.locator('ui-shell .center-panel');
    await expect(center).toBeVisible();
    await expect
      .poll(async () => (await center.boundingBox())?.width ?? -1, {
        message: 'center column width settles at or above its 400px floor',
      })
      .toBeGreaterThanOrEqual(400);
  });

  test('widening the window scales the columns proportionally, not just the commit column', async ({
    page,
  }) => {
    // The proportional-resize model (2026-12-17): every user-set column
    // follows the window factor, so the commit column no longer swallows the
    // whole widening (the old flex:1-center behavior the user's Tower
    // comparison flagged). Dock stored small so the widening is not clamped.
    await setupTauriMocks(page);
    await page.addInitScript(() => {
      localStorage.setItem('gn-left-panel-width', '343');
      localStorage.setItem('gn-detail-dock-width', '360');
    });
    await page.goto('/');
    await page.waitForLoadState('domcontentloaded');
    await expect(page.locator('ui-welcome')).toBeVisible();
    await initializeRepositoryStore(page);
    await page.setViewportSize({ width: 1280, height: 800 });

    const left = page.locator('ui-shell .main-content > aside');
    const center = page.locator('ui-shell .center-panel');
    const dock = page.locator('ui-shell .main-content > ui-right-pane');
    await expect(left).toBeVisible();
    await expect(center).toBeVisible();
    await expect(dock).toBeVisible();
    const before = {
      left: (await left.boundingBox())!.width,
      center: (await center.boundingBox())!.width,
      dock: (await dock.boundingBox())!.width,
    };

    await page.setViewportSize({ width: 1580, height: 800 }); // factor 1.234
    await expect
      .poll(
        async () => {
          const l = (await left.boundingBox())!.width;
          const c = (await center.boundingBox())!.width;
          const d = (await dock.boundingBox())!.width;
          // Every column grows; the commit column takes at most half of the
          // +300px (proportional, not the old all-to-center behavior).
          return (
            l - before.left >= 40 &&
            d - before.dock >= 40 &&
            c - before.center <= 150
          );
        },
        { message: 'all columns scale proportionally on widening' }
      )
      .toBe(true);
  });

  test('the dock divider drags the stable center column in working mode', async ({
    page,
  }) => {
    await setupOpenRepository(page);
    await page.setViewportSize({ width: 1280, height: 800 });

    const center = page.locator('ui-shell .center-panel');
    const dock = page.locator('ui-shell .main-content > ui-right-pane');
    await expect(center).toBeVisible();
    await expect(dock).toBeVisible();
    const beforeCenter = (await center.boundingBox())!.width;
    const beforeDock = (await dock.boundingBox())!.width;

    const divider = page.locator('ui-shell [title="Resize detail pane"]');
    const box = (await divider.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 120, box.y + box.height / 2, {
      steps: 5,
    });
    await page.mouse.up();

    await expect
      .poll(
        async () => {
          const c = (await center.boundingBox())!.width;
          const d = (await dock.boundingBox())!.width;
          // Rightward drag hands space to the center; the remainder column
          // yields by the same amount (no flex-grow snap-back).
          return c - beforeCenter >= 80 && d - beforeDock <= -60;
        },
        { message: 'center grows by the drag delta while the dock yields' }
      )
      .toBe(true);
    const stored = await page.evaluate(() =>
      localStorage.getItem('gn-center-panel-width')
    );
    expect(stored).not.toBeNull();
  });
});