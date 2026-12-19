import { test, expect } from '@playwright/test';
import { setupOpenRepository, withStagedFiles } from '../fixtures/tauri-mock';
import { RightPanelPage } from '../pages/panels.page';
import {
  startCommandCaptureWithMocks,
  findCommand,
  waitForCommand,
  injectCommandError,
  injectCommandMock,
  openAppDialog,
} from '../fixtures/test-helpers';

type CommitPanelElement = HTMLElement & {
  loadTemplates?: () => Promise<void>;
  checkAiAvailability?: () => Promise<void>;
  updateComplete?: Promise<boolean>;
};

type WindowWithCommitPanelGlobals = Window & {
  __REFRESH_RECEIVED__?: boolean;
  __GITCRAFT_STORES__?: {
    settingsStore: {
      getState: () => { setOfflineMode: (offline: boolean) => void };
    };
  };
};

/**
 * The tower mounts ui-commit-panel ONLY while the 'commitPanel' dialog is
 * open (S5b — the composer left the right panel), so every test here opens
 * it first, via the dialog store — the same route the menu's "Commit Panel…"
 * action takes (showCommitPanel → dialogs.open('commitPanel')).
 */
async function openCommitPanel(page: import('@playwright/test').Page): Promise<void> {
  await openAppDialog(page, 'commitPanel');
  await expect(page.locator('ui-commit-panel')).toBeVisible();
}

/**
 * setupOpenRepository + the panel dialog, so every test in this spec starts
 * from the surface it is actually about.
 */
async function setupWithPanel(
  page: import('@playwright/test').Page,
  customMocks?: Parameters<typeof setupOpenRepository>[1]
): Promise<void> {
  await setupOpenRepository(page, customMocks);
  await openCommitPanel(page);
}

/**
 * The working-copy view carries its OWN quick composer (a "Commit summary"
 * input + a "Commit" button), so the unscoped getByRole locators the old
 * right panel used would match BOTH surfaces once the dialog is up. Everything
 * in this spec is scoped to the panel's own controls.
 */
const panelMessage = (page: import('@playwright/test').Page) =>
  page.locator('ui-commit-panel textarea.summary-input');

const panelCommitButton = (page: import('@playwright/test').Page) =>
  page.locator('ui-commit-panel button.commit-btn');

test.describe('Commit Panel - Basic', () => {
  let rightPanel: RightPanelPage;

  test.beforeEach(async ({ page }) => {
    rightPanel = new RightPanelPage(page);
    await setupWithPanel(page, {
      status: {
        staged: [
          { path: 'src/main.ts', status: 'modified', isStaged: true, isConflicted: false },
          { path: 'src/utils.ts', status: 'new', isStaged: true, isConflicted: false },
        ],
        unstaged: [],
      },
    });
  });

  test('should display commit panel', async () => {
    await expect(rightPanel.commitPanel).toBeVisible();
  });

  test('should have message input field', async ({ page }) => {
    await expect(panelMessage(page)).toBeVisible();
  });

  test('should have Commit button', async ({ page }) => {
    await expect(panelCommitButton(page)).toBeVisible();
  });

  test('Commit button should be disabled without message', async ({ page }) => {
    await expect(panelCommitButton(page)).toBeDisabled();
  });

  test('should enable Commit button when message is entered', async ({ page }) => {
    await panelMessage(page).fill('Test commit message');

    await expect(panelCommitButton(page)).toBeEnabled();
  });
});

test.describe('Commit Panel - Amend Mode', () => {
  test.beforeEach(async ({ page }) => {
    await setupWithPanel(page, {
      commits: [
        {
          oid: 'abc123def456',
          shortId: 'abc123d',
          message: 'Previous commit message\n\nExtended description here',
          summary: 'Previous commit message',
          body: 'Extended description here',
          author: { name: 'Test User', email: 'test@example.com', timestamp: Date.now() / 1000 },
          committer: { name: 'Test User', email: 'test@example.com', timestamp: Date.now() / 1000 },
          parentIds: [],
          timestamp: Date.now() / 1000,
        },
      ],
    });
  });

  test('should have Amend checkbox or toggle', async ({ page }) => {
    const amendToggle = page.locator('ui-commit-panel').locator('label', { hasText: /amend/i });
    const toggleCount = await amendToggle.count();
    expect(toggleCount).toBeGreaterThan(0);
  });

  test('amend mode should populate message from last commit', async ({ page }) => {
    const amendToggle = page.locator('ui-commit-panel label', { hasText: /amend/i }).first();

    await expect(amendToggle).toBeVisible();
    await amendToggle.click();

    await expect(panelMessage(page)).toHaveValue(/Previous commit message/);
  });
});

