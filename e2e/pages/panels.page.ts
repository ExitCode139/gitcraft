import type { Page, Locator } from '@playwright/test';

/**
 * Left Panel Page Object
 * Provides access to branches, stashes, and tags
 */
export class LeftPanelPage {
  readonly page: Page;
  readonly panel: Locator;

  // Section headers (for expanding/collapsing)
  readonly stashesHeader: Locator;
  readonly tagsHeader: Locator;

  // Branch list
  readonly branchList: Locator;
  readonly remoteBranchList: Locator;
  readonly localBranches: Locator;
  readonly remoteBranches: Locator;
  readonly currentBranch: Locator;

  // Stash list
  readonly stashList: Locator;
  readonly stashItems: Locator;
  readonly stashDetails: Locator;

  // Tag list
  readonly tagList: Locator;
  readonly tagItems: Locator;

  constructor(page: Page) {
    this.page = page;
    this.panel = page.locator('ui-sidebar');

    // Section headers - used to expand/collapse sections
    this.stashesHeader = page.getByText('Stashes').first();
    this.tagsHeader = page.getByText('Tags').first();

    // Branch list - use role-based selectors that work with shadow DOM
    // Tower rewrite Task 8: the sidebar hosts TWO ui-branch-list instances
    // (the Local and Remote toggle rows, ui-sidebar.ts:439/453). The local one
    // is the default surface; remote-scope rows live in the second instance.
    this.branchList = page.locator(
      'ui-sidebar .side-row[data-node="local"] + .side-body ui-branch-list'
    );
    this.remoteBranchList = page.locator(
      'ui-sidebar .side-row[data-node="remote"] + .side-body ui-branch-list'
    );
    // Local branches are branch-item elements inside .local-section
    this.localBranches = this.branchList.locator('.local-section li.branch-item');
    // Remote branches: the remote-scope list renders them FLAT (no per-remote
    // group headers any more — Tower Task 8 ruling), so scope to that instance.
    this.remoteBranches = this.remoteBranchList.locator('li.branch-item');
    this.currentBranch = this.branchList.locator('li.branch-item.active').first();

    // Stash list - the component itself
    this.stashList = page.locator('ui-stash-list');
    // Stash items are rendered with stash-item class
    this.stashItems = this.stashList.locator('.stash-item');
    // The inline `git stash show` preview, revealed by clicking a stash row
    this.stashDetails = this.stashList.locator('.stash-details');

    // Tag list - the component itself
    this.tagList = page.locator('ui-tag-list');
    // Tag items are rendered with tag-item class
    this.tagItems = this.tagList.locator('.tag-item');
  }

  /**
   * Expand the stashes section
   */
  async expandStashes(): Promise<void> {
    await this.stashesHeader.click();
  }

  /**
   * Expand the tags section
   */
  async expandTags(): Promise<void> {
    await this.tagsHeader.click();
  }

  /**
   * Get a branch item by name
   */
  getBranch(name: string): Locator {
    // Search within the branch list component by title attribute (shorthand name)
    return this.branchList.locator(`li.branch-item[title="${name}"]`);
  }

  /**
   * Reveal the remote branches of `remoteName` (e.g., 'origin').
   * The tower's Remote toggle row renders every remote branch FLAT — no
   * per-remote group headers to expand (Tower Task 8 ruling) — so this opens
   * the (collapsed-by-default) Remote section and waits for the rows.
   */
  async expandRemote(remoteName: string): Promise<void> {
    const row = this.page.locator('ui-sidebar .side-row[data-node="remote"]');
    const body = this.page.locator('ui-sidebar .side-row[data-node="remote"] + .side-body');
    if (((await body.getAttribute('class')) ?? '').includes('collapsed')) {
      await row.click();
    }
    await this.remoteBranchList.waitFor({ state: 'visible' });

    // Wait for branches to be loaded by checking that the "Loading branches..."
    // text is gone. Use Playwright locators which auto-pierce shadow DOM.
    const loadingIndicator = this.remoteBranchList.locator('.loading');
    await loadingIndicator.waitFor({ state: 'hidden', timeout: 10000 }).catch(() => {
      // If loading indicator was never present (already loaded), that's fine
    });

    // Remote branches have titles like "origin/feature-x" in the flat list.
    await this.remoteBranchList
      .locator(`li.branch-item[title^="${remoteName}/"]`)
      .first()
      .waitFor({ state: 'visible', timeout: 10000 });
  }

