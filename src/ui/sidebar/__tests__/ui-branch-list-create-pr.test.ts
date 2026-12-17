/**
 * Tests for the "Create pull request..." entry on the branch context menu.
 *
 * Covers the enabled/disabled conditions (upstream present, provider
 * detected), the provider-specific label, and the event the entry dispatches
 * for app-shell to route into the provider dialog's existing create flow.
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
type MockInvoke = (command: string, args?: unknown) => Promise<unknown>;

let cbId = 0;
let mockInvoke: MockInvoke = () => Promise.resolve(null);

(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: unknown) => mockInvoke(command, args),
  transformCallback: () => cbId++,
};

// ── Imports (after Tauri mock) ─────────────────────────────────────────────
import { expect, fixture, html, waitUntil } from '@open-wc/testing';
import type { UiBranchList } from '../ui-branch-list.ts';
import type { UiContextMenu } from '../../common/ui-context-menu.ts';
import { invalidateProviderDetection } from '../../../services/pull-request.service.ts';
import '../ui-branch-list.ts';

const REPO_PATH = '/test/repo';

interface BranchFields {
  name: string;
  shorthand: string;
  isHead: boolean;
  isRemote: boolean;
  upstream: string | null;
  targetOid: string;
  isStale: boolean;
}

function makeBranch(overrides: Partial<BranchFields> = {}): BranchFields {
  return {
    name: 'feature/prs',
    shorthand: 'feature/prs',
    isHead: false,
    isRemote: false,
    upstream: null,
    targetOid: 'abc123',
    isStale: false,
    ...overrides,
  };
}

type Provider = 'github' | 'gitlab' | 'none';

function setupMocks(branches: BranchFields[], provider: Provider): void {
  mockInvoke = async (command: string) => {
    switch (command) {
      case 'get_branches':
        return branches;
      case 'get_remotes':
        return [];
      case 'detect_github_repo':
        return provider === 'github'
          ? { owner: 'octo', repo: 'gitcraft', remoteName: 'origin' }
          : null;
      case 'detect_gitlab_repo':
        return provider === 'gitlab'
          ? { instanceUrl: 'https://gitlab.com', projectPath: 'octo/gitcraft', remoteName: 'origin' }
          : null;
      case 'detect_ado_repo':
      case 'detect_bitbucket_repo':
        return null;
      default:
        return null;
    }
  };
}

async function createComponent(
  branches: BranchFields[],
  provider: Provider,
): Promise<UiBranchList> {
  setupMocks(branches, provider);
  const el = await fixture<UiBranchList>(
    html`<ui-branch-list .repositoryPath=${REPO_PATH}></ui-branch-list>`,
  );
  // connectedCallback loads the branches and then detects the provider; the
  // resolved flag flips at the end of that chain.
  await waitUntil(
    () => (el as unknown as { prProviderResolved: boolean }).prProviderResolved,
    'the provider detection to resolve',
  );
  await el.updateComplete;
  return el;
}

/**
 * Open the context menu over `branch` and return the create-request entry.
 *
 * The menu is the ui-context-menu primitive; its items live in the primitive's
 * OWN shadow root. We drive the component's real right-click entry point
 * (handleContextMenu) so the menu is actually built for `branch` — remote
 * branches have no rendered row in the owner list, so a synthetic row event
 * would not work for them.
 */
async function openMenuFor(
  el: UiBranchList,
  branch: BranchFields,
): Promise<HTMLButtonElement | undefined> {
  const menu = el.shadowRoot!.querySelector('ui-context-menu') as UiContextMenu;
  (
    el as unknown as { handleContextMenu: (e: MouseEvent, b: BranchFields) => void }
  ).handleContextMenu(
    new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 100 }),
    branch,
  );
  await el.updateComplete;
  await menu.updateComplete;
  return Array.from(menu.shadowRoot!.querySelectorAll('.menu-item')).find(
    (b) => /Create (pull|merge) request/.test(b.textContent ?? ''),
  ) as HTMLButtonElement | undefined;
}

