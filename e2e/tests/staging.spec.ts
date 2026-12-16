import { test, expect, type Page } from '@playwright/test';
import { setupOpenRepository, withModifiedFiles, withStagedFiles } from '../fixtures/tauri-mock';
import { RightPanelPage } from '../pages/panels.page';
import {
  startCommandCapture,
  findCommand,
  injectCommandError,
  startCommandCaptureWithMocks,
  waitForCommand,
  autoConfirmDialogs,
  openAppDialog,
} from '../fixtures/test-helpers';

/**
 * The tower mounts ui-commit-panel ONLY while the 'commitPanel' dialog is
 * open (S5b — the composer left the right panel), and the working-copy view
 * carries its own quick composer, so the unscoped role locators would match
 * BOTH surfaces. The commit-panel tests in this spec open the dialog (the
 * menu's "Commit Panel…" route) and scope to the panel's own controls —
 * exactly like commit-panel.spec.ts.
 */
async function openCommitPanel(page: Page): Promise<void> {
  await openAppDialog(page, 'commitPanel');
  await expect(page.locator('ui-commit-panel')).toBeVisible();
}

const panelMessage = (page: Page) =>
  page.locator('ui-commit-panel textarea.summary-input');

const panelCommitButton = (page: Page) =>
  page.locator('ui-commit-panel button.commit-btn');

test.describe('File Staging', () => {
  let rightPanel: RightPanelPage;

  test.beforeEach(async ({ page }) => {
    rightPanel = new RightPanelPage(page);
    await setupOpenRepository(
      page,
      withModifiedFiles([
        { path: 'src/main.ts', status: 'modified', isStaged: false, isConflicted: false },
        { path: 'README.md', status: 'modified', isStaged: false, isConflicted: false },
        { path: 'newfile.ts', status: 'untracked', isStaged: false, isConflicted: false },
      ])
    );
  });

  test('should display three unstaged files', async () => {
    // The tower working copy groups entries: modified files live in the
    // "Changes" group and untracked files in their own "Untracked" group,
    // so getUnstagedCount() (the Changes group) reads 2 of the 3 seeded
    // files. Pin all three rows individually plus the Changes count.
    await expect(rightPanel.fileStatus.locator('.wc-file')).toHaveCount(3);
    const count = await rightPanel.getUnstagedCount();
    expect(count).toBe(2);
  });

  test('should show file names in unstaged section', async () => {
    await expect(rightPanel.getUnstagedFile('src/main.ts')).toBeVisible();
    await expect(rightPanel.getUnstagedFile('README.md')).toBeVisible();
    await expect(rightPanel.getUnstagedFile('newfile.ts')).toBeVisible();
  });

  test('should show Stage all button when there are unstaged files', async () => {
    await expect(rightPanel.stageAllButton).toBeVisible();
  });

  test('should show zero staged files count', async () => {
    const stagedCount = await rightPanel.getStagedCount();
    expect(stagedCount).toBe(0);
  });

  test('should emit wc-file-selected event when clicking a file', async ({ page }) => {
    // The tower working copy announces row selection as wc-file-selected
    // with the entry itself as the detail (the old file-selected contract
    // carried { file }).
    const eventPromise = page.evaluate(() => {
      return new Promise<{ path: string }>((resolve) => {
        document.addEventListener(
          'wc-file-selected',
          (e) => {
            const detail = (e as CustomEvent).detail;
            resolve({ path: detail.path });
          },
          { once: true }
        );
        setTimeout(() => resolve({ path: '' }), 3000);
      });
    });

    await rightPanel.getUnstagedFile('src/main.ts').click();
    const result = await eventPromise;
    expect(result.path).toBe('src/main.ts');
  });
});

test.describe('Staged Files', () => {
  let rightPanel: RightPanelPage;

  test.beforeEach(async ({ page }) => {
    rightPanel = new RightPanelPage(page);
    await setupOpenRepository(
      page,
      withStagedFiles([
        { path: 'src/main.ts', status: 'modified', isStaged: true, isConflicted: false },
        { path: 'README.md', status: 'modified', isStaged: true, isConflicted: false },
      ])
    );
  });

  test('should display staged file count of 2', async () => {
    const count = await rightPanel.getStagedCount();
    expect(count).toBe(2);
  });

  test('should show Unstage all button when files are staged', async () => {
    await expect(rightPanel.unstageAllButton).toBeVisible();
  });

  test('should show zero unstaged files count', async () => {
    const unstagedCount = await rightPanel.getUnstagedCount();
    expect(unstagedCount).toBe(0);
  });

  test('should display staged file names', async () => {
    await expect(rightPanel.getStagedFile('src/main.ts')).toBeVisible();
    await expect(rightPanel.getStagedFile('README.md')).toBeVisible();
  });
});