  /**
   * Get a remote branch item by remote name and branch shorthand
   * @param remoteName The remote name (e.g., 'origin')
   * @param shorthand The branch shorthand without remote prefix (e.g., 'feature/my-branch')
   */
  getRemoteBranch(remoteName: string, shorthand: string): Locator {
    // Remote branches are <li> elements in the remote-scope list with
    // title="${remoteName}/${shorthand}" (the full ref name).
    return this.remoteBranchList.locator(`li.branch-item[title="${remoteName}/${shorthand}"]`);
  }

  /**
   * Click on a branch to checkout
   */
  async checkoutBranch(name: string): Promise<void> {
    await this.getBranch(name).click();
  }

  /**
   * Right-click a branch to open context menu
   */
  async openBranchContextMenu(name: string): Promise<void> {
    await this.getBranch(name).click({ button: 'right' });
  }

  /**
   * Get a stash item by index
   */
  getStash(index: number): Locator {
    return this.stashItems.nth(index);
  }

  /**
   * Get a tag by name
   */
  getTag(name: string): Locator {
    return this.tagItems.filter({ hasText: name });
  }

  /**
   * Check if panel is visible
   */
  async isVisible(): Promise<boolean> {
    return this.panel.isVisible();
  }

  /**
   * Count local branches
   */
  async getLocalBranchCount(): Promise<number> {
    return this.localBranches.count();
  }

  /**
   * Count stashes
   */
  async getStashCount(): Promise<number> {
    return this.stashItems.count();
  }

  /**
   * Count tags
   */
  async getTagCount(): Promise<number> {
    return this.tagItems.count();
  }
}

/**
 * Right Panel Page Object
 * Provides access to file status, staging, and commit
 */
export class RightPanelPage {
  readonly page: Page;
  readonly panel: Locator;

  // File status (working copy)
  readonly fileStatus: Locator;
  readonly stagedSection: Locator;
  readonly unstagedSection: Locator;
  readonly stagedFiles: Locator;
  readonly unstagedFiles: Locator;

  // Stage/unstage buttons
  readonly stageAllButton: Locator;
  readonly unstageAllButton: Locator;

  // Commit panel
  readonly commitPanel: Locator;
  readonly commitMessage: Locator;
  readonly commitButton: Locator;
  readonly aiGenerateButton: Locator;

  // Commit details (Details tab)
  readonly commitDetails: Locator;
  readonly commitSha: Locator;
  readonly commitAuthor: Locator;
  readonly commitDate: Locator;
  readonly commitFilesChanged: Locator;

