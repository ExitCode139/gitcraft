import { test, expect, type Page } from '@playwright/test';
import { setupTauriMocks, initializeRepositoryStore } from '../fixtures/tauri-mock';
import { DialogsPage } from '../pages/dialogs.page';
import {
  findCommand,
  injectCommandMock,
  startCommandCaptureWithMocks,
  waitForCommand,
} from '../fixtures/test-helpers';

/**
 * E2E for the center pane's Pull Requests mode and the branch context menu's
 * "Create pull request..." entry.
 *
 * The old collapsible sidebar PR section (with its .count badge) is RETIRED:
 * the tower hosts ui-pr-list as a full center pane behind the sidebar's
 * "Pull Requests" mode row (.side-row[data-view="pull-requests"]). Entering
 * the mode mounts the list expanded — it fetches on mount — and leaving plus
 * re-entering unmounts and remounts it, which is the re-check gesture the
 * old collapse/expand provided. The mode row carries no badge: there is no
 * provider-agnostic count source (ui-sidebar.ts).
 *
 * Provider mocks have to be in place BEFORE the repository is opened: hosting
 * provider detection runs once per repository and is cached, exactly as it is
 * in the app, so these tests stage the mocks between page load and the store
 * initialisation instead of using setupOpenRepository's one-shot helper.
 */

const PR_FIXTURE = {
  number: 42,
  title: 'Add the pull request sidebar',
  state: 'open',
  user: { login: 'octocat', id: 1, avatarUrl: '', name: 'Octo Cat', email: null },
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  mergedAt: null,
  headRef: 'feature/test',
  headSha: 'def456abc789',
  baseRef: 'main',
  draft: false,
  mergeable: true,
  htmlUrl: 'https://github.com/octo/gitcraft/pull/42',
  additions: 10,
  deletions: 2,
  changedFiles: 1,
};

/** Open the app with GitHub detected and the given extra command mocks. */
async function openWithGitHub(
  page: Page,
  overrides: Record<string, unknown> = {},
): Promise<void> {
  await setupTauriMocks(page);
  await page.goto('/');
  await page.waitForLoadState('domcontentloaded');
  await startCommandCaptureWithMocks(page, {
    detect_github_repo: { owner: 'octo', repo: 'gitcraft', remoteName: 'origin' },
    ...overrides,
  });
  await initializeRepositoryStore(page);
}

/** Enter the center's Pull Requests mode (the tower's PR surface). */
async function enterPullRequestsMode(page: Page): Promise<void> {
  await page.locator('ui-sidebar .side-row[data-view="pull-requests"]').click();
  await expect(page.locator('ui-pr-list')).toBeVisible();
}

/** Leave the mode; re-entering it is the re-check gesture (remount). */
async function leavePullRequestsMode(page: Page): Promise<void> {
  await page.locator('ui-sidebar .side-row[data-view="working-copy"]').click();
  await expect(page.locator('ui-pr-list')).toHaveCount(0);
}

function prList(page: Page) {
  return page.locator('ui-pr-list');
}