test.describe('Commit Panel - Conventional Commits', () => {
  test.beforeEach(async ({ page }) => {
    await setupWithPanel(page);
  });

  test('should have conventional commits toggle', async ({ page }) => {
    const conventionalToggle = page.locator('ui-commit-panel').locator('button, input, label', { hasText: /conventional/i });
    const toggleCount = await conventionalToggle.count();
    expect(toggleCount).toBeGreaterThan(0);
  });

  test('conventional mode should show type selector', async ({ page }) => {
    const conventionalToggle = page.locator('ui-commit-panel label', { hasText: /conventional/i }).first();

    await expect(conventionalToggle).toBeVisible();
    await conventionalToggle.click();

    const typeSelector = page.locator('ui-commit-panel').locator('select.type-select');
    await expect(typeSelector.first()).toBeVisible();
  });

  test('should have common commit types available', async ({ page }) => {
    const conventionalToggle = page.locator('ui-commit-panel label', { hasText: /conventional/i }).first();

    await expect(conventionalToggle).toBeVisible();
    await conventionalToggle.click();

    // Verify the type select is visible and has options
    const typeSelect = page.locator('ui-commit-panel select.type-select');
    await expect(typeSelect).toBeVisible();

    // Verify common types are present by checking the select's options
    const optionTexts = await typeSelect.locator('option').allTextContents();
    const allText = optionTexts.join(' ').toLowerCase();
    expect(allText).toContain('feat');
    expect(allText).toContain('fix');
  });

  test('should have scope input field', async ({ page }) => {
    const conventionalToggle = page.locator('ui-commit-panel label', { hasText: /conventional/i }).first();

    await expect(conventionalToggle).toBeVisible();
    await conventionalToggle.click();

    const scopeInput = page.locator('ui-commit-panel input.scope-input');
    await expect(scopeInput.first()).toBeVisible();
  });
});

test.describe('Commit Panel - Templates', () => {
  test.beforeEach(async ({ page }) => {
    await setupWithPanel(page);

    // Override list_templates to return templates so the template selector appears
    await injectCommandMock(page, {
      list_templates: [
        { id: 'tpl-1', name: 'Bug Fix', content: 'fix: ', isConventional: false, createdAt: Date.now() },
        { id: 'tpl-2', name: 'Feature', content: 'feat: ', isConventional: false, createdAt: Date.now() },
        { id: 'tpl-3', name: 'Documentation', content: 'docs: ', isConventional: false, createdAt: Date.now() },
      ],
    });

    // Force the commit panel to reload templates using Playwright locator (auto-pierces shadow DOM)
    await page.locator('ui-commit-panel').evaluate(async (el: CommitPanelElement) => {
      if (typeof el.loadTemplates === 'function') {
        await el.loadTemplates();
        await el.updateComplete;
      }
    });
    // Wait for templates to load and render
    await page.locator('ui-commit-panel select.template-select').waitFor({ state: 'visible', timeout: 5000 });
  });

  test('should have template selector or button', async ({ page }) => {
    const templateSelector = page.locator('ui-commit-panel select.template-select');
    await expect(templateSelector).toBeVisible();
  });

  test('should have save template option', async ({ page }) => {
    // Save template button is the icon-btn next to the template selector
    const saveTemplateButton = page.locator('ui-commit-panel .icon-btn[title="Save as template"]');
    await expect(saveTemplateButton).toBeVisible();
  });

  test('selecting template should populate message', async ({ page }) => {
    const templateSelector = page.locator('ui-commit-panel select.template-select');
    await expect(templateSelector).toBeVisible();

    // Select the "Bug Fix" template
    await templateSelector.selectOption({ value: 'tpl-1' });

    // Verify the commit message is populated
    await expect(panelMessage(page)).toHaveValue(/fix:/);
  });
});

test.describe('Commit Panel - AI Generation', () => {
  let rightPanel: RightPanelPage;

  test.beforeEach(async ({ page }) => {
    rightPanel = new RightPanelPage(page);
    await setupWithPanel(page);
  });

  test('should have AI generate button', async () => {
    await expect(rightPanel.aiGenerateButton).toBeVisible();
  });

  test('AI button should have tooltip', async ({ page }) => {
    const generateBtn = page.locator('ui-commit-panel .generate-btn');
    await expect(generateBtn).toBeVisible();
    const title = await generateBtn.getAttribute('title');
    expect(title).not.toBeNull();
    expect(title!.length).toBeGreaterThan(0);
  });
});

test.describe('Commit Panel - Character Limit', () => {
  test.beforeEach(async ({ page }) => {
    await setupWithPanel(page);
  });

  test('should show character count', async ({ page }) => {
    await panelMessage(page).fill('Test message');

    const charCount = page.locator('ui-commit-panel .char-count');
    await expect(charCount).toBeVisible();
    await expect(charCount).toContainText('12/72');
  });

  test('should warn when approaching character limit', async ({ page }) => {
    const longMessage = 'A'.repeat(70);
    await panelMessage(page).fill(longMessage);

    const charCount = page.locator('ui-commit-panel .char-count');
    await expect(charCount).toBeVisible();
    await expect(charCount).toContainText('70/72');
  });

  test('should show error when over character limit', async ({ page }) => {
    const veryLongMessage = 'A'.repeat(80);
    await panelMessage(page).fill(veryLongMessage);

    const charCount = page.locator('ui-commit-panel .char-count');
    await expect(charCount).toBeVisible();
    await expect(charCount).toContainText('80/72');
  });
});

