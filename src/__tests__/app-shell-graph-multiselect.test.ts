/**
 * The graph's multi-selection state on app-shell.
 *
 * The commit list has always shipped every selected commit on
 * `commit-selected`, and app-shell has always kept that list — dropping it
 * once meant a user could select eight commits and find no record of more
 * than one. These cover the state kept from it: every selected commit is
 * recorded, and the list clears when the graph falls back to a single commit.
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
const invokeCalls: Array<{ command: string; args: Record<string, unknown> }> = [];
const mockResponses: Record<string, (args: Record<string, unknown>) => unknown> = {};

let cbId = 0;
(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: Record<string, unknown>) => {
    invokeCalls.push({ command, args: args || {} });
    const handler = mockResponses[command];
    if (handler) {
      const value = handler(args || {});
      // A Rust command failure arrives as a rejection: an Error for a plain
      // message, or the {code, message} object the backend serialises.
      if (value instanceof Error) return Promise.reject(value);
      if (value && typeof value === 'object' && '__reject__' in (value as object)) {
        return Promise.reject((value as { __reject__: unknown }).__reject__);
      }
      return Promise.resolve(value);
    }
    return Promise.resolve(null);
  },
  transformCallback: () => cbId++,
};

// Tearing a mounted shell down unlistens every Tauri event it registered, and
// the event plugin reaches for this global to do it.
(globalThis as Record<string, unknown>).__TAURI_EVENT_PLUGIN_INTERNALS__ = {
  unregisterListener: () => {},
};

// ── Imports (after the Tauri mock) ─────────────────────────────────────────
import { expect } from '@open-wc/testing';
import type { AppShell } from '../ui/chrome/ui-shell.ts';
import '../ui/chrome/ui-shell.ts';
import { uiStore, repositoryStore } from '../stores/index.ts';
import type { Commit, Repository } from '../types/git.types.ts';
import { resetRefOpLocks } from '../utils/ref-lock.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */

const REPO_PATH = '/repo/multi';

function makeCommit(oid: string, summary: string, parentIds: string[] = []): Commit {
  return {
    oid: oid.padEnd(40, '0'),
    shortId: oid.substring(0, 7),
    message: summary,
    summary,
    body: null,
    author: { name: 'Test Author', email: 'test@example.com', timestamp: 1700000000 },
    committer: { name: 'Test Author', email: 'test@example.com', timestamp: 1700000000 },
    parentIds,
    timestamp: 1700000000,
  };
}

// The graph's walk is newest first, so `oldest` is the ancestor of all three.
const newest = makeCommit('ccc3333', 'Third commit', ['bbb2222'.padEnd(40, '0')]);
const middle = makeCommit('bbb2222', 'Second commit', ['aaa1111'.padEnd(40, '0')]);
const oldest = makeCommit('aaa1111', 'First commit');

function mockRepo(): Repository {
  return {
    path: REPO_PATH,
    name: 'multi',
    isValid: true,
    isBare: false,
    headRef: 'refs/heads/main',
    detachedHeadOid: null,
    state: 'clean',
    isShallow: false,
    isPartialClone: false,
    cloneFilter: null,
  };
}

function shellOnRepo(): AppShell {
  const el = document.createElement('ui-shell') as AppShell;
  (el as any).activeRepository = {
    repository: mockRepo(),
    currentBranch: { name: 'main', shorthand: 'main', isHead: true },
    branches: [],
    remotes: [],
    tags: [],
    stashes: [],
    status: [],
    stagedFiles: [],
    unstagedFiles: [],
  };
  return el;
}

/** Announce a selection the way the commit list does on `commit-selected`. */
function selectCommits(el: AppShell, selection: Commit[], subject: Commit): void {
  (el as any).handleCommitSelected(
    new CustomEvent('commit-selected', {
      detail: { commit: subject, commits: selection, refs: [] },
    }),
  );
}

describe('app-shell graph multi-selection', () => {
  beforeEach(() => {
    resetRefOpLocks();
    invokeCalls.length = 0;
    for (const key of Object.keys(mockResponses)) delete mockResponses[key];
    uiStore.setState({ toasts: [] });
    repositoryStore.getState().reset();
  });

  afterEach(() => {
    repositoryStore.getState().reset();
    resetRefOpLocks();
  });

  describe('selection state', () => {
    it('keeps every selected commit the graph announces', () => {
      const el = shellOnRepo();
      selectCommits(el, [newest, oldest], newest);
      expect((el as any).selectedCommits.map((c: Commit) => c.oid)).to.deep.equal([
        newest.oid,
        oldest.oid,
      ]);
    });

    it('clears the list when the graph falls back to a single commit', () => {
      const el = shellOnRepo();
      selectCommits(el, [newest, oldest], newest);
      selectCommits(el, [middle], middle);
      expect((el as any).selectedCommits).to.deep.equal([]);
    });
  });
});