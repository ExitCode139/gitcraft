/**
 * AI provider settings (cloud providers, offline/allowlist labels) and the
 * commit panel's AI generate flow. The in-process local model stack was cut
 * in this fork; its former specs are gone with it.
 */
import { test, expect, type Page } from '@playwright/test';
import { setupOpenRepository, withStagedFiles } from '../fixtures/tauri-mock';
import {
  startCommandCaptureWithMocks,
  injectCommandMock,
  injectCommandError,
  findCommand,
  waitForCommand,
  openAppDialog,
} from '../fixtures/test-helpers';
import { RightPanelPage } from '../pages/panels.page';

// =========================================================================
// Shared mock data
// =========================================================================

const mockProvidersUnavailable = [
  {
    providerType: 'anthropic',
    name: 'Anthropic Claude',
    available: false,
    requiresApiKey: true,
    hasApiKey: false,
    endpoint: 'https://api.anthropic.com',
    models: [],
    selectedModel: null,
  },
];

/**
 * Build a base set of AI mocks with overrides. The local in-process model
 * stack was cut; only API providers and Ollama/LM Studio remain.
 */
function aiMocks(overrides: Record<string, unknown> = {}) {
  return {
    get_ai_providers: mockProvidersUnavailable,
    get_active_ai_provider: null,
    is_ai_available: false,
    ...overrides,
  };
}

interface SettingsStoreWindow {
  __GITCRAFT_STORES__?: {
    settingsStore?: {
      getState: () => {
        setOfflineMode: (on: boolean) => void;
        setRemoteAllowlist: (list: string[]) => void;
      };
    };
  };
}

/** Set the security settings through the store, the way the app itself does. */
async function setSecurity(
  page: Page,
  security: { offlineMode?: boolean; remoteAllowlist?: string[] },
): Promise<void> {
  await page.waitForFunction(
    () =>
      typeof (window as unknown as SettingsStoreWindow).__GITCRAFT_STORES__?.settingsStore !==
      'undefined',
  );
  await page.evaluate((s) => {
    const store = (
      window as unknown as SettingsStoreWindow
    ).__GITCRAFT_STORES__!.settingsStore!.getState();
    if (s.offlineMode !== undefined) store.setOfflineMode(s.offlineMode);
    if (s.remoteAllowlist !== undefined) store.setRemoteAllowlist(s.remoteAllowlist);
  }, security);
}

/**
 * The Offline Mode switch, in the Security section of the same scrolling page
 * as the AI provider picker. `ui-toggle` renders a `button[role="switch"]` in
 * its shadow root; Playwright pierces it.
 */
const offlineToggle =
  'ui-settings-dialog .setting-row:has(.setting-name:text-is("Offline Mode")) ui-toggle button[role="switch"]';

/** Open the settings dialog via keyboard shortcut */
async function openSettings(page: Page) {
  await page.keyboard.press('Meta+,');
  await expect(page.locator('ui-settings-dialog')).toBeVisible();
}

/** Force the commit panel to re-check AI availability */
async function refreshCommitPanelAi(page: Page) {
  await page.locator('ui-commit-panel').evaluate(async (el: unknown) => {
    const panel = el as { checkAiAvailability?: () => Promise<void>; updateComplete?: Promise<boolean> };
    if (typeof panel.checkAiAvailability === 'function') {
      await panel.checkAiAvailability();
      await panel.updateComplete;
    }
  });
}

/**
 * Open the commit panel dialog (the tower mounts ui-commit-panel ONLY while
 * the 'commitPanel' dialog is open — menu 'Show Commit Details & Amend'), so
 * every AI-flow test starts from the surface it is actually about.
 */
async function openCommitPanel(page: Page): Promise<void> {
  await openAppDialog(page, 'commitPanel');
  await expect(page.locator('ui-commit-panel')).toBeVisible();
}

// =========================================================================
// Settings Dialog: Cloud provider connection test
// =========================================================================

/**
 * `open_ai` is the serde wire value of the Rust `OpenAi` variant
 * (`#[serde(rename_all = "snake_case")]`) — the same string the real backend
 * puts in the get_ai_providers payload.
 */
