/**
 * P1-2: handleRefresh parallelizes its independent reads.
 *
 * The old handleRefresh ran a strictly serial pipeline:
 *   open_repository → get_remotes → graph reload → search index →
 *   repository-refresh dispatch → auto-fetch probe.
 *
 * Only open_repository and get_remotes are repo state the dispatch has to
 * gate on. The graph reload and the search-index refresh never consume
 * openRepository's RESULT, and the auto-fetch probe is independent of both —
 * on a large repo the serial chain added hundreds of ms of dead time before
 * the `repository-refresh` fan-out fired.
 *
 * New shape: graph reload + search index + get_remotes + auto-fetch probe all
 * start IMMEDIATELY (none of them consumes openRepository's result),
 * open_repository runs concurrently, and the dispatch waits for open +
 * remotes to settle. External semantics are unchanged: the
 * refreshInFlight/refreshQueued coalescing, the `repository-refresh` event
 * with source:'app-shell' + repoPath, the store write guard and the error
 * toast all stay exactly as they were.
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
const invokeCallArgs: Array<{ command: string; args: Record<string, unknown> }> = [];
// Per-command mock responses; commands without a handler resolve to null
const mockResponses: Record<string, (args: Record<string, unknown>) => unknown> = {};

let cbId = 0;
(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: Record<string, unknown>) => {
    invokeCallArgs.push({ command, args: args || {} });
    const handler = mockResponses[command];
    return Promise.resolve(handler ? handler(args || {}) : null);
  },
  transformCallback: () => cbId++,
};

// ── Imports (after Tauri mock) ─────────────────────────────────────────────
import { expect } from '@open-wc/testing';
import type { AppShell } from '../ui/chrome/ui-shell.ts';
import '../ui/chrome/ui-shell.ts';
import { dialogs } from '../stores/dialog.store.ts';
import { uiStore, repositoryStore, settingsStore } from '../stores/index.ts';
import { searchIndexService } from '../services/search-index.service.ts';
import type { Repository } from '../types/git.types.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */

const REPO_PATH = '/repo/a';

function mockRepo(path: string, name: string): Repository {
  return {
    path,
    name,
    isValid: true,
    isBare: false,
    headRef: 'main',
    detachedHeadOid: null,
    state: 'clean',
    isShallow: false,
    isPartialClone: false,
    cloneFilter: null,
  };
}

function countCalls(command: string): number {
  return invokeCallArgs.filter((c) => c.command === command).length;
}

/** Yield to the macrotask queue so everything the call issued synchronously
 * (plus microtask chains up to the first still-unsettled await) has landed. */
function tick(): Promise<void> {
  return new Promise((r) => setTimeout(r, 0));
}

