import { test, expect } from '@playwright/test';
import { setupOpenRepository } from '../fixtures/tauri-mock';
import { startCommandCapture, findCommand } from '../fixtures/test-helpers';

/**
 * P2b slice 3: file → stage drag in the working-copy pane (the default
 * center mode — no mode switch needed). A Changes row is dragged onto the
 * Staged group; the pane stages the file through the optimistic path (the
 * row moves immediately, the mock's state mutation confirms it on the
 * background reconcile).
 *
 * The drag-source guards (conflicted/staged rows are not sources) and the
 * drop execution are pinned by unit tests (ui-working-copy.test.ts); this
 * spec proves the real-input wiring: dragTo → dragstart payload → group
 * drop handler → stage_files → row lands in Staged.
 */

test.describe('file drag → stage (P2b slice 3)', () => {
  test('dragging a Changes row onto the Staged group stages the file', async ({ page }) => {
    await setupOpenRepository(page);

    const source = page
      .locator('ui-working-copy .wc-file')
      .filter({ hasText: 'src/main.ts' });
    await expect(source).toBeVisible();

    await startCommandCapture(page);

    // The Staged group wrapper is the drop zone; dropping on its label is
    // the canonical gesture.
    const stagedGroup = page.locator('ui-working-copy .wc-group[data-group="staged"]');
    await expect(stagedGroup).toBeVisible();

    await source.dragTo(stagedGroup.locator('.wc-group-label'));

    const calls = await findCommand(page, 'stage_files');
    expect(calls, 'stage_files ran exactly once').toHaveLength(1);
    expect(
      (calls[0].args as { paths?: string[] })?.paths,
      'with the dragged file only',
    ).toEqual(['src/main.ts']);

    // The optimistic flip already moved the row; the reconcile confirms it
    // (the mock's stage_files mutates state, get_status re-reads it).
    const stagedRow = page
      .locator('ui-working-copy .wc-group[data-group="staged"] .wc-file')
      .filter({ hasText: 'src/main.ts' });
    await expect(stagedRow, 'the row landed in Staged').toBeVisible();
  });

  test('dragging a Changes row onto another Changes row stages nothing', async ({ page }) => {
    await setupOpenRepository(page);

    const source = page
      .locator('ui-working-copy .wc-file')
      .filter({ hasText: 'src/main.ts' });
    const other = page
      .locator('ui-working-copy .wc-file')
      .filter({ hasText: 'README.md' });
    await expect(source).toBeVisible();
    await expect(other).toBeVisible();

    await startCommandCapture(page);

    // The Changes group is not a drop zone: no preventDefault, the browser's
    // native no-drop state applies, and no drop event fires.
    await source.dragTo(other);

    expect(await findCommand(page, 'stage_files'), 'no command ran').toHaveLength(0);
    const stillChanges = page
      .locator('ui-working-copy .wc-group[data-group="changes"] .wc-file')
      .filter({ hasText: 'src/main.ts' });
    await expect(stillChanges, 'the row stayed in Changes').toBeVisible();
  });
});