const mockOpenAiProvider = {
  providerType: 'open_ai',
  name: 'OpenAI',
  available: false,
  requiresApiKey: true,
  // The Test button is disabled until a key is stored.
  hasApiKey: true,
  endpoint: 'https://api.openai.com/v1',
  models: [],
  selectedModel: null,
};

test.describe('Settings Dialog — Cloud provider test', () => {
  test.beforeEach(async ({ page }) => {
    await setupOpenRepository(page);
  });

  test('shows the provider name when an OpenAI test fails', async ({ page }) => {
    await injectCommandMock(page, aiMocks({
      get_ai_providers: [...mockProvidersUnavailable, mockOpenAiProvider],
      test_ai_provider: false,
    }));
    await openSettings(page);

    const row = page.locator('ui-settings-dialog .setting-row', { hasText: 'OpenAI API Key' });
    await row.getByRole('button', { name: 'Test' }).click();

    await expect(page.locator('ui-settings-dialog .error-text')).toHaveText(
      'OpenAI is not available. Check your API key and try again.'
    );
    await expect(row.locator('.status-indicator').last()).toContainText('Failed');
  });

  /**
   * With offline mode on, the backend deliberately does not probe a cloud
   * provider: probing an OpenAI-compatible endpoint is an outbound models-list
   * request, and this list is exactly what Settings renders in order to offer
   * the switch that turns that provider off. The provider must therefore still
   * be listed and selectable, labelled as unchecked rather than as broken.
   */
  test('lists an unprobed cloud provider as not checked, not as unavailable', async ({ page }) => {
    await injectCommandMock(page, aiMocks({
      get_ai_providers: [
        ...mockProvidersUnavailable.map((p) => ({ ...p, probed: true })),
        { ...mockOpenAiProvider, probed: false },
      ],
    }));
    await setSecurity(page, { offlineMode: true });
    await openSettings(page);

    const option = page.locator('ui-settings-dialog option', { hasText: 'OpenAI' });
    await expect(option).toHaveCount(1);
    await expect(option).toContainText('(Not checked - offline)');
    // The other providers were probed, so they keep their real verdict.
    await expect(
      page.locator('ui-settings-dialog option', { hasText: 'Anthropic Claude' })
    ).toContainText('(API key required)');
  });

  /**
   * `probed: false` is equally what comes back when offline mode is OFF and the
   * provider's host is simply not in the remote allowlist. Blaming offline mode
   * there points the user at a switch they never turned on — and the Security
   * tab one click away shows it off — so the label has to name the allowlist.
   */
  test('names the remote allowlist when an unprobed provider is blocked with offline mode off', async ({ page }) => {
    await injectCommandMock(page, aiMocks({
      get_ai_providers: [
        ...mockProvidersUnavailable.map((p) => ({ ...p, probed: true })),
        { ...mockOpenAiProvider, probed: false },
      ],
    }));
    await setSecurity(page, { offlineMode: false, remoteAllowlist: ['github.com'] });
    await openSettings(page);

    const option = page.locator('ui-settings-dialog option', { hasText: 'OpenAI' });
    await expect(option).toHaveCount(1);
    await expect(option).toContainText('(Not checked - not in your remote allowlist)');
    await expect(option).not.toContainText('offline');
  });

  /**
   * The two halves of that label used to come from different moments: `probed`
   * is the backend's answer, fetched once when the dialog opens, while offline
   * mode is a switch in the Security section of the SAME scrolling page. So the
   * instant the user did what the label told them — flip Offline Mode off, one
   * section up — the label fell through to blaming a remote allowlist they had
   * never configured. Driving the toggle is the only way to catch that; passing
   * both values to the helper consistently is exactly what hid it.
   */
  test('turning Offline Mode off does not make the label blame an allowlist that does not exist', async ({ page }) => {
    await injectCommandMock(page, aiMocks({
      get_ai_providers: [
        ...mockProvidersUnavailable.map((p) => ({ ...p, probed: true })),
        { ...mockOpenAiProvider, probed: false },
      ],
    }));
    await setSecurity(page, { offlineMode: true, remoteAllowlist: [] });
    await openSettings(page);

    const option = page.locator('ui-settings-dialog option', { hasText: 'OpenAI' });
    await expect(option).toContainText('(Not checked - offline)');

    await page.locator(offlineToggle).click();

    // The backend has not been re-asked yet, so the provider is still unprobed.
    // What must never happen is the label inventing a policy to blame.
    await expect(option).not.toContainText('remote allowlist');
    await expect(option).toContainText('(Not checked)');
  });

  /**
   * And the flow has to finish: `probed` is the backend's verdict under the OLD
   * policy, so without re-asking, the provider sat at "(Not checked)" until the
   * dialog was reopened or the Refresh button was found.
   */
  test('the provider label picks up the fresh verdict after the switch, without reopening', async ({ page }) => {
    await injectCommandMock(page, aiMocks({
      get_ai_providers: [
        ...mockProvidersUnavailable.map((p) => ({ ...p, probed: true })),
        { ...mockOpenAiProvider, probed: false },
      ],
    }));
    await setSecurity(page, { offlineMode: true, remoteAllowlist: [] });
    await openSettings(page);

    const option = page.locator('ui-settings-dialog option', { hasText: 'OpenAI' });
    await expect(option).toContainText('(Not checked - offline)');

    // With the policy lifted the backend probes the provider for real.
    await injectCommandMock(page, {
      get_ai_providers: [
        ...mockProvidersUnavailable.map((p) => ({ ...p, probed: true })),
        { ...mockOpenAiProvider, probed: true, available: true },
      ],
    });
    await page.locator(offlineToggle).click();

    await expect(option).toContainText('(Available)');
  });

  test('a probed but unreachable cloud provider still reads as unavailable', async ({ page }) => {
    await injectCommandMock(page, aiMocks({
      get_ai_providers: [
        ...mockProvidersUnavailable.map((p) => ({ ...p, probed: true })),
        { ...mockOpenAiProvider, probed: true },
      ],
    }));
    await openSettings(page);

    await expect(
      page.locator('ui-settings-dialog option', { hasText: 'OpenAI' })
    ).toContainText('(Unavailable)');
  });

  test('shows Working and no error when the OpenAI test succeeds', async ({ page }) => {
    await injectCommandMock(page, aiMocks({
      get_ai_providers: [...mockProvidersUnavailable, mockOpenAiProvider],
      test_ai_provider: true,
    }));
    await openSettings(page);

    const row = page.locator('ui-settings-dialog .setting-row', { hasText: 'OpenAI API Key' });
    await row.getByRole('button', { name: 'Test' }).click();

    await expect(row.locator('.status-indicator').last()).toContainText('Working');
    await expect(page.locator('ui-settings-dialog .error-text')).toHaveCount(0);
  });
});

