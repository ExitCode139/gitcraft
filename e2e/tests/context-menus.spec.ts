import { test, expect } from '@playwright/test';
import { setupOpenRepository, defaultMockData } from '../fixtures/tauri-mock';
import {
  startCommandCapture,
  findCommand,
  injectCommandError,
  injectCommandMock,
  autoConfirmDialogs,
  startCommandCaptureWithMocks,
} from '../fixtures/test-helpers';

// ---------------------------------------------------------------------------
// Commit / ref context menus — RETIRED with the tower rewrite.
// ---------------------------------------------------------------------------
//
// The old canvas dispatched `commit-context-menu` / `ref-context-menu` on a
// right-click and ui-shell rendered the menu. The tower DOM commit list has no
// context-menu gesture: those bindings were removed from ui-shell in the tower
// commit-list work (e630ac2), and ui-shell's design comment records the exclusion
// ("minus the gestures the DOM list does not have (context menus, branch
// checkout, zoom/export)"). Every suite in this file that opened that menu via
// the old canvas right-click gesture is retired with this migration:
// "Commit Context Menu", "Context Menus - repository switch" (which also
// pinned `ui-toolbar .tab`, retired into the toolbar repo-chip dropdown —
// re-pinning "a context menu closes on a repo-tab switch", incl. the sidebar
// branch list's own menu, belongs to that rework), "Context Menu Actions",
// "Commit Context Menu - Specific Items", and "Context Menus - Error
// Scenarios". The sidebar branch list keeps its own context menu; the
// operation-banner suite below is unrelated to context menus.

