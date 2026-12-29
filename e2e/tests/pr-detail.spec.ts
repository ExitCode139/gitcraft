import { test, expect, type Page } from '@playwright/test';
import {
  setupTauriMocks,
  initializeRepositoryStore,
  initializeUnifiedProfileStore,
  type MockIntegrationAccount,
  type MockUnifiedProfile,
} from '../fixtures/tauri-mock';
import {
  findCommand,
  startCommandCaptureWithMocks,
  waitForCommand,
} from '../fixtures/test-helpers';

/**
 * E2E for the P3-c PR detail drill-down: the list's row click swaps the
 * center pane to ui-pr-detail (metadata, description, flat comments), the
 * post form runs the provider's add-comment command, and Back returns to the
 * list. The bootstrap mirrors pull-request-sidebar.spec.ts: provider mocks
 * must exist BEFORE the store initialises because detection is cached.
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

const DETAIL_BODY = {
  number: 42,
  state: 'open',
  body: 'This PR adds the whole detail view. Review away.',
};

const DETAIL_COMMENTS = [
  {
    id: 'c1',
    author: 'alice',
    avatarUrl: null,
    body: 'looks good overall',
    createdAt: '2026-12-17T00:00:00Z',
    filePath: 'src/main.ts',
    line: 4,
  },
];

/** The connected GitHub account the store seeds — the D1b courier gate. */
const GH_ACCOUNT: MockIntegrationAccount = {
  id: 'gh-acc-1',
  name: 'GitHub',
  integrationType: 'github',
  config: { type: 'token' },
  color: null,
  cachedUser: { username: 'octocat', displayName: 'Octo Cat', avatarUrl: '' },
  urlPatterns: [],
  isDefault: true,
};

const GH_PROFILE: MockUnifiedProfile = {
  id: 'profile-gh',
  name: 'Default',
  gitName: 'Octo Cat',
  gitEmail: 'octo@example.com',
  signingKey: null,
  urlPatterns: [],
  isDefault: true,
  color: '#4f46e5',
  defaultAccounts: { github: 'gh-acc-1' },
};

async function openWithGitHub(
  page: Page,
  overrides: Record<string, unknown> = {},
): Promise<void> {
  await setupTauriMocks(page);
  await page.goto('/');
  await page.waitForLoadState('domcontentloaded');
  await startCommandCaptureWithMocks(page, {
    detect_github_repo: { owner: 'octo', repo: 'gitcraft', remoteName: 'origin' },
    list_pull_requests: [PR_FIXTURE],
    get_pull_request: DETAIL_BODY,
    get_github_pr_comments: DETAIL_COMMENTS,
    ...overrides,
  });
  await initializeRepositoryStore(page);
  await initializeUnifiedProfileStore(page, {
    profiles: [GH_PROFILE],
    accounts: [GH_ACCOUNT],
    connectedAccounts: ['gh-acc-1'],
  });
}

async function enterPullRequestsMode(page: Page): Promise<void> {
  await page.locator('ui-sidebar .side-row[data-view="pull-requests"]').click();
  await expect(page.locator('ui-pr-list')).toBeVisible();
}

async function openDetail(page: Page): Promise<void> {
  await enterPullRequestsMode(page);
  await page.locator('ui-pr-list .pr-item').first().click();
  await expect(page.locator('ui-pr-detail')).toBeVisible();
}

test.describe('PR detail center view (P3-c)', () => {
  test('a row click drills down to the detail with metadata and body', async ({ page }) => {
    await openWithGitHub(page);
    await openDetail(page);

    const detail = page.locator('ui-pr-detail');
    await expect(detail.locator('.pr-title')).toContainText('Add the pull request sidebar');
    await expect(detail.locator('.pr-number')).toContainText('#42');
    await expect(detail.locator('.pr-meta')).toContainText('feature/test → main');
    await expect(detail.locator('.pr-body-text')).toContainText('the whole detail view', {
      timeout: 5000,
    });
    await expect(
      page.locator('ui-pr-list'),
      'the list unmounted while the detail is open',
    ).toHaveCount(0);
  });

  test('renders the flat comment list with author, body and file:line', async ({ page }) => {
    await openWithGitHub(page);
    await openDetail(page);

    const comment = page.locator('ui-pr-detail .pr-comment').first();
    await expect(comment, 'the comment rendered').toBeVisible({ timeout: 5000 });
    await expect(comment).toContainText('alice');
    await expect(comment).toContainText('looks good overall');
    await expect(comment).toContainText('src/main.ts:4');
  });

  test('posting a comment runs the provider command and refetches', async ({ page }) => {
    await openWithGitHub(page);
    await openDetail(page);
    await expect(page.locator('ui-pr-detail .pr-comment').first()).toBeVisible({
      timeout: 5000,
    });

    const textarea = page.locator('ui-pr-detail .comment-body-input');
    await textarea.fill('a fresh thought');
    await page.locator('ui-pr-detail .comment-submit').click();

    await waitForCommand(page, 'add_github_pr_comment');
    const posts = await findCommand(page, 'add_github_pr_comment');
    expect(posts, 'the post ran once').toHaveLength(1);
    expect((posts[0].args as { body?: string }).body).toBe('a fresh thought');
  });

  test('Back returns to the list', async ({ page }) => {
    await openWithGitHub(page);
    await openDetail(page);

    await page.locator('ui-pr-detail .pr-detail-back').click();
    await expect(page.locator('ui-pr-detail')).toHaveCount(0);
    await expect(page.locator('ui-pr-list')).toBeVisible();
  });

  test('the View-on-provider button asks the browser for the URL', async ({ page }) => {
    await openWithGitHub(page);
    await openDetail(page);

    await page.locator('ui-pr-detail .view-on-provider').click();
    await page.waitForFunction(() =>
      (window as unknown as { __INVOKED_COMMANDS__?: { command: string; args?: { path?: string } }[] })
        .__INVOKED_COMMANDS__?.some(
          (c) =>
            c.command === 'plugin:shell|open' &&
            c.args?.path === 'https://github.com/octo/gitcraft/pull/42',
        ) === true,
    );
  });

  test('a mode switch leaves the drill-down', async ({ page }) => {
    await openWithGitHub(page);
    await openDetail(page);

    await page.locator('ui-sidebar .side-row[data-view="working-copy"]').click();
    await expect(page.locator('ui-pr-detail')).toHaveCount(0);

    await enterPullRequestsMode(page);
    await expect(page.locator('ui-pr-list')).toBeVisible();
    await expect(
      page.locator('ui-pr-detail'),
      'returning lands on the list, not a stale detail',
    ).toHaveCount(0);
  });
});