describe('P1-2 handleRefresh parallelizes independent reads', () => {
  let el: AppShell;

  beforeEach(() => {
    invokeCallArgs.length = 0;
    for (const key of Object.keys(mockResponses)) {
      delete mockResponses[key];
    }
    mockResponses['get_remotes'] = () => [];
    dialogs.reset();
    uiStore.setState({ toasts: [] });
    localStorage.clear();
    settingsStore.setState({ autoFetchInterval: 0 });
    repositoryStore.getState().reset();
    repositoryStore.getState().addRepository(mockRepo(REPO_PATH, 'a'), { activate: true });

    // The element is deliberately NOT connected: handleRefresh touches no DOM,
    // and an unconnected shell issues no mount-time IPC at all, so every
    // invoke recorded below was issued by the handleRefresh call under test.
    el = document.createElement('ui-shell') as AppShell;
    (el as any).activeRepository = { repository: mockRepo(REPO_PATH, 'a') };
  });

  afterEach(() => {
    el.remove();
  });

  it('starts get_remotes while open_repository is still in flight', async () => {
    let resolveOpen: (v: unknown) => void = () => {};
    mockResponses['open_repository'] = () =>
      new Promise((res) => {
        resolveOpen = res;
      });

    const p = (el as any).handleRefresh();
    await tick();

    expect(countCalls('open_repository'), 'open_repository was issued').to.equal(1);
    // RED under the old serial pipeline: get_remotes waited for
    // open_repository, which is still unsettled here.
    expect(countCalls('get_remotes'), 'get_remotes must not wait for open_repository').to.equal(1);

    resolveOpen(mockRepo(REPO_PATH, 'a'));
    await p;
  });

  it('kicks off the graph refresh without waiting for open_repository', async () => {
    const graphCalls: string[] = [];
    const graphStub = {
      refresh: () => graphCalls.push('graph'),
      getLoadedCommits: () => [],
    };
    // @query is a getter-only prototype accessor, so shadow it with an own
    // property (same pattern as app-shell-render-memo.test.ts).
    Object.defineProperty(el, 'graphCanvas', {
      configurable: true,
      get: () => graphStub,
    });

    let resolveOpen: (v: unknown) => void = () => {};
    mockResponses['open_repository'] = () =>
      new Promise((res) => {
        resolveOpen = res;
      });

    const p = (el as any).handleRefresh();
    await tick();

    // The graph reload consumes none of openRepository's result — it must run
    // immediately. RED under the old code, where the refresh sat behind the
    // open_repository await.
    expect(graphCalls).to.include('graph');

    resolveOpen(mockRepo(REPO_PATH, 'a'));
    await p;
  });

  it('dispatches repository-refresh only after open_repository and get_remotes settle', async () => {
    let resolveOpen: (v: unknown) => void = () => {};
    let resolveRemotes: (v: unknown) => void = () => {};
    mockResponses['open_repository'] = () =>
      new Promise((res) => {
        resolveOpen = res;
      });
    mockResponses['get_remotes'] = () =>
      new Promise((res) => {
        resolveRemotes = res;
      });

    let dispatched = false;
    const listener = () => {
      dispatched = true;
    };
    window.addEventListener('repository-refresh', listener);
    try {
      const p = (el as any).handleRefresh();
      await tick();

      // open_repository resolves, but get_remotes is still in flight: the
      // fan-out must NOT fire early just because the parallelization started
      // the reads together.
      resolveOpen(mockRepo(REPO_PATH, 'a'));
      await tick();
      expect(dispatched, 'no dispatch while get_remotes is still in flight').to.equal(false);

      resolveRemotes([]);
      await p;
      expect(dispatched, 'dispatch once both reads have settled').to.equal(true);
    } finally {
      window.removeEventListener('repository-refresh', listener);
    }
  });

  it('with no active repository, skips the repo reads but still dispatches', async () => {
    (el as any).activeRepository = null;

    let dispatched = false;
    let dispatchedRepoPath: string | undefined;
    const listener = (e: Event) => {
      dispatched = true;
      dispatchedRepoPath = (e as CustomEvent).detail?.repoPath;
    };
    window.addEventListener('repository-refresh', listener);
    try {
      const p = (el as any).handleRefresh();
      await p;

      expect(countCalls('open_repository'), 'no open_repository without an active repo').to.equal(0);
      expect(countCalls('get_remotes'), 'no get_remotes without an active repo').to.equal(0);
      expect(countCalls('is_auto_fetch_running'), 'no auto-fetch probe without an active repo').to.equal(0);
      expect(dispatched, 'repository-refresh still dispatches').to.equal(true);
      expect(dispatchedRepoPath, 'no repoPath in the detail when there is no repo').to.equal(undefined);
    } finally {
      window.removeEventListener('repository-refresh', listener);
    }
  });

  it('pins the search-index refresh to the captured repo path, not the tab switched to mid-flight', async () => {
    const refreshCalls: string[] = [];
    searchIndexService.refresh = (repoPath: string) => {
      refreshCalls.push(repoPath);
      return Promise.resolve();
    };
    try {
      let resolveOpen: (v: unknown) => void = () => {};
      mockResponses['open_repository'] = () =>
        new Promise((res) => {
          resolveOpen = res;
        });

      const p = (el as any).handleRefresh();
      await tick();

      // The user switches tabs while the refresh is in flight. The search-index
      // target was captured at entry — a mid-flight switch must NOT retarget it.
      (el as any).activeRepository = { repository: mockRepo('/repo/b', 'b') };
      resolveOpen(mockRepo(REPO_PATH, 'a'));
      await p;

      // The old code read this.activeRepository AFTER the awaits, so it would
      // have refreshed '/repo/b' (the tab we switched to) — or, with open still
      // pending at kick-off, not reached the call at all.
      expect(refreshCalls).to.deep.equal([REPO_PATH]);
    } finally {
      delete (searchIndexService as any).refresh;
    }
  });
});