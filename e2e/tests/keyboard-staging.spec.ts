import { test, expect } from '@playwright/test';
import { setupOpenRepository, withModifiedFiles } from '../fixtures/tauri-mock';
import {
  startCommandCapture,
  findCommand,
  injectCommandMock,
} from '../fixtures/test-helpers';

/**
 * P3-b: selection-aware staging and the F6 focus cycle, end to end.
 *
 * The unit matrix pins the semantics (ui-working-copy.test.ts keyboard
 * staging, ui-diff-view.test.ts hunk keys, keyboard.service.test.ts
 * focus-cycle registration); this spec proves the user-facing chain: real
 * key events, the real shell, the real dock.
 */

/** The innermost focused element chain, shadow roots unwrapped. */
function focusChain(page: import('@playwright/test').Page): Promise<string[]> {
  return page.evaluate(() => {
    const chain: string[] = [];
    let el = document.activeElement as
      | (Element & { shadowRoot?: ShadowRoot })
      | null;
    while (el) {
      chain.push(el.tagName);
      const inner = el.shadowRoot?.activeElement as typeof el | undefined;
      if (!inner || inner === el) break;
      el = inner;
    }
    return chain;
  });
}

test.describe('keyboard staging (P3-b)', () => {
  test('ArrowDown + s stages only the selected row', async ({ page }) => {
    await setupOpenRepository(
      page,
      withModifiedFiles([
        { path: 'a.txt', status: 'modified', isStaged: false, isConflicted: false },
        { path: 'b.txt', status: 'modified', isStaged: false, isConflicted: false },
      ]),
    );

    const firstRow = page.locator('ui-working-copy .wc-file').first();
    await expect(firstRow, 'the Changes rows are visible').toBeVisible();
    await firstRow.focus();
    await startCommandCapture(page);

    // The first ArrowDown selects the first row (no selection yet).
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('s');

    const stages = await findCommand(page, 'stage_files');
    expect(stages, 'stage_files ran once').toHaveLength(1);
    expect((stages[0].args as { paths?: string[] }).paths).toEqual(['a.txt']);

    // The optimistic flip moved only the selected row.
    await expect(
      page
        .locator('ui-working-copy .wc-group[data-group="staged"] .wc-file')
        .first(),
      'a.txt landed in Staged',
    ).toBeVisible();
  });

  test('s with diff focus stages the current hunk', async ({ page }) => {
    await setupOpenRepository(
      page,
      withModifiedFiles([
        { path: 'src/app.ts', status: 'modified', isStaged: false, isConflicted: false },
      ]),
    );
    await injectCommandMock(page, {
      get_file_diff: {
        path: 'src/app.ts',
        oldPath: null,
        status: 'modified',
        hunks: [
          {
            header: '@@ -1,5 +1,6 @@',
            oldStart: 1,
            oldLines: 5,
            newStart: 1,
            newLines: 6,
            lines: [
              { content: 'const old = true;', origin: 'context', oldLineNo: 1, newLineNo: 1 },
              { content: 'const stale = false;', origin: 'deletion', oldLineNo: 2, newLineNo: null },
              { content: 'const fresh = true;', origin: 'addition', oldLineNo: null, newLineNo: 2 },
            ],
          },
        ],
        isBinary: false,
        isImage: false,
        imageType: null,
        additions: 1,
        deletions: 1,
      },
    });

    // A row click routes through wc-file-selected to the detail dock.
    await page
      .locator('ui-working-copy .wc-group[data-group="changes"] .wc-file')
      .first()
      .click();
    const diffView = page.locator('ui-right-pane ui-diff-view');
    await expect(diffView, 'the dock opened the diff').toBeVisible({ timeout: 5000 });
    await expect(
      diffView.locator('.line.code-deletion').first(),
      'the hunk rendered',
    ).toBeVisible();

    // ui-diff-view carries tabindex=0, so the real focus() + key press go
    // through the component's own listener (the service carve-out keeps s
    // local while focus is inside).
    await diffView.focus();
    await startCommandCapture(page);
    await page.keyboard.press('s');

    const stages = await findCommand(page, 'stage_hunk');
    expect(stages, 'stage_hunk ran once').toHaveLength(1);
    const patch = ((stages[0].args as { patch?: string })?.patch) ?? '';
    expect(patch).toContain('const stale = false;');
  });

  test('F6 cycles focus between the center pane and the dock', async ({ page }) => {
    await setupOpenRepository(page);

    const chain = await focusChain(page);
    expect(chain, 'nothing in the panes focused at rest').not.toContain('UI-WORKING-COPY');
    expect(chain, 'and not the dock either').not.toContain('UI-RIGHT-PANE');

    await page.keyboard.press('F6');
    let after = await focusChain(page);
    expect(
      after,
      'the first press lands on the center list (its first row)',
    ).toContain('UI-WORKING-COPY');

    await page.keyboard.press('F6');
    after = await focusChain(page);
    expect(after, 'the second press moves to the dock').toContain('UI-RIGHT-PANE');

    await page.keyboard.press('F6');
    after = await focusChain(page);
    expect(
      after,
      'the third press returns to the center',
    ).toContain('UI-WORKING-COPY');
  });
});