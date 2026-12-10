/**
 * Divider-drag chase-deferral regression tests.
 *
 * Round-4 diagnostics (diagnostic-resize-drag.log) showed the last remaining
 * long-task bursts on LEFT divider drags were `graph-chase` batches: widening
 * the canvas mid-drag triggers the commit catch-up chain, and each batch
 * (IPC fetch + lane append + layout) fights the drag for the main thread
 * (7 batches / 932ms overlapping one 4.7s gesture). The fix defers the chase
 * while a divider drag is in progress and resumes it when the gesture ends.
 * These tests pin that contract on the REAL component (only the Tauri invoke
 * layer is mocked).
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
import { expect, fixture, html } from '@open-wc/testing';
import type { Commit, RefsByCommit } from '../../../types/git.types.ts';
import type { GnGraphCanvas } from '../gn-graph-canvas.ts';

// Import the actual component — registers <gn-graph-canvas> custom element
import '../gn-graph-canvas.ts';
import {
  finishResizeDiag,
  startResizeDiag,
} from '../../../utils/resize-diag.ts';

// ── Test data ──────────────────────────────────────────────────────────────
const REPO_PATH = '/test/repo';

function makeCommit(oidSeed: number): Commit {
  return {
    oid: oidSeed.toString(16).padStart(40, '0'),
    shortId: oidSeed.toString(16).slice(0, 7),
    message: `Commit ${oidSeed}`,
    summary: `Commit ${oidSeed}`,
    body: '',
    author: { name: 'T', email: 't@t', timestamp: 1700000000 },
    committer: { name: 'T', email: 't@t', timestamp: 1700000000 },
    parentIds: [],
    timestamp: 1700000000 - oidSeed,
  };
}

const initialCommits: Commit[] = [makeCommit(1), makeCommit(2), makeCommit(3)];
const moreCommits: Commit[] = [makeCommit(10), makeCommit(11)];
const refs: RefsByCommit = {};

function setupMocks(): void {
  mockInvoke = async (command: string, args?: unknown) => {
    switch (command) {
      case 'get_commit_history': {
        const typedArgs = args as { skip?: number } | undefined;
        if (typedArgs?.skip && typedArgs.skip > 0) return moreCommits;
        return initialCommits;
      }
      // Total > loaded keeps hasMoreCommits true after the initial load.
      case 'get_commit_total':
        return 100;
      case 'get_refs_by_commit':
        return refs;
      default:
        return null;
    }
  };
}

function findSkipCalls(): Array<{ command: string; args?: unknown }> {
  return invokeHistory.filter((h) => {
    if (h.command !== 'get_commit_history') return false;
    const a = h.args as { skip?: number } | undefined;
    return (a?.skip ?? 0) > 0;
  });
}

async function renderCanvas(): Promise<GnGraphCanvas> {
  const el = await fixture<GnGraphCanvas>(
    html`<gn-graph-canvas
      .repositoryPath=${REPO_PATH}
      .commitCount=${1000}
    ></gn-graph-canvas>`
  );
  await el.updateComplete;
  await new Promise((r) => setTimeout(r, 200));
  await el.updateComplete;
  return el;
}

interface CanvasInternals {
  loadMoreCommits(): Promise<void>;
}

describe('gn-graph-canvas chase deferral during divider drags', () => {
  beforeEach(() => {
    invokeHistory.length = 0;
    setupMocks();
    // Make sure no diag session is left open from a previous test.
    finishResizeDiag();
  });

  it('defers the catch-up chain while a divider drag is active', async () => {
    const el = await renderCanvas();
    const internals = el as unknown as CanvasInternals;
    const before = findSkipCalls().length;

    startResizeDiag('left');
    await internals.loadMoreCommits();
    await el.updateComplete;

    // No new page fetch may happen mid-gesture.
    expect(findSkipCalls().length).to.equal(before);
    finishResizeDiag();
  });

  it('resumes the deferred catch-up when the drag ends', async () => {
    const el = await renderCanvas();
    const internals = el as unknown as CanvasInternals;
    const before = findSkipCalls().length;

    startResizeDiag('left');
    await internals.loadMoreCommits();
    expect(findSkipCalls().length).to.equal(before); // deferred

    finishResizeDiag();
    // The app-shell dispatches this when the gesture ends; the component
    // must pick the deferred chain back up.
    window.dispatchEvent(new CustomEvent('resize-diag-end'));
    await new Promise((r) => setTimeout(r, 100));
    await el.updateComplete;

    expect(findSkipCalls().length).to.be.greaterThan(before);
  });

  it('does not defer when no drag is active', async () => {
    const el = await renderCanvas();
    const internals = el as unknown as CanvasInternals;
    const before = findSkipCalls().length;

    await internals.loadMoreCommits();
    await el.updateComplete;

    expect(findSkipCalls().length).to.be.greaterThan(before);
  });
});