test.describe('Commit Panel', () => {
  test.beforeEach(async ({ page }) => {
    await setupOpenRepository(
      page,
      withStagedFiles([{ path: 'src/main.ts', status: 'modified', isStaged: true, isConflicted: false }])
    );
    await openCommitPanel(page);
  });

  test('should display commit message textarea and commit button', async ({ page }) => {
    await expect(panelMessage(page)).toBeVisible();
    await expect(panelCommitButton(page)).toBeVisible();
  });

  test('should allow entering and reading back commit message', async ({ page }) => {
    await panelMessage(page).fill('feat: add new feature');
    await expect(panelMessage(page)).toHaveValue('feat: add new feature');
  });

  test('should disable commit button when no message is entered', async ({ page }) => {
    // With staged files but no message, commit should be disabled
    await expect(panelCommitButton(page)).toBeDisabled();
  });

  test('should enable commit button when message is entered and files are staged', async ({ page }) => {
    await panelMessage(page).fill('feat: test commit');
    await expect(panelCommitButton(page)).toBeEnabled();
  });

  test('should show character count for summary', async ({ page }) => {
    await panelMessage(page).fill('short message');
    const charCount = page.locator('ui-commit-panel .char-count');
    await expect(charCount).toContainText('13/72');
  });
});

test.describe('Mixed Staged and Unstaged', () => {
  let rightPanel: RightPanelPage;

  test.beforeEach(async ({ page }) => {
    rightPanel = new RightPanelPage(page);
    await setupOpenRepository(page, {
      status: {
        staged: [{ path: 'staged.ts', status: 'modified', isStaged: true, isConflicted: false }],
        unstaged: [{ path: 'unstaged.ts', status: 'modified', isStaged: false, isConflicted: false }],
      },
    });
  });

  test('should show both staged and unstaged sections with correct counts', async () => {
    const stagedCount = await rightPanel.getStagedCount();
    const unstagedCount = await rightPanel.getUnstagedCount();
    expect(stagedCount).toBe(1);
    expect(unstagedCount).toBe(1);
  });

  test('should display both Stage all and Unstage all buttons', async () => {
    await expect(rightPanel.stageAllButton).toBeVisible();
    await expect(rightPanel.unstageAllButton).toBeVisible();
  });

  test('should show the staged file name', async () => {
    await expect(rightPanel.getStagedFile('staged.ts')).toBeVisible();
  });

  test('should show the unstaged file name', async () => {
    await expect(rightPanel.getUnstagedFile('unstaged.ts')).toBeVisible();
  });
});

test.describe('Empty Working Directory', () => {
  let rightPanel: RightPanelPage;

  test.beforeEach(async ({ page }) => {
    rightPanel = new RightPanelPage(page);
    await setupOpenRepository(page, {
      status: { staged: [], unstaged: [] },
    });
  });

  test('should show clean working tree message', async ({ page }) => {
    // The tower working copy has no dedicated "clean" banner — empty groups
    // render their labels at (0) plus the staged group's "Nothing staged"
    // hint (the old .clean-state/.title/.subtitle anatomy died with
    // gn-file-status).
    await expect(
      page.locator('ui-working-copy .wc-group-label[data-group="staged"]')
    ).toContainText('(0)');
    await expect(
      page.locator('ui-working-copy .wc-group-label[data-group="changes"]')
    ).toContainText('(0)');
    await expect(page.locator('ui-working-copy .side-empty')).toHaveText('Nothing staged');
  });

  test('should have zero staged and unstaged counts', async () => {
    const stagedCount = await rightPanel.getStagedCount();
    const unstagedCount = await rightPanel.getUnstagedCount();
    expect(stagedCount).toBe(0);
    expect(unstagedCount).toBe(0);
  });

  test('should not show Stage all or Unstage all buttons', async () => {
    await expect(rightPanel.stageAllButton).not.toBeVisible();
    await expect(rightPanel.unstageAllButton).not.toBeVisible();
  });
});

