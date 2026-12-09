/**
 * Performance-contract tests for gn-graph-canvas (bug reports 2026-12-09):
 *
 * 1. Fast dock-divider dragging blacked out the graph: every ResizeObserver
 *    event cleared the canvas and synchronously rebuilt the ENTIRE minimap
 *    dots layer (O(loaded commits)) before deferring the repaint to the next
 *    frame. Contract: a container resize must NOT rebuild the dots layer —
 *    the dots layer lives at a fixed resolution and is stretched at composite
 *    time — and the repaint must not leave the canvas cleared across frames.
 *
 * 2. Deep-history catch-up loading crawled: every load-more batch ran the
 *    FULL applyLayout (sort + spatial index + minimap rebuild over ALL
 *    loaded commits). Contract: batches during a catch-up chain apply
 *    lightly; the heavy rebuild happens ONCE when the chain ends.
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
import type { Commit } from '../../../types/git.types.ts';

import '../gn-graph-canvas.ts';
import type { GnGraphCanvas } from '../gn-graph-canvas.ts';

// ── Test data ───────────────────────────────────────────────────────────────
const REPO_PATH = '/test/repo';

function makeCommit(overrides: Partial<Commit> = {}): Commit {
  return {
    oid: 'abc1234567890abcdef1234567890abcdef123456',
    shortId: 'abc1234',
    message: 'Initial commit',
    summary: 'Initial commit',
    body: '',
    author: { name: 'Test Author', email: 'test@example.com', timestamp: 1700000000 },
    committer: { name: 'Test Author', email: 'test@example.com', timestamp: 1700000000 },
    parentIds: [],
    timestamp: 1700000000,
    ...overrides,
  };
}

function hexOid(idx: number): string {
  return idx.toString(16).padStart(40, '0');
}

/** Commits 0..count-1 as a linear mainline (newest first) */
function makeCommits(count: number): Commit[] {
  const commits: Commit[] = [];
  for (let idx = count - 1; idx >= 0; idx--) {
    commits.push(
      makeCommit({
        oid: hexOid(idx),
        shortId: hexOid(idx).substring(0, 7),
        summary: `Commit ${idx}`,
        message: `Commit ${idx}`,
        timestamp: 1700000000 - idx * 1000,
        parentIds: idx > 0 ? [hexOid(idx - 1)] : [],
      })
    );
  }
  return commits;
}

async function sleep(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

async function waitFor(pred: () => boolean, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`Condition not met within ${timeoutMs}ms`);
    }
    await sleep(10);
  }
}

async function renderCanvasAtHeight(heightPx: string): Promise<GnGraphCanvas> {
  const el = await fixture<GnGraphCanvas>(
    html`<gn-graph-canvas
      .repositoryPath=${REPO_PATH}
      .commitCount=${1000}
    ></gn-graph-canvas>`
  );
  el.style.height = heightPx;
  await el.updateComplete;
  await sleep(200);
  await el.updateComplete;
  return el;
}

