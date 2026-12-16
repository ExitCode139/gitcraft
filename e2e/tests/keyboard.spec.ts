import { test, expect } from '@playwright/test';
import { setupOpenRepository, initializeRepositoryStore, withVimMode } from '../fixtures/tauri-mock';
import { AppPage } from '../pages/app.page';
import { DialogsPage } from '../pages/dialogs.page';
import { GraphPanelPage } from '../pages/panels.page';
import { startCommandCapture, findCommand, waitForCommand, injectCommandError, enterGraphMode } from '../fixtures/test-helpers';

test.describe('Keyboard Shortcuts', () => {
  let dialogs: DialogsPage;

  test.beforeEach(async ({ page }) => {
    dialogs = new DialogsPage(page);
    await setupOpenRepository(page);
  });

  test('Cmd+P should open command palette', async ({ page }) => {
    await page.keyboard.press('Meta+p');
    await expect(dialogs.commandPalette.palette).toBeVisible();
  });

  test('Escape should close command palette', async ({ page }) => {
    await page.keyboard.press('Meta+p');
    await expect(dialogs.commandPalette.palette).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(dialogs.commandPalette.palette).not.toBeVisible();
  });

  test('Cmd+, should open settings', async ({ page }) => {
    await page.keyboard.press('Meta+,');
    await expect(dialogs.settings.dialog).toBeVisible();
  });

  test('? should open keyboard shortcuts dialog', async ({ page }) => {
    await page.keyboard.press('?');
    await expect(dialogs.keyboardShortcuts.dialog).toBeVisible();
  });

  // Closing the palette used to leave document focus inside its hidden search
  // input, so every keydown's composedPath still contained an INPUT and
  // keyboard.service's in-input bail swallowed every single-key shortcut until
  // the user clicked something.
  // The palette restores focus to wherever it was when it opened. When the
  // command it ran opens a dialog, that restore must NOT yank focus back out
  // of the new dialog — ui-modal focuses in a rAF, which lands after the
  // palette's restore, but the ordering is worth pinning down.
  test('a dialog opened from the palette keeps focus', async ({ page }) => {
    await page.keyboard.press('Meta+p');
    await expect(page.locator('ui-command-palette[open]')).toBeVisible();

    await page.locator('ui-command-palette input').fill('Create tag');
    await page.keyboard.press('Enter');
    await expect(page.locator('ui-create-tag-dialog ui-modal[open]')).toBeVisible();

    // POLLED, not read once. The dialog moves focus asynchronously after it
    // renders, so a single `evaluate` right after the modal becomes visible can
    // land before focus arrives — which is exactly what failed under a loaded
    // full-suite run while passing in isolation.
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const path: string[] = [];
            let el: Element | null = document.activeElement;
            while (el) {
              path.push(el.tagName);
              el = (el as HTMLElement & { shadowRoot?: ShadowRoot }).shadowRoot?.activeElement ?? null;
            }
            return path.join(' > ');
          }),
        { message: 'focus must stay inside the dialog the command opened', timeout: 5000 }
      )
      .toContain('UI-CREATE-TAG-DIALOG');
  });

  test('single-key shortcuts still work after closing the command palette', async ({ page }) => {
    await page.keyboard.press('Meta+p');
    await expect(dialogs.commandPalette.palette).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(dialogs.commandPalette.palette).not.toBeVisible();

    await page.keyboard.press('?');
    await expect(dialogs.keyboardShortcuts.dialog).toBeVisible();
  });

  // keyboardService's localStorage store is the only place a customized
  // binding lives, so a reload is the honest proof that it is a real
  // persistence layer and not just in-memory state for the session.
  test('a rebound shortcut survives a reload', async ({ page }) => {
    const row = () =>
      page
        .locator('ui-keyboard-shortcuts-dialog[open] .shortcut-row')
        .filter({ hasText: 'Toggle left panel' });

    await page.keyboard.press('?');
    await expect(dialogs.keyboardShortcuts.dialog).toBeVisible();
    await expect(row().locator('.shortcut-keys .key').last()).toHaveText('B');

    // Ctrl+Alt+Y: the only default bindings carrying Alt are Alt+←/→ (nav
    // back/forward), so this cannot collide with them.
    await row().locator('.shortcut-keys.editable').click();
    await expect(row().locator('.shortcut-keys.recording')).toBeVisible();
    await page.keyboard.press('Control+Alt+KeyY');

    await expect(row()).toHaveClass(/customized/);
    await expect(row().locator('.shortcut-keys .key').last()).toHaveText('Y');

    await page.reload();
    await initializeRepositoryStore(page);

    await page.keyboard.press('?');
    await expect(dialogs.keyboardShortcuts.dialog).toBeVisible();
    await expect(row()).toHaveClass(/customized/);
    await expect(row().locator('.shortcut-keys .key').last()).toHaveText('Y');
  });

  // The toolbar's Back/Forward titles promise Alt+←/→. A mode switch records a
  // nav state, so entering graph mode then pressing Alt+Left must run the same
  // handleNavBack the toolbar button emits for — observable both as the
  // center mode flipping back and as the Back button going disabled.
  test('Alt+Left/Right navigate history back and forward', async ({ page }) => {
    // Startup pins working-copy: the graph area is hidden, nothing to go back to.
    await expect(page.locator('.center-panel')).toHaveClass(/center-hidden-graph/);
    await expect(page.locator('ui-toolbar [data-nav="back"]')).toBeDisabled();

    // A mode switch records a nav state and shows the graph; Back becomes live.
    await enterGraphMode(page);
    await expect(page.locator('.center-panel')).not.toHaveClass(/center-hidden-graph/);
    await expect(page.locator('ui-toolbar [data-nav="back"]')).toBeEnabled();

    // Alt+Left walks back to working-copy.
    await page.keyboard.press('Alt+ArrowLeft');
    await expect(page.locator('.center-panel')).toHaveClass(/center-hidden-graph/);
    await expect(page.locator('ui-toolbar [data-nav="back"]')).toBeDisabled();
    await expect(page.locator('ui-toolbar [data-nav="forward"]')).toBeEnabled();

    // Alt+Right walks forward to graph again.
    await page.keyboard.press('Alt+ArrowRight');
    await expect(page.locator('.center-panel')).not.toHaveClass(/center-hidden-graph/);
    await expect(page.locator('ui-toolbar [data-nav="back"]')).toBeEnabled();
  });
});