test.describe('Pull Requests center mode', () => {
  test('shows the Pull Requests mode row for an open repository', async ({ page }) => {
    await openWithGitHub(page);
    await expect(
      page.locator('ui-sidebar .side-row[data-view="pull-requests"]'),
    ).toBeVisible();
  });

  test('does not call the provider API until the mode is opened', async ({ page }) => {
    await openWithGitHub(page, {
      get_keyring_token: 'gh-token',
      list_pull_requests: [PR_FIXTURE],
    });

    // The default center mode is the working copy, so the PR list is not
    // mounted and nothing has been fetched.
    await expect(
      page.locator('ui-sidebar .side-row[data-view="pull-requests"]'),
    ).toBeVisible();
    expect(await findCommand(page, 'list_pull_requests')).toHaveLength(0);

    await enterPullRequestsMode(page);
    await waitForCommand(page, 'list_pull_requests');

    await expect(prList(page).locator('.pr-item')).toHaveCount(1);
  });

  test('lists open pull requests with number, title and author', async ({ page }) => {
    await openWithGitHub(page, {
      get_keyring_token: 'gh-token',
      list_pull_requests: [PR_FIXTURE],
    });

    await enterPullRequestsMode(page);

    const item = prList(page).locator('.pr-item').first();
    await expect(item).toBeVisible();
    await expect(item).toContainText('Add the pull request sidebar');
    await expect(item).toContainText('#42');
    await expect(item).toContainText('Octo Cat');
    // The row is a real link, so assistive tech gets an activatable control
    // with a name that says where activating it goes.
    await expect(
      prList(page).getByRole('link', {
        name: 'Add the pull request sidebar, #42, opens in browser',
      }),
    ).toBeVisible();
    // RETIRED with tombstone: the old sidebar section header carried a .count
    // badge; the tower's mode row has no badge — there is no provider-agnostic
    // count source (ui-sidebar.ts).
  });

  test('shows an empty state rather than a blank section', async ({ page }) => {
    await openWithGitHub(page, {
      get_keyring_token: 'gh-token',
      list_pull_requests: [],
    });

    await enterPullRequestsMode(page);
    await expect(prList(page).locator('.empty')).toHaveText(/No open pull requests/);
  });

  test('offers to connect when the provider is detected but not authenticated', async ({
    page,
  }) => {
    // No keyring token: the default mock returns null for get_keyring_token.
    await openWithGitHub(page);

    await enterPullRequestsMode(page);

    await expect(prList(page)).toContainText('Not connected to GitHub');
    const connect = prList(page).locator('button', { hasText: 'Connect to GitHub' });
    await expect(connect).toBeVisible();
    // An unauthenticated section must not pretend the repository has no PRs.
    await expect(prList(page).locator('.pr-item')).toHaveCount(0);
    expect(await findCommand(page, 'list_pull_requests')).toHaveLength(0);

    await connect.click();
    await expect(new DialogsPage(page).github.dialog).toBeVisible();
  });

  test('picks up a sign-in finished in the dialog via the notice\'s own action', async ({
    page,
  }) => {
    // The connect dialog never reports back to the list, so "Not connected"
    // must not be a dead end once the user has actually connected.
    await openWithGitHub(page);

    await enterPullRequestsMode(page);
    await expect(prList(page)).toContainText('Not connected to GitHub');

    // The sign-in lands: the credential now exists for the same account.
    await injectCommandMock(page, {
      get_keyring_token: 'gh-token',
      list_pull_requests: [PR_FIXTURE],
    });

    await prList(page).locator('button', { hasText: 'Try again' }).click();
    await waitForCommand(page, 'list_pull_requests');
    await expect(prList(page).locator('.pr-item')).toHaveCount(1);
  });

  test('re-checks the credential when the mode is re-opened', async ({
    page,
  }) => {
    await openWithGitHub(page);

    await enterPullRequestsMode(page);
    await expect(prList(page)).toContainText('Not connected to GitHub');

    await injectCommandMock(page, {
      get_keyring_token: 'gh-token',
      list_pull_requests: [PR_FIXTURE],
    });

    // Leave and re-enter: "Not connected" is not a cached result (and the
    // remount clears the per-instance cache anyway), so this re-checks rather
    // than replaying the stale answer.
    await leavePullRequestsMode(page);
    await enterPullRequestsMode(page);

    await waitForCommand(page, 'list_pull_requests');
    await expect(prList(page).locator('.pr-item')).toHaveCount(1);
  });

  test('explains a failed load and recovers on retry', async ({ page }) => {
    await openWithGitHub(page, {
      get_keyring_token: 'gh-token',
      list_pull_requests: [PR_FIXTURE],
    });

    // Fail the first call, succeed afterwards.
    await page.evaluate(() => {
      const internals = (window as unknown as {
        __TAURI_INTERNALS__: { invoke: (c: string, args?: unknown) => Promise<unknown> };
      }).__TAURI_INTERNALS__;
      const original = internals.invoke;
      let failed = false;
      internals.invoke = async (command: string, args?: unknown) => {
        if (command === 'list_pull_requests' && !failed) {
          failed = true;
          throw new Error('API rate limit exceeded');
        }
        return original(command, args);
      };
    });

    await enterPullRequestsMode(page);
    await expect(prList(page).locator('.error-notice')).toContainText('API rate limit exceeded');

    await prList(page).locator('button', { hasText: 'Retry' }).click();
    await expect(prList(page).locator('.pr-item')).toHaveCount(1);
  });

  test('says why the list is unavailable in offline mode', async ({ page }) => {
    await openWithGitHub(page, {
      get_keyring_token: 'gh-token',
      list_pull_requests: [PR_FIXTURE],
    });

    await page.evaluate(() => {
      const stores = (window as unknown as Record<string, unknown>).__GITCRAFT_STORES__ as {
        settingsStore: { getState: () => { setOfflineMode: (v: boolean) => void } };
      };
      stores.settingsStore.getState().setOfflineMode(true);
    });

    await enterPullRequestsMode(page);
    await expect(prList(page)).toContainText('offline mode');
    expect(await findCommand(page, 'list_pull_requests')).toHaveLength(0);
  });

  test('re-checks offline mode when the mode is re-opened', async ({ page }) => {
    await openWithGitHub(page, {
      get_keyring_token: 'gh-token',
      list_pull_requests: [PR_FIXTURE],
    });

    const setOffline = (value: boolean): Promise<void> =>
      page.evaluate((offline) => {
        const stores = (window as unknown as Record<string, unknown>).__GITCRAFT_STORES__ as {
          settingsStore: { getState: () => { setOfflineMode: (v: boolean) => void } };
        };
        stores.settingsStore.getState().setOfflineMode(offline);
      }, value);

    await setOffline(true);
    await enterPullRequestsMode(page);
    await expect(prList(page)).toContainText('offline mode is enabled');

    // Turning offline mode off and re-opening the mode must re-check: the
    // offline state costs no provider call to recompute, so replaying it from
    // the cache would make the list lie about the user's own settings.
    await setOffline(false);
    await leavePullRequestsMode(page);
    await enterPullRequestsMode(page);

    await waitForCommand(page, 'list_pull_requests');
    await expect(prList(page)).not.toContainText('offline mode is enabled');
    await expect(prList(page).locator('.pr-item')).toHaveCount(1);
  });

  test('names the allowlist as the reason and recovers once it is widened', async ({ page }) => {
    await openWithGitHub(page, {
      get_keyring_token: 'gh-token',
      list_pull_requests: [PR_FIXTURE],
    });

    // An allowlist that does not contain api.github.com makes the shared
    // network gate refuse the listing call before it reaches the backend.
    await page.evaluate(() => {
      const stores = (window as unknown as Record<string, unknown>).__GITCRAFT_STORES__ as {
        settingsStore: { getState: () => { setRemoteAllowlist: (v: string[]) => void } };
      };
      stores.settingsStore.getState().setRemoteAllowlist(['example.invalid']);
    });

    await enterPullRequestsMode(page);

    await expect(prList(page)).toContainText('not in your remote allowlist');
    await expect(prList(page)).toContainText('Settings > Security');
    // A blocked section must not look like a repository with no pull requests.
    await expect(prList(page).locator('.pr-item')).toHaveCount(0);
    await expect(prList(page).locator('.empty')).toHaveCount(0);
    expect(await findCommand(page, 'list_pull_requests')).toHaveLength(0);

    // Widening the allowlist and using the notice's own action loads the list.
    await page.evaluate(() => {
      const stores = (window as unknown as Record<string, unknown>).__GITCRAFT_STORES__ as {
        settingsStore: { getState: () => { setRemoteAllowlist: (v: string[]) => void } };
      };
      stores.settingsStore.getState().setRemoteAllowlist([]);
    });
    await prList(page).locator('button', { hasText: 'Try again' }).click();

    await waitForCommand(page, 'list_pull_requests');
    await expect(prList(page).locator('.pr-item')).toHaveCount(1);
  });

  test('explains when the repository has no supported hosting provider', async ({ page }) => {
    await setupTauriMocks(page);
    await page.goto('/');
    await page.waitForLoadState('domcontentloaded');
    // Every detect_* command returns null in the default mocks.
    await startCommandCaptureWithMocks(page, {});
    await initializeRepositoryStore(page);

    await enterPullRequestsMode(page);
    await expect(prList(page)).toContainText(
      'No GitHub, GitLab, Bitbucket or Azure DevOps remote',
    );
  });
});