  constructor(page: Page) {
    this.page = page;
    this.panel = page.locator('ui-right-pane');

    // (The old Changes/Details/Analytics tabs died with the right-panel tab
    // strip — the tower pane is MODE-DRIVEN; the dead locators and
    // switchTo* methods were removed in the Task 12 e2e migration.)

    // File status — the working copy (Task 6 anatomy): sticky group labels
    // (.wc-group-label[data-group]) with counts (.wc-group-count), then
    // .wc-file row buttons carrying title="<path>" and hover actions.
    this.fileStatus = page.locator('ui-working-copy');
    // Staged section - look for the component containing the "Staged Changes" label
    this.stagedSection = page.locator('ui-working-copy').filter({ hasText: 'Staged' });
    // Unstaged files live in the same component ("Changes" group)
    this.unstagedSection = page.locator('ui-working-copy');
    // Rows are .wc-file buttons: staged rows carry an Unstage action, unstaged
    // rows a Stage action (conflicted rows carry neither).
    this.stagedFiles = page.locator(
      'ui-working-copy .wc-file:has(button[data-action="unstage"])'
    );
    this.unstagedFiles = page.locator(
      'ui-working-copy .wc-file:has(button[data-action="stage"])'
    );

    // Stage/unstage buttons — the group-level all buttons (only rendered while
    // the group has entries)
    this.stageAllButton = page.locator('ui-working-copy .wc-stage-all-btn');
    this.unstageAllButton = page.locator('ui-working-copy .wc-unstage-all-btn');

    // Commit panel - use getByRole for accessible elements
    this.commitPanel = page.locator('ui-commit-panel');
    this.commitMessage = page.getByRole('textbox', { name: /Summary/i });
    this.commitButton = page.getByRole('button', { name: 'Commit', exact: true });
    // AI generate button - use class selector for reliability (text varies: "Generate with AI" or "Configure AI")
    this.aiGenerateButton = page.locator('ui-commit-panel .generate-btn');

    // Commit details - ui-commit-details component
    this.commitDetails = page.locator('ui-commit-details');
    this.commitSha = this.commitDetails.locator('.commit-sha');
    this.commitAuthor = this.commitDetails.locator('.commit-author');
    this.commitDate = this.commitDetails.locator('.commit-date');
    this.commitFilesChanged = this.commitDetails.locator('.file-item');
  }

  /**
   * Get an unstaged file by path
   */
  getUnstagedFile(path: string): Locator {
    // Rows are .wc-file buttons carrying title="<path>" within ui-working-copy
    return this.page.locator(`ui-working-copy .wc-file[title="${path}"]`);
  }

  /**
   * Get a staged file by path
   */
  getStagedFile(path: string): Locator {
    // Rows are .wc-file buttons carrying title="<path>" within ui-working-copy
    return this.page.locator(`ui-working-copy .wc-file[title="${path}"]`);
  }

  /**
   * Stage a specific file
   */
  async stageFile(path: string): Promise<void> {
    const file = this.getUnstagedFile(path);
    // Hover first to reveal the file action buttons (hidden until hover)
    await file.hover();
    await file.locator('button[data-action="stage"]').click();
  }

  /**
   * Unstage a specific file
   */
  async unstageFile(path: string): Promise<void> {
    const file = this.getStagedFile(path);
    // Hover first to reveal the file action buttons (hidden until hover)
    await file.hover();
    await file.locator('button[data-action="unstage"]').click();
  }

  /**
   * Stage all files
   */
  async stageAll(): Promise<void> {
    await this.stageAllButton.click();
  }

  /**
   * Unstage all files
   */
  async unstageAll(): Promise<void> {
    await this.unstageAllButton.click();
  }

  /**
   * Enter commit message and commit
   */
  async commit(message: string): Promise<void> {
    await this.commitMessage.fill(message);
    await this.commitButton.click();
  }

  /**
   * Click the AI generate button
   */
  async generateCommitMessage(): Promise<void> {
    await this.aiGenerateButton.click();
  }

  /**
   * Wait for ui-working-copy to finish loading before reading its counts.
   *
   * The count readers below cannot distinguish "genuinely zero" from "the
   * component has not rendered its groups yet" — so they would return 0 for
   * either. That turned a slow load into a hard assertion failure rather than
   * a retry: `expect(await getStagedCount()).toBe(2)` reads once, gets 0
   * because the rows are not there yet, and fails permanently. Under a
   * full-suite parallel run that is exactly what happened, on a different spec
   * each time. Settling here fixes every call site at once instead of adding
   * a wait to each of the ~57 of them. (The working copy has no loading
   * placeholder, so this settles on the component being attached.)
   */
  private async waitForFileStatusSettled(): Promise<void> {
    const panel = this.page.locator('ui-working-copy');
    if ((await panel.count()) === 0) return;
    await panel
      .locator('.wc-file, .wc-group-label')
      .first()
      .waitFor({ state: 'attached', timeout: 10000 })
      .catch(() => {
        // Never rendered a single row or group — nothing to wait for.
      });
  }

