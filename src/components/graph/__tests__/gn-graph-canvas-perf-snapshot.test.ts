/**
 * Perf snapshot contract for gn-graph-canvas (P1-S3b).
 *
 * The S3b baseline harness measures first-screen layout cost (T1) and full
 * load cost (T2) through `getGraphPerfSnapshot()`. This test pins the
 * component-side contract:
 *  - after the first paint, at least one layout compute sample exists and
 *    lastComputeMs is a sane non-negative number;
 *  - load-more batches (incremental lane appends) add samples too, so T2's
 *    per-batch cost is observable;
 *  - totalLoadedCommits/commitTotal mirror the pagination state.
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
import { expect, fixture, html } from '@open-wc/testing';
import type { Commit } from '../../../types/git.types.ts';

import '../gn-graph-canvas.ts';
import type { GnGraphCanvas } from '../gn-graph-canvas.ts';

// ── Test data ──────────────────────────────────────────────────────────────
const REPO_PATH = '/test/repo';

function makeCommit(overrides: Partial<Commit> = {}): Commit {
  return {
    oid: 'abc1234567890abcdef1234567890abcdef123456',
    shortId: 'abc1234',
    message: 'Initial commit',
    summary: 'Initial commit',
    body: null,
    author: { name: 'Test Author', email: 'test@example.com', timestamp: 1700000000 },
    committer: { name: 'Test Author', email: 'test@example.com', timestamp: 1700000000 },
    parentIds: [],
    timestamp: 1700000000,
    ...overrides,
  };
}

function makeChain(count: number, startIndex = 0): Commit[] {
  const commits: Commit[] = [];
  for (let i = 0; i < count; i++) {
    const idx = startIndex + i;
    const hex = idx.toString(16).padStart(40, '0');
    commits.push(
      makeCommit({
        oid: hex,
        shortId: hex.substring(0, 7),
        summary: `Commit ${idx}`,
        message: `Commit ${idx}`,
        timestamp: 1700000000 - idx * 1000,
        parentIds: idx > 0 ? [(idx - 1).toString(16).padStart(40, '0')] : [],
      })
    );
  }
  return commits;
}

function setupMocks(opts: {
  commits: Commit[];
  moreCommits?: Commit[];
  total: number;
}): void {
  const moreCommits = opts.moreCommits ?? [];
  mockInvoke = async (command: string, args?: unknown) => {
    switch (command) {
      case 'get_commit_history': {
        const typedArgs = args as { skip?: number } | undefined;
        if (typedArgs?.skip && typedArgs.skip > 0) return moreCommits;
        return opts.commits;
      }
      case 'get_commit_total':
        return opts.total;
      case 'get_refs_by_commit':
        return {};
      case 'detect_github_repo':
        return null;
      case 'get_commits_stats':
        return [];
      case 'get_commits_signatures':
        return [];
      case 'search_commits':
        return [];
      default:
        return null;
    }
  };
}

async function renderCanvas(commitCount?: number): Promise<GnGraphCanvas> {
  const el = await fixture<GnGraphCanvas>(
    html`<gn-graph-canvas
      .repositoryPath=${REPO_PATH}
      .commitCount=${commitCount ?? 1000}
    ></gn-graph-canvas>`
  );
  await el.updateComplete;
  await new Promise((r) => setTimeout(r, 200));
  await el.updateComplete;
  return el;
}

// ── Tests ──────────────────────────────────────────────────────────────────
describe('gn-graph-canvas perf snapshot', () => {
  beforeEach(() => {
    try {
      localStorage.removeItem(`gitcraft-hidden-branches-${REPO_PATH}`);
      localStorage.removeItem('gitcraft-graph-zoom');
      localStorage.removeItem('gitcraft-graph-optional-columns');
      localStorage.removeItem('gitcraft-graph-minimap');
    } catch {
      // Ignore
    }
  });

  it('exposes layout compute samples after the first paint', async () => {
    setupMocks({ commits: makeChain(5), total: 5 });
    const el = await renderCanvas(1000);

    const snapshot = el.getGraphPerfSnapshot();
    expect(snapshot.computeSamplesMs.length).to.be.at.least(1);
    expect(snapshot.lastComputeMs).to.be.at.least(0);
    expect(snapshot.totalLoadedCommits).to.equal(5);
    expect(snapshot.commitTotal).to.equal(5);
    expect(snapshot.fps).to.be.at.least(0);
    expect(snapshot.avgFrameMs).to.be.at.least(0);
    // Minimap redraw counters (S3b baseline needs them)
    expect(snapshot.minimap).to.exist;
    expect(snapshot.minimap.redraws).to.be.at.least(0);
    expect(snapshot.minimap.avgMs).to.be.at.least(0);
  });

  it('counts load-more batches as compute samples', async () => {
    const initial = makeChain(50, 0);
    const more = makeChain(10, 50);
    setupMocks({ commits: initial, moreCommits: more, total: 60 });
    const el = await renderCanvas(50);

    const before = el.getGraphPerfSnapshot().computeSamplesMs.length;

    const internals = el as unknown as { loadMoreCommits(): Promise<void> };
    await internals.loadMoreCommits();
    await new Promise((r) => setTimeout(r, 200));
    await el.updateComplete;

    const after = el.getGraphPerfSnapshot();
    expect(after.computeSamplesMs.length).to.be.greaterThan(before);
    expect(after.totalLoadedCommits).to.equal(60);
  });
});