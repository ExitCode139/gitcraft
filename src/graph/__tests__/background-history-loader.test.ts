/**
 * Unit tests for the background catch-up loader.
 *
 * The loader keeps filling a repo's graphCache entry while its tab is
 * hidden (viewport remembered past the loaded rows), with cache-only
 * writes — no rendering, no layout, no store, no events. These tests
 * mock only the Tauri invoke layer and drive the module directly.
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
import type { Commit } from '../../types/git.types.ts';
import { graphCache, evictGraphCache } from '../graph-cache.ts';
import {
  startBackgroundCatchUp,
  cancelBackgroundCatchUp,
  isBackgroundCatchUpActive,
  clearBackgroundCatchUpForTests,
} from '../background-history-loader.ts';

// ── Test data helpers ──────────────────────────────────────────────────────

/** Deterministic 40-hex OIDs from `startIndex`, for duplicate-append checks. */
function makeCommits(count: number, startIndex: number): Commit[] {
  const commits: Commit[] = [];
  for (let i = 0; i < count; i++) {
    const idx = startIndex + i;
    const hexIdx = idx.toString(16).padStart(40, '0');
    commits.push({
      oid: hexIdx,
      shortId: hexIdx.substring(0, 7),
      message: `Commit ${idx}`,
      summary: `Commit ${idx}`,
      body: '',
      author: { name: 'Test Author', email: 'test@example.com', timestamp: 1700000000 - idx * 1000 },
      committer: { name: 'Test Author', email: 'test@example.com', timestamp: 1700000000 - idx * 1000 },
      parentIds: idx > 0 ? [(idx - 1).toString(16).padStart(40, '0')] : [],
      timestamp: 1700000000 - idx * 1000,
    });
  }
  return commits;
}

/** Seed a cache entry with `loaded` commits against a `total`-deep history.
 *  The loader mutates THIS object in place, so tests assert on the return. */
function seedEntry(path: string, loaded: number, total: number) {
  const entry = {
    firstPageOids: [],
    commits: makeCommits(loaded, 0),
    refsByCommit: {},
    hasMore: true,
    commitTotal: total,
    scrollTop: 0,
  };
  graphCache.set(path, entry);
  return entry;
}

function historyCalls(): Array<{ skip?: number; limit?: number }> {
  return invokeHistory
    .filter((c) => c.command === 'get_commit_history')
    // Project to the pagination fields only — the call also carries `path`
    // and `allBranches`, which deep.equal would otherwise compare.
    .map((c) => {
      const a = c.args as { skip?: number; limit?: number };
      return { skip: a.skip, limit: a.limit };
    });
}

/** Paginated mock: each call serves min(limit, total - skip) commits. */
function setupPageMock(total: number): void {
  mockInvoke = async (command: string, args?: unknown) => {
    if (command === 'get_commit_history') {
      const a = args as { skip?: number; limit?: number };
      const count = Math.max(0, Math.min(a.limit ?? 100, total - (a.skip ?? 0)));
      return makeCommits(count, a.skip ?? 0);
    }
    return null;
  };
}

interface Gate {
  promise: Promise<void>;
  release: () => void;
}

function makeGate(): Gate {
  let release!: () => void;
  const promise = new Promise<void>((res) => {
    release = res;
  });
  return { promise, release };
}

/** Freeze every get_commit_history call until the gate is released. */
function gateHistoryCalls(gate: Gate): void {
  const base = mockInvoke;
  mockInvoke = async (command: string, args?: unknown) => {
    if (command === 'get_commit_history') {
      await gate.promise;
    }
    return base(command, args);
  };
}

async function waitUntil(pred: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 0));
  }
  throw new Error(`timed out waiting for ${what}`);
}

/**
 * Bounded real-time wait — accepted wall-clock reliance (review minor):
 * the tests that use it make NEGATIVE assertions ("no further fetch happens"),
 * which by definition cannot wait on a positive signal. The gated fetches are
 * promise-gated (deterministic ordering); only the "nothing more arrives"
 * window is real time. 300 macrotask spins in waitUntil keep the positive
 * paths off the wall clock entirely.
 */
