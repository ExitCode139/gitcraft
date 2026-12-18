import { test, expect } from '@playwright/test';
import { setupOpenRepository } from '../fixtures/tauri-mock';
import { startCommandCapture, findCommand } from '../fixtures/test-helpers';

/**
 * P2b slice 4: stash → HEAD-branch apply drag, end-to-end through the REAL
 * shell. In the stashes center mode a stash row is dragged onto the HEAD
 * branch row; the branch list dispatches 'stash-apply-request', the shell
 * relays it to the stash panel's applyStashFromDrag, and the panel runs the
 * apply flow (oid-resolved index → apply_stash).
 *
 * The drop-target logic (HEAD-only guard, busy refusal, wire-first parse) is
 * pinned by unit tests (ui-branch-list-stash-drop.test.ts) and the apply flow
 * by ui-stash-list.test.ts; this spec proves the cross-component WIRING:
 * drag source → service → drop target → shell relay → apply_stash.
 */

const DRAG_STASHES = [
  { index: 0, message: 'WIP on main: abc123 drag-me', oid: 'stash-oid-0' },
  { index: 1, message: 'WIP on feature: def456', oid: 'stash-oid-1' },
];

/** Switch the center pane to the stashes view (same channel as enterGraphMode). */
async function enterStashesMode(page: import('@playwright/test').Page): Promise<void> {
  const sidebar = page.locator('ui-sidebar');
  await sidebar.evaluate((el) => {
    el.dispatchEvent(
      new CustomEvent('mode-change', { detail: 'stashes', bubbles: true, composed: true }),
    );
  });
}

test.describe('stash drag → branch apply (P2b slice 4)', () => {
  test('dropping a stash row on the HEAD branch row applies the stash', async ({ page }) => {
    await setupOpenRepository(page, { stashes: DRAG_STASHES });
    await enterStashesMode(page);

    const source = page
      .locator('ui-stash-list .stash-item')
      .filter({ hasText: 'drag-me' });
    await expect(source).toBeVisible();

    // HEAD row = the branch-item carrying the active class (isHead).
    const headRow = page.locator('ui-branch-list .branch-item.active').first();
    await expect(headRow).toContainText('main');

    await startCommandCapture(page);
    await source.dragTo(headRow);

    const applies = await findCommand(page, 'apply_stash');
    expect(applies, 'apply_stash ran exactly once').toHaveLength(1);
    expect(
      (applies[0].args as { index?: number; dropAfter?: boolean })?.index,
      'with the oid-resolved index of the dragged stash',
    ).toBe(0);

    // The panel reports success through the shared toast channel.
    await expect(page.locator('.toast').filter({ hasText: 'Stash applied' })).toBeVisible();
  });

  test('dropping a stash row on a non-HEAD branch row applies nothing', async ({ page }) => {
    await setupOpenRepository(page, { stashes: DRAG_STASHES });
    await enterStashesMode(page);

    const source = page
      .locator('ui-stash-list .stash-item')
      .filter({ hasText: 'drag-me' });
    await expect(source).toBeVisible();

    // S4-R6: non-HEAD rows never preventDefault — the browser's native
    // no-drop state applies and no drop fires.
    const otherRow = page
      .locator('ui-branch-list .branch-item')
      .filter({ hasText: 'feature/test' });
    await expect(otherRow).toBeVisible();

    await startCommandCapture(page);
    await source.dragTo(otherRow);

    expect(await findCommand(page, 'apply_stash'), 'no command ran').toHaveLength(0);
    await expect(
      page.locator('.toast').filter({ hasText: 'Stash applied' }),
      'and no success toast appeared',
    ).toHaveCount(0);
  });
});