test.describe('Staging Operations', () => {
  let rightPanel: RightPanelPage;

  test.beforeEach(async ({ page }) => {
    rightPanel = new RightPanelPage(page);
    await setupOpenRepository(
      page,
      withModifiedFiles([
        { path: 'src/main.ts', status: 'modified', isStaged: false, isConflicted: false },
        { path: 'README.md', status: 'modified', isStaged: false, isConflicted: false },
        { path: 'newfile.ts', status: 'untracked', isStaged: false, isConflicted: false },
      ])
    );
  });

  test('Stage All button should invoke stage_files with all unstaged file paths', async ({ page }) => {
    await startCommandCapture(page);

    await rightPanel.stageAll();

    // Verify DOM: all files should have moved to staged section (Playwright auto-retry)
    const stagedCount = await rightPanel.getStagedCount();
    expect(stagedCount).toBe(3);
    const unstagedCount = await rightPanel.getUnstagedCount();
    expect(unstagedCount).toBe(0);

    const stageCommands = await findCommand(page, 'stage_files');
    expect(stageCommands.length).toBeGreaterThan(0);

    const args = stageCommands[0].args as { paths: string[] };
    expect(args.paths).toContain('src/main.ts');
    expect(args.paths).toContain('README.md');
    expect(args.paths).toContain('newfile.ts');
    expect(args.paths).toHaveLength(3);
  });

  test('individual file stage button should invoke stage_files with that file path', async ({ page }) => {
    await startCommandCapture(page);

    await rightPanel.stageFile('README.md');
    await waitForCommand(page, 'stage_files');

    const stageCommands = await findCommand(page, 'stage_files');
    expect(stageCommands.length).toBeGreaterThan(0);

    const args = stageCommands[0].args as { paths: string[] };
    expect(args.paths).toEqual(['README.md']);

    // Verify DOM: README.md should now be visible in the staged section
    await expect(rightPanel.getStagedFile('README.md')).toBeVisible();
  });

  test('Unstage All button should invoke unstage_files with all staged file paths', async ({ page }) => {
    // Set up with staged files instead
    await setupOpenRepository(
      page,
      withStagedFiles([
        { path: 'src/main.ts', status: 'modified', isStaged: true, isConflicted: false },
        { path: 'README.md', status: 'modified', isStaged: true, isConflicted: false },
      ])
    );

    rightPanel = new RightPanelPage(page);
    await startCommandCapture(page);

    await rightPanel.unstageAll();
    await waitForCommand(page, 'unstage_files');

    const unstageCommands = await findCommand(page, 'unstage_files');
    expect(unstageCommands.length).toBeGreaterThan(0);

    const args = unstageCommands[0].args as { paths: string[] };
    expect(args.paths).toContain('src/main.ts');
    expect(args.paths).toContain('README.md');
    expect(args.paths).toHaveLength(2);

    // Verify DOM: all files should have moved to unstaged section
    const stagedCountAfter = await rightPanel.getStagedCount();
    expect(stagedCountAfter).toBe(0);
    const unstagedCountAfter = await rightPanel.getUnstagedCount();
    expect(unstagedCountAfter).toBe(2);
  });

  test('individual file unstage button should invoke unstage_files with that file path', async ({ page }) => {
    await setupOpenRepository(
      page,
      withStagedFiles([
        { path: 'src/main.ts', status: 'modified', isStaged: true, isConflicted: false },
      ])
    );

    rightPanel = new RightPanelPage(page);
    await startCommandCapture(page);

    await rightPanel.unstageFile('src/main.ts');
    await waitForCommand(page, 'unstage_files');

    const unstageCommands = await findCommand(page, 'unstage_files');
    expect(unstageCommands.length).toBeGreaterThan(0);

    const args = unstageCommands[0].args as { paths: string[] };
    expect(args.paths).toEqual(['src/main.ts']);

    // Verify DOM: unstaged file should now be visible in the unstaged section
    await expect(rightPanel.getUnstagedFile('src/main.ts')).toBeVisible();
  });

  test('stage_files should pass repository path in arguments', async ({ page }) => {
    await startCommandCapture(page);

    await rightPanel.stageAll();
    await waitForCommand(page, 'stage_files');

    const stageCommands = await findCommand(page, 'stage_files');
    expect(stageCommands.length).toBeGreaterThan(0);

    const args = stageCommands[0].args as { path: string };
    expect(args.path).toBe('/tmp/test-repo');
  });
});

test.describe('Staging Error Handling', () => {
  let rightPanel: RightPanelPage;

  test('stage_files failure should not crash the UI and file list remains visible', async ({ page }) => {
    rightPanel = new RightPanelPage(page);
    await setupOpenRepository(
      page,
      withModifiedFiles([
        { path: 'src/main.ts', status: 'modified', isStaged: false, isConflicted: false },
      ])
    );

    // Inject error for stage_files command
    await injectCommandError(page, 'stage_files', 'Permission denied: cannot stage file');

    await rightPanel.stageFile('src/main.ts');

    // The UI should still be functional -- unstaged file should still be visible
    // because the loadStatus refresh after a failed stage won't change the data
    await expect(rightPanel.getUnstagedFile('src/main.ts')).toBeVisible();
  });

  test('unstage_files failure should keep staged files visible', async ({ page }) => {
    rightPanel = new RightPanelPage(page);
    await setupOpenRepository(
      page,
      withStagedFiles([
        { path: 'src/main.ts', status: 'modified', isStaged: true, isConflicted: false },
      ])
    );

    await injectCommandError(page, 'unstage_files', 'Cannot unstage file');

    await rightPanel.unstageFile('src/main.ts');

    // The staged file should still be visible since the operation failed
    await expect(rightPanel.getStagedFile('src/main.ts')).toBeVisible();
  });

  test('commit failure should display error message in commit panel', async ({ page }) => {
    rightPanel = new RightPanelPage(page);
    await setupOpenRepository(
      page,
      withStagedFiles([
        { path: 'src/main.ts', status: 'modified', isStaged: true, isConflicted: false },
      ])
    );

    await openCommitPanel(page);
    await injectCommandError(page, 'create_commit', 'Commit hook failed: pre-commit rejected');

    await panelMessage(page).fill('test: failing commit');
    await panelCommitButton(page).click();

    const errorMessage = page.locator('ui-commit-panel .error');
    await expect(errorMessage).toBeVisible();
    await expect(errorMessage).toContainText('Commit hook failed');
  });

  test('get_status failure should display error state in file status component', async ({ page }) => {
    rightPanel = new RightPanelPage(page);
    await setupOpenRepository(
      page,
      withModifiedFiles([
        { path: 'src/main.ts', status: 'modified', isStaged: false, isConflicted: false },
      ])
    );

    // Inject error for get_status and then trigger a refresh
    await injectCommandError(page, 'get_status', 'Repository is corrupt');

    // Trigger a status refresh by dispatching the status-refresh event
    await page.evaluate(() => {
      window.dispatchEvent(new CustomEvent('status-refresh'));
    });

    const errorElement = page.locator('ui-working-copy .error');
    await expect(errorElement).toBeVisible();
    await expect(errorElement).toContainText('Repository is corrupt');
  });
});