  /**
   * Get count of staged files
   */
  async getStagedCount(): Promise<number> {
    // The Staged group label carries .wc-group-count with the staged file count
    await this.waitForFileStatusSettled();
    try {
      const countText = await this.page
        .locator('ui-working-copy .wc-group-label[data-group="staged"] .wc-group-count')
        .textContent();
      return parseInt(countText || '0', 10);
    } catch {
      return 0;
    }
  }

  /**
   * Get count of unstaged files
   */
  async getUnstagedCount(): Promise<number> {
    // The "Changes" group label carries .wc-group-count (untracked files live
    // in their own group and are not counted here)
    await this.waitForFileStatusSettled();
    try {
      const countText = await this.page
        .locator('ui-working-copy .wc-group-label[data-group="changes"] .wc-group-count')
        .textContent();
      return parseInt(countText || '0', 10);
    } catch {
      return 0;
    }
  }

  /**
   * Check if commit button is enabled
   */
  async isCommitEnabled(): Promise<boolean> {
    return this.commitButton.isEnabled();
  }

  /**
   * Click on a file to open diff view
   */
  async openFileDiff(path: string): Promise<void> {
    const file = this.getUnstagedFile(path).or(this.getStagedFile(path));
    await file.click();
  }

  /**
   * Check if panel is visible
   */
  async isVisible(): Promise<boolean> {
    return this.panel.isVisible();
  }
}

/**
 * Graph Panel Page Object
 * Provides access to the commit graph canvas
 */
export class GraphPanelPage {
  readonly page: Page;
  readonly canvas: Locator;
  readonly listBody: Locator;
  readonly diffOverlay: Locator;
  readonly blameOverlay: Locator;

  constructor(page: Page) {
    this.page = page;
    this.canvas = page.locator('ui-commit-list');
    // The keyboard target: the list's scroll container (role=listbox,
    // tabindex=0). The canvas's internal <canvas role="img"> became this.
    this.listBody = page.locator('ui-commit-list .view-body');
    this.diffOverlay = page.locator('ui-diff-view');
    this.blameOverlay = page.locator('ui-blame-view');
  }

  /**
   * Check if graph canvas is visible
   */
  async isVisible(): Promise<boolean> {
    return this.canvas.isVisible();
  }

  /**
   * Check if diff overlay is visible
   */
  async isDiffVisible(): Promise<boolean> {
    return this.diffOverlay.isVisible();
  }

  /**
   * Close diff overlay
   */
  async closeDiff(): Promise<void> {
    await this.page.keyboard.press('Escape');
    await this.diffOverlay.waitFor({ state: 'hidden' });
  }

  /**
   * Check if blame overlay is visible
   */
  async isBlameVisible(): Promise<boolean> {
    return this.blameOverlay.isVisible();
  }

  /**
   * Close blame overlay
   */
  async closeBlame(): Promise<void> {
    await this.page.keyboard.press('Escape');
    await this.blameOverlay.waitFor({ state: 'hidden' });
  }

  /**
   * Navigate commits with keyboard
   */
  async navigateDown(): Promise<void> {
    await this.listBody.focus();
    await this.page.keyboard.press('ArrowDown');
  }

  /**
   * Navigate commits with keyboard
   */
  async navigateUp(): Promise<void> {
    await this.listBody.focus();
    await this.page.keyboard.press('ArrowUp');
  }

  /**
   * Navigate to first commit
   */
  async navigateToFirst(): Promise<void> {
    await this.listBody.focus();
    await this.page.keyboard.press('Home');
  }

  /**
   * Navigate to last commit
   */
  async navigateToLast(): Promise<void> {
    await this.listBody.focus();
    await this.page.keyboard.press('End');
  }
}