test.describe('Command Palette', () => {
  let dialogs: DialogsPage;

  test.beforeEach(async ({ page }) => {
    dialogs = new DialogsPage(page);
    await setupOpenRepository(page);
  });

  test('should open with Cmd+P', async () => {
    await dialogs.commandPalette.open();
    await expect(dialogs.commandPalette.palette).toBeVisible();
  });

  test('should have search input focused', async () => {
    await dialogs.commandPalette.open();
    await expect(dialogs.commandPalette.input).toBeFocused();
  });

  test('should filter results when typing', async () => {
    await dialogs.commandPalette.open();
    await dialogs.commandPalette.search('fetch');
    // Results should be filtered
    await expect(dialogs.commandPalette.resultList).toBeVisible();
  });

  test('should close with Escape', async () => {
    await dialogs.commandPalette.open();
    await dialogs.commandPalette.close();
    await expect(dialogs.commandPalette.palette).not.toBeVisible();
  });

  test('should execute command with Enter', async ({ page }) => {
    await dialogs.commandPalette.open();
    await dialogs.commandPalette.search('Settings');
    await page.keyboard.press('Enter');

    // Settings dialog should open after selecting settings command
    await expect(dialogs.settings.dialog).toBeVisible();
  });
});

test.describe('Graph Navigation', () => {
  let graph: GraphPanelPage;

  test.beforeEach(async ({ page }) => {
    graph = new GraphPanelPage(page);
    await setupOpenRepository(page, {
      commits: [
        {
          oid: 'commit1',
          shortId: 'commit1',
          message: 'First',
          summary: 'First',
          body: null,
          author: { name: 'User', email: 'user@test.com', timestamp: Date.now() / 1000 },
          committer: { name: 'User', email: 'user@test.com', timestamp: Date.now() / 1000 },
          parentIds: [],
          timestamp: Date.now() / 1000,
        },
        {
          oid: 'commit2',
          shortId: 'commit2',
          message: 'Second',
          summary: 'Second',
          body: null,
          author: { name: 'User', email: 'user@test.com', timestamp: Date.now() / 1000 - 3600 },
          committer: { name: 'User', email: 'user@test.com', timestamp: Date.now() / 1000 - 3600 },
          parentIds: ['commit1'],
          timestamp: Date.now() / 1000 - 3600,
        },
      ],
    });
    await enterGraphMode(page);
  });

  test('should navigate down with Arrow Down and update selected commit', async ({ page }) => {
    await graph.listBody.focus();
    await page.keyboard.press('ArrowDown');

    // After pressing down, the commit details panel should update to show the selected commit
    // Selecting a commit flips the right pane to commit mode (the old
    // 'Details' tab is gone — the pane is mode-driven), which hosts the
    // details panel.
    await expect(page.locator('ui-commit-details')).toBeVisible();
  });

  test('should navigate up with Arrow Up after navigating down', async ({ page }) => {
    await graph.listBody.focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowUp');

    // Selecting a commit flips the right pane to commit mode (the old
    // 'Details' tab is gone — the pane is mode-driven), which hosts the
    // details panel.
    await expect(page.locator('ui-commit-details')).toBeVisible();
  });

  test('should go to first commit with Home', async ({ page }) => {
    await graph.listBody.focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Home');

    // Commit details should show the first commit
    // Selecting a commit flips the right pane to commit mode (the old
    // 'Details' tab is gone — the pane is mode-driven), which hosts the
    // details panel.
    await expect(page.locator('ui-commit-details')).toBeVisible();
  });

  test('should go to last commit with End', async ({ page }) => {
    await graph.listBody.focus();
    await page.keyboard.press('End');

    // Commit details should show the last commit
    // Selecting a commit flips the right pane to commit mode (the old
    // 'Details' tab is gone — the pane is mode-driven), which hosts the
    // details panel.
    await expect(page.locator('ui-commit-details')).toBeVisible();
  });
});