test.describe('Staging to Commit Flow', () => {
  let rightPanel: RightPanelPage;

  test('should invoke create_commit with correct message after staging', async ({ page }) => {
    rightPanel = new RightPanelPage(page);
    await setupOpenRepository(
      page,
      withStagedFiles([
        { path: 'src/main.ts', status: 'modified', isStaged: true, isConflicted: false },
      ])
    );

    await openCommitPanel(page);

    // Set up capture with mock that returns a commit object for create_commit
    await startCommandCaptureWithMocks(page, {
      create_commit: { oid: 'abc123', shortId: 'abc123d', summary: 'feat: new feature' },
    });

    await panelMessage(page).fill('feat: new feature');
    await panelCommitButton(page).click();
    await waitForCommand(page, 'create_commit');

    const commitCommands = await findCommand(page, 'create_commit');
    expect(commitCommands.length).toBe(1);

    const args = commitCommands[0].args as { message: string; path: string; amend: boolean };
    expect(args.message).toBe('feat: new feature');
    expect(args.path).toBe('/tmp/test-repo');
    expect(args.amend).toBe(false);
  });

  test('successful commit should show success message in commit panel', async ({ page }) => {
    rightPanel = new RightPanelPage(page);
    await setupOpenRepository(
      page,
      withStagedFiles([
        { path: 'src/main.ts', status: 'modified', isStaged: true, isConflicted: false },
      ])
    );

    await openCommitPanel(page);
    await startCommandCaptureWithMocks(page, {
      create_commit: { oid: 'abc123def456', shortId: 'abc123d', summary: 'test commit' },
    });

    await panelMessage(page).fill('test: commit message');
    await panelCommitButton(page).click();

    const successMessage = page.locator('ui-commit-panel .success');
    await expect(successMessage).toBeVisible();
    await expect(successMessage).toContainText('abc123d');
  });

  test('successful commit should clear the commit message field', async ({ page }) => {
    rightPanel = new RightPanelPage(page);
    await setupOpenRepository(
      page,
      withStagedFiles([
        { path: 'src/main.ts', status: 'modified', isStaged: true, isConflicted: false },
      ])
    );

    await startCommandCaptureWithMocks(page, {
      create_commit: { oid: 'abc123', shortId: 'abc123d', summary: 'test' },
    });

    await rightPanel.commitMessage.fill('test: should be cleared');
    await rightPanel.commitButton.click();

    await expect(rightPanel.commitMessage).toHaveValue('');
  });

  test('successful commit should dispatch repository-refresh pinned to the committing repository', async ({
    page,
  }) => {
    rightPanel = new RightPanelPage(page);
    await setupOpenRepository(
      page,
      withStagedFiles([
        { path: 'src/main.ts', status: 'modified', isStaged: true, isConflicted: false },
      ])
    );

    await startCommandCaptureWithMocks(page, {
      create_commit: { oid: 'abc123', shortId: 'abc123d', summary: 'test' },
    });

    // Collect every repository-refresh the commit flow emits (the commit panel's
    // own and the right panel's re-broadcast), skipping app-shell's tagged
    // self-broadcast. Each must name the repo the commit ran in — an untagged
    // refresh falls back to whichever tab is active.
    await page.evaluate(() => {
      const w = window as unknown as { __refreshDetails?: Array<{ repoPath?: string }> };
      w.__refreshDetails = [];
      window.addEventListener('repository-refresh', (e) => {
        const detail = (e as CustomEvent).detail as
          | { repoPath?: string; source?: string }
          | undefined;
        if (detail?.source === 'app-shell') return;
        w.__refreshDetails?.push({ repoPath: detail?.repoPath });
      });
    });

    await openCommitPanel(page);
    await panelMessage(page).fill('feat: trigger refresh');
    await panelCommitButton(page).click();

    await page.waitForFunction(() => {
      const w = window as unknown as { __refreshDetails?: unknown[] };
      return (w.__refreshDetails?.length ?? 0) > 0;
    });

    const details = await page.evaluate(
      () => (window as unknown as { __refreshDetails: Array<{ repoPath?: string }> }).__refreshDetails
    );
    expect(details.length).toBeGreaterThan(0);
    for (const detail of details) {
      expect(detail.repoPath).toBe('/tmp/test-repo');
    }
  });

  test('successful commit should dispatch commit-created event with commit data', async ({ page }) => {
    rightPanel = new RightPanelPage(page);
    await setupOpenRepository(
      page,
      withStagedFiles([
        { path: 'src/main.ts', status: 'modified', isStaged: true, isConflicted: false },
      ])
    );

    await startCommandCaptureWithMocks(page, {
      create_commit: { oid: 'new-commit-123', shortId: 'new-com', summary: 'feat: test' },
    });

    // Listen for commit-created event
    const eventPromise = page.evaluate(() => {
      return new Promise<{ oid: string } | null>((resolve) => {
        document.addEventListener(
          'commit-created',
          (e) => {
            const detail = (e as CustomEvent).detail;
            resolve(detail.commit);
          },
          { once: true }
        );
        setTimeout(() => resolve(null), 3000);
      });
    });

    await openCommitPanel(page);
    await panelMessage(page).fill('feat: test');
    await panelCommitButton(page).click();

    const commitData = await eventPromise;
    expect(commitData).not.toBeNull();
    expect(commitData!.oid).toBe('new-commit-123');
  });

  test('commit with description should send full message', async ({ page }) => {
    rightPanel = new RightPanelPage(page);
    await setupOpenRepository(
      page,
      withStagedFiles([
        { path: 'src/main.ts', status: 'modified', isStaged: true, isConflicted: false },
      ])
    );

    await startCommandCaptureWithMocks(page, {
      create_commit: { oid: 'abc', shortId: 'abc', summary: 'feat: summary' },
    });

    // Fill summary
    await openCommitPanel(page);
    await panelMessage(page).fill('feat: summary line');
    // Fill description
    const descriptionInput = page.locator('ui-commit-panel .description-input');
    await descriptionInput.fill('This is the body of the commit.\nWith multiple lines.');
    await panelCommitButton(page).click();
    await waitForCommand(page, 'create_commit');

    const commitCommands = await findCommand(page, 'create_commit');
    expect(commitCommands.length).toBe(1);

    const args = commitCommands[0].args as { message: string };
    expect(args.message).toContain('feat: summary line');
    expect(args.message).toContain('This is the body of the commit.');
    expect(args.message).toContain('With multiple lines.');
  });

  test('Cmd+Enter should trigger commit when message is entered', async ({ page }) => {
    rightPanel = new RightPanelPage(page);
    await setupOpenRepository(
      page,
      withStagedFiles([
        { path: 'src/main.ts', status: 'modified', isStaged: true, isConflicted: false },
      ])
    );

    await startCommandCaptureWithMocks(page, {
      create_commit: { oid: 'abc', shortId: 'abc', summary: 'test' },
    });

    await rightPanel.commitMessage.fill('test: keyboard commit');
    // Use Meta+Enter (Cmd+Enter on Mac)
    await rightPanel.commitMessage.press('Meta+Enter');
    await waitForCommand(page, 'create_commit');

    const commitCommands = await findCommand(page, 'create_commit');
    expect(commitCommands.length).toBe(1);

    const args = commitCommands[0].args as { message: string };
    expect(args.message).toBe('test: keyboard commit');
  });

  test('commit button should be disabled with no staged files and no message', async ({ page }) => {
    rightPanel = new RightPanelPage(page);
    await setupOpenRepository(
      page,
      withModifiedFiles([
        { path: 'src/main.ts', status: 'modified', isStaged: false, isConflicted: false },
      ])
    );

    // No staged files and no message -- commit button must be disabled
    await expect(rightPanel.commitButton).toBeDisabled();

    // Even with a message, no staged files means disabled
    await rightPanel.commitMessage.fill('test: no staged files');
    await expect(rightPanel.commitButton).toBeDisabled();
  });
});