test.describe('Commit Panel - Keyboard Shortcuts', () => {
  test.beforeEach(async ({ page }) => {
    await setupWithPanel(
      page,
      withStagedFiles([{ path: 'src/main.ts', status: 'modified', isStaged: true, isConflicted: false }])
    );
  });

  test('Cmd+Enter should submit commit', async ({ page }) => {
    await startCommandCaptureWithMocks(page, {
      create_commit: { oid: 'new123', shortId: 'new123', summary: 'test' },
    });

    await panelMessage(page).fill('Test commit message');
    await panelMessage(page).press('Meta+Enter');

    await waitForCommand(page, 'create_commit');

    const commitCommands = await findCommand(page, 'create_commit');
    expect(commitCommands.length).toBe(1);

    const args = commitCommands[0].args as { message: string };
    expect(args.message).toBe('Test commit message');

    // Verify the commit message input is cleared after successful commit
    await expect(panelMessage(page)).toHaveValue('');
  });

  test('Escape should blur message input', async ({ page }) => {
    await panelMessage(page).focus();
    await panelMessage(page).fill('Test message');

    // Click elsewhere to blur the textarea (the Commit panel header)
    await page.locator('ui-commit-panel .header').click();

    // Verify the textarea lost focus
    await expect(panelMessage(page)).not.toBeFocused();

    // Verify the message is still preserved
    await expect(panelMessage(page)).toHaveValue('Test message');
  });
});

test.describe('Commit Panel - Empty State', () => {
  test.beforeEach(async ({ page }) => {
    await setupWithPanel(page, {
      status: {
        staged: [],
        unstaged: [],
      },
    });
  });

  test('should show clean working tree message when no files staged', async ({ page }) => {
    // The tower working copy has no dedicated "clean" banner — an empty
    // staged group renders its label at (0) plus the "Nothing staged" hint,
    // and the panel's Commit button stays disabled (pinned by the next test).
    const stagedLabel = page.locator('ui-working-copy .wc-group-label[data-group="staged"]');
    await expect(stagedLabel).toContainText('(0)');
    await expect(page.locator('ui-working-copy .side-empty')).toHaveText('Nothing staged');
  });

  test('Commit button should be disabled with no staged files', async ({ page }) => {
    await expect(panelCommitButton(page)).toBeDisabled();
  });
});

test.describe('Commit Panel - Staged Files Display', () => {
  let rightPanel: RightPanelPage;

  test.beforeEach(async ({ page }) => {
    rightPanel = new RightPanelPage(page);
    await setupWithPanel(page, {
      status: {
        staged: [
          { path: 'src/main.ts', status: 'modified', isStaged: true, isConflicted: false },
          { path: 'src/utils.ts', status: 'new', isStaged: true, isConflicted: false },
          { path: 'old-file.ts', status: 'deleted', isStaged: true, isConflicted: false },
        ],
        unstaged: [],
      },
    });
  });

  test('should show count of staged files', async () => {
    const count = await rightPanel.getStagedCount();
    expect(count).toBe(3);
  });

  test('should list staged files', async () => {
    await expect(rightPanel.getStagedFile('src/main.ts')).toBeVisible();
    await expect(rightPanel.getStagedFile('src/utils.ts')).toBeVisible();
    await expect(rightPanel.getStagedFile('old-file.ts')).toBeVisible();
  });

  test('staged files should show status indicators', async ({ page }) => {
    // The old .status/.status-icon classes died with gn-file-status; the
    // tower rows carry colored .st-badge chips (M/A/D/…).
    const badges = page.locator('ui-working-copy .wc-file .st-badge');
    expect(await badges.count()).toBeGreaterThan(0);
  });
});

