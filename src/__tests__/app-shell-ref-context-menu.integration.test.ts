/**
 * Integration tests for app-shell handlers that outlived the graph context
 * menus: the maintenance commands (gc / prune / fsck) and the force-delete
 * branch action carried by the error-suggestion toast.
 *
 * These create a REAL AppShell instance, call its REAL handler methods, and
 * verify the actual Tauri commands are invoked in the correct order.
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
type MockInvoke = (command: string, args?: unknown) => Promise<unknown>;

let cbId = 0;
const invokeHistory: Array<{ command: string; args?: unknown }> = [];
let mockInvoke: MockInvoke = () => Promise.resolve(null);

(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: unknown) => {
    invokeHistory.push({ command, args });
    return mockInvoke(command, args);
  },
  transformCallback: () => cbId++,
};

// ── Imports (after Tauri mock) ─────────────────────────────────────────────
import { expect } from '@open-wc/testing';
import type { AppShell } from '../ui/chrome/ui-shell.ts';
import type { OpenRepository } from '../stores/index.ts';
import type { Repository } from '../types/git.types.ts';
import { uiStore } from '../stores/ui.store.ts';
import { repositoryStore } from '../stores/repository.store.ts';

// Import the real component
import '../ui/chrome/ui-shell.ts';
import { dialogs } from '../stores/dialog.store.ts';

// ── Test data ──────────────────────────────────────────────────────────────
const REPO_PATH = '/test/repo';

const mockRepository: Repository = {
  path: REPO_PATH,
  name: 'test-repo',
  isValid: true,
  isBare: false,
  headRef: 'refs/heads/main',
  detachedHeadOid: null,
  state: 'clean',
  isShallow: false,
  isPartialClone: false,
  cloneFilter: null,
};

const mockOpenRepository: OpenRepository = {
  repository: mockRepository,
  branches: [],
  currentBranch: null,
  remotes: [],
  tags: [],
  stashes: [],
  status: [],
  stagedFiles: [],
  unstagedFiles: [],
};

// ── Helpers ────────────────────────────────────────────────────────────────
function clearHistory(): void {
  invokeHistory.length = 0;
}

function findCommands(name: string): Array<{ command: string; args?: unknown }> {
  return invokeHistory.filter((h) => h.command === name);
}

/** Make every showConfirm() in the run resolve to "declined". */
function declineConfirms(): void {
  const previous = mockInvoke;
  mockInvoke = (command: string, args?: unknown) => {
    if (command === 'plugin:dialog|confirm') return Promise.resolve(false);
    if (command === 'plugin:dialog|message') return Promise.resolve('Cancel');
    return previous(command, args);
  };
}

function setupDefaultMocks(): void {
  mockInvoke = async (command: string) => {
    switch (command) {
      // Tauri confirm() resolves via plugin:dialog|message; truthy = confirmed.
      // The destructive handlers (delete branch) gate on this, matching their
      // sidebar counterparts.
      case 'plugin:dialog|message':
        return 'Ok';
      case 'plugin:dialog|confirm':
        return true;
      case 'open_repository':
        return mockOpenRepository;
      case 'delete_branch':
        return null;
      case 'get_branches':
        return [];
      case 'get_remotes':
        return [];
      default:
        return null;
    }
  };
}

/**
 * Create a real AppShell instance with the required internal state.
 * We don't render it to the DOM (to avoid side effects from connectedCallback),
 * but the instance is real and its methods call real services.
 */
function createAppShell(): AppShell {
  const el = document.createElement('ui-shell') as AppShell;
  // Set internal state that handlers depend on
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const shell = el as any;
  shell.activeRepository = mockOpenRepository;
  return el;
}

// ── Tests ──────────────────────────────────────────────────────────────────
// Which dialogs are open is module state, and several tests here drive a shell
// that is never connected to the document (so its connectedCallback reset never
// runs). Clear it per test to keep the isolation each instance used to get for
// free from its own `@state()` flags.
beforeEach(() => {
  dialogs.reset();
});