test.describe('Staging - UI Outcome Verification', () => {
  let rightPanel: RightPanelPage;

  test('stage files: verify commit button enables after staging', async ({ page }) => {
    rightPanel = new RightPanelPage(page);
    await setupOpenRepository(
      page,
      withModifiedFiles([
        { path: 'src/main.ts', status: 'modified', isStaged: false, isConflicted: false },
        { path: 'README.md', status: 'modified', isStaged: false, isConflicted: false },
      ])
    );

    // With no staged files, commit button should be disabled even with a message
    await rightPanel.commitMessage.fill('feat: test commit');
    await expect(rightPanel.commitButton).toBeDisabled();

    // Stage all files
    await rightPanel.stageAll();

    // After staging, the staged count should be 2
    const stagedCount = await rightPanel.getStagedCount();
    expect(stagedCount).toBe(2);

    // Now with staged files and a message, commit button should be enabled
    await expect(rightPanel.commitButton).toBeEnabled();
  });

  test('commit success: verify staged file list clears after commit', async ({ page }) => {
    rightPanel = new RightPanelPage(page);
    await setupOpenRepository(
      page,
      withStagedFiles([
        { path: 'src/main.ts', status: 'modified', isStaged: true, isConflicted: false },
        { path: 'README.md', status: 'modified', isStaged: true, isConflicted: false },
      ])
    );

    // Verify staged files are initially present
    const initialStagedCount = await rightPanel.getStagedCount();
    expect(initialStagedCount).toBe(2);

    // After commit, the component re-fetches status. Mock get_status to return empty
    // so the staged file list clears and the clean working tree message appears.
    // get_status returns a flat array of StatusEntry[] (not an object with staged/unstaged).
    await startCommandCaptureWithMocks(page, {
      create_commit: { oid: 'commit-abc123', shortId: 'commit-', summary: 'feat: test' },
      get_status: [],
    });

    // Enter commit message and commit
    await openCommitPanel(page);
    await panelMessage(page).fill('feat: test commit');
    await panelCommitButton(page).click();

    // Wait for commit to complete and subsequent status refresh
    await waitForCommand(page, 'create_commit');
    await waitForCommand(page, 'get_status');

    // The tower working copy has no dedicated "clean" banner — empty groups
    // render their labels at (0) plus the staged group's "Nothing staged" hint.
    await expect(
      page.locator('ui-working-copy .wc-group-label[data-group="staged"]')
    ).toContainText('(0)');
    await expect(page.locator('ui-working-copy .side-empty')).toHaveText('Nothing staged');

    // After successful commit, staged file list should be empty
    const stagedCountAfter = await rightPanel.getStagedCount();
    expect(stagedCountAfter).toBe(0);
  });
});