test.describe('Branch context menu - Create pull request', () => {
  test('opens the GitHub create form prefilled with the branch', async ({ page }) => {
    await openWithGitHub(page, { get_keyring_token: 'gh-token' });

    // "main" is the default mock's checked-out branch and has an upstream.
    const branchRow = page.locator('ui-branch-list .branch-item').first();
    await expect(branchRow).toBeVisible();
    await branchRow.click({ button: 'right' });

    const entry = page
      .locator('ui-branch-list .context-menu-item')
      .filter({ hasText: 'Create pull request' });
    await expect(entry).toBeVisible();
    await expect(entry).toBeEnabled();
    await entry.click();

    const dialogs = new DialogsPage(page);
    await expect(dialogs.github.dialog).toBeVisible();
    // The create form is showing, with the branch as the head.
    const head = page.locator('ui-github-dialog input[placeholder="feature-branch"]');
    await expect(head).toBeVisible();
    await expect(head).toHaveValue('main');
  });

  test('is disabled with an explanation for a branch without an upstream', async ({ page }) => {
    await openWithGitHub(page);

    // The second branch in the default mocks is "feature/test", which has no
    // upstream. The tower renders the Local block as ONE flat list with full
    // shorthand names (no prefix groups), so the row shows "feature/test".
    const branchRow = page
      .locator('ui-branch-list .branch-item')
      .filter({ has: page.locator('.branch-name', { hasText: /^feature\/test$/ }) })
      .first();
    await expect(branchRow).toBeVisible();
    await branchRow.click({ button: 'right' });

    const entry = page
      .locator('ui-branch-list .context-menu-item')
      .filter({ hasText: 'Create pull request' });
    await expect(entry).toBeVisible();
    await expect(entry).toBeDisabled();
    await expect(entry).toHaveAttribute('title', /upstream/);
  });

  test('is disabled when no hosting provider is detected', async ({ page }) => {
    await setupTauriMocks(page);
    await page.goto('/');
    await page.waitForLoadState('domcontentloaded');
    await startCommandCaptureWithMocks(page, {});
    await initializeRepositoryStore(page);

    const branchRow = page.locator('ui-branch-list .branch-item').first();
    await expect(branchRow).toBeVisible();
    await branchRow.click({ button: 'right' });

    const entry = page
      .locator('ui-branch-list .context-menu-item')
      .filter({ hasText: 'Create pull request' });
    await expect(entry).toBeDisabled();
    await expect(entry).toHaveAttribute('title', /No GitHub, GitLab, Bitbucket or Azure DevOps/);
  });
});