describe('app-shell maintenance and force-delete handlers (integration)', () => {
  beforeEach(() => {
    clearHistory();
    setupDefaultMocks();
    uiStore.setState({ toasts: [] });
  });

  describe('maintenance commands', () => {
    it('does not run gc or prune when the confirm is declined', async () => {
      declineConfirms();
      const el = createAppShell();

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (el as any).handleRunGc(false);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (el as any).handleRunPrune();

      expect(findCommands('run_gc')).to.have.length(0);
      expect(findCommands('run_prune')).to.have.length(0);
    });

    it('reports the outcome of gc, prune and fsck', async () => {
      // Each of these previously discarded its result, so the palette entry
      // produced no observable effect on success OR failure.
      const el = createAppShell();

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (el as any).handleRunGc(false);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (el as any).handleRunPrune();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (el as any).handleRunFsck();

      const toasts = uiStore.getState().toasts;
      expect(toasts.length, 'each maintenance command reports an outcome').to.be.greaterThan(2);
    });
  });

  describe('force delete from the error-suggestion toast', () => {
    // forceDeleteBranch now takes the originating repo explicitly: the toast
    // outlives a repository switch, so the repo cannot be resolved at click time.
    beforeEach(() => {
      repositoryStore.setState({ openRepositories: [mockOpenRepository], activeIndex: 0 });
    });

    afterEach(() => {
      repositoryStore.setState({ openRepositories: [], activeIndex: -1 });
    });

    it('does not force delete when the confirm is declined', async () => {
      // One click on a toast button must not discard unmerged commits.
      declineConfirms();
      const el = createAppShell();

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (el as any).forceDeleteBranch('unmerged-feature', REPO_PATH);

      expect(findCommands('delete_branch')).to.have.length(0);
    });

    it('force deletes once confirmed', async () => {
      const el = createAppShell();

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (el as any).forceDeleteBranch('unmerged-feature', REPO_PATH);

      const calls = findCommands('delete_branch');
      expect(calls).to.have.length(1);
      expect(calls[0].args).to.deep.include({
        path: REPO_PATH,
        name: 'unmerged-feature',
        force: true,
      });
    });
  });

  // The D3 handleRefreshAccount block is gone with the handler: S5c Task 10
  // removed the context dashboard (the refresh-account event's only sender)
  // and the shell's handler with it. The refresh recipe itself lives in
  // unified-profile.service.refreshAccountCachedUser (covered by
  // unified-profile.service.refresh-user.test.ts) and the profile manager
  // dialog calls it directly.
});

describe('app-shell force-delete toast action (integration)', () => {
  beforeEach(() => {
    clearHistory();
    setupDefaultMocks();
    uiStore.setState({ toasts: [] });
    // The handler resolves the originating repo through the store, so it must
    // actually be open there.
    repositoryStore.setState({ openRepositories: [mockOpenRepository], activeIndex: 0 });
  });

  afterEach(() => {
    repositoryStore.setState({ openRepositories: [], activeIndex: -1 });
  });

  // The Force Delete button lives on an 8-second error toast, and nothing
  // clears toasts when the user switches repository. Resolving the repo when
  // the button is clicked therefore force-deleted from whichever tab happened
  // to be active by then — with two repos both holding a branch of the same
  // name, that discards unmerged commits in a repo the user never aimed at.
  it('force-deletes in the repository the failure came from, not the active one', async () => {
    const el = createAppShell();
    // The user has since switched to a different repository.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (el as any).activeRepository = {
      ...mockOpenRepository,
      repository: { ...mockOpenRepository.repository, path: '/other/repo', name: 'other' },
    };

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (el as any).forceDeleteBranch('feature/x', REPO_PATH);

    const calls = findCommands('delete_branch');
    expect(calls.length, 'delete_branch issued').to.equal(1);
    expect((calls[0].args as { path: string }).path, 'targets the originating repo')
      .to.equal(REPO_PATH);
  });

  it('refuses when the originating repository is no longer open', async () => {
    const el = createAppShell();

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (el as any).forceDeleteBranch('feature/x', '/closed/repo');

    expect(findCommands('delete_branch').length, 'no delete against a closed repo')
      .to.equal(0);
    const toasts = uiStore.getState().toasts;
    expect(toasts.some((t) => /no longer open/i.test(t.message)), 'user is told why')
      .to.be.true;
  });
});