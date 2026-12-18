import { test, expect } from '@playwright/test';
import { setupOpenRepository } from '../fixtures/tauri-mock';
import { startCommandCapture, findCommand, enterGraphMode } from '../fixtures/test-helpers';

/**
 * P2b slice 1: commit → HEAD-branch cherry-pick drag, end-to-end through the
 * REAL shell. A commit row in the tower list (graph mode) is dragged onto the
 * HEAD branch row in the sidebar; the branch list dispatches
 * 'cherry-pick-request' and the shell opens the cherry-pick dialog with the
 * carried commit. Executing from the dialog invokes the backend's
 * `cherry_pick` command.
 *
 * The drop-target logic itself (HEAD-only guard, payload parsing, lock
 * refusal) is pinned by unit tests (ui-branch-list-commit-drop.test.ts); this
 * spec proves the cross-component WIRING: drag source → service → drop
 * target → shell binding → dialog → command.
 */

test.describe('cherry-pick drag (P2b slice 1)', () => {
  test('dropping a commit on the HEAD branch row opens the dialog and cherry-picks', async ({ page }) => {
    await setupOpenRepository(page);
    await enterGraphMode(page);

    const commitRow = page
      .locator('ui-commit-list .commit-row')
      .filter({ hasText: 'Initial commit' });
    await expect(commitRow, 'the graph shows the commit row').toBeVisible();

    // HEAD row = the branch-item carrying the active class (isHead).
    const headRow = page.locator('ui-branch-list .branch-item.active').first();
    await expect(headRow).toContainText('main');

    await commitRow.dragTo(headRow);

    const dialog = page.locator('ui-cherry-pick-dialog');
    await expect(dialog.locator('ui-modal[open]')).toBeVisible();
    await expect(dialog.locator('.commit-message')).toContainText('Initial commit');
    await expect(dialog.locator('.target-branch')).toContainText('main');

    await startCommandCapture(page);
    await dialog.locator('button.btn-primary').click();
    const picks = await findCommand(page, 'cherry_pick');
    expect(picks, 'the backend command ran exactly once').toHaveLength(1);
    expect(
      (picks[0].args as { commitOid?: string })?.commitOid,
      'with the oid of the dragged commit',
    ).toBe('abc123def456');
  });

  test('dropping a commit on a non-HEAD branch row is refused', async ({ page }) => {
    await setupOpenRepository(page);
    await enterGraphMode(page);

    const commitRow = page
      .locator('ui-commit-list .commit-row')
      .filter({ hasText: 'Add feature' });
    await expect(commitRow).toBeVisible();

    // Q1 ruling: non-HEAD rows never preventDefault, so the browser's native
    // no-drop state applies and no drop fires.
    const otherRow = page
      .locator('ui-branch-list .branch-item')
      .filter({ hasText: 'feature/test' });
    await expect(otherRow).toBeVisible();

    await startCommandCapture(page);
    await commitRow.dragTo(otherRow);

    await expect(
      page.locator('ui-cherry-pick-dialog ui-modal[open]'),
      'the dialog never opened',
    ).toHaveCount(0);
    expect(await findCommand(page, 'cherry_pick'), 'no command ran').toHaveLength(0);
  });

  test('divider drag does not start a row drag', async ({ page }) => {
    await setupOpenRepository(page);
    await enterGraphMode(page);

    // Instrument every rendered commit row: a dragstart landing on one during
    // a divider sweep would mean the divider's pointer handling leaked into
    // the drag source (or vice versa). Rows are virtualized, but this test
    // never scrolls, so the initially rendered rows are the whole surface.
    await page.evaluate(() => {
      const w = window as unknown as { __COMMIT_DRAGSTARTS__?: number };
      w.__COMMIT_DRAGSTARTS__ = 0;
      const shell = document.querySelector('ui-shell') as HTMLElement | null;
      const list = shell?.shadowRoot?.querySelector('ui-commit-list') as HTMLElement | null;
      list?.shadowRoot?.querySelectorAll('.commit-row').forEach((row) => {
        row.addEventListener('dragstart', () => {
          w.__COMMIT_DRAGSTARTS__ = (w.__COMMIT_DRAGSTARTS__ ?? 0) + 1;
        });
      });
    });

    const divider = page.locator('ui-shell [title="Resize detail pane"]');
    await expect(divider).toBeVisible();
    const box = (await divider.boundingBox())!;
    const rowBox = (await page.locator('ui-commit-list .commit-row').first().boundingBox())!;

    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    // Sweep across the commit list while "resizing": the browser only starts a
    // native drag from a mousedown that began ON the draggable element, so a
    // correct divider never arms the row drag.
    await page.mouse.move(rowBox.x + rowBox.width / 2, rowBox.y + rowBox.height / 2, {
      steps: 8,
    });
    await page.mouse.up();

    const fired = await page.evaluate(
      () => (window as unknown as { __COMMIT_DRAGSTARTS__?: number }).__COMMIT_DRAGSTARTS__ ?? -1,
    );
    expect(fired, 'no dragstart landed on a commit row').toBe(0);
    await expect(
      page.locator('ui-cherry-pick-dialog ui-modal[open]'),
      'and no dialog opened',
    ).toHaveCount(0);
  });
});