async function tick(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

// ── Tests ──────────────────────────────────────────────────────────────────

describe('background catch-up loader', () => {
  beforeEach(() => {
    graphCache.clear();
    clearBackgroundCatchUpForTests();
    invokeHistory.length = 0;
    mockInvoke = () => Promise.resolve(null);
  });

  it('fetches pages with escalating batches until targetRows, then stops', async () => {
    const entry = seedEntry('/r', 100, 10000);
    setupPageMock(10000);

    startBackgroundCatchUp('/r', 5000);

    await waitUntil(() => historyCalls().length === 2, 'two catch-up fetches');
    // Escalation pinned: first batch 2000 from the loaded depth, second 4000.
    expect(historyCalls()).to.deep.equal([
      { skip: 100, limit: 2000 },
      { skip: 2100, limit: 4000 },
    ]);

    await waitUntil(
      () => !isBackgroundCatchUpActive('/r'),
      'the run to finish after reaching the target'
    );
    await tick(50);
    // Target reached (6100 >= 5000): no third fetch.
    expect(historyCalls().length).to.equal(2);
    expect(entry.commits.length).to.equal(6100);
  });

  it('stops on an empty page and clears hasMore', async () => {
    const entry = seedEntry('/r', 100, 100);
    setupPageMock(100); // skip=100 serves an empty page

    startBackgroundCatchUp('/r', 1e9);

    await waitUntil(() => entry.hasMore === false, 'hasMore to clear');
    expect(historyCalls().length).to.equal(1);
    expect(isBackgroundCatchUpActive('/r')).to.be.false;
  });

  it('stops when the cache entry is evicted mid-loop', async () => {
    const gate = makeGate();
    setupPageMock(10000);
    gateHistoryCalls(gate);
    seedEntry('/r', 100, 10000);

    startBackgroundCatchUp('/r', 5000);
    await waitUntil(() => historyCalls().length === 1, 'the first fetch');

    evictGraphCache('/r');
    gate.release();
    await tick(50);

    // The evicted entry is gone: the loop stops instead of writing to a
    // detached object or crashing.
    expect(historyCalls().length).to.equal(1);
    expect(isBackgroundCatchUpActive('/r')).to.be.false;
  });

  it('stops on IPC failure without retry', async () => {
    mockInvoke = async (command: string) => {
      if (command === 'get_commit_history') {
        throw new Error('backend boom');
      }
      return null;
    };
    const entry = seedEntry('/r', 100, 10000);

    startBackgroundCatchUp('/r', 5000);
    await tick(50);

    // One call, no hot retry, no cache write.
    expect(historyCalls().length).to.equal(1);
    expect(entry.commits.length).to.equal(100);
    expect(isBackgroundCatchUpActive('/r')).to.be.false;
  });

  it('cancel discards the in-flight result', async () => {
    const gate = makeGate();
    setupPageMock(10000);
    gateHistoryCalls(gate);
    const entry = seedEntry('/r', 100, 10000);

    startBackgroundCatchUp('/r', 500);
    await waitUntil(() => historyCalls().length === 1, 'the first fetch');

    cancelBackgroundCatchUp('/r');
    gate.release();
    await tick(50);

    // The cancelled run's in-flight page must NOT be appended.
    expect(entry.commits.length).to.equal(100);
    expect(isBackgroundCatchUpActive('/r')).to.be.false;
  });

  it('start is idempotent while a run is active', async () => {
    const gate = makeGate();
    setupPageMock(10000);
    gateHistoryCalls(gate);
    const entry = seedEntry('/r', 100, 10000);

    startBackgroundCatchUp('/r', 500);
    startBackgroundCatchUp('/r', 500); // second start must be a no-op
    expect(isBackgroundCatchUpActive('/r')).to.be.true;
    await tick(50);
    expect(historyCalls().length).to.equal(1);

    gate.release();
    await waitUntil(() => entry.commits.length === 2100, 'the appended page');
    // Target 500 <= 2100 after the first batch: the loop ends itself.
    expect(isBackgroundCatchUpActive('/r')).to.be.false;
  });

  it('cancel then start runs a fresh pass', async () => {
    const gate = makeGate();
    setupPageMock(10000);
    gateHistoryCalls(gate);
    const entry = seedEntry('/r', 100, 10000);

    startBackgroundCatchUp('/r', 500);
    await waitUntil(() => historyCalls().length === 1, 'the first fetch');
    cancelBackgroundCatchUp('/r');
    startBackgroundCatchUp('/r', 500); // fresh run allowed after cancel
    expect(isBackgroundCatchUpActive('/r')).to.be.true;

    gate.release();
    await waitUntil(() => entry.commits.length === 2100, 'the fresh pass append');
    await tick(50);

    // The cancelled run's discarded page must not double-append: every OID
    // appears exactly once.
    const oids = entry.commits.map((c) => c.oid);
    expect(new Set(oids).size).to.equal(oids.length);
    expect(isBackgroundCatchUpActive('/r')).to.be.false;
  });

  it('a throwing cache read ends the run without an unhandled rejection', async () => {
    // Defensive-catch pin (review minor): runLoop is fire-and-forget
    // (`void runLoop(...)`), so any throw inside it — a cache read blowing
    // up, a backend contract change — becomes an UNHANDLED rejection that
    // surfaces as a console error / test-runner failure, not a visible
    // failure anywhere. The loader is cache-only best-effort; the visible
    // scroll path is the recovery. It must die quietly instead.
    setupPageMock(10000);
    seedEntry('/r', 100, 10000);

    const rejections: unknown[] = [];
    const onRejection = (e: PromiseRejectionEvent) => rejections.push(e.reason);
    window.addEventListener('unhandledrejection', onRejection);

    // Throw on the SECOND graphCache.get (the post-fetch re-read inside
    // runLoop); the first (loop-top) read must succeed or nothing happens.
    let reads = 0;
    const cache = graphCache as unknown as { get: (k: string) => unknown };
    const realGet = cache.get.bind(graphCache);
    cache.get = (k: string) => {
      reads++;
      if (reads === 2) throw new Error('cache read boom');
      return realGet(k);
    };

    try {
      startBackgroundCatchUp('/r', 5000);
      await waitUntil(() => !isBackgroundCatchUpActive('/r'), 'the run to end');
      await tick(50); // let any unhandled rejection surface as an event
    } finally {
      cache.get = realGet;
      window.removeEventListener('unhandledrejection', onRejection);
    }

    expect(
      rejections,
      'the run must swallow its own failure, never leak a rejection'
    ).to.have.lengthOf(0);
  });
});