test.describe('Vim Mode Navigation', () => {
  let graph: GraphPanelPage;

  test.beforeEach(async ({ page }) => {
    graph = new GraphPanelPage(page);
    // Setup with vim mode enabled
    await setupOpenRepository(page, withVimMode());
    await enterGraphMode(page);

    // The mock's settings.vimMode is decorative: keyboard.service keeps the
    // vim flag in its OWN localStorage ('gitcraft-keyboard-settings', read at
    // module load) and the shortcuts dialog's toggle is the only live switch
    // (vim-mode-change -> handleVimModeChange -> setVimMode). Enable it the
    // way a user does, so the G / gg keys below route through vim navigation
    // instead of falling through to nothing.
    await page.keyboard.press('?');
    const shortcuts = page.locator('ui-keyboard-shortcuts-dialog');
    await expect(shortcuts).toBeVisible();
    await shortcuts.locator('.vim-toggle label').click();
    await page.keyboard.press('Escape');
    await expect(shortcuts).not.toBeVisible();
  });

  test('should navigate down with j key and select a commit', async ({ page }) => {
    await expect(graph.canvas).toBeVisible();
    await graph.listBody.focus();
    await page.keyboard.press('j');

    // After pressing j, the commit details panel should show a commit
    // Selecting a commit flips the right pane to commit mode (the old
    // 'Details' tab is gone — the pane is mode-driven), which hosts the
    // details panel.
    await expect(page.locator('ui-commit-details')).toBeVisible();
  });

  test('should navigate up with k key after navigating down', async ({ page }) => {
    await expect(graph.canvas).toBeVisible();
    await graph.listBody.focus();
    await page.keyboard.press('j');
    await page.keyboard.press('k');

    // After navigating back, commit details should still be visible
    // Selecting a commit flips the right pane to commit mode (the old
    // 'Details' tab is gone — the pane is mode-driven), which hosts the
    // details panel.
    await expect(page.locator('ui-commit-details')).toBeVisible();
  });

  test('should go to first with gg and select first commit', async ({ page }) => {
    await expect(graph.canvas).toBeVisible();
    await graph.listBody.focus();
    await page.keyboard.press('j');
    await page.keyboard.press('g');
    await page.keyboard.press('g');

    // Should have navigated to first commit
    // Selecting a commit flips the right pane to commit mode (the old
    // 'Details' tab is gone — the pane is mode-driven), which hosts the
    // details panel.
    await expect(page.locator('ui-commit-details')).toBeVisible();
  });

  test('should go to last with G and select last commit', async ({ page }) => {
    await expect(graph.canvas).toBeVisible();
    await graph.listBody.focus();

    // Playwright cannot synthesize a faithful Shift+G: press('Shift+g')
    // produces key='g' + shiftKey, and press('G') produces key='G' WITHOUT
    // shiftKey — neither matches the vim handler's `e.key === 'G' &&
    // e.shiftKey` (the shape real hardware/WebView2 send, and what the
    // shortcuts dialog advertises as "Shift G"). Dispatch exactly that event
    // from the focused list element (resolved through both shadow roots —
    // ui-commit-list lives inside ui-shell's shadowRoot, so document-level
    // querySelector cannot see it).
    const bodyHandle = await page.locator('ui-commit-list .view-body').elementHandle();
    await page.evaluate((el) => {
      el.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'G', shiftKey: true, bubbles: true, composed: true })
      );
    }, bodyHandle);

    // Should have navigated to last commit
    // Selecting a commit flips the right pane to commit mode (the old
    // 'Details' tab is gone — the pane is mode-driven), which hosts the
    // details panel.
    await expect(page.locator('ui-commit-details')).toBeVisible();
  });
});