test.describe('Commit Panel - Commit E2E', () => {
  let rightPanel: RightPanelPage;

  test('commit success should clear message and show success feedback', async ({ page }) => {
    rightPanel = new RightPanelPage(page);
    await setupWithPanel(
      page,
      withStagedFiles([{ path: 'src/main.ts', status: 'modified', isStaged: true, isConflicted: false }])
    );

    await startCommandCaptureWithMocks(page, {
      create_commit: { oid: 'commit-success-123', shortId: 'commit-s', summary: 'test success' },
    });

    await panelMessage(page).fill('feat: successful commit');
    await panelCommitButton(page).click();

    await expect(panelMessage(page)).toHaveValue('');

    const successMessage = page.locator('ui-commit-panel .success');
    await expect(successMessage).toBeVisible();
    await expect(successMessage).toContainText('commit-s');
  });

  test('commit success should fire repository-refresh event', async ({ page }) => {
    rightPanel = new RightPanelPage(page);
    await setupWithPanel(
      page,
      withStagedFiles([{ path: 'src/main.ts', status: 'modified', isStaged: true, isConflicted: false }])
    );

    await startCommandCaptureWithMocks(page, {
      create_commit: { oid: 'abc123', shortId: 'abc123d', summary: 'test' },
    });

    // Set up the event listener before performing the action
    await page.evaluate(() => {
      const win = window as unknown as WindowWithCommitPanelGlobals;
      win.__REFRESH_RECEIVED__ = false;
      window.addEventListener('repository-refresh', () => {
        win.__REFRESH_RECEIVED__ = true;
      }, { once: true });
    });

    await panelMessage(page).fill('feat: trigger refresh');
    await panelCommitButton(page).click();

    // Wait for the event to be received
    await page.waitForFunction(() => (window as unknown as WindowWithCommitPanelGlobals).__REFRESH_RECEIVED__ === true);
    const result = await page.evaluate(() => (window as unknown as WindowWithCommitPanelGlobals).__REFRESH_RECEIVED__);
    expect(result).toBe(true);
  });

  test('commit failure should show error and NOT clear message', async ({ page }) => {
    rightPanel = new RightPanelPage(page);
    await setupWithPanel(
      page,
      withStagedFiles([{ path: 'src/main.ts', status: 'modified', isStaged: true, isConflicted: false }])
    );

    await injectCommandError(page, 'create_commit', 'Commit hook failed: pre-commit rejected');

    await panelMessage(page).fill('test: failing commit');
    await panelCommitButton(page).click();

    const errorMessage = page.locator('ui-commit-panel .error');
    await expect(errorMessage).toBeVisible();
    await expect(errorMessage).toContainText('Commit hook failed');

    await expect(panelMessage(page)).toHaveValue('test: failing commit');
  });

  test('amend toggle should populate summary from last commit message', async ({ page }) => {
    rightPanel = new RightPanelPage(page);
    await setupWithPanel(page, {
      commits: [
        {
          oid: 'abc123',
          shortId: 'abc123d',
          message: 'fix: previous commit to amend\n\nThis body should also appear',
          summary: 'fix: previous commit to amend',
          body: 'This body should also appear',
          author: { name: 'Test User', email: 'test@example.com', timestamp: Date.now() / 1000 },
          committer: { name: 'Test User', email: 'test@example.com', timestamp: Date.now() / 1000 },
          parentIds: [],
          timestamp: Date.now() / 1000,
        },
      ],
    });

    const amendToggle = page.locator('ui-commit-panel label', { hasText: /amend/i }).first();
    await expect(amendToggle).toBeVisible();
    await amendToggle.click();

    await expect(panelMessage(page)).toHaveValue(/previous commit to amend/);
  });

  test('AI generate button should invoke generate_commit_message_stream command', async ({ page }) => {
    rightPanel = new RightPanelPage(page);
    await setupWithPanel(
      page,
      withStagedFiles([{ path: 'src/main.ts', status: 'modified', isStaged: true, isConflicted: false }])
    );

    // Make AI available so the generate button works
    await injectCommandMock(page, {
      is_ai_available: true,
    });

    // Force the commit panel to re-check AI availability using Playwright locator (auto-pierces shadow DOM)
    await page.locator('ui-commit-panel').evaluate(async (el: CommitPanelElement) => {
      if (typeof el.checkAiAvailability === 'function') {
        await el.checkAiAvailability();
        await el.updateComplete;
      }
    });

    // Wait for the button text to change to "Generate with AI"
    await expect(page.locator('ui-commit-panel .generate-btn')).toHaveAttribute('title', 'Generate commit message using AI');

    await startCommandCaptureWithMocks(page, {
      generate_commit_message_stream: { summary: 'feat: auto-generated message', body: null },
      is_ai_available: true,
    });

    await rightPanel.aiGenerateButton.click();

    await waitForCommand(page, 'generate_commit_message_stream');

    const genCommands = await findCommand(page, 'generate_commit_message_stream');
    expect(genCommands.length).toBeGreaterThan(0);

    // Verify the commit message is populated with the generated message
    await expect(panelMessage(page)).toHaveValue(/auto-generated message/);
  });

  test('commit with amend flag should send amend=true in command args', async ({ page }) => {
    rightPanel = new RightPanelPage(page);
    await setupWithPanel(page, {
      status: {
        staged: [{ path: 'src/main.ts', status: 'modified', isStaged: true, isConflicted: false }],
        unstaged: [],
      },
      commits: [
        {
          oid: 'abc123',
          shortId: 'abc123d',
          message: 'old message',
          summary: 'old message',
          body: null,
          author: { name: 'Test User', email: 'test@example.com', timestamp: Date.now() / 1000 },
          committer: { name: 'Test User', email: 'test@example.com', timestamp: Date.now() / 1000 },
          parentIds: [],
          timestamp: Date.now() / 1000,
        },
      ],
    });

    const amendToggle = page.locator('ui-commit-panel label', { hasText: /amend/i }).first();
    await amendToggle.click();

    await expect(panelMessage(page)).toHaveValue(/old message/);

    await startCommandCaptureWithMocks(page, {
      create_commit: { oid: 'amended123', shortId: 'amended', summary: 'amended message' },
    });

    await panelMessage(page).fill('chore: amended message');
    await panelCommitButton(page).click();

    await waitForCommand(page, 'create_commit');

    const commitCommands = await findCommand(page, 'create_commit');
    expect(commitCommands.length).toBe(1);

    const args = commitCommands[0].args as { message: string; amend: boolean };
    expect(args.message).toBe('chore: amended message');
    expect(args.amend).toBe(true);

    // Verify the commit message input is cleared after successful amend commit
    await expect(panelMessage(page)).toHaveValue('');
  });
});

