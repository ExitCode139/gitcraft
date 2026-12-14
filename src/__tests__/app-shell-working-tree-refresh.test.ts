/**
 * P1-1: dock working-tree events take the NARROW refresh path.
 *
 * Staging/unstaging a hunk in the diff pane (or saving the diff editor)
 * changes no ref, no commit, no graph — yet the dock's @status-changed /
 * @file-edited were wired to the FULL handleRefresh: open_repository +
 * get_remotes + a full graph reload + search-index refresh + the
 * repository-refresh fan-out + the auto-fetch probe. On a large repo that is
 * hundreds of ms of wasted work per staged hunk.
 *
 * The narrow path: debounce (trailing, 300ms — aligned with gn-file-status's
 * own STATUS_REFRESH_DEBOUNCE_MS) and dispatch the EXISTING `status-refresh`
 * window event. gn-file-status already listens for it (the same channel squash
 * / restore-file / AI staging use) and reloads status once; the backend
 * watcher's index-changed path remains the second line of defense.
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

/** Commands ONLY the full handleRefresh pipeline issues. The narrow path must
 * not increase any of these counts. */
const FULL_REFRESH_COMMANDS = [
  'open_repository',
  'get_remotes',
  'get_commit_history',
  'is_auto_fetch_running',
];

function countCalls(command: string): number {
  return invokeCallArgs.filter((c) => c.command === command).length;
}

function snapshotCounts(): number[] {
  return FULL_REFRESH_COMMANDS.map(countCalls);
}

/** Poll until the predicate holds — the full-suite browser runs under load, a
 * tight one-shot wait flakes (same reasoning as the multi-repo file's
 * waitForCommand). */
async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!predicate() && Date.now() - start < timeoutMs) {
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('P1-1 dock working-tree events take the narrow refresh path', () => {
  let el: AppShell;
  let dock: Element;

  beforeEach(async () => {
    invokeCallArgs.length = 0;
    for (const key of Object.keys(mockResponses)) {
      delete mockResponses[key];
    }
    // Keep the graph and status surfaces quiet so the assertions below only
    // ever see event-driven IPC.
    mockResponses['open_repository'] = (args) => mockRepo(args.path as string, 'a');
    mockResponses['get_remotes'] = () => [];
    mockResponses['get_commit_history'] = () => [];
    dialogs.reset();
    uiStore.setState({ toasts: [] });
    localStorage.clear();
    settingsStore.setState({ autoFetchInterval: 0 });
    repositoryStore.getState().reset();
    repositoryStore.getState().addRepository(mockRepo(REPO_PATH, 'a'), { activate: true });

    el = document.createElement('ui-shell') as AppShell;
    (el as any).activeRepository = { repository: mockRepo(REPO_PATH, 'a') };
    document.body.appendChild(el);
    await el.updateComplete;
    dock = el.shadowRoot!.querySelector('gn-detail-dock')!;
    // Let the mount-time IPC chains (branch/remote/tag lists, graph, search
    // index — several get_remotes alone) go QUIET before clearing, so the
    // "no increase" assertions below only ever see event-driven IPC. Verified
    // by experiment: after settling, a status-changed dispatch produces
    // exactly one get_status and nothing else. Poll for quiet (no new invoke
    // for 150ms) rather than a fixed delay — the full suite runs under load.
    let lastCount = invokeCallArgs.length;
    let quietSince = Date.now();
    const settleStart = Date.now();
    while (Date.now() - settleStart < 3000) {
      await new Promise((r) => setTimeout(r, 25));
      if (invokeCallArgs.length !== lastCount) {
        lastCount = invokeCallArgs.length;
        quietSince = Date.now();
      } else if (Date.now() - quietSince >= 150) {
        break;
      }
    }
    // Drop everything the initial mount issued; from here on only
    // event-driven IPC is counted.
    invokeCallArgs.length = 0;
  });

  afterEach(() => {
    el.remove();
  });

  it('status-changed from the dock does not run the full repository refresh', async () => {
    expect(dock, 'the dock is mounted').to.not.equal(null);
    const before = snapshotCounts();

    dock.dispatchEvent(new CustomEvent('status-changed', { bubbles: true, composed: true }));
    // Past the 300ms debounce window: if the full pipeline ran, it would have
    // started within this time.
    await new Promise((r) => setTimeout(r, 450));

    FULL_REFRESH_COMMANDS.forEach((command, i) => {
      expect(countCalls(command), `${command} must not run on status-changed`).to.equal(
        before[i],
      );
    });
  });

  it('status-changed dispatches the narrow status-refresh event (trailing, once)', async () => {
    let refreshEvents = 0;
    const listener = () => {
      refreshEvents++;
    };
    window.addEventListener('status-refresh', listener);
    try {
      dock.dispatchEvent(new CustomEvent('status-changed', { bubbles: true, composed: true }));

      // Trailing debounce: nothing fires inside the debounce window — this
      // rules out a leading-edge (immediate) implementation.
      await new Promise((r) => setTimeout(r, 50));
      expect(refreshEvents, 'no dispatch inside the debounce window').to.equal(0);

      await waitFor(() => refreshEvents > 0);
      expect(refreshEvents, 'exactly one narrow dispatch').to.equal(1);
    } finally {
      window.removeEventListener('status-refresh', listener);
    }
  });

  it('collapses a sustained staging burst into ONE status-refresh after quiet', async () => {
    let refreshEvents = 0;
    const listener = () => {
      refreshEvents++;
    };
    window.addEventListener('status-refresh', listener);
    try {
      // Sustained burst: staging hunk after hunk, 50ms apart.
      for (let i = 0; i < 8; i++) {
        if (i > 0) {
          await new Promise((r) => setTimeout(r, 50));
        }
        dock.dispatchEvent(new CustomEvent('status-changed', { bubbles: true, composed: true }));
      }
      // Checked immediately after the LAST dispatch, so the assertion is
      // deadline-safe for a trailing debounce (its next fire is ~300ms away)
      // while an implementation that fires every 300ms DURING a burst would
      // already have fired at least once here.
      expect(refreshEvents, 'no dispatch while the burst is still arriving').to.equal(0);

      await waitFor(() => refreshEvents > 0);
      expect(refreshEvents, 'exactly one dispatch once the burst goes quiet').to.equal(1);
    } finally {
      window.removeEventListener('status-refresh', listener);
    }
  });

  it('file-edited from the dock uses the narrow path too', async () => {
    let refreshEvents = 0;
    const listener = () => {
      refreshEvents++;
    };
    window.addEventListener('status-refresh', listener);
    try {
      const before = snapshotCounts();

      dock.dispatchEvent(
        new CustomEvent('file-edited', {
          detail: { path: 'src/a.ts', repositoryPath: REPO_PATH },
          bubbles: true,
          composed: true,
        }),
      );
      await new Promise((r) => setTimeout(r, 450));

      FULL_REFRESH_COMMANDS.forEach((command, i) => {
        expect(countCalls(command), `${command} must not run on file-edited`).to.equal(before[i]);
      });
      expect(refreshEvents, 'the narrow event fires').to.equal(1);
    } finally {
      window.removeEventListener('status-refresh', listener);
    }
  });
});