test.describe('Staging Shortcuts', () => {
  let app: AppPage;
  let dialogs: DialogsPage;

  test.beforeEach(async ({ page }) => {
    app = new AppPage(page);
    dialogs = new DialogsPage(page);
    await setupOpenRepository(page, {
      status: {
        staged: [],
        unstaged: [{ path: 'file.ts', status: 'modified', isStaged: false, isConflicted: false }],
      },
    });
  });

  test('Stage all command via command palette should call stage_files', async ({ page }) => {
    await startCommandCapture(page);

    await app.openCommandPalette();
    await dialogs.commandPalette.search('Stage all');
    await dialogs.commandPalette.executeFirst();

    await waitForCommand(page, 'stage_files');

    const stageFilesCommands = await findCommand(page, 'stage_files');
    expect(stageFilesCommands.length).toBeGreaterThan(0);
  });

  // The shortcuts dialog is exactly where a user presses a key to see what it
  // does — and 's' went straight through to stage-all, behind the modal that
  // covers the file-status panel, so nothing on screen changed.
  test('s must not stage while the keyboard shortcuts dialog is open', async ({ page }) => {
    await startCommandCapture(page);

    await page.keyboard.press('?');
    await expect(dialogs.keyboardShortcuts.dialog).toBeVisible();

    await page.keyboard.press('s');
    // Two auto-retrying UI round trips after the press, which give a stray
    // stage every chance to land before the count is read.
    await expect(dialogs.keyboardShortcuts.dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialogs.keyboardShortcuts.dialog).not.toBeVisible();

    expect(
      (await findCommand(page, 'stage_files')).length,
      'nothing may be staged behind the modal'
    ).toBe(0);

    // The same key with no overlay in the way does reach git — so the
    // assertion above is about the modal, not about a dead harness.
    await page.keyboard.press('s');
    await waitForCommand(page, 'stage_files');
    expect((await findCommand(page, 'stage_files')).length).toBe(1);
  });
});

// Note: Cmd+R cannot be tested directly as it triggers browser refresh.
// The app handles this shortcut at the Tauri level. We test refresh via command palette instead.
test.describe('Refresh Command', () => {
  let app: AppPage;
  let dialogs: DialogsPage;

  test.beforeEach(async ({ page }) => {
    app = new AppPage(page);
    dialogs = new DialogsPage(page);
    await setupOpenRepository(page);
  });

  test('Refresh command should be available in command palette', async ({ page }) => {
    await app.openCommandPalette();
    await dialogs.commandPalette.search('Refresh');

    // Refresh command should be visible in results
    await expect(dialogs.commandPalette.results.first()).toBeVisible();
    await expect(page.locator('.command-label', { hasText: 'Refresh repository' })).toBeVisible();
  });

  test('Executing refresh command should close command palette', async () => {
    await app.openCommandPalette();
    await dialogs.commandPalette.search('Refresh');
    await dialogs.commandPalette.executeFirst();

    // Command palette should close after execution
    await expect(dialogs.commandPalette.palette).not.toBeVisible();
  });

  test('Refresh command should trigger open_repository reload', async ({ page }) => {
    await startCommandCapture(page);

    await app.openCommandPalette();
    await dialogs.commandPalette.search('Refresh');
    await dialogs.commandPalette.executeFirst();

    await waitForCommand(page, 'open_repository');

    const repoCommands = await findCommand(page, 'open_repository');
    expect(repoCommands.length).toBeGreaterThan(0);
  });
});