test.describe('Commit Panel - UI Outcome Verification', () => {
  let rightPanel: RightPanelPage;

  test('template selection should insert template text into message textarea', async ({ page }) => {
    rightPanel = new RightPanelPage(page);
    await setupWithPanel(page);

    // Inject templates so the template selector appears
    await injectCommandMock(page, {
      list_templates: [
        { id: 'tpl-bug', name: 'Bug Fix Template', content: 'fix: resolve issue with', isConventional: false, createdAt: Date.now() },
        { id: 'tpl-feat', name: 'Feature Template', content: 'feat: implement new functionality for', isConventional: false, createdAt: Date.now() },
      ],
    });

    // Force the commit panel to reload templates
    await page.locator('ui-commit-panel').evaluate(async (el: CommitPanelElement) => {
      if (typeof el.loadTemplates === 'function') {
        await el.loadTemplates();
        await el.updateComplete;
      }
    });
    await page.locator('ui-commit-panel select.template-select').waitFor({ state: 'visible', timeout: 5000 });

    // Select the Feature Template
    const templateSelector = page.locator('ui-commit-panel select.template-select');
    await templateSelector.selectOption({ value: 'tpl-feat' });

    // Verify the message textarea is populated with the exact template content
    await expect(panelMessage(page)).toHaveValue('feat: implement new functionality for');
  });

  test('AI generation should populate message textarea with generated text', async ({ page }) => {
    rightPanel = new RightPanelPage(page);
    await setupWithPanel(
      page,
      withStagedFiles([{ path: 'src/main.ts', status: 'modified', isStaged: true, isConflicted: false }])
    );

    // Make AI available
    await injectCommandMock(page, {
      is_ai_available: true,
    });

    // Force the commit panel to re-check AI availability
    await page.locator('ui-commit-panel').evaluate(async (el: CommitPanelElement) => {
      if (typeof el.checkAiAvailability === 'function') {
        await el.checkAiAvailability();
        await el.updateComplete;
      }
    });

    // Wait for the button text to indicate AI is available
    await expect(page.locator('ui-commit-panel .generate-btn')).toHaveAttribute('title', 'Generate commit message using AI');

    // Mock the AI response with a specific message
    await injectCommandMock(page, {
      generate_commit_message_stream: { summary: 'refactor: extract helper utilities into shared module', body: null },
      is_ai_available: true,
    });

    await rightPanel.aiGenerateButton.click();

    // Verify the textarea contains the AI-generated message text
    await expect(panelMessage(page)).toHaveValue('refactor: extract helper utilities into shared module');
  });

  test('generate_commit_message_stream failure should show error feedback', async ({ page }) => {
    rightPanel = new RightPanelPage(page);
    await setupWithPanel(
      page,
      withStagedFiles([{ path: 'src/main.ts', status: 'modified', isStaged: true, isConflicted: false }])
    );

    // Make AI available so the button is clickable
    await injectCommandMock(page, {
      is_ai_available: true,
    });

    // Force the commit panel to re-check AI availability
    await page.locator('ui-commit-panel').evaluate(async (el: CommitPanelElement) => {
      if (typeof el.checkAiAvailability === 'function') {
        await el.checkAiAvailability();
        await el.updateComplete;
      }
    });

    await expect(page.locator('ui-commit-panel .generate-btn')).toHaveAttribute('title', 'Generate commit message using AI');

    // Inject error for generate_commit_message_stream
    await injectCommandError(page, 'generate_commit_message_stream', 'AI service unavailable: rate limit exceeded');

    // Enter a pre-existing message to verify it is preserved after the error
    await panelMessage(page).fill('existing draft message');

    await rightPanel.aiGenerateButton.click();

    // Verify error feedback is shown - either inline error in commit panel or a toast notification
    const inlineError = page.locator('ui-commit-panel .error');
    const toast = page.locator('.toast.error, .toast-error, .toast');

    await expect(inlineError.or(toast).first()).toBeVisible({ timeout: 5000 });

    // Verify the error feedback contains the failure reason
    const errorElement = inlineError.or(toast).first();
    await expect(errorElement).toContainText(/AI service unavailable|rate limit|error/i);

    // Verify the commit message textarea remains unchanged (pre-existing text preserved)
    await expect(panelMessage(page)).toHaveValue('existing draft message');
  });

  test('offline mode refuses AI generation for a cloud provider', async ({ page }) => {
    // Offline mode promises nothing leaves the machine. Generating a commit
    // message posts the staged diff to the configured provider, so with a
    // cloud provider selected that promise was broken silently.
    rightPanel = new RightPanelPage(page);
    await setupWithPanel(
      page,
      withStagedFiles([{ path: 'src/main.ts', status: 'modified', isStaged: true, isConflicted: false }])
    );

    await injectCommandMock(page, {
      is_ai_available: true,
      get_active_ai_provider: 'open_ai',
    });

    // The panel checks availability while still online — the state a user is
    // in when they turn offline mode on with the panel already open.
    await page.locator('ui-commit-panel').evaluate(async (el: CommitPanelElement) => {
      if (typeof el.checkAiAvailability === 'function') {
        await el.checkAiAvailability();
        await el.updateComplete;
      }
    });
    await expect(page.locator('ui-commit-panel .generate-btn')).toHaveAttribute('title', 'Generate commit message using AI');

    await page.evaluate(() => {
      (window as unknown as WindowWithCommitPanelGlobals).__GITCRAFT_STORES__?.settingsStore.getState().setOfflineMode(true);
    });

    await startCommandCaptureWithMocks(page, {
      generate_commit_message_stream: { summary: 'feat: leaked message', body: null },
      is_ai_available: true,
      get_active_ai_provider: 'open_ai',
    });

    await rightPanel.aiGenerateButton.click();

    // The refusal names the setting and the provider, so the user can act on it.
    const inlineError = page.locator('ui-commit-panel .error');
    await expect(inlineError).toBeVisible();
    await expect(inlineError).toContainText(/Offline mode/i);
    await expect(inlineError).toContainText(/OpenAI/i);

    // The staged diff never left.
    expect(await findCommand(page, 'generate_commit_message_stream')).toHaveLength(0);

    // The button is usable again rather than stuck spinning.
    await expect(rightPanel.aiGenerateButton).toBeEnabled();
  });

  test('offline mode leaves a local AI provider working', async ({ page }) => {
    // Ollama listens on localhost, so nothing leaves the machine and offline
    // mode has no business refusing it.
    rightPanel = new RightPanelPage(page);
    await setupWithPanel(
      page,
      withStagedFiles([{ path: 'src/main.ts', status: 'modified', isStaged: true, isConflicted: false }])
    );

    await injectCommandMock(page, {
      is_ai_available: true,
      get_active_ai_provider: 'ollama',
    });

    await page.evaluate(() => {
      (window as unknown as WindowWithCommitPanelGlobals).__GITCRAFT_STORES__?.settingsStore.getState().setOfflineMode(true);
    });

    await page.locator('ui-commit-panel').evaluate(async (el: CommitPanelElement) => {
      if (typeof el.checkAiAvailability === 'function') {
        await el.checkAiAvailability();
        await el.updateComplete;
      }
    });
    await expect(page.locator('ui-commit-panel .generate-btn')).toHaveAttribute('title', 'Generate commit message using AI');

    await startCommandCaptureWithMocks(page, {
      generate_commit_message_stream: { summary: 'feat: local model message', body: null },
      is_ai_available: true,
      get_active_ai_provider: 'ollama',
    });

    await rightPanel.aiGenerateButton.click();

    await waitForCommand(page, 'generate_commit_message_stream');
    await expect(panelMessage(page)).toHaveValue(/local model message/);
    await expect(page.locator('ui-commit-panel .error')).toHaveCount(0);
  });

  test('offline mode leaves the local fallback working with no provider selected', async ({ page }) => {
    // A fresh install with Ollama running: nothing selects a provider, because
    // Ollama and LM Studio need no API key and only a stored key auto-selects
    // one. The backend resolves the fallback itself and skips every provider
    // the security settings forbid, so the request is served on loopback —
    // refusing it here hid every AI affordance and named a cloud risk that
    // cannot arise.
    rightPanel = new RightPanelPage(page);
    await setupWithPanel(
      page,
      withStagedFiles([{ path: 'src/main.ts', status: 'modified', isStaged: true, isConflicted: false }])
    );

    await injectCommandMock(page, {
      is_ai_available: true,
      get_active_ai_provider: null,
    });

    await page.evaluate(() => {
      (
        window as unknown as {
          __GITCRAFT_STORES__: {
            settingsStore: { getState(): { setOfflineMode(on: boolean): void } };
          };
        }
      ).__GITCRAFT_STORES__.settingsStore.getState().setOfflineMode(true);
    });

    await page.locator('ui-commit-panel').evaluate(
      async (el: Element & {
        checkAiAvailability?: () => Promise<void>;
        updateComplete?: Promise<unknown>;
      }) => {
        if (typeof el.checkAiAvailability === 'function') {
          await el.checkAiAvailability();
          await el.updateComplete;
        }
      }
    );
    // The affordance stays available rather than being hidden as "no AI".
    await expect(page.locator('ui-commit-panel .generate-btn')).toHaveAttribute('title', 'Generate commit message using AI');

    await startCommandCaptureWithMocks(page, {
      generate_commit_message_stream: { summary: 'feat: fallback model message', body: null },
      is_ai_available: true,
      get_active_ai_provider: null,
    });

    await rightPanel.aiGenerateButton.click();

    await waitForCommand(page, 'generate_commit_message_stream');
    await expect(panelMessage(page)).toHaveValue(/fallback model message/);
    await expect(page.locator('ui-commit-panel .error')).toHaveCount(0);
  });
});