describe('gn-graph-canvas resize performance contracts', () => {
  beforeEach(() => {
    invokeHistory.length = 0;
    try {
      localStorage.removeItem(`gitcraft-hidden-branches-${REPO_PATH}`);
      localStorage.removeItem('gitcraft-graph-zoom');
      localStorage.removeItem('gitcraft-graph-optional-columns');
      localStorage.removeItem('gitcraft-graph-minimap');
    } catch {
      // Ignore
    }
  });

  describe('minimap dots layer is resolution-independent', () => {
    it('does not rebuild the dots layer when the container resizes', async () => {
      mockInvoke = async (command: string) => {
        switch (command) {
          case 'get_commit_history':
            return makeCommits(20);
          case 'get_commit_total':
            return 20;
          case 'get_refs_by_commit':
            return {};
          default:
            return null;
        }
      };

      const el = await renderCanvasAtHeight('228px');
      const internals = el as unknown as {
        minimapDots: HTMLCanvasElement | undefined;
        rebuildMinimapDots(): void;
      };
      expect(internals.minimapDots, 'dots layer exists after initial load').to.exist;

      let rebuilds = 0;
      const original = internals.rebuildMinimapDots;
      internals.rebuildMinimapDots = function (this: unknown) {
        rebuilds += 1;
        return original.call(this);
      };

      // Resize the container (the dock-divider drag scenario) and let the
      // ResizeObserver settle.
      el.style.height = '420px';
      await el.updateComplete;
      await sleep(200);
      await el.updateComplete;

      expect(
        rebuilds,
        'a container resize must not rebuild the minimap dots layer'
      ).to.equal(0);
    });

    it('keeps the dots layer at a fixed resolution across container sizes', async () => {
      mockInvoke = async (command: string) => {
        switch (command) {
          case 'get_commit_history':
            return makeCommits(20);
          case 'get_commit_total':
            return 20;
          case 'get_refs_by_commit':
            return {};
          default:
            return null;
        }
      };

      const el = await renderCanvasAtHeight('228px');
      const internals = el as unknown as { minimapDots: HTMLCanvasElement | undefined };
      const heightAt228 = internals.minimapDots!.height;

      el.style.height = '500px';
      await el.updateComplete;
      await sleep(200);
      await el.updateComplete;

      expect(
        internals.minimapDots!.height,
        'the dots layer backing store must not track the container height'
      ).to.equal(heightAt228);
    });
  });

  describe('catch-up load-more defers the heavy layout rebuild', () => {
    it('applies batches lightly and runs ONE full applyLayout when the chain ends', async () => {
      // Initial page: commits 9..0 (10 commits). Catch-up pages: 3 commits at
      // a time until skip reaches 13, then the history is exhausted (13 more,
      // total 23).
      const initial = makeCommits(10);
      const TOTAL = 23;
      mockInvoke = async (command: string, args?: unknown) => {
        switch (command) {
          case 'get_commit_history': {
            const typed = args as { skip?: number } | undefined;
            if (typed?.skip && typed.skip > 0) {
              const remaining = TOTAL - typed.skip;
              if (remaining <= 0) return [];
              const count = Math.min(3, remaining);
              // Oldest-first pages continue below the initial window
              const batch: Commit[] = [];
              for (let i = 0; i < count; i++) {
                const idx = typed.skip + i;
                batch.push(
                  makeCommit({
                    oid: hexOid(idx),
                    shortId: hexOid(idx).substring(0, 7),
                    summary: `Commit ${idx}`,
                    message: `Commit ${idx}`,
                    timestamp: 1700000000 - idx * 1000,
                    parentIds: idx > 0 ? [hexOid(idx - 1)] : [],
                  })
                );
              }
              return batch;
            }
            return initial;
          }
          case 'get_commit_total':
            return TOTAL;
          case 'get_refs_by_commit':
            return {};
          default:
            return null;
        }
      };

      const el = await renderCanvasAtHeight('400px');
      const internals = el as unknown as {
        totalLoadedCommits: number;
        hasMoreCommits: boolean;
        isLoadingMore: boolean;
        sortedNodesByRow: Array<{ oid: string }>;
        scrollState: { setScroll(top: number, left: number): void; getScroll(): { scrollTop: number } };
        applyLayout(): void;
      };

      let fullApplies = 0;
      const originalApply = internals.applyLayout;
      internals.applyLayout = function (this: unknown) {
        fullApplies += 1;
        return originalApply.call(this);
      };

      // Park the viewport far past the loaded rows — this is the catch-up
      // scenario (scrollbar/minimap dragged deep). The scroll notification
      // chains the load-more batches by itself.
      internals.scrollState.setScroll(500_000, 0);

      await waitFor(() => !internals.isLoadingMore && !internals.hasMoreCommits);
      // Let any trailing async work settle
      await sleep(100);

      expect(internals.totalLoadedCommits, 'every page was fetched').to.equal(TOTAL);
      expect(
        fullApplies,
        'the heavy applyLayout must run ONCE at the end of the chain, not per batch'
      ).to.equal(1);
      expect(
        internals.sortedNodesByRow,
        'the final full apply leaves keyboard-nav state consistent'
      ).to.have.length(TOTAL);
    });

    it('doubles the batch size while the viewport stays beyond the loaded rows, up to a cap', async () => {
      // Deep catch-up over 19k commits: with a FIXED 2000 batch that is 10
      // round trips; with adaptive growth (2000 → 4000 → 8000 → 16000 cap)
      // it is 4. The mock honors the requested limit, so the requested
      // limits are directly observable in the invoke history.
      const TOTAL = 19_000;
      mockInvoke = async (command: string, args?: unknown) => {
        switch (command) {
          case 'get_commit_history': {
            const typed = args as { skip?: number; limit?: number } | undefined;
            const skip = typed?.skip ?? 0;
            const limit = typed?.limit ?? 1000;
            const remaining = TOTAL - skip;
            if (remaining <= 0) return [];
            const count = Math.min(limit, remaining);
            const batch: Commit[] = [];
            for (let i = 0; i < count; i++) {
              const idx = skip + i;
              batch.push(
                makeCommit({
                  oid: hexOid(idx),
                  shortId: hexOid(idx).substring(0, 7),
                  summary: `Commit ${idx}`,
                  message: `Commit ${idx}`,
                  timestamp: 1700000000 - idx * 1000,
                  parentIds: idx > 0 ? [hexOid(idx - 1)] : [],
                })
              );
            }
            return batch;
          }
          case 'get_commit_total':
            return TOTAL;
          case 'get_refs_by_commit':
            return {};
          default:
            return null;
        }
      };

      const el = await renderCanvasAtHeight('400px');
      const internals = el as unknown as {
        totalLoadedCommits: number;
        hasMoreCommits: boolean;
        isLoadingMore: boolean;
        scrollState: { setScroll(top: number, left: number): void; getScroll(): { scrollTop: number } };
      };

      // Park the viewport past the loaded rows to trigger the catch-up chain
      internals.scrollState.setScroll(420_000, 0);

      await waitFor(
        () => !internals.isLoadingMore && !internals.hasMoreCommits,
        20_000
      );
      await sleep(100);

      expect(internals.totalLoadedCommits, 'every page was fetched').to.equal(TOTAL);

      const paged = invokeHistory
        .filter((h) => h.command === 'get_commit_history')
        .map((h) => h.args as { skip?: number; limit?: number })
        .filter((a) => (a.skip ?? 0) > 0);
      const limits = paged.map((a) => a.limit);

      expect(
        limits,
        'consecutive catch-up batches must grow (2000 → 4000 → 8000) and stop at the 16000 cap'
      ).to.deep.equal([2000, 4000, 8000, 16000]);
    });
  });
});