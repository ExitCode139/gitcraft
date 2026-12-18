/**
 * ui-pr-detail (P3-c) — the center-pane PR detail view.
 *
 * Renders the provider-common metadata set from the SidebarPullRequest it is
 * given (title / #number / author / branches / draft / status), the request
 * description (via getPullRequestBody), and the FLAT comment list with a post
 * form (via the provider-agnostic facade). No reply threads, no AI parts.
 * The element is self-contained: it detects the provider and resolves the
 * token itself; the shell only mounts it with the row's data and listens for
 * `pr-detail-back`.
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
type MockInvoke = (command: string, args?: unknown) => Promise<unknown>;

let cbId = 0;
let mockInvoke: MockInvoke = () => Promise.resolve(null);
let invokeCalls: Array<{ command: string; args?: unknown }> = [];

(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: unknown) => {
    invokeCalls.push({ command, args });
    return mockInvoke(command, args);
  },
  transformCallback: () => cbId++,
};

// ── Imports (after Tauri mock) ─────────────────────────────────────────────
import { expect, fixture, html, waitUntil } from '@open-wc/testing';
import { settingsStore } from '../../../stores/settings.store.ts';
import { uiStore } from '../../../stores/ui.store.ts';
import { invalidateProviderDetection } from '../../../services/pull-request.service.ts';
import type { SidebarPullRequest } from '../../../services/pull-request.service.ts';
import '../ui-pr-detail.ts';
import type { UiPrDetail } from '../ui-pr-detail.ts';

const REPO_PATH = '/test/repo';

interface MockOptions {
  body?: string;
  bodyError?: string;
  comments?: Array<Record<string, unknown>>;
  postError?: string;
}

function makePr(overrides: Partial<SidebarPullRequest> = {}): SidebarPullRequest {
  return {
    key: 'github-42',
    number: 42,
    title: 'Add the PR detail view',
    author: 'octocat',
    url: 'https://github.com/octo/gitcraft/pull/42',
    sourceBranch: 'feature/detail',
    targetBranch: 'main',
    draft: false,
    status: null,
    ...overrides,
  };
}

function setupMocks(options: MockOptions = {}): void {
  const {
    body = 'The body prose.',
    bodyError,
    comments = [],
    postError,
  } = options;

  mockInvoke = async (command: string) => {
    switch (command) {
      case 'detect_github_repo':
        return { owner: 'octo', repo: 'gitcraft', remoteName: 'origin' };
      case 'detect_ado_repo':
      case 'detect_gitlab_repo':
      case 'detect_bitbucket_repo':
        return null;
      case 'get_keyring_token':
        return 'gh-token';
      case 'get_pull_request':
        if (bodyError) throw new Error(bodyError);
        return { body, number: 42, state: 'open' };
      case 'get_github_pr_comments':
        return comments;
      case 'add_github_pr_comment':
        if (postError) throw new Error(postError);
        return { id: 'posted', author: 'me', body: 'posted', createdAt: '2026-12-18T00:00:00Z' };
      default:
        return null;
    }
  };
}

const COMMENT = {
  id: 'c1',
  author: 'alice',
  avatarUrl: null,
  body: 'looks good overall',
  createdAt: '2026-12-17T00:00:00Z',
  filePath: 'src/main.ts',
  line: 4,
};

async function renderDetail(
  pr: SidebarPullRequest = makePr(),
  repositoryPath: string = REPO_PATH,
): Promise<UiPrDetail> {
  const el = await fixture<UiPrDetail>(html`
    <ui-pr-detail
      .repositoryPath=${repositoryPath}
      .pullRequest=${pr}
    ></ui-pr-detail>
  `);
  await waitUntil(
    () =>
      !!el.shadowRoot!.querySelector('.pr-body-text, .pr-body-error'),
    'the description to settle',
  );
  await el.updateComplete;
  return el;
}

function commands(command: string): Array<{ command: string; args?: unknown }> {
  return invokeCalls.filter((c) => c.command === command);
}

describe('ui-pr-detail (P3-c)', () => {
  beforeEach(() => {
    invokeCalls = [];
    invalidateProviderDetection();
    settingsStore.getState().setOfflineMode(false);
    uiStore.setState({ toasts: [] });
    setupMocks();
  });

  afterEach(() => {
    uiStore.setState({ toasts: [] });
  });

  it('renders the metadata set from the given row and loads the body', async () => {
    const el = await renderDetail();
    const text = (sel: string) =>
      el.shadowRoot!.querySelector(sel)?.textContent ?? '';

    expect(text('.pr-title'), 'the title').to.contain('Add the PR detail view');
    expect(text('.pr-number'), 'the number').to.contain('#42');
    expect(text('.pr-meta'), 'the meta line').to.contain('octocat');
    expect(text('.pr-meta'), 'the branches').to.contain('feature/detail → main');
    expect(text('.pr-body-text'), 'the body').to.contain('The body prose.');
  });

  it('renders the draft and status badges', async () => {
    setupMocks();
    const el = await renderDetail(
      makePr({ draft: true, status: 'Conflicts' }),
    );
    const badges = el.shadowRoot!.querySelectorAll('.pr-badge');
    expect(badges.length, 'two badges').to.equal(2);
    expect(badges[0].textContent).to.contain('Draft');
    expect(badges[1].textContent).to.contain('Conflicts');
  });

  it('renders the flat comment list with author, body and file:line', async () => {
    setupMocks({ comments: [COMMENT] });
    const el = await renderDetail();
    await waitUntil(
      () => !!el.shadowRoot!.querySelector('.pr-comment'),
      'the comment to render',
    );
    const comment = el.shadowRoot!.querySelector('.pr-comment')!;
    expect(comment.textContent).to.contain('alice');
    expect(comment.textContent).to.contain('looks good overall');
    expect(comment.textContent).to.contain('src/main.ts:4');
  });

  it('posting a comment calls the facade and refetches the list', async () => {
    setupMocks({ comments: [COMMENT] });
    const el = await renderDetail();
    await waitUntil(
      () => !!el.shadowRoot!.querySelector('.pr-comment'),
      'the comment to render',
    );
    invokeCalls = [];

    const input = el.shadowRoot!.querySelector<HTMLTextAreaElement>(
      '.comment-body-input',
    )!;
    input.value = 'a fresh thought';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await el.updateComplete; // the ?disabled binding flips after this render
    el.shadowRoot!.querySelector<HTMLButtonElement>('.comment-submit')!.click();

    await waitUntil(
      () =>
        commands('add_github_pr_comment').length === 1 &&
        commands('get_github_pr_comments').length >= 1,
      'the post to run and the list to refetch',
    );
    expect(
      (commands('add_github_pr_comment')[0].args as { body?: string }).body,
      'the typed body',
    ).to.equal('a fresh thought');
    expect(
      commands('get_github_pr_comments').length,
      'the list refetched after posting',
    ).to.be.at.least(1);
  });

  it('a failed post toasts and keeps the typed body', async () => {
    setupMocks({ postError: 'rate limited' });
    const el = await renderDetail();

    const input = el.shadowRoot!.querySelector<HTMLTextAreaElement>(
      '.comment-body-input',
    )!;
    input.value = 'doomed';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await el.updateComplete;
    el.shadowRoot!.querySelector<HTMLButtonElement>('.comment-submit')!.click();

    await waitUntil(
      () => uiStore.getState().toasts.some((t) => t.type === 'error'),
      'the failure toast',
    );
    await el.updateComplete;
    expect(
      el.shadowRoot!.querySelector<HTMLTextAreaElement>('.comment-body-input')!.value,
      'the form kept the body',
    ).to.equal('doomed');
  });

  it('the view-on-provider button opens the request URL', async () => {
    const el = await renderDetail();
    el.shadowRoot!.querySelector<HTMLButtonElement>('.view-on-provider')!.click();
    await waitUntil(
      () =>
        invokeCalls.some(
          (c) =>
            c.command === 'plugin:shell|open' &&
            (c.args as { path?: string }).path ===
              'https://github.com/octo/gitcraft/pull/42',
        ),
      'the browser to be asked for the URL',
    );
  });

  it('a failing body load shows an error with a retry that refetches', async () => {
    setupMocks({ bodyError: 'api down' });
    const el = await renderDetail();
    expect(
      el.shadowRoot!.querySelector('.pr-body-error'),
      'the error rendered',
    ).to.exist;
    expect(
      el.shadowRoot!.querySelector('.pr-body-error')!.textContent,
      'with the failure message',
    ).to.contain('api down');

    setupMocks(); // the retry succeeds this time
    invokeCalls = [];
    el.shadowRoot!.querySelector<HTMLButtonElement>('.pr-body-retry')!.click();
    await waitUntil(
      () => commands('get_pull_request').length >= 1,
      'the retry refetched',
    );
    await el.updateComplete;
    expect(
      el.shadowRoot!.querySelector('.pr-body-text'),
      'the body took the retry result',
    ).to.exist;
  });

  it('the back button announces pr-detail-back and nothing else', async () => {
    const el = await renderDetail();
    let details: unknown = null;
    el.addEventListener('pr-detail-back', (e: Event) => {
      details = (e as CustomEvent).detail;
    });
    el.shadowRoot!.querySelector<HTMLButtonElement>('.pr-detail-back')!.click();
    expect(details, 'the event fired').to.deep.equal({ number: 42 });
  });
});