test.describe('Staging Error Toasts and UI Outcome Verification', () => {
  let rightPanel: RightPanelPage;

  test('stage_files failure should show error toast', async ({ page }) => {
    rightPanel = new RightPanelPage(page);
    await setupOpenRepository(
      page,
      withModifiedFiles([
        { path: 'src/main.ts', status: 'modified', isStaged: false, isConflicted: false },
        { path: 'README.md', status: 'modified', isStaged: false, isConflicted: false },
      ])
    );

    // Verify initial state: 2 unstaged, 0 staged
    const initialUnstaged = await rightPanel.getUnstagedCount();
    expect(initialUnstaged).toBe(2);
    const initialStaged = await rightPanel.getStagedCount();
    expect(initialStaged).toBe(0);

    // Inject error for stage_files command
    await injectCommandError(page, 'stage_files', 'Permission denied');

    // Try to stage a file
    await rightPanel.stageFile('src/main.ts');

    // Error toast or error indicator should appear
    const errorIndicator = page.locator(
      'ui-toast .toast.error, .toast.error, ui-working-copy .error, .error-banner'
    ).first();
    await expect(errorIndicator).toBeVisible({ timeout: 5000 });

    // The file should remain in the unstaged section since the operation failed
    await expect(rightPanel.getUnstagedFile('src/main.ts')).toBeVisible();
  });

  test('unstage_files failure should show error toast', async ({ page }) => {
    rightPanel = new RightPanelPage(page);
    await setupOpenRepository(
      page,
      withStagedFiles([
        { path: 'src/main.ts', status: 'modified', isStaged: true, isConflicted: false },
        { path: 'README.md', status: 'modified', isStaged: true, isConflicted: false },
      ])
    );

    // Verify initial state: 0 unstaged, 2 staged
    const initialStaged = await rightPanel.getStagedCount();
    expect(initialStaged).toBe(2);
    const initialUnstaged = await rightPanel.getUnstagedCount();
    expect(initialUnstaged).toBe(0);

    // Inject error for unstage_files command
    await injectCommandError(page, 'unstage_files', 'Permission denied');

    // Try to unstage a file
    await rightPanel.unstageFile('src/main.ts');

    // Error toast or error indicator should appear
    const errorIndicator = page.locator(
      'ui-toast .toast.error, .toast.error, ui-working-copy .error, .error-banner'
    ).first();
    await expect(errorIndicator).toBeVisible({ timeout: 5000 });

    // The file should remain in the staged section since the operation failed
    await expect(rightPanel.getStagedFile('src/main.ts')).toBeVisible();
  });

  test('staging a file should move it from unstaged to staged section with updated counts', async ({
    page,
  }) => {
    rightPanel = new RightPanelPage(page);
    await setupOpenRepository(
      page,
      withModifiedFiles([
        { path: 'src/main.ts', status: 'modified', isStaged: false, isConflicted: false },
        { path: 'README.md', status: 'modified', isStaged: false, isConflicted: false },
        { path: 'newfile.ts', status: 'untracked', isStaged: false, isConflicted: false },
      ])
    );

    // Verify initial counts: the tower groups untracked files separately —
    // the Changes group starts at 2 (README.md + src/main.ts), the Untracked
    // group at 1, staged at 0.
    const initialUnstaged = await rightPanel.getUnstagedCount();
    expect(initialUnstaged).toBe(2);
    const initialStaged = await rightPanel.getStagedCount();
    expect(initialStaged).toBe(0);

    await startCommandCapture(page);

    // Stage a single file
    await rightPanel.stageFile('README.md');
    await waitForCommand(page, 'stage_files');

    // Verify the command was invoked
    const stageCommands = await findCommand(page, 'stage_files');
    expect(stageCommands.length).toBeGreaterThan(0);

    // Verify file moved from unstaged to staged section
    await expect(rightPanel.getStagedFile('README.md')).toBeVisible();

    // Verify counts updated: the Changes group decreased by 1 (README.md
    // left it for the Staged group); the Untracked group is untouched.
    const updatedUnstaged = await rightPanel.getUnstagedCount();
    expect(updatedUnstaged).toBe(1);
    const updatedStaged = await rightPanel.getStagedCount();
    expect(updatedStaged).toBe(1);
  });

  test('unstaging a file should move it from staged to unstaged section with updated counts', async ({
    page,
  }) => {
    rightPanel = new RightPanelPage(page);
    await setupOpenRepository(
      page,
      withStagedFiles([
        { path: 'src/main.ts', status: 'modified', isStaged: true, isConflicted: false },
        { path: 'README.md', status: 'modified', isStaged: true, isConflicted: false },
        { path: 'newfile.ts', status: 'modified', isStaged: true, isConflicted: false },
      ])
    );

    // Verify initial counts: 0 unstaged, 3 staged
    const initialUnstaged = await rightPanel.getUnstagedCount();
    expect(initialUnstaged).toBe(0);
    const initialStaged = await rightPanel.getStagedCount();
    expect(initialStaged).toBe(3);

    await startCommandCapture(page);

    // Unstage a single file
    await rightPanel.unstageFile('src/main.ts');
    await waitForCommand(page, 'unstage_files');

    // Verify the command was invoked
    const unstageCommands = await findCommand(page, 'unstage_files');
    expect(unstageCommands.length).toBeGreaterThan(0);

    // Verify file moved from staged to unstaged section
    await expect(rightPanel.getUnstagedFile('src/main.ts')).toBeVisible();

    // Verify counts updated: staged decreased by 1, unstaged increased by 1
    const updatedStaged = await rightPanel.getStagedCount();
    expect(updatedStaged).toBe(2);
    const updatedUnstaged = await rightPanel.getUnstagedCount();
    expect(updatedUnstaged).toBe(1);
  });
});