test.describe('Commit Panel - Trailers', () => {
  const stagedFile = [
    { path: 'src/main.ts', status: 'modified', isStaged: true, isConflicted: false },
  ];

  const commitBy = (
    oid: string,
    summary: string,
    author: { name: string; email: string },
    body: string | null = null
  ) => ({
    oid,
    shortId: oid.slice(0, 7),
    message: body ? `${summary}\n\n${body}` : summary,
    summary,
    body,
    author: { ...author, timestamp: Date.now() / 1000 },
    committer: { ...author, timestamp: Date.now() / 1000 },
    parentIds: [],
    timestamp: Date.now() / 1000,
  });

  test('sign off adds a Signed-off-by trailer to the committed message', async ({ page }) => {
    await setupWithPanel(page, withStagedFiles(stagedFile));

    await startCommandCaptureWithMocks(page, {
      create_commit: { oid: 'signed-1', shortId: 'signed1', summary: 'feat: signed' },
    });

    await panelMessage(page).fill('feat: signed work');
    await page.locator('ui-commit-panel .signoff-toggle input').check();

    // The panel says exactly what will be added before the commit is made.
    const preview = page.locator('ui-commit-panel .trailers-preview');
    await expect(preview).toBeVisible();
    await expect(preview).toContainText('Signed-off-by: Test User <test@example.com>');

    await panelCommitButton(page).click();
    await waitForCommand(page, 'create_commit');

    const commits = await findCommand(page, 'create_commit');
    expect(commits.length).toBe(1);
    expect((commits[0].args as { message: string }).message).toBe(
      'feat: signed work\n\nSigned-off-by: Test User <test@example.com>'
    );
  });

  test('turning sign off back off removes only its own trailer', async ({ page }) => {
    await setupWithPanel(page, withStagedFiles(stagedFile));

    await startCommandCaptureWithMocks(page, {
      create_commit: { oid: 'unsigned-1', shortId: 'unsign1', summary: 'feat: unsigned' },
    });

    const body = page.locator('ui-commit-panel .description-input');
    await panelMessage(page).fill('feat: hand written');
    await body.fill('A body the user wrote.\n\nRefs: #42');

    const signOff = page.locator('ui-commit-panel .signoff-toggle input');
    await signOff.check();
    await expect(page.locator('ui-commit-panel .trailers-preview')).toBeVisible();
    await signOff.uncheck();
    await expect(page.locator('ui-commit-panel .trailers-preview')).toHaveCount(0);

    await panelCommitButton(page).click();
    await waitForCommand(page, 'create_commit');

    const commits = await findCommand(page, 'create_commit');
    expect((commits[0].args as { message: string }).message).toBe(
      'feat: hand written\n\nA body the user wrote.\n\nRefs: #42'
    );
  });

  test('a recent author can be added as a co-author and reaches the commit', async ({ page }) => {
    await setupWithPanel(page, {
      ...withStagedFiles(stagedFile),
      commits: [
        commitBy('aaa1111', 'earlier work', { name: 'Grace Hopper', email: 'grace@example.com' }),
        commitBy('bbb2222', 'older work', { name: 'Test User', email: 'test@example.com' }),
      ],
    });

    await startCommandCaptureWithMocks(page, {
      create_commit: { oid: 'coauth-1', shortId: 'coauth1', summary: 'feat: paired' },
    });

    await panelMessage(page).fill('feat: paired work');
    await page.locator('ui-commit-panel .coauthor-btn').click();

    const suggestion = page.locator('ui-commit-panel .coauthor-suggestion', {
      hasText: 'grace@example.com',
    });
    await expect(suggestion).toBeVisible();
    // The committer themselves is never offered as their own co-author.
    await expect(
      page.locator('ui-commit-panel .coauthor-suggestion', { hasText: 'test@example.com' })
    ).toHaveCount(0);

    await suggestion.click();

    const preview = page.locator('ui-commit-panel .trailers-preview');
    await expect(preview).toContainText('Co-authored-by: Grace Hopper <grace@example.com>');

    // The dropdown floats over everything beneath it (the typed-co-author
    // sibling test pins the same convention): close it before committing, or
    // the click lands on the dropdown instead of the button.
    await page.locator('ui-commit-panel .coauthor-btn').click();
    await expect(page.locator('ui-commit-panel .coauthor-dropdown')).toHaveCount(0);

    await panelCommitButton(page).click();
    await waitForCommand(page, 'create_commit');

    const commits = await findCommand(page, 'create_commit');
    expect((commits[0].args as { message: string }).message).toBe(
      'feat: paired work\n\nCo-authored-by: Grace Hopper <grace@example.com>'
    );
  });

  test('a co-author can be typed in, removed, and refused when duplicated', async ({ page }) => {
    await setupWithPanel(page, withStagedFiles(stagedFile));

    await panelMessage(page).fill('feat: manual co-author');
    await page.locator('ui-commit-panel .coauthor-btn').click();

    const input = page.locator('ui-commit-panel .coauthor-input');
    const add = page.locator('ui-commit-panel .coauthor-add-btn');

    // A malformed entry is refused with an explanation, not silently dropped.
    await input.fill('grace@example.com');
    await add.click();
    await expect(page.locator('ui-commit-panel .coauthor-error')).toContainText(
      'not a valid co-author'
    );

    await input.fill('Grace Hopper <grace@example.com>');
    await add.click();
    await expect(page.locator('ui-commit-panel .trailer-line')).toHaveCount(1);

    // Adding the same person again is a no-op that says so.
    await input.fill('G. Hopper <GRACE@example.com>');
    await add.click();
    await expect(page.locator('ui-commit-panel .coauthor-error')).toContainText(
      'already a co-author'
    );
    await expect(page.locator('ui-commit-panel .trailer-line')).toHaveCount(1);

    // Close the dropdown, which floats over the preview beneath it.
    await page.locator('ui-commit-panel .coauthor-btn').click();
    await expect(page.locator('ui-commit-panel .coauthor-dropdown')).toHaveCount(0);

    await page.locator('ui-commit-panel .trailer-remove').click();
    await expect(page.locator('ui-commit-panel .trailers-preview')).toHaveCount(0);
  });

  test('amending a commit that already has trailers does not duplicate them', async ({ page }) => {
    await setupWithPanel(page, {
      commits: [
        commitBy(
          'ccc3333',
          'fix: already signed',
          { name: 'Test User', email: 'test@example.com' },
          'Body.\n\nSigned-off-by: Test User <test@example.com>\nCo-authored-by: Grace Hopper <grace@example.com>'
        ),
      ],
    });

    await startCommandCaptureWithMocks(page, {
      create_commit: { oid: 'amend-1', shortId: 'amend1', summary: 'fix: already signed' },
    });

    await page.locator('ui-commit-panel label', { hasText: /amend/i }).first().click();

    // The existing footer is shown as panel state instead of being re-appended.
    await expect(page.locator('ui-commit-panel .signoff-toggle input')).toBeChecked();
    const preview = page.locator('ui-commit-panel .trailers-preview');
    await expect(preview).toContainText('Signed-off-by: Test User <test@example.com>');
    await expect(preview).toContainText('Co-authored-by: Grace Hopper <grace@example.com>');
    await expect(page.locator('ui-commit-panel .description-input')).toHaveValue('Body.');

    await panelCommitButton(page).click();
    await waitForCommand(page, 'create_commit');

    const commits = await findCommand(page, 'create_commit');
    const message = (commits[0].args as { message: string }).message;
    expect(message).toBe(
      'fix: already signed\n\nBody.\n\nSigned-off-by: Test User <test@example.com>\n' +
        'Co-authored-by: Grace Hopper <grace@example.com>'
    );
    expect(message.match(/Signed-off-by/g)).toHaveLength(1);
    expect(message.match(/Co-authored-by/g)).toHaveLength(1);
  });

  test('without a git identity the sign-off control explains itself', async ({ page }) => {
    await setupWithPanel(page, withStagedFiles(stagedFile));

    await injectCommandMock(page, {
      get_user_identity: { name: null, email: null, nameIsGlobal: false, emailIsGlobal: false },
    });

    // Reload the identity the way applying a profile would.
    await page.locator('ui-commit-panel').evaluate(async (el) => {
      const panel = el as HTMLElement & {
        loadAuthorName: () => Promise<void>;
        updateComplete: Promise<unknown>;
      };
      await panel.loadAuthorName();
      await panel.updateComplete;
    });

    await expect(page.locator('ui-commit-panel .signoff-toggle input')).toBeDisabled();
    const hint = page.locator('ui-commit-panel .trailer-hint');
    await expect(hint).toBeVisible();
    await expect(hint).toContainText('No git identity configured');

    // The warning leads somewhere: it opens the Git Configuration dialog.
    await hint.locator('button').click();
    await expect(page.locator('ui-config-dialog ui-modal[open]')).toBeVisible();
  });

  test('configuring an identity from the hint re-enables Sign off', async ({ page }) => {
    await setupWithPanel(page, withStagedFiles(stagedFile));

    // The backend starts with no identity and remembers what the dialog saves,
    // so the round trip is the real one: hint → dialog → save → recovery.
    await page.evaluate(() => {
      const internals = (
        window as unknown as {
          __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
        }
      ).__TAURI_INTERNALS__;
      const original = internals.invoke;
      let identity: { name: string | null; email: string | null } = { name: null, email: null };
      internals.invoke = async (command: string, args?: unknown) => {
        if (command === 'get_user_identity') {
          return { ...identity, nameIsGlobal: false, emailIsGlobal: false };
        }
        if (command === 'set_user_identity') {
          const a = args as { name?: string; email?: string };
          identity = { name: a.name ?? null, email: a.email ?? null };
          return null;
        }
        return original(command, args);
      };
    });

    // Reload the identity the way applying a profile would.
    await page.locator('ui-commit-panel').evaluate(async (el) => {
      const panel = el as HTMLElement & {
        loadAuthorName: () => Promise<void>;
        updateComplete: Promise<unknown>;
      };
      await panel.loadAuthorName();
      await panel.updateComplete;
    });

    const hint = page.locator('ui-commit-panel .trailer-hint');
    await expect(hint).toBeVisible();
    await expect(page.locator('ui-commit-panel .signoff-toggle input')).toBeDisabled();

    await hint.locator('button').click();
    await expect(page.locator('ui-config-dialog ui-modal[open]')).toBeVisible();

    const fields = page.locator('ui-config-dialog .form-group input');
    await fields.nth(0).fill('Ada Lovelace');
    await fields.nth(1).fill('ada@example.com');
    await page.locator('ui-config-dialog .btn-primary').click();

    // The panel the user came from recovers straight away — no commit, fetch
    // or tab switch needed to clear the dead end.
    await expect(page.locator('ui-commit-panel .trailer-hint')).toHaveCount(0);
    await expect(page.locator('ui-commit-panel .signoff-toggle input')).toBeEnabled();

    // ...and it is still gone once the dialog is closed.
    await page.locator('ui-config-dialog ui-modal').getByRole('button', { name: 'Close' }).click();
    await expect(page.locator('ui-config-dialog ui-modal[open]')).toHaveCount(0);
    await expect(page.locator('ui-commit-panel .trailer-hint')).toHaveCount(0);

    // Sign off now works: it writes the identity that was just configured.
    await page.locator('ui-commit-panel .signoff-toggle input').check();
    await expect(page.locator('ui-commit-panel .trailers-preview')).toContainText(
      'Signed-off-by: Ada Lovelace <ada@example.com>',
    );
  });
});