test.describe('Operation Banner', () => {
  test('should show operation banner when repo is in cherry-pick state', async ({ page }) => {
    // Setup with cherry-pick state
    await setupOpenRepository(page, {
      repository: {
        ...defaultMockData.repository,
        state: 'cherrypick',
      },
    });

    // Operation banner should be visible
    const banner = page.locator('.operation-banner');
    await expect(banner).toBeVisible();

    // Should show cherry-pick text
    await expect(banner).toContainText('Cherry-pick in progress');

    // Should have abort button
    const abortBtn = banner.locator('.operation-abort-btn');
    await expect(abortBtn).toBeVisible();
    await expect(abortBtn).toContainText('Abort');
  });

  test('should show operation banner when repo is in merge state', async ({ page }) => {
    await setupOpenRepository(page, {
      repository: {
        ...defaultMockData.repository,
        state: 'merge',
      },
    });

    const banner = page.locator('.operation-banner');
    await expect(banner).toBeVisible();
    await expect(banner).toContainText('Merge in progress');
  });

  test('should show operation banner when repo is in rebase state', async ({ page }) => {
    await setupOpenRepository(page, {
      repository: {
        ...defaultMockData.repository,
        state: 'rebase',
      },
    });

    const banner = page.locator('.operation-banner');
    await expect(banner).toBeVisible();
    await expect(banner).toContainText('Rebase in progress');
  });

  test('should show operation banner when repo is in revert state', async ({ page }) => {
    await setupOpenRepository(page, {
      repository: {
        ...defaultMockData.repository,
        state: 'revert',
      },
    });

    const banner = page.locator('.operation-banner');
    await expect(banner).toBeVisible();
    await expect(banner).toContainText('Revert in progress');
  });

  test('should not show operation banner when repo is clean', async ({ page }) => {
    await setupOpenRepository(page, {
      repository: {
        ...defaultMockData.repository,
        state: 'clean',
      },
    });

    const banner = page.locator('.operation-banner');
    await expect(banner).not.toBeVisible();
  });

  test('should have correct styling for cherry-pick banner', async ({ page }) => {
    await setupOpenRepository(page, {
      repository: {
        ...defaultMockData.repository,
        state: 'cherrypick',
      },
    });

    const banner = page.locator('.operation-banner');
    await expect(banner).toHaveClass(/cherrypick/);
  });

  test('clicking abort should show success toast', async ({ page }) => {
    await setupOpenRepository(page, {
      repository: {
        ...defaultMockData.repository,
        state: 'cherrypick',
      },
    });

    // Aborting discards every conflict resolution, so it is gated by a confirm.
    await autoConfirmDialogs(page);

    const banner = page.locator('.operation-banner');
    await expect(banner).toBeVisible();
    await expect(banner).toContainText('Cherry-pick in progress');

    const abortBtn = page.locator('.operation-abort-btn');
    await expect(abortBtn).toBeEnabled();

    await abortBtn.click();

    // After abort, a success toast should appear confirming the operation was aborted
    const successToast = page.locator('.toast').first();
    await expect(successToast).toBeVisible({ timeout: 5000 });
    await expect(successToast).toContainText(/Aborted|abort/i);
  });

  test('no Abort button for states that have no abort command', async ({ page }) => {
    // The banner used to render Abort for every non-clean state, so during a
    // bisect it was a permanent dead end — clicking it could only ever produce
    // "Cannot abort operation: bisect".
    await setupOpenRepository(page, {
      repository: {
        ...defaultMockData.repository,
        state: 'bisect',
      },
    });

    await expect(page.locator('.operation-banner')).toBeVisible();
    await expect(page.locator('.operation-abort-btn')).toHaveCount(0);
  });

  test('declining the abort confirm does not abort', async ({ page }) => {
    await setupOpenRepository(page, {
      repository: {
        ...defaultMockData.repository,
        state: 'cherrypick',
      },
    });
    await startCommandCapture(page);

    // Decline: plugin-dialog treats any non-OK label as "cancel".
    await injectCommandMock(page, { 'plugin:dialog|message': 'Cancel' });

    const abortBtn = page.locator('.operation-abort-btn');
    await expect(abortBtn).toBeEnabled();
    await abortBtn.click();

    await expect(page.locator('.operation-banner')).toBeVisible();
    expect(await findCommand(page, 'abort_cherry_pick')).toHaveLength(0);
  });

  // The backend's empty-pick error tells the user to "Skip or abort"; these pin
  // the Skip half of that promise on the banner.
  test('cherry-pick banner offers Skip and runs skip_cherry_pick without a confirm when nothing is conflicted', async ({ page }) => {
    await setupOpenRepository(page, {
      repository: {
        ...defaultMockData.repository,
        state: 'cherrypick',
      },
      status: { staged: [], unstaged: [] },
    });
    await startCommandCaptureWithMocks(page, { skip_cherry_pick: null });

    const skipBtn = page.locator('.operation-skip-btn');
    await expect(skipBtn).toBeVisible();
    await expect(skipBtn).toBeEnabled();

    // No autoConfirmDialogs: an empty stop has no resolution work to lose, so
    // Skip must not be gated behind a confirm the user would have to decline.
    await skipBtn.click();

    const toast = page.locator('.toast').first();
    await expect(toast).toBeVisible({ timeout: 5000 });
    // The repository state is git's own token, `cherrypick`. The banner right
    // beside this toast says "Cherry-pick in progress", so the toast must not
    // be the one place the app spells it differently.
    await expect(toast).toContainText('Skipped cherry-pick');

    const calls = await findCommand(page, 'skip_cherry_pick');
    expect(calls).toHaveLength(1);
    expect(calls[0].args).toEqual({ path: defaultMockData.repository.path });
  });

  test('revert banner offers Skip and runs skip_revert', async ({ page }) => {
    await setupOpenRepository(page, {
      repository: {
        ...defaultMockData.repository,
        state: 'revert',
      },
      status: { staged: [], unstaged: [] },
    });
    await startCommandCaptureWithMocks(page, { skip_revert: null });

    const skipBtn = page.locator('.operation-skip-btn');
    await expect(skipBtn).toBeVisible();
    await skipBtn.click();

    await expect(page.locator('.toast').first()).toContainText(/Skipped/i);
    expect(await findCommand(page, 'skip_revert')).toHaveLength(1);
  });

  test('no Skip button for states that have no skip command', async ({ page }) => {
    // Only cherry-pick and revert have a skip wired to this control. Rendering
    // it for merge/rebase/bisect would be a dead button.
    for (const state of ['merge', 'rebase', 'bisect']) {
      await setupOpenRepository(page, {
        repository: { ...defaultMockData.repository, state },
      });
      await expect(page.locator('.operation-banner')).toBeVisible();
      await expect(page.locator('.operation-skip-btn')).toHaveCount(0);
    }
  });

  test('a failed skip shows an error toast and leaves the banner up', async ({ page }) => {
    await setupOpenRepository(page, {
      repository: {
        ...defaultMockData.repository,
        state: 'cherrypick',
      },      status: { staged: [], unstaged: [] },
    });
    await startCommandCapture(page);
    await injectCommandError(page, 'skip_cherry_pick', 'Repository is busy');

    await page.locator('.operation-skip-btn').click();

    const errorToast = page.locator('.toast.error').first();
    await expect(errorToast).toBeVisible({ timeout: 5000 });
    await expect(errorToast).toContainText('Repository is busy');
    await expect(page.locator('.operation-banner')).toBeVisible();
  });

  test('skipping with conflicted files asks for confirmation first', async ({ page }) => {
    // With conflicts on disk there IS resolution work the skip discards, so it
    // is gated exactly like Abort.
    await setupOpenRepository(page, {
      repository: {
        ...defaultMockData.repository,
        state: 'cherrypick',
      },
      status: {
        staged: [],
        unstaged: [
          { path: 'CONFLICT.md', status: 'conflicted', isStaged: false, isConflicted: true },
        ],
      },
    });
    await startCommandCapture(page);

    // Decline: plugin-dialog treats any non-OK label as "cancel".
    await injectCommandMock(page, { 'plugin:dialog|message': 'Cancel' });
    await page.locator('.operation-skip-btn').click();
    await expect(page.locator('.operation-banner')).toBeVisible();
    expect(await findCommand(page, 'skip_cherry_pick')).toHaveLength(0);

    // Accept: the skip runs.
    await autoConfirmDialogs(page);
    await page.locator('.operation-skip-btn').click();
    await expect(page.locator('.toast').first()).toContainText('Skipped cherry-pick');
    expect(await findCommand(page, 'skip_cherry_pick')).toHaveLength(1);

    // The prompt itself reads as prose too, not as the raw state token.
    const prompts = await findCommand(page, 'plugin:dialog|message');
    expect(prompts.length).toBeGreaterThan(0);
    expect(JSON.stringify(prompts[0].args)).toContain('cherry-pick');
    expect(JSON.stringify(prompts[0].args)).not.toContain('cherrypick');
  });

  test('should show Resolve Conflicts button for cherry-pick state', async ({ page }) => {
    await setupOpenRepository(page, {
      repository: {
        ...defaultMockData.repository,
        state: 'cherrypick',
      },
    });

    const banner = page.locator('.operation-banner');
    await expect(banner).toBeVisible();

    // Should have Resolve Conflicts button
    const resolveBtn = banner.locator('.operation-btn-primary');
    await expect(resolveBtn).toBeVisible();
    await expect(resolveBtn).toContainText('Resolve Conflicts');
  });

  test('should show Resolve Conflicts button for merge state', async ({ page }) => {
    await setupOpenRepository(page, {
      repository: {
        ...defaultMockData.repository,
        state: 'merge',
      },
    });

    const banner = page.locator('.operation-banner');
    const resolveBtn = banner.locator('.operation-btn-primary');
    await expect(resolveBtn).toBeVisible();
    await expect(resolveBtn).toContainText('Resolve Conflicts');
  });

  test('should show Resolve Conflicts button for rebase state', async ({ page }) => {
    await setupOpenRepository(page, {
      repository: {
        ...defaultMockData.repository,
        state: 'rebase',
      },
    });

    const banner = page.locator('.operation-banner');
    const resolveBtn = banner.locator('.operation-btn-primary');
    await expect(resolveBtn).toBeVisible();
    await expect(resolveBtn).toContainText('Resolve Conflicts');
  });

  test('should show Resolve Conflicts button for revert state', async ({ page }) => {
    await setupOpenRepository(page, {
      repository: {
        ...defaultMockData.repository,
        state: 'revert',
      },
    });

    const banner = page.locator('.operation-banner');
    const resolveBtn = banner.locator('.operation-btn-primary');
    await expect(resolveBtn).toBeVisible();
    await expect(resolveBtn).toContainText('Resolve Conflicts');
  });

  test('Resolve Conflicts button should open conflict resolution dialog', async ({ page }) => {
    await setupOpenRepository(page, {
      repository: {
        ...defaultMockData.repository,
        state: 'cherrypick',
      },
    });

    const resolveBtn = page.locator('.operation-btn-primary');
    await resolveBtn.click();

    // Conflict resolution dialog should be visible
    const conflictDialog = page.locator('ui-conflict-resolution-dialog[open]');
    await expect(conflictDialog).toBeVisible();
  });
});

// ---------------------------------------------------------------------------
// The "Context Menu Actions", "Commit Context Menu - Specific Items", and
// "Context Menus - Error Scenarios" suites that followed this point were also
// retired with the tower rewrite: every one of them opened the commit context
// menu via the old canvas right-click gesture (rightClickOnCommitRow), which
// the DOM commit list does not have.