test.describe('Staging - Error Handling', () => {
  let rightPanel: RightPanelPage;

  test('stage_files failure should show error feedback and preserve file state', async ({ page }) => {
    rightPanel = new RightPanelPage(page);
    await setupOpenRepository(
      page,
      withModifiedFiles([
        { path: 'src/main.ts', status: 'modified', isStaged: false, isConflicted: false },
        { path: 'README.md', status: 'modified', isStaged: false, isConflicted: false },
      ])
    );

    // Verify initial state: 2 unstaged, 0 staged
    const initialUnstaged = await rightPanel.getUnstagedCount();
    expect(initialUnstaged).toBe(2);
    const initialStaged = await rightPanel.getStagedCount();
    expect(initialStaged).toBe(0);

    // Inject error for stage_files command
    await injectCommandError(page, 'stage_files', 'Permission denied');

    // Try to stage a file
    await rightPanel.stageFile('src/main.ts');

    // Error toast/banner should appear
    const errorIndicator = page
      .locator('.toast.error, .error-banner, .error-message, ui-toast .toast')
      .first();
    await expect(errorIndicator).toBeVisible({ timeout: 5000 });

    // The file should remain in the unstaged section since the operation failed
    await expect(rightPanel.getUnstagedFile('src/main.ts')).toBeVisible();

    // Both files should still be unstaged (counts unchanged)
    const unstagedAfter = await rightPanel.getUnstagedCount();
    expect(unstagedAfter).toBe(2);
    const stagedAfter = await rightPanel.getStagedCount();
    expect(stagedAfter).toBe(0);
  });

  test('unstage_files failure should show error feedback and preserve file state', async ({ page }) => {
    rightPanel = new RightPanelPage(page);
    await setupOpenRepository(
      page,
      withStagedFiles([
        { path: 'src/main.ts', status: 'modified', isStaged: true, isConflicted: false },
        { path: 'README.md', status: 'modified', isStaged: true, isConflicted: false },
      ])
    );

    // Verify initial state: 0 unstaged, 2 staged
    const initialStaged = await rightPanel.getStagedCount();
    expect(initialStaged).toBe(2);
    const initialUnstaged = await rightPanel.getUnstagedCount();
    expect(initialUnstaged).toBe(0);

    // Inject error for unstage_files command
    await injectCommandError(page, 'unstage_files', 'Permission denied');

    // Try to unstage a file
    await rightPanel.unstageFile('src/main.ts');

    // Error toast/banner should appear
    const errorIndicator = page
      .locator('.toast.error, .error-banner, .error-message, ui-toast .toast')
      .first();
    await expect(errorIndicator).toBeVisible({ timeout: 5000 });

    // The file should remain in the staged section since the operation failed
    await expect(rightPanel.getStagedFile('src/main.ts')).toBeVisible();

    // Both files should still be staged (counts unchanged)
    const stagedAfter = await rightPanel.getStagedCount();
    expect(stagedAfter).toBe(2);
    const unstagedAfter = await rightPanel.getUnstagedCount();
    expect(unstagedAfter).toBe(0);
  });

  test('discard_changes failure should show error feedback', async ({ page }) => {
    rightPanel = new RightPanelPage(page);
    await setupOpenRepository(
      page,
      withModifiedFiles([
        { path: 'src/main.ts', status: 'modified', isStaged: false, isConflicted: false },
        { path: 'README.md', status: 'modified', isStaged: false, isConflicted: false },
      ])
    );

    // Verify initial state: 2 unstaged files
    const initialUnstaged = await rightPanel.getUnstagedCount();
    expect(initialUnstaged).toBe(2);

    // Inject error for discard_changes command
    await injectCommandError(page, 'discard_changes', 'File is locked');

    // Auto-confirm the discard confirmation dialog
    await autoConfirmDialogs(page);

    // Trigger discard via the discard button on a file (hover to reveal, then click)
    const file = rightPanel.getUnstagedFile('src/main.ts');
    await file.hover();
    // The tower row's discard action is data-action-tagged (no title attr).
    await file.locator('button[data-action="discard"]').click();

    // Error toast/banner should appear
    const errorIndicator = page
      .locator('.toast.error, .error-banner, .error-message, ui-toast .toast')
      .first();
    await expect(errorIndicator).toBeVisible({ timeout: 5000 });

    // The file should remain in the unstaged section since discard failed
    await expect(rightPanel.getUnstagedFile('src/main.ts')).toBeVisible();

    // File counts should be unchanged
    const unstagedAfter = await rightPanel.getUnstagedCount();
    expect(unstagedAfter).toBe(2);
  });
});

