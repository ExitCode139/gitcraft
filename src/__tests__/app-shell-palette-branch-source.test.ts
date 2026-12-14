/**
 * S5b (P1-3): the command palette reads the branch list from the repository
 * store instead of re-walking refs on every open.
 *
 * The always-mounted branch list mirrors branches into the store, background
 * repos get them via badge hydration, and every mutating operation re-mirrors
 * through `repository-refresh` — so the store copy is live. The IPC remains
 * the fallback for the cases where the store has nothing (branch-list load
 * failure, very first frame), keeping the existing requestId/path guards and
 * the failure toast on that path only.
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
const invokeCallArgs: Array<{ command: string; args: Record<string, unknown> }> = [];
const mockResponses: Record<string, (args: Record<string, unknown>) => unknown> = {};
/** Commands that should reject, and with what. */
const failures: Record<string, { code?: string; message: string }> = {};

let cbId = 0;
(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: Record<string, unknown>) => {
    invokeCallArgs.push({ command, args: args || {} });
    if (failures[command]) return Promise.reject(failures[command]);
    const handler = mockResponses[command];
    return Promise.resolve(handler ? handler(args || {}) : null);
  },
  transformCallback: () => cbId++,
};

// ── Imports (after Tauri mock) ─────────────────────────────────────────────
import { expect } from '@open-wc/testing';
import type { AppShell } from '../ui/chrome/ui-shell.ts';
import '../ui/chrome/ui-shell.ts';
import { uiStore, repositoryStore } from '../stores/index.ts';
import { dialogs } from '../stores/dialog.store.ts';
import { clearAllCaches } from '../services/cache.service.ts';
import type { Repository, Branch } from '../types/git.types.ts';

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

const storeBranch: Branch = {
  name: 'store-branch',
  shorthand: 'store-branch',
  isHead: true,
  isRemote: false,
  upstream: null,
  targetOid: 'abc123',
  isStale: false,
};

const ipcBranch: Branch = {
  name: 'ipc-branch',
  shorthand: 'ipc-branch',
  isHead: true,
  isRemote: false,
  upstream: null,
  targetOid: 'def456',
  isStale: false,
};

/* eslint-disable @typescript-eslint/no-explicit-any */

describe('app-shell command palette: branch source', () => {
  beforeEach(() => {
    invokeCallArgs.length = 0;
    for (const k of Object.keys(mockResponses)) delete mockResponses[k];
    for (const k of Object.keys(failures)) delete failures[k];
    uiStore.setState({ toasts: [] });
    repositoryStore.getState().reset();
    clearAllCaches();
    dialogs.reset();
    mockResponses['get_branches'] = () => [ipcBranch];
    mockResponses['list_tracked_files'] = () => ['a.txt'];
  });

  afterEach(() => {
    repositoryStore.getState().reset();
    dialogs.reset();
  });

  function shellWithBranches(branches?: Branch[]): AppShell {
    const el = document.createElement('ui-shell') as AppShell;
    (el as any).activeRepository =
      branches === undefined
        ? { repository: mockRepo('/repo/one', 'one') }
        : { repository: mockRepo('/repo/one', 'one'), branches };
    return el;
  }

  function branchCalls(): number {
    return invokeCallArgs.filter((c) => c.command === 'get_branches').length;
  }

  it('uses store branches without an IPC when the store has them', async () => {
    const el = shellWithBranches([storeBranch]);

    await (el as any).openCommandPalette();

    expect((el as any).paletteBranches).to.deep.equal([storeBranch]);
    expect(branchCalls(), 'a live store copy must not re-walk refs').to.equal(0);
    expect(
      invokeCallArgs.filter((c) => c.command === 'list_tracked_files'),
    ).to.have.lengthOf(1);
  });

  it('falls back to IPC when store branches are empty', async () => {
    const el = shellWithBranches([]);

    await (el as any).openCommandPalette();

    expect(branchCalls()).to.equal(1);
    expect((el as any).paletteBranches).to.deep.equal([ipcBranch]);
  });

  it('falls back to IPC when branches is undefined', async () => {
    const el = shellWithBranches(undefined);

    await (el as any).openCommandPalette();

    expect(branchCalls()).to.equal(1);
    expect((el as any).paletteBranches).to.deep.equal([ipcBranch]);
  });

  it('store hit never toasts a branch failure, even when the IPC would fail', async () => {
    failures['get_branches'] = { code: 'X', message: 'would fail if called' };
    const el = shellWithBranches([storeBranch]);

    await (el as any).openCommandPalette();

    expect(branchCalls(), 'the store path must not invoke get_branches at all').to.equal(0);
    const errors = (uiStore.getState().toasts as Array<{ type: string }>).filter(
      (t) => t.type === 'error',
    );
    expect(errors, 'no branch error toast on the store path').to.have.lengthOf(0);
  });
});