// =========================================================================
// Commit Panel: AI Generate Button
// =========================================================================

test.describe('Commit Panel — AI Generate Flow', () => {
  let rightPanel: RightPanelPage;

  test.beforeEach(async ({ page }) => {
    rightPanel = new RightPanelPage(page);
  });

  test('shows Configure AI when no provider is available', async ({ page }) => {
    await setupOpenRepository(page);
    await openCommitPanel(page);

    // Default mocks have is_ai_available: false
    const btn = page.locator('ui-commit-panel .generate-btn');
    await expect(btn).toBeVisible();
    await expect(btn).toHaveAttribute('title', /[Cc]onfigure/);
  });

  test('shows Generate with AI when provider is available', async ({ page }) => {
    await setupOpenRepository(
      page,
      withStagedFiles([{ path: 'src/main.ts', status: 'modified', isStaged: true, isConflicted: false }])
    );
    await openCommitPanel(page);

    await injectCommandMock(page, { is_ai_available: true });
    await refreshCommitPanelAi(page);

    const btn = page.locator('ui-commit-panel .generate-btn');
    await expect(btn).toHaveAttribute('title', 'Generate commit message using AI');
  });

  test('polling picks up a newly available provider without user action', async ({ page }) => {
    await setupOpenRepository(
      page,
      withStagedFiles([{ path: 'src/main.ts', status: 'modified', isStaged: true, isConflicted: false }])
    );
    await openCommitPanel(page);

    const btn = page.locator('ui-commit-panel .generate-btn');
    // Initially AI is unavailable
    await expect(btn).toHaveAttribute('title', /[Cc]onfigure/);

    // Simulate: a provider becomes available (e.g. the user starts Ollama).
    await injectCommandMock(page, { is_ai_available: true });

    // The commit panel polls every 5s when AI is initially unavailable.
    // Wait for the poll to pick up the change.
    await expect(btn).toHaveAttribute('title', 'Generate commit message using AI', { timeout: 20000 });
  });

  test('Configure AI button opens settings dialog', async ({ page }) => {
    await setupOpenRepository(page);
    await openCommitPanel(page);

    const btn = page.locator('ui-commit-panel .generate-btn');
    await expect(btn).toHaveAttribute('title', /[Cc]onfigure/);
    await btn.click();

    await expect(page.locator('ui-settings-dialog')).toBeVisible();
  });

  test('Generate button is disabled with no staged files', async ({ page }) => {
    await setupOpenRepository(page); // Default has no staged files
    await openCommitPanel(page);

    await injectCommandMock(page, { is_ai_available: true });
    await refreshCommitPanelAi(page);

    const btn = page.locator('ui-commit-panel .generate-btn');
    await expect(btn).toHaveAttribute('title', 'Stage changes to generate a commit message');
    await expect(btn).toBeDisabled();
  });

  test('Generate button is enabled with staged files', async ({ page }) => {
    await setupOpenRepository(
      page,
      withStagedFiles([{ path: 'src/main.ts', status: 'modified', isStaged: true, isConflicted: false }])
    );
    await openCommitPanel(page);

    await injectCommandMock(page, { is_ai_available: true });
    await refreshCommitPanelAi(page);

    const btn = page.locator('ui-commit-panel .generate-btn');
    await expect(btn).toHaveAttribute('title', 'Generate commit message using AI');
    await expect(btn).toBeEnabled();
  });

  test('clicking Generate calls generate_commit_message_stream and populates fields', async ({ page }) => {
    await setupOpenRepository(
      page,
      withStagedFiles([{ path: 'src/main.ts', status: 'modified', isStaged: true, isConflicted: false }])
    );
    await openCommitPanel(page);

    await injectCommandMock(page, { is_ai_available: true });
    await refreshCommitPanelAi(page);

    await startCommandCaptureWithMocks(page, {
      generate_commit_message_stream: { summary: 'feat: add user authentication', body: 'Implements JWT-based auth flow' },
      is_ai_available: true,
    });

    await rightPanel.aiGenerateButton.click();
    await waitForCommand(page, 'generate_commit_message_stream');

    const genCmds = await findCommand(page, 'generate_commit_message_stream');
    expect(genCmds.length).toBeGreaterThan(0);

    // Verify the commit message fields are populated (scoped to the panel:
    // the working-copy quick composer also matches /Summary/i once the dialog
    // is up).
    await expect(page.locator('ui-commit-panel textarea.summary-input')).toHaveValue(
      /add user authentication/
    );
  });

  test('provider picker pins the chosen provider for one generation', async ({ page }) => {
    await setupOpenRepository(
      page,
      withStagedFiles([{ path: 'src/main.ts', status: 'modified', isStaged: true, isConflicted: false }])
    );
    await openCommitPanel(page);

    const availableOllama = {
      providerType: 'ollama',
      name: 'Ollama',
      available: true,
      probed: true,
      requiresApiKey: false,
      hasApiKey: false,
      endpoint: 'http://localhost:11434',
      models: [],
      selectedModel: null,
    };

    await startCommandCaptureWithMocks(page, {
      generate_commit_message_stream: { summary: 'feat: pinned generation', body: null },
      is_ai_available: true,
      get_ai_providers: [availableOllama, ...mockProvidersUnavailable],
    });
    await refreshCommitPanelAi(page);

    // The picker offers Auto plus only the providers that report available —
    // the unavailable Anthropic entry must not show up.
    const picker = page.locator('ui-commit-panel .ai-provider-select');
    await expect(picker).toBeVisible();
    await expect(picker.locator('option')).toHaveCount(2);
    await expect(picker.locator('option', { hasText: 'Ollama' })).toHaveCount(1);

    await picker.selectOption('ollama');
    await rightPanel.aiGenerateButton.click();
    await waitForCommand(page, 'generate_commit_message_stream');

    const genCmds = await findCommand(page, 'generate_commit_message_stream');
    const lastArgs = genCmds[genCmds.length - 1]?.args as { provider?: unknown } | undefined;
    expect(lastArgs?.provider).toBe('ollama');
  });

  test('shows Generating... spinner during generation', async ({ page }) => {
    await setupOpenRepository(
      page,
      withStagedFiles([{ path: 'src/main.ts', status: 'modified', isStaged: true, isConflicted: false }])
    );
    await openCommitPanel(page);

    // Make generate_commit_message_stream hang to observe spinner
    await page.evaluate(() => {
      const originalInvoke = (window as unknown as {
        __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
      }).__TAURI_INTERNALS__.invoke;

      (window as unknown as {
        __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
      }).__TAURI_INTERNALS__.invoke = async (command: string, args?: unknown) => {
        if (command === 'is_ai_available') return true;
        if (command === 'generate_commit_message_stream') return new Promise(() => {});
        return originalInvoke(command, args);
      };
    });

    await refreshCommitPanelAi(page);

    const btn = page.locator('ui-commit-panel .generate-btn');
    await btn.click();

    await expect(btn.locator('.spinner')).toBeVisible();
    await expect(btn).toBeDisabled();
  });

  test('shows error when generation fails', async ({ page }) => {
    await setupOpenRepository(
      page,
      withStagedFiles([{ path: 'src/main.ts', status: 'modified', isStaged: true, isConflicted: false }])
    );
    await openCommitPanel(page);

    await injectCommandMock(page, { is_ai_available: true });
    await refreshCommitPanelAi(page);

    await injectCommandError(page, 'generate_commit_message_stream', 'No AI provider available');

    await rightPanel.aiGenerateButton.click();

    // Error should appear
    const errorEl = page.locator('ui-commit-panel .error, ui-commit-panel .generation-error');
    await expect(errorEl).toBeVisible({ timeout: 5000 });
  });

  test('does not overwrite existing message on generation failure', async ({ page }) => {
    await setupOpenRepository(
      page,
      withStagedFiles([{ path: 'src/main.ts', status: 'modified', isStaged: true, isConflicted: false }])
    );
    await openCommitPanel(page);

    await injectCommandMock(page, { is_ai_available: true });
    await refreshCommitPanelAi(page);

    await page.locator('ui-commit-panel textarea.summary-input').fill('my manual commit message');

    await injectCommandError(page, 'generate_commit_message_stream', 'Provider offline');

    await rightPanel.aiGenerateButton.click();

    // Wait for error to appear, then verify message wasn't overwritten
    const errorEl = page.locator('ui-commit-panel .error, ui-commit-panel .generation-error');
    await expect(errorEl).toBeVisible({ timeout: 5000 });
    await expect(page.locator('ui-commit-panel textarea.summary-input')).toHaveValue(
      'my manual commit message'
    );
  });

  test('ai-settings-changed event re-enables Generate button', async ({ page }) => {
    await setupOpenRepository(
      page,
      withStagedFiles([{ path: 'src/main.ts', status: 'modified', isStaged: true, isConflicted: false }])
    );
    await openCommitPanel(page);

    const btn = page.locator('ui-commit-panel .generate-btn');
    await expect(btn).toHaveAttribute('title', /[Cc]onfigure/);

    // Simulate: settings change makes AI available
    await page.evaluate(() => {
      const originalInvoke = (window as unknown as {
        __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
      }).__TAURI_INTERNALS__.invoke;

      (window as unknown as {
        __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
      }).__TAURI_INTERNALS__.invoke = async (command: string, args?: unknown) => {
        if (command === 'is_ai_available') return true;
        return originalInvoke(command, args);
      };

      window.dispatchEvent(new CustomEvent('ai-settings-changed'));
    });

    await expect(btn).toHaveAttribute('title', 'Generate commit message using AI');
  });
});