// RETIRED with tombstones — the whole "Changes filter" suite (11 tests)
// targeted the old gn-file-status filter surface: .filter-input/.filter-clear,
// the "X of Y files match the filter" section counts, .no-match-state, the
// filter-scoped Stage-all title ("Stage N files matching the filter"), the
// filtered 's'/palette toasts ("Staged N of M files", "Nothing to stage"),
// and the tree view (.view-toggle/.folder-item). The approved tower prototype
// (docs/prototypes/2026-12-13-tower-replica.html) has NO working-copy filter —
// its only filter is the sidebar ref filter (#side-filter-input) — and its
// stage-all is silent (prototype line 821: move the files, no toast). The
// tower port is faithful: ui-working-copy groups Staged/Changes/Untracked
// with plain group labels. The live wiring these tests double-covered is
// pinned elsewhere: 's' → stage_files and palette "Stage all" → stage_files
// by keyboard.spec.ts, and stageAll()'s re-read-first contract by the
// ui-working-copy unit suite.

// RESCUED from the retired suite: the conflict guard is live tower behavior
// (only the filter framing was dead), so the unfiltered shape of "stage-all
// skips conflicted files and says so" is pinned here.
test.describe('Stage all shortcut', () => {
  test('stage-all skips conflicted files and says so', async ({ page }) => {
    await setupOpenRepository(
      page,
      withModifiedFiles([
        { path: 'src/utils/helper.ts', status: 'modified', isStaged: false, isConflicted: false },
        { path: 'src/utils/merge.ts', status: 'conflicted', isStaged: false, isConflicted: true },
        { path: 'README.md', status: 'modified', isStaged: false, isConflicted: false },
      ])
    );

    await startCommandCapture(page);
    await page.keyboard.press('s');

    await waitForCommand(page, 'stage_files');
    const args = (await findCommand(page, 'stage_files'))[0].args as { paths: string[] };
    // The conflicted path is dropped before the backend call; the rest stage.
    expect(args.paths).toEqual(['src/utils/helper.ts', 'README.md']);

    // The warning says what was left alone — the toast is the only signal.
    await expect(
      page.locator('ui-toast .toast', { hasText: '1 conflicted file skipped' }),
    ).toBeVisible();
  });
});