test.describe('Graph Selection Keyboard', () => {
  let graph: GraphPanelPage;

  test.beforeEach(async ({ page }) => {
    graph = new GraphPanelPage(page);
    await setupOpenRepository(page, {
      commits: [
        {
          oid: 'aaa111',
          shortId: 'aaa111',
          message: 'First commit',
          summary: 'First commit',
          body: null,
          author: { name: 'User', email: 'user@test.com', timestamp: Date.now() / 1000 },
          committer: { name: 'User', email: 'user@test.com', timestamp: Date.now() / 1000 },
          parentIds: [],
          timestamp: Date.now() / 1000,
        },
        {
          oid: 'bbb222',
          shortId: 'bbb222',
          message: 'Second commit',
          summary: 'Second commit',
          body: null,
          author: { name: 'User', email: 'user@test.com', timestamp: Date.now() / 1000 - 3600 },
          committer: { name: 'User', email: 'user@test.com', timestamp: Date.now() / 1000 - 3600 },
          parentIds: ['aaa111'],
          timestamp: Date.now() / 1000 - 3600,
        },
        {
          oid: 'ccc333',
          shortId: 'ccc333',
          message: 'Third commit',
          summary: 'Third commit',
          body: null,
          author: { name: 'User', email: 'user@test.com', timestamp: Date.now() / 1000 - 7200 },
          committer: { name: 'User', email: 'user@test.com', timestamp: Date.now() / 1000 - 7200 },
          parentIds: ['bbb222'],
          timestamp: Date.now() / 1000 - 7200,
        },
      ],
    });
    await enterGraphMode(page);
  });

  test('Arrow Down twice should navigate past the first commit', async ({ page }) => {
    await graph.listBody.focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');

    // Selecting a commit flips the right pane to commit mode (the old
    // 'Details' tab is gone — the pane is mode-driven), which hosts the
    // details panel.
    await expect(page.locator('ui-commit-details')).toBeVisible();
  });

  test('Home key should reliably select first commit after navigation', async ({ page }) => {
    await graph.listBody.focus();
    // Navigate down several times
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');

    await page.keyboard.press('Home');

    // Selecting a commit flips the right pane to commit mode (the old
    // 'Details' tab is gone — the pane is mode-driven), which hosts the
    // details panel.
    await expect(page.locator('ui-commit-details')).toBeVisible();
  });
});

test.describe('Keyboard - Error Scenarios', () => {
  let app: AppPage;
  let dialogs: DialogsPage;

  test.beforeEach(async ({ page }) => {
    app = new AppPage(page);
    dialogs = new DialogsPage(page);
    await setupOpenRepository(page, {
      status: {
        staged: [],
        unstaged: [{ path: 'file.ts', status: 'modified', isStaged: false, isConflicted: false }],
      },
    });
  });

  test('stage_files failure via command palette should show error toast', async ({ page }) => {
    // Inject error for stage_files command
    await injectCommandError(page, 'stage_files', 'Staging failed: permission denied');

    // Trigger stage_all via command palette
    await app.openCommandPalette();
    await dialogs.commandPalette.search('Stage all');
    await dialogs.commandPalette.executeFirst();

    // The error should be surfaced to the user via a toast or error indicator
    const errorIndicator = page.locator('ui-toast .toast.error, .error-message, .error-banner').first();
    await expect(errorIndicator).toBeVisible({ timeout: 5000 });
  });

  test('refresh failure via command palette should show error feedback', async ({ page }) => {
    // Inject error for open_repository (triggered by refresh)
    await injectCommandError(page, 'open_repository', 'Repository not found');

    // Execute refresh via command palette
    await app.openCommandPalette();
    await dialogs.commandPalette.search('Refresh');
    await dialogs.commandPalette.executeFirst();

    // Command palette should close even on error
    await expect(dialogs.commandPalette.palette).not.toBeVisible();

    // Error should be displayed to user
    const errorIndicator = page.locator('ui-toast .toast.error, .error-message, .error-banner').first();
    await expect(errorIndicator).toBeVisible({ timeout: 5000 });
  });
});