describe('ui-branch-list create pull request entry', () => {
  beforeEach(() => {
    invalidateProviderDetection();
  });

  afterEach(() => {
    invalidateProviderDetection();
  });

  it('is enabled for a local branch with an upstream on a detected provider', async () => {
    const branch = makeBranch({ upstream: 'origin/feature/prs' });
    const el = await createComponent([branch], 'github');

    const entry = await openMenuFor(el, branch);
    expect(entry, 'entry present').to.exist;
    expect(entry!.disabled).to.equal(false);
    expect(entry!.textContent).to.contain('Create pull request');
  });

  it('is disabled when the branch has no upstream', async () => {
    const branch = makeBranch({ upstream: null });
    const el = await createComponent([branch], 'github');

    const entry = await openMenuFor(el, branch);
    expect(entry!.disabled).to.equal(true);
  });

  it('is disabled when no provider is detected', async () => {
    const branch = makeBranch({ upstream: 'origin/feature/prs' });
    const el = await createComponent([branch], 'none');

    const entry = await openMenuFor(el, branch);
    expect(entry!.disabled).to.equal(true);
  });

  it('says "merge request" on GitLab', async () => {
    const branch = makeBranch({ upstream: 'origin/feature/prs' });
    const el = await createComponent([branch], 'gitlab');

    const entry = await openMenuFor(el, branch);
    expect(entry!.textContent).to.contain('Create merge request');
    expect(entry!.disabled).to.equal(false);
  });

  it('is offered for the checked-out branch too', async () => {
    const branch = makeBranch({
      name: 'main',
      shorthand: 'main',
      isHead: true,
      upstream: 'origin/main',
    });
    const el = await createComponent([branch], 'github');

    const entry = await openMenuFor(el, branch);
    expect(entry, 'entry present on HEAD').to.exist;
    expect(entry!.disabled).to.equal(false);
  });

  it('is not offered on a remote branch', async () => {
    const remote = makeBranch({
      name: 'origin/feature/prs',
      shorthand: 'feature/prs',
      isRemote: true,
      upstream: null,
    });
    const el = await createComponent([remote], 'github');

    const entry = await openMenuFor(el, remote);
    expect(entry).to.be.undefined;
  });

  it('dispatches create-pull-request with the branch as the source', async () => {
    const branch = makeBranch({ upstream: 'origin/feature/prs' });
    const main = makeBranch({ name: 'main', shorthand: 'main', upstream: 'origin/main' });
    const el = await createComponent([main, branch], 'github');

    let detail: { provider?: string; sourceBranch?: string; baseBranch?: string } | null = null;
    el.addEventListener('create-pull-request', (e) => {
      detail = (e as CustomEvent<typeof detail>).detail;
    });

    const entry = await openMenuFor(el, branch);
    entry!.click();
    await el.updateComplete;

    expect(detail, 'event dispatched').to.not.be.null;
    expect(detail!.provider).to.equal('github');
    expect(detail!.sourceBranch).to.equal('feature/prs');
    // "main" exists locally, so it is suggested as the base.
    expect(detail!.baseBranch).to.equal('main');
    // The menu closes after the hand-off.
    expect(
      (el as unknown as { contextMenu: { visible: boolean } }).contextMenu.visible,
    ).to.equal(false);
  });

  it('suggests no base branch when no conventional trunk exists locally', async () => {
    const branch = makeBranch({ upstream: 'origin/feature/prs' });
    const el = await createComponent([branch], 'github');

    let detail: { baseBranch?: string } | null = null;
    el.addEventListener('create-pull-request', (e) => {
      detail = (e as CustomEvent<typeof detail>).detail;
    });

    const entry = await openMenuFor(el, branch);
    entry!.click();
    await el.updateComplete;

    expect(detail).to.not.be.null;
    expect(detail!.baseBranch).to.equal(undefined);
  });

  it('dispatches nothing when the guard conditions are not met', async () => {
    const branch = makeBranch({ upstream: null });
    const el = await createComponent([branch], 'github');

    let fired = 0;
    el.addEventListener('create-pull-request', () => {
      fired++;
    });

    // Bypassing the disabled attribute, as a stale menu surviving a repository
    // switch would: the handler must refuse on its own.
    (el as unknown as { contextMenu: unknown }).contextMenu = {
      visible: true,
      branch,
    };
    (el as unknown as { handleCreatePullRequest: () => void }).handleCreatePullRequest();

    expect(fired).to.equal(0);
  });
});
