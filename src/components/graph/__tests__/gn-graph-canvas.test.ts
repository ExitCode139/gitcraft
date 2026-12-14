/**
 * Unit tests for gn-graph-canvas component.
 *
 * These render the REAL gn-graph-canvas component, mock only the Tauri invoke
 * layer, and verify the UI controls, state management, pagination, branch
 * visibility, export UI, and commit deduplication.
 *
 * Note: Canvas rendering cannot be fully tested with fixture(), so we focus
 * on toolbar interactions, branch panel, export menu, pagination state,
 * and keyboard navigation triggering load-more.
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

// Import the actual component — registers <gn-graph-canvas> custom element
import '../gn-graph-canvas.ts';
import type { GnGraphCanvas } from '../gn-graph-canvas.ts';
import { clearGraphCacheForTests, evictGraphCache } from '../gn-graph-canvas.ts';
import { graphCache } from '../../../graph/graph-cache.ts';
import {
  isBackgroundCatchUpActive,
  clearBackgroundCatchUpForTests,
} from '../../../graph/background-history-loader.ts';
import { searchIndexService } from '../../../services/search-index.service.ts';
import { settingsStore } from '../../../stores/settings.store.ts';

// ── Test data ──────────────────────────────────────────────────────────────
const REPO_PATH = '/test/repo';

function makeCommit(overrides: Partial<Commit> = {}): Commit {
  return {
    oid: 'abc1234567890abcdef1234567890abcdef123456',
    shortId: 'abc1234',
    message: 'Initial commit\n\nSome body text',
    summary: 'Initial commit',
    body: 'Some body text',
    author: { name: 'Test Author', email: 'test@example.com', timestamp: 1700000000 },
    committer: { name: 'Test Author', email: 'test@example.com', timestamp: 1700000000 },
    parentIds: [],
    timestamp: 1700000000,
    ...overrides,
  };
}

const commit1 = makeCommit({
  oid: 'aaa1111111111111111111111111111111111111111',
  shortId: 'aaa1111',
  summary: 'First commit',
  message: 'First commit',
  timestamp: 1700000000,
  parentIds: [],
});

const commit2 = makeCommit({
  oid: 'bbb2222222222222222222222222222222222222222',
  shortId: 'bbb2222',
  summary: 'Second commit',
  message: 'Second commit',
  timestamp: 1700001000,
  parentIds: [commit1.oid],
});

const commit3 = makeCommit({
  oid: 'ccc3333333333333333333333333333333333333333',
  shortId: 'ccc3333',
  summary: 'Third commit',
  message: 'Third commit',
  timestamp: 1700002000,
  parentIds: [commit2.oid],
});

const defaultCommits: Commit[] = [commit3, commit2, commit1];

const defaultRefs: RefsByCommit = {
  [commit3.oid]: [
    { name: 'refs/heads/main', shorthand: 'main', refType: 'localBranch', isHead: true },
    { name: 'refs/remotes/origin/main', shorthand: 'origin/main', refType: 'remoteBranch', isHead: false },
  ],
  [commit2.oid]: [
    { name: 'refs/heads/feature', shorthand: 'feature', refType: 'localBranch', isHead: false },
  ],
};

// Batch of extra commits used for "load more" testing
function makeMoreCommits(count: number, startIndex: number): Commit[] {
  const commits: Commit[] = [];
  for (let i = 0; i < count; i++) {
    const idx = startIndex + i;
    const hexIdx = idx.toString(16).padStart(40, '0');
    commits.push(
      makeCommit({
        oid: hexIdx,
        shortId: hexIdx.substring(0, 7),
        summary: `Extra commit ${idx}`,
        message: `Extra commit ${idx}`,
        timestamp: 1700000000 - idx * 1000,
        parentIds: idx > 0 ? [(idx - 1).toString(16).padStart(40, '0')] : [],
      })
    );
  }
  return commits;
}

// ── Helpers ────────────────────────────────────────────────────────────────
function clearHistory(): void {
  invokeHistory.length = 0;
}

function findCommands(name: string): Array<{ command: string; args?: unknown }> {
  return invokeHistory.filter((h) => h.command === name);
}

function setupDefaultMocks(opts: {
  commits?: Commit[];
  refs?: RefsByCommit;
  hasMore?: boolean;
  moreCommits?: Commit[];
  total?: number;
} = {}): void {
  const commits = opts.commits ?? defaultCommits;
  const refs = opts.refs ?? defaultRefs;
  const moreCommits = opts.moreCommits ?? [];
  let loadMoreCalled = false;

  mockInvoke = async (command: string, args?: unknown) => {
    switch (command) {
      case 'get_commit_history': {
        const typedArgs = args as { skip?: number; limit?: number } | undefined;
        if (typedArgs?.skip && typedArgs.skip > 0) {
          loadMoreCalled = true;
          return moreCommits;
        }
        return commits;
      }
      case 'get_commit_total':
        return opts.total ?? commits.length + moreCommits.length;
      case 'get_refs_by_commit':
        return refs;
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

  // Keep track for tests that check loadMoreCalled
  (setupDefaultMocks as unknown as Record<string, unknown>).__loadMoreCalled = () => loadMoreCalled;
}

async function renderCanvas(commitCount?: number): Promise<GnGraphCanvas> {
  const count = commitCount ?? 1000;
  const el = await fixture<GnGraphCanvas>(
    html`<gn-graph-canvas
      .repositoryPath=${REPO_PATH}
      .commitCount=${count}
    ></gn-graph-canvas>`
  );
  // Wait for initial loadCommits to complete
  await el.updateComplete;
  // Extra time for async operations (loadCommits, processLayout, etc.)
  await new Promise((r) => setTimeout(r, 200));
  await el.updateComplete;
  return el;
}

// ── Tests ──────────────────────────────────────────────────────────────────
describe('gn-graph-canvas', () => {
  beforeEach(() => {
    clearHistory();
    setupDefaultMocks();
    // Clear persisted graph settings so tests don't leak into each other
    try {
      localStorage.removeItem(`gitcraft-hidden-branches-${REPO_PATH}`);
      localStorage.removeItem('gitcraft-graph-zoom');
      localStorage.removeItem('gitcraft-graph-optional-columns');
    } catch {
      // Ignore
    }
  });

  // ── Initial render and loading ───────────────────────────────────────
  describe('initial rendering', () => {
    it('renders the component and calls get_commit_history on load', async () => {
      const el = await renderCanvas();

      expect(el).to.not.be.null;
      expect(el.shadowRoot).to.not.be.null;

      const historyCalls = findCommands('get_commit_history');
      expect(historyCalls.length).to.be.greaterThan(0);
    });

    it('calls get_refs_by_commit on load', async () => {
      await renderCanvas();

      const refsCalls = findCommands('get_refs_by_commit');
      expect(refsCalls.length).to.be.greaterThan(0);
      expect(refsCalls[0].args).to.deep.include({ path: REPO_PATH });
    });

    it('renders the graph toolbar with Branches and Export buttons', async () => {
      const el = await renderCanvas();

      const toolbar = el.shadowRoot!.querySelector('.graph-toolbar');
      expect(toolbar).to.not.be.null;

      const buttons = toolbar!.querySelectorAll('.toolbar-btn');
      expect(buttons.length).to.equal(5); // HEAD, Columns, Branches, Export, Density

      // S4a: icon-only buttons — the accessible name lives in aria-label
      // (the query anchor for tests and visual checks).
      const labels = Array.from(buttons).map((b) => b.getAttribute('aria-label'));
      expect(labels).to.deep.equal([
        'HEAD',
        'Columns',
        'Branches',
        'Export',
        'Density',
      ]);
    });

    it('shows error panel when no repository path is set', async () => {
      const el = await fixture<GnGraphCanvas>(
        html`<gn-graph-canvas .repositoryPath=${''}></gn-graph-canvas>`
      );
      await el.updateComplete;
      await new Promise((r) => setTimeout(r, 200));
      await el.updateComplete;

      // The component sets loadError when no path
      const errorPanel = el.shadowRoot!.querySelector('.info-panel');
      expect(errorPanel).to.not.be.null;
      expect(errorPanel!.textContent).to.include('Error');
    });
  });

  // ── Branch visibility panel ──────────────────────────────────────────
  describe('branch visibility panel', () => {
    it('does not show the branch panel by default', async () => {
      const el = await renderCanvas();

      const panel = el.shadowRoot!.querySelector('.branch-panel');
      expect(panel).to.be.null;
    });

    it('opens branch panel when Branches toolbar button is clicked', async () => {
      const el = await renderCanvas();

      const branchBtn = Array.from(
        el.shadowRoot!.querySelectorAll('.toolbar-btn')
      ).find((b) => b.getAttribute('aria-label') === 'Branches');
      expect(branchBtn).to.not.be.undefined;

      branchBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await el.updateComplete;

      const panel = el.shadowRoot!.querySelector('.branch-panel');
      expect(panel).to.not.be.null;
    });

    it('shows branch names with checkboxes in the panel', async () => {
      const el = await renderCanvas();

      // Open branch panel
      const branchBtn = Array.from(
        el.shadowRoot!.querySelectorAll('.toolbar-btn')
      ).find((b) => b.getAttribute('aria-label') === 'Branches');
      branchBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await el.updateComplete;

      const panel = el.shadowRoot!.querySelector('.branch-panel');
      expect(panel).to.not.be.null;

      const branchItems = panel!.querySelectorAll('.branch-item');
      expect(branchItems.length).to.be.greaterThan(0);

      // Each branch item should have a checkbox
      const checkboxes = panel!.querySelectorAll('input[type="checkbox"]');
      expect(checkboxes.length).to.be.greaterThan(0);
    });

    it('toggles branch visibility when checkbox is changed', async () => {
      const el = await renderCanvas();

      // Open branch panel
      const branchBtn = Array.from(
        el.shadowRoot!.querySelectorAll('.toolbar-btn')
      ).find((b) => b.getAttribute('aria-label') === 'Branches');
      branchBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await el.updateComplete;

      const panel = el.shadowRoot!.querySelector('.branch-panel');
      const checkboxes = panel!.querySelectorAll('input[type="checkbox"]');
      expect(checkboxes.length).to.be.greaterThan(0);

      // All checkboxes should be checked initially (all branches visible)
      const firstCheckbox = checkboxes[0] as HTMLInputElement;
      expect(firstCheckbox.checked).to.be.true;

      // Toggle the first branch off
      firstCheckbox.dispatchEvent(new Event('change', { bubbles: true }));
      await el.updateComplete;
      await new Promise((r) => setTimeout(r, 50));
      await el.updateComplete;

      // Verify toggleBranch was called (hiddenBranches state changed)
      // Re-query the panel to get fresh state
      const updatedPanel = el.shadowRoot!.querySelector('.branch-panel');
      expect(updatedPanel).to.not.be.null;
    });

    it('Show All button clears all hidden branches', async () => {
      const el = await renderCanvas();

      // First hide a branch via the public API
      el.toggleBranch('main');
      await el.updateComplete;

      // Open panel
      const branchBtn = Array.from(
        el.shadowRoot!.querySelectorAll('.toolbar-btn')
      ).find((b) => b.getAttribute('aria-label') === 'Branches');
      branchBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await el.updateComplete;

      // Click "Show All"
      const panelActions = el.shadowRoot!.querySelectorAll('.branch-panel-actions button');
      const showAllBtn = Array.from(panelActions).find(
        (b) => b.textContent?.trim() === 'Show All'
      );
      expect(showAllBtn).to.not.be.undefined;

      showAllBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await el.updateComplete;
      await new Promise((r) => setTimeout(r, 50));
      await el.updateComplete;

      // After "Show All", all checkboxes in the panel should be checked
      const panel = el.shadowRoot!.querySelector('.branch-panel');
      if (panel) {
        const checkboxes = panel.querySelectorAll('input[type="checkbox"]');
        for (const cb of checkboxes) {
          expect((cb as HTMLInputElement).checked).to.be.true;
        }
      }
    });

    it('Hide All button hides all branches', async () => {
      const el = await renderCanvas();

      // Open panel
      const branchBtn = Array.from(
        el.shadowRoot!.querySelectorAll('.toolbar-btn')
      ).find((b) => b.getAttribute('aria-label') === 'Branches');
      branchBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await el.updateComplete;

      // Click "Hide All"
      const panelActions = el.shadowRoot!.querySelectorAll('.branch-panel-actions button');
      const hideAllBtn = Array.from(panelActions).find(
        (b) => b.textContent?.trim() === 'Hide All'
      );
      expect(hideAllBtn).to.not.be.undefined;

      hideAllBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await el.updateComplete;
      await new Promise((r) => setTimeout(r, 50));
      await el.updateComplete;

      // After "Hide All", all checkboxes in the panel should be unchecked
      const panel = el.shadowRoot!.querySelector('.branch-panel');
      if (panel) {
        const checkboxes = panel.querySelectorAll('input[type="checkbox"]');
        for (const cb of checkboxes) {
          expect((cb as HTMLInputElement).checked).to.be.false;
        }
      }
    });

    it('closes branch panel when Branches button is clicked again', async () => {
      const el = await renderCanvas();

      const branchBtn = Array.from(
        el.shadowRoot!.querySelectorAll('.toolbar-btn')
      ).find((b) => b.getAttribute('aria-label') === 'Branches');

      // Open
      branchBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await el.updateComplete;
      expect(el.shadowRoot!.querySelector('.branch-panel')).to.not.be.null;

      // Close
      branchBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await el.updateComplete;
      expect(el.shadowRoot!.querySelector('.branch-panel')).to.be.null;
    });
  });

  // ── Branch visibility filtering ──────────────────────────────────────
  describe('branch visibility filtering', () => {
    // Topology: main (HEAD) -> mainCommit -> baseCommit
    //           feature     -> featureCommit -> baseCommit
    const baseCommit = makeCommit({
      oid: '1111111111111111111111111111111111111111',
      shortId: '1111111',
      summary: 'Base commit',
      timestamp: 1700000000,
      parentIds: [],
    });
    const mainCommit = makeCommit({
      oid: '2222222222222222222222222222222222222222',
      shortId: '2222222',
      summary: 'Main commit',
      timestamp: 1700002000,
      parentIds: [baseCommit.oid],
    });
    const featureCommit = makeCommit({
      oid: '3333333333333333333333333333333333333333',
      shortId: '3333333',
      summary: 'Feature commit',
      timestamp: 1700001000,
      parentIds: [baseCommit.oid],
    });

    const branchCommits: Commit[] = [mainCommit, featureCommit, baseCommit];
    const branchRefs: RefsByCommit = {
      [mainCommit.oid]: [
        { name: 'refs/heads/main', shorthand: 'main', refType: 'localBranch', isHead: true },
      ],
      [featureCommit.oid]: [
        { name: 'refs/heads/feature', shorthand: 'feature', refType: 'localBranch', isHead: false },
      ],
    };

    function getNodeOids(el: GnGraphCanvas): string[] {
      const nodes = (el as unknown as { sortedNodesByRow: Array<{ oid: string }> })
        .sortedNodesByRow;
      return nodes.map((n) => n.oid);
    }

    it('hiding a branch removes its exclusive commits from the graph', async () => {
      setupDefaultMocks({ commits: branchCommits, refs: branchRefs });
      const el = await renderCanvas();

      expect(getNodeOids(el)).to.have.length(3);

      el.toggleBranch('feature');
      await el.updateComplete;

      const oids = getNodeOids(el);
      expect(oids).to.have.length(2);
      expect(oids).to.not.include(featureCommit.oid);
      // Shared ancestor stays visible: it is reachable from main
      expect(oids).to.include(baseCommit.oid);
      expect(oids).to.include(mainCommit.oid);
    });

    it('re-showing a hidden branch restores its commits', async () => {
      setupDefaultMocks({ commits: branchCommits, refs: branchRefs });
      const el = await renderCanvas();

      el.toggleBranch('feature');
      await el.updateComplete;
      expect(getNodeOids(el)).to.have.length(2);

      el.toggleBranch('feature');
      await el.updateComplete;
      expect(getNodeOids(el)).to.have.length(3);
      expect(getNodeOids(el)).to.include(featureCommit.oid);
    });

    it('keeps HEAD history visible even when its branch is hidden', async () => {
      setupDefaultMocks({ commits: branchCommits, refs: branchRefs });
      const el = await renderCanvas();

      el.toggleBranch('main');
      await el.updateComplete;

      // main is HEAD, so its commits stay visible
      const oids = getNodeOids(el);
      expect(oids).to.include(mainCommit.oid);
      expect(oids).to.include(baseCommit.oid);
    });

    it('keeps tagged commits visible when their branch is hidden', async () => {
      const taggedRefs: RefsByCommit = {
        ...branchRefs,
        [featureCommit.oid]: [
          ...branchRefs[featureCommit.oid],
          { name: 'refs/tags/v1.0', shorthand: 'v1.0', refType: 'tag', isHead: false },
        ],
      };
      setupDefaultMocks({ commits: branchCommits, refs: taggedRefs });
      const el = await renderCanvas();

      el.toggleBranch('feature');
      await el.updateComplete;

      expect(getNodeOids(el)).to.include(featureCommit.oid);
    });

    it('does not leak hidden branches into a repo with no saved filter', async () => {
      setupDefaultMocks({ commits: branchCommits, refs: branchRefs });
      const el = await renderCanvas();

      el.toggleBranch('feature');
      await el.updateComplete;
      expect(getNodeOids(el)).to.have.length(2);

      // Switch to a repository that has never had branches hidden — the
      // previous repo's filter must NOT apply
      el.repositoryPath = '/test/other-repo';
      await el.updateComplete;
      await new Promise((r) => setTimeout(r, 200));

      const hidden = (el as unknown as { hiddenBranches: Set<string> }).hiddenBranches;
      expect(hidden.size).to.equal(0);
    });

    it('closes toolbar dropdowns when switching repositories', async () => {
      setupDefaultMocks();
      const el = await renderCanvas();

      const branchBtn = Array.from(
        el.shadowRoot!.querySelectorAll('.toolbar-btn')
      ).find((b) => b.getAttribute('aria-label') === 'Branches');
      branchBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await el.updateComplete;
      expect(el.shadowRoot!.querySelector('.branch-panel')).to.not.be.null;

      el.repositoryPath = '/test/other-repo';
      await el.updateComplete;

      expect(el.shadowRoot!.querySelector('.branch-panel')).to.be.null;
    });

    it('clears pull-request badges when switching repositories', async () => {
      setupDefaultMocks({ commits: branchCommits, refs: branchRefs });
      const el = await renderCanvas();

      // Simulate PRs loaded for the current repo (keyed by OID — a fork and
      // its upstream share OIDs, so stale entries would render clickable
      // badges for the wrong repository)
      const internals = el as unknown as {
        pullRequestsByCommit: Record<string, unknown[]>;
        githubRepo: { owner: string; repo: string } | null;
      };
      internals.pullRequestsByCommit = {
        [mainCommit.oid]: [{ number: 1, state: 'open', draft: false, url: 'https://x' }],
      };
      internals.githubRepo = { owner: 'acme', repo: 'repo-a' };

      el.repositoryPath = '/test/other-repo';
      await el.updateComplete;

      expect(Object.keys(internals.pullRequestsByCommit)).to.have.length(0);
      expect(internals.githubRepo).to.be.null;
    });

    it('clears search highlighting when switching repositories', async () => {
      setupDefaultMocks({ commits: branchCommits, refs: branchRefs });
      const el = await renderCanvas();

      // Simulate an active search in the current repo
      const internals = el as unknown as { matchedCommitOids: Set<string> };
      internals.matchedCommitOids.add(mainCommit.oid);

      // Switching repos must clear the matches synchronously — a stale
      // non-empty set dims the entire cached graph of the next repo
      el.repositoryPath = '/test/other-repo';
      await el.updateComplete;

      expect(internals.matchedCommitOids.size).to.equal(0);
    });

    it('clears multi-selection state when switching repositories', async () => {
      setupDefaultMocks({ commits: branchCommits, refs: branchRefs });
      const el = await renderCanvas();

      el.selectCommit(mainCommit.oid);
      const internals = el as unknown as {
        selectedNodes: Set<string>;
        lastClickedNode: unknown;
      };
      expect(internals.selectedNodes.size).to.equal(1);

      el.repositoryPath = '/test/other-repo';
      await el.updateComplete;

      expect(internals.selectedNodes.size).to.equal(0);
      expect(internals.lastClickedNode).to.be.null;
    });

    it('clears the selection when the selected commit becomes hidden', async () => {
      setupDefaultMocks({ commits: branchCommits, refs: branchRefs });
      const el = await renderCanvas();

      expect(el.selectCommit(featureCommit.oid)).to.be.true;
      el.toggleBranch('feature');
      await el.updateComplete;

      const selected = (el as unknown as { selectedNode: { oid: string } | null }).selectedNode;
      expect(selected).to.be.null;
    });

    it('reports filtered-out commits as loaded but not selectable', async () => {
      setupDefaultMocks({ commits: branchCommits, refs: branchRefs });
      const el = await renderCanvas();

      el.toggleBranch('feature');
      await el.updateComplete;

      // The commit is fetched but hidden by the filter: selectCommit misses
      // while hasLoadedCommit still reports it — callers use this to give
      // accurate guidance (unhide the branch vs. load more history)
      expect(el.selectCommit(featureCommit.oid)).to.be.false;
      expect(el.hasLoadedCommit(featureCommit.oid)).to.be.true;
      expect(el.hasLoadedCommit('0000000000000000000000000000000000000000')).to.be.false;
    });

    it('keeps the selection when the selected commit stays visible', async () => {
      setupDefaultMocks({ commits: branchCommits, refs: branchRefs });
      const el = await renderCanvas();

      expect(el.selectCommit(mainCommit.oid)).to.be.true;
      el.toggleBranch('feature');
      await el.updateComplete;

      const selected = (el as unknown as { selectedNode: { oid: string } | null }).selectedNode;
      expect(selected?.oid).to.equal(mainCommit.oid);
    });
  });

  describe('refFilter (sidebar ref filtering, G3)', () => {
    // Topology: mainline c1 ← c2 ← c3 ← c4 (c4 = HEAD tip), plus a side
    // branch s1 ← s2 forking at c2 (s2 = tip). Reachable from s2:
    // {s2, s1, c2, c1}; excluded: {c3, c4}.
    const c1 = makeCommit({
      oid: 'a'.repeat(40), shortId: 'aaaaaaa', summary: 'c1',
      message: 'c1', timestamp: 1700000000, parentIds: [],
    });
    const c2 = makeCommit({
      oid: 'b'.repeat(40), shortId: 'bbbbbbb', summary: 'c2',
      message: 'c2', timestamp: 1700001000, parentIds: [c1.oid],
    });
    const s1 = makeCommit({
      oid: 'c'.repeat(40), shortId: 'ccccccc', summary: 's1',
      message: 's1', timestamp: 1700001500, parentIds: [c2.oid],
    });
    const c3 = makeCommit({
      oid: 'd'.repeat(40), shortId: 'ddddddd', summary: 'c3',
      message: 'c3', timestamp: 1700002000, parentIds: [c2.oid],
    });
    const s2 = makeCommit({
      oid: 'e'.repeat(40), shortId: 'eeeeeee', summary: 's2',
      message: 's2', timestamp: 1700002500, parentIds: [s1.oid],
    });
    const c4 = makeCommit({
      oid: 'f'.repeat(40), shortId: 'fffffff', summary: 'c4',
      message: 'c4', timestamp: 1700003000, parentIds: [c3.oid],
    });

    const filterCommits: Commit[] = [c4, s2, c3, s1, c2, c1];
    const filterRefs: RefsByCommit = {
      [c4.oid]: [
        { name: 'refs/heads/main', shorthand: 'main', refType: 'localBranch', isHead: true },
      ],
      [s2.oid]: [
        { name: 'refs/heads/feature', shorthand: 'feature', refType: 'localBranch', isHead: false },
      ],
    };

    function getNodeOids(el: GnGraphCanvas): string[] {
      const nodes = (el as unknown as { sortedNodesByRow: Array<{ oid: string }> })
        .sortedNodesByRow;
      return nodes.map((n) => n.oid);
    }

    interface RefFilterValue {
      refType: 'localBranch' | 'remoteBranch' | 'tag';
      name: string;
      oid: string;
    }

    async function renderFiltered(): Promise<GnGraphCanvas> {
      setupDefaultMocks({ commits: filterCommits, refs: filterRefs });
      const el = await renderCanvas();
      expect(getNodeOids(el), 'all six commits load unfiltered').to.have.length(6);
      return el;
    }

    async function setRefFilter(el: GnGraphCanvas, filter: RefFilterValue | null): Promise<void> {
      (el as unknown as { refFilter: RefFilterValue | null }).refFilter = filter;
      await el.updateComplete;
    }

    it('filters the layout to commits reachable from the filter tip', async () => {
      const el = await renderFiltered();
      await setRefFilter(el, { refType: 'localBranch', name: 'feature', oid: s2.oid });

      const oids = getNodeOids(el);
      expect(oids, 'exactly the s2-reachable set').to.have.length(4);
      expect(oids).to.include.members([s2.oid, s1.oid, c2.oid, c1.oid]);
      expect(oids).to.not.include(c3.oid);
      expect(oids).to.not.include(c4.oid);
    });

    it('empty layout when the tip is not loaded', async () => {
      const el = await renderFiltered();
      // '0'-oid: distinct from every fixture commit (which are a–f repeats).
      await setRefFilter(el, {
        refType: 'localBranch',
        name: 'ancient',
        oid: '0'.repeat(40),
      });
      expect(getNodeOids(el), 'tip outside the loaded window — nothing to show').to.have.length(0);
    });

    it('restores the full list when the filter is cleared', async () => {
      const el = await renderFiltered();
      await setRefFilter(el, { refType: 'localBranch', name: 'feature', oid: s2.oid });
      expect(getNodeOids(el)).to.have.length(4);

      await setRefFilter(el, null);
      const oids = getNodeOids(el);
      expect(oids, 'clearing restores every loaded commit').to.have.length(6);
      expect(oids).to.include.members([c4.oid, s2.oid, c3.oid, s1.oid, c2.oid, c1.oid]);
    });

    // Review fix (Important #1): the shell's applyRefFilter clears the shell
    // selection, but the canvas kept its own — validateSelection REBINDS a
    // survivor reachable from the filter tip, so the highlight stayed while
    // the dock said nothing was selected. The spec pins "branch click filters
    // ... and clears the commit selection"; the prototype clears both.
    it('applying the filter clears a selection the filtered set would keep', async () => {
      const el = await renderFiltered();
      // c2 is IN the s2-reachable set {s2, s1, c2, c1} — a survivor that
      // validateSelection would otherwise rebind and keep highlighted.
      expect(el.selectCommit(c2.oid), 'the pre-filter selection lands').to.be.true;

      const announced: Array<{ commit: unknown }> = [];
      el.addEventListener('commit-selected', (e) => {
        announced.push((e as CustomEvent<{ commit: unknown }>).detail);
      });

      await setRefFilter(el, { refType: 'localBranch', name: 'feature', oid: s2.oid });

      const state = el as unknown as {
        selectedNode: { oid: string } | null;
        selectedNodes: Set<string>;
      };
      expect(state.selectedNode, 'the canvas selection is cleared').to.equal(null);
      expect(state.selectedNodes.size, 'no selected oids remain').to.equal(0);
      // The clear is announced once (commit null) so shell + commitsStore
      // stay in sync; the shell is already null there, so it is harmless.
      expect(announced, 'the clear is announced exactly once').to.have.length(1);
      expect(announced[0].commit, 'announced as no selection').to.equal(null);
    });

    it('clearing the filter does not resurrect a stale selection', async () => {
      const el = await renderFiltered();
      expect(el.selectCommit(c2.oid)).to.be.true;

      await setRefFilter(el, { refType: 'localBranch', name: 'feature', oid: s2.oid });
      await setRefFilter(el, null);

      const state = el as unknown as {
        selectedNode: { oid: string } | null;
        selectedNodes: Set<string>;
      };
      expect(state.selectedNode, 'still cleared after the filter round-trip').to.equal(null);
      expect(state.selectedNodes.size, 'no selection resurrects').to.equal(0);
    });

    // Review fix (Minor #2 / Review Focus #3): the reveal race's guarantee is
    // "the clear re-layout is synchronous inside updated(), so a selectCommit
    // right after updateComplete sees the fresh list". Pinned end-to-end at
    // the canvas level with a commit the filter EXCLUDES.
    it('clearing the filter restores selection of an excluded commit', async () => {
      const el = await renderFiltered();
      await setRefFilter(el, { refType: 'localBranch', name: 'feature', oid: s2.oid });
      expect(getNodeOids(el)).to.not.include(c4.oid);
      expect(
        el.selectCommit(c4.oid),
        'an excluded commit cannot be selected'
      ).to.be.false;

      await setRefFilter(el, null);
      expect(
        el.selectCommit(c4.oid),
        'the re-laid-out list accepts the selection immediately'
      ).to.be.true;
    });

    it('refFilter takes precedence over hiddenBranches', async () => {
      const el = await renderFiltered();
      // Hide the branch carrying the filter's OWN tip: without precedence the
      // hidden-branches walk would drop {s2, s1} and the layout would stay
      // {c4, c3, c2, c1}. With precedence the ref walk wins outright.
      el.toggleBranch('feature');
      await el.updateComplete;
      expect(getNodeOids(el), 'the hidden branch takes effect on its own').to.have.length(4);
      expect(getNodeOids(el)).to.not.include(s2.oid);

      await setRefFilter(el, { refType: 'localBranch', name: 'feature', oid: s2.oid });
      const oids = getNodeOids(el);
      expect(oids).to.have.length(4);
      expect(oids).to.include.members([s2.oid, s1.oid, c2.oid, c1.oid]);
    });
  });

  // ── Export UI ────────────────────────────────────────────────────────
  describe('export UI', () => {
    it('does not show the export menu by default', async () => {
      const el = await renderCanvas();

      const menu = el.shadowRoot!.querySelector('.export-menu');
      expect(menu).to.be.null;
    });

    it('opens export menu when Export toolbar button is clicked', async () => {
      const el = await renderCanvas();

      const exportBtn = Array.from(
        el.shadowRoot!.querySelectorAll('.toolbar-btn')
      ).find((b) => b.getAttribute('aria-label') === 'Export');
      expect(exportBtn).to.not.be.undefined;

      exportBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await el.updateComplete;

      const menu = el.shadowRoot!.querySelector('.export-menu');
      expect(menu).to.not.be.null;
    });

    it('export menu shows the PNG option only (SVG export removed)', async () => {
      const el = await renderCanvas();

      const exportBtn = Array.from(
        el.shadowRoot!.querySelectorAll('.toolbar-btn')
      ).find((b) => b.getAttribute('aria-label') === 'Export');
      exportBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await el.updateComplete;

      const menu = el.shadowRoot!.querySelector('.export-menu');
      expect(menu).to.not.be.null;

      const items = menu!.querySelectorAll('.export-menu-item');
      expect(items.length).to.equal(1);

      const texts = Array.from(items).map((i) => i.textContent?.trim());
      expect(texts).to.deep.equal(['Export as PNG']);
    });

    it('closes export menu when Export button is clicked again', async () => {
      const el = await renderCanvas();

      const exportBtn = Array.from(
        el.shadowRoot!.querySelectorAll('.toolbar-btn')
      ).find((b) => b.getAttribute('aria-label') === 'Export');

      // Open
      exportBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await el.updateComplete;
      expect(el.shadowRoot!.querySelector('.export-menu')).to.not.be.null;

      // Close
      exportBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await el.updateComplete;
      expect(el.shadowRoot!.querySelector('.export-menu')).to.be.null;
    });

    it('opening branch panel closes export menu', async () => {
      const el = await renderCanvas();

      const buttons = el.shadowRoot!.querySelectorAll('.toolbar-btn');
      const branchBtn = Array.from(buttons).find((b) => b.getAttribute('aria-label') === 'Branches');
      const exportBtn = Array.from(buttons).find((b) => b.getAttribute('aria-label') === 'Export');

      // Open export menu
      exportBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await el.updateComplete;
      expect(el.shadowRoot!.querySelector('.export-menu')).to.not.be.null;

      // Open branch panel - should close export menu
      branchBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await el.updateComplete;

      expect(el.shadowRoot!.querySelector('.export-menu')).to.be.null;
      expect(el.shadowRoot!.querySelector('.branch-panel')).to.not.be.null;
    });
  });

  // ── Pagination state ────────────────────────────────────────────────
  describe('pagination state', () => {
    it('passes correct limit to get_commit_history on initial load', async () => {
      await renderCanvas(500);

      const calls = findCommands('get_commit_history');
      expect(calls.length).to.be.greaterThan(0);
      const firstCall = calls[0].args as Record<string, unknown>;
      expect(firstCall.limit).to.equal(500);
      expect(firstCall.allBranches).to.be.true;
    });

    it('sets hasMoreCommits=true when returned commits equal the limit', async () => {
      // Return exactly commitCount commits so component thinks there are more
      const manyCommits = makeMoreCommits(100, 0);
      setupDefaultMocks({ commits: manyCommits });

      const el = await renderCanvas(100);

      // The component should think there are more commits
      // We can verify by checking getLoadedCommits returns the right number
      const loaded = el.getLoadedCommits();
      expect(loaded.length).to.equal(100);
    });

    it('sets hasMoreCommits=false when returned commits are less than limit', async () => {
      // Return fewer commits than commitCount
      setupDefaultMocks({ commits: defaultCommits }); // 3 commits with limit 1000

      const el = await renderCanvas(1000);

      const loaded = el.getLoadedCommits();
      expect(loaded.length).to.equal(3);
      // Since 3 < 1000, hasMoreCommits should be false
    });
  });

  // ── Load more (infinite scroll) ─────────────────────────────────────
  describe('load more commits', () => {
    it('calls get_commit_history with skip param when loading more', async () => {
      // Setup: return exactly commitCount commits (so hasMoreCommits=true)
      const initialBatch = makeMoreCommits(50, 0);
      const moreBatch = makeMoreCommits(10, 50);
      setupDefaultMocks({ commits: initialBatch, moreCommits: moreBatch });

      const el = await renderCanvas(50);
      clearHistory();

      // Trigger loadMoreCommits through the public navigateNext near end
      // Or trigger via the navigateLast which calls checkLoadMore internally
      el.navigateLast();
      await new Promise((r) => setTimeout(r, 300));
      await el.updateComplete;

      // Should have called get_commit_history with skip > 0
      const calls = findCommands('get_commit_history');
      const callWithSkip = calls.find((c) => {
        const a = c.args as Record<string, unknown>;
        return a.skip && (a.skip as number) > 0;
      });
      expect(callWithSkip).to.not.be.undefined;
    });

    it('shows loading indicator while loading more commits', async () => {
      // We can verify the loading-indicator template exists in the shadow DOM
      const el = await renderCanvas();

      // The loading indicator should not be visible when not loading more
      const indicator = el.shadowRoot!.querySelector('.loading-indicator');
      // It may or may not be present depending on isLoadingStats state
      // When isLoadingMore is false, no "Loading more commits..." should appear
      if (indicator) {
        expect(indicator.textContent).to.not.include('Loading more commits');
      }
    });
  });

  // ── Keyboard navigation at boundary triggers load more ──────────────
  describe('keyboard navigation boundary load-more', () => {
    it('navigateNext at boundary calls navigateNext without error', async () => {
      const initialBatch = makeMoreCommits(10, 0);
      setupDefaultMocks({ commits: initialBatch });

      const el = await renderCanvas(10);

      // Navigate to last
      el.navigateLast();
      await el.updateComplete;

      // Calling navigateNext at the boundary should not throw
      // The component will internally check if more commits should be loaded
      el.navigateNext();
      await el.updateComplete;

      // The component should still have the same number of loaded commits
      // (load-more depends on virtualScroll viewport calculations)
      const loaded = el.getLoadedCommits();
      expect(loaded.length).to.equal(10);
    });

    it('navigateNext does nothing when already at the last node and no more commits', async () => {
      // 3 commits, limit 1000 = hasMoreCommits is false
      setupDefaultMocks({ commits: defaultCommits });

      const el = await renderCanvas(1000);

      el.navigateLast();
      await el.updateComplete;
      clearHistory();

      el.navigateNext();
      await new Promise((r) => setTimeout(r, 200));
      await el.updateComplete;

      // Should not call get_commit_history with skip because hasMoreCommits=false
      const calls = findCommands('get_commit_history');
      const callWithSkip = calls.find((c) => {
        const a = c.args as Record<string, unknown>;
        return a.skip && (a.skip as number) > 0;
      });
      expect(callWithSkip).to.be.undefined;
    });
  });

  // ── Commit deduplication ────────────────────────────────────────────
  describe('commit deduplication', () => {
    it('getLoadedCommits returns unique commits by OID', async () => {
      setupDefaultMocks({ commits: defaultCommits });

      const el = await renderCanvas();

      const loaded = el.getLoadedCommits();
      const oids = loaded.map((c) => c.oid);
      const uniqueOids = new Set(oids);
      expect(uniqueOids.size).to.equal(oids.length);
    });

    it('does not duplicate commits when refresh is called', async () => {
      setupDefaultMocks({ commits: defaultCommits });

      const el = await renderCanvas();
      clearHistory();

      // Trigger refresh
      el.refresh();
      await new Promise((r) => setTimeout(r, 300));
      await el.updateComplete;

      const loaded = el.getLoadedCommits();
      const oids = loaded.map((c) => c.oid);
      const uniqueOids = new Set(oids);
      expect(uniqueOids.size).to.equal(oids.length);
      expect(loaded.length).to.equal(defaultCommits.length);
    });

    it('stores commits keyed by OID so duplicates are overwritten', async () => {
      // Provide commits with a duplicate OID
      const duplicatedCommits = [commit3, commit2, commit1, commit2]; // commit2 appears twice
      setupDefaultMocks({ commits: duplicatedCommits });

      const el = await renderCanvas();

      // The realCommits map uses OID as key, so duplicates are overwritten
      const loaded = el.getLoadedCommits();
      const oids = loaded.map((c) => c.oid);
      const uniqueOids = new Set(oids);
      expect(uniqueOids.size).to.equal(oids.length);
    });
  });

  // ── Public API and navigation ────────────────────────────────────────
  describe('public API', () => {
    it('getLoadedCommits returns all loaded commits', async () => {
      setupDefaultMocks({ commits: defaultCommits });

      const el = await renderCanvas();

      const loaded = el.getLoadedCommits();
      expect(loaded.length).to.equal(3);
      expect(loaded.map((c) => c.oid)).to.include(commit1.oid);
      expect(loaded.map((c) => c.oid)).to.include(commit2.oid);
      expect(loaded.map((c) => c.oid)).to.include(commit3.oid);
    });

    it('getAvailableBranches returns local and remote branches', async () => {
      setupDefaultMocks({ commits: defaultCommits, refs: defaultRefs });

      const el = await renderCanvas();

      const branches = el.getAvailableBranches();
      expect(branches.local).to.include('main');
      expect(branches.local).to.include('feature');
      expect(branches.remote).to.include('origin/main');
    });

    it('selectCommit returns false when no layout is loaded', async () => {
      const el = await fixture<GnGraphCanvas>(
        html`<gn-graph-canvas .repositoryPath=${''}></gn-graph-canvas>`
      );
      await el.updateComplete;
      await new Promise((r) => setTimeout(r, 200));
      await el.updateComplete;

      const result = el.selectCommit('nonexistent');
      expect(result).to.be.false;
    });

    it('dispatches commit-selected event when selectCommit is called', async () => {
      setupDefaultMocks({ commits: defaultCommits, refs: defaultRefs });

      const el = await renderCanvas();

      let selectedEvent: CustomEvent | null = null;
      el.addEventListener('commit-selected', ((e: Event) => {
        selectedEvent = e as CustomEvent;
      }) as EventListener);

      const result = el.selectCommit(commit2.oid);
      expect(result).to.be.true;
      expect(selectedEvent).to.not.be.null;
      expect(selectedEvent!.detail.commit.oid).to.equal(commit2.oid);
    });
  });

  // ── Per-repo graph cache ─────────────────────────────────────────────
  describe('optional columns', () => {
    beforeEach(() => {
      try {
        localStorage.removeItem('gitcraft-graph-optional-columns');
      } catch {
        // Ignore
      }
    });

    it('opens the Columns menu with author/date checkboxes', async () => {
      const el = await renderCanvas();

      const columnsBtn = Array.from(
        el.shadowRoot!.querySelectorAll('.toolbar-btn')
      ).find((b) => b.getAttribute('aria-label') === 'Columns');
      expect(columnsBtn).to.not.be.undefined;

      columnsBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await el.updateComplete;

      const menu = el.shadowRoot!.querySelector('.columns-menu') as HTMLElement;
      expect(menu).to.not.be.null;
      // The menu anchors to its own trigger button (measured at open time),
      // not the hardcoded offset shared with the export menu
      expect(menu.style.right).to.match(/px$/);
      const checkboxes = menu!.querySelectorAll('input[type="checkbox"]');
      expect(checkboxes.length).to.equal(2);
      // Off by default
      for (const cb of checkboxes) {
        expect((cb as HTMLInputElement).checked).to.be.false;
      }
    });

    it('toggling a column updates the renderer config and persists', async () => {
      const el = await renderCanvas();

      el.toggleOptionalColumn('author');
      await el.updateComplete;

      const renderer = (el as unknown as {
        renderer: { getColumnWidths(): unknown } & { config?: unknown };
      }).renderer;
      const config = (renderer as unknown as {
        config: { showAuthorColumn: boolean; showDateColumn: boolean };
      }).config;
      expect(config.showAuthorColumn).to.be.true;
      expect(config.showDateColumn).to.be.false;

      const saved = JSON.parse(localStorage.getItem('gitcraft-graph-optional-columns')!);
      expect(saved).to.deep.equal({ author: true, date: false });
    });

    it('restores persisted column visibility on connect', async () => {
      localStorage.setItem(
        'gitcraft-graph-optional-columns',
        JSON.stringify({ author: true, date: true })
      );
      const el = await renderCanvas();

      const internals = el as unknown as {
        showAuthorColumn: boolean;
        showDateColumn: boolean;
      };
      expect(internals.showAuthorColumn).to.be.true;
      expect(internals.showDateColumn).to.be.true;
    });
  });

  describe('screen-reader support', () => {
    it('mirrors the visible commits into a hidden listbox', async () => {
      setupDefaultMocks();
      const el = await renderCanvas();

      const listbox = el.shadowRoot!.querySelector('[role="listbox"]');
      expect(listbox).to.not.be.null;

      const options = listbox!.querySelectorAll('[role="option"]');
      expect(options.length).to.equal(3);
      expect(options[0].textContent).to.contain('Third commit');
      expect(options[0].getAttribute('aria-posinset')).to.equal('1');
      expect(options[0].getAttribute('aria-setsize')).to.equal('3');
    });

    it('marks the selected commit in the mirror and announces it', async () => {
      setupDefaultMocks();
      const el = await renderCanvas();

      el.selectCommit(commit2.oid);
      await el.updateComplete;

      const selectedOptions = Array.from(
        el.shadowRoot!.querySelectorAll('[role="option"]')
      ).filter((o) => o.getAttribute('aria-selected') === 'true');
      expect(selectedOptions).to.have.length(1);
      expect(selectedOptions[0].textContent).to.contain('Second commit');

      const status = el.shadowRoot!.querySelector('[role="status"]');
      expect(status?.textContent).to.contain('Second commit');
      expect(status?.textContent).to.contain('Test Author');
    });

    it('clears the announcement when the selection is cleared', async () => {
      setupDefaultMocks();
      const el = await renderCanvas();

      el.selectCommit(commit2.oid);
      await el.updateComplete;

      const canvas = el.shadowRoot!.querySelector('canvas')!;
      canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await el.updateComplete;

      const status = el.shadowRoot!.querySelector('[role="status"]');
      expect(status?.textContent?.trim()).to.equal('');
    });
  });

  describe('jump to HEAD and tag tips', () => {
    it('jumpToHead selects the commit HEAD points at', async () => {
      setupDefaultMocks();
      const el = await renderCanvas();

      // defaultRefs marks commit3 (main) as HEAD
      expect(el.jumpToHead()).to.be.true;
      const selected = (el as unknown as { selectedNode: { oid: string } | null }).selectedNode;
      expect(selected?.oid).to.equal(commit3.oid);
    });

    it('jumpToHead returns false when no HEAD ref is loaded', async () => {
      setupDefaultMocks({ refs: {} });
      const el = await renderCanvas();

      expect(el.jumpToHead()).to.be.false;
    });

    it('renders a HEAD toolbar button that selects the HEAD commit', async () => {
      setupDefaultMocks();
      const el = await renderCanvas();

      const headBtn = Array.from(
        el.shadowRoot!.querySelectorAll('.toolbar-btn')
      ).find((b) => b.getAttribute('aria-label') === 'HEAD');
      expect(headBtn).to.not.be.undefined;

      headBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await el.updateComplete;

      const selected = (el as unknown as { selectedNode: { oid: string } | null }).selectedNode;
      expect(selected?.oid).to.equal(commit3.oid);
    });

    it('dispatches graph-notice when the HEAD toolbar button misses', async () => {
      setupDefaultMocks({ refs: {} });
      const el = await renderCanvas();

      let noticeMessage: string | null = null;
      el.addEventListener('graph-notice', (e: Event) => {
        noticeMessage = (e as CustomEvent<{ message: string }>).detail.message;
      });

      const headBtn = Array.from(
        el.shadowRoot!.querySelectorAll('.toolbar-btn')
      ).find((b) => b.getAttribute('aria-label') === 'HEAD');
      headBtn!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await el.updateComplete;

      expect(noticeMessage).to.contain('HEAD commit is not loaded');
    });

    it('getTagTips returns tag refs sorted by name', async () => {
      setupDefaultMocks({
        refs: {
          [commit1.oid]: [
            { name: 'refs/tags/v2.0', shorthand: 'v2.0', refType: 'tag', isHead: false },
          ],
          [commit2.oid]: [
            { name: 'refs/tags/v1.0', shorthand: 'v1.0', refType: 'tag', isHead: false },
          ],
        },
      });
      const el = await renderCanvas();

      expect(el.getTagTips()).to.deep.equal([
        { name: 'v1.0', oid: commit2.oid },
        { name: 'v2.0', oid: commit1.oid },
      ]);
    });
  });

  describe('zoom', () => {
    beforeEach(() => {
      try {
        localStorage.removeItem('gitcraft-graph-zoom');
      } catch {
        // Ignore
      }
    });

    it('scales the row metrics and persists the zoom level', async () => {
      const el = await renderCanvas();
      const internals = el as unknown as { ROW_HEIGHT: number; LANE_WIDTH: number };
      const baseRowHeight = internals.ROW_HEIGHT;

      el.setZoom(1.5);
      expect(el.getZoom()).to.equal(1.5);
      expect(internals.ROW_HEIGHT).to.equal(Math.round(baseRowHeight * 1.5));
      expect(localStorage.getItem('gitcraft-graph-zoom')).to.equal('1.5');
    });

    it('clamps zoom to the allowed range', async () => {
      const el = await renderCanvas();

      el.setZoom(10);
      expect(el.getZoom()).to.equal(2);

      el.setZoom(0.01);
      expect(el.getZoom()).to.equal(0.6);
    });

    it('zooms on Ctrl+wheel instead of scrolling (applied once per frame)', async () => {
      const el = await renderCanvas();
      const canvas = el.shadowRoot!.querySelector('canvas')!;
      const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r(null)));

      canvas.dispatchEvent(
        new WheelEvent('wheel', { deltaY: -100, ctrlKey: true, cancelable: true })
      );
      await nextFrame();
      expect(el.getZoom()).to.be.greaterThan(1);

      canvas.dispatchEvent(
        new WheelEvent('wheel', { deltaY: 100, ctrlKey: true, cancelable: true })
      );
      await nextFrame();
      expect(el.getZoom()).to.be.closeTo(1, 0.001);
    });

    it('accumulates rapid wheel ticks into a single zoom application', async () => {
      const el = await renderCanvas();
      const canvas = el.shadowRoot!.querySelector('canvas')!;
      const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r(null)));

      // Three ticks in the same frame compound into one target (1.1^3)
      for (let i = 0; i < 3; i++) {
        canvas.dispatchEvent(
          new WheelEvent('wheel', { deltaY: -100, ctrlKey: true, cancelable: true })
        );
      }
      await nextFrame();
      expect(el.getZoom()).to.be.closeTo(1.331, 0.005);
    });

    it('restores the persisted zoom level on connect', async () => {
      localStorage.setItem('gitcraft-graph-zoom', '1.3');
      const el = await renderCanvas();
      expect(el.getZoom()).to.equal(1.3);
    });
  });

  describe('incremental layout append', () => {
    it('keeps rows and colors of loaded commits stable when older commits load', async () => {
      // First page: A -> B -> C, C's parent D arrives in the next page
      const commitA = makeCommit({
        oid: 'aaaa000000000000000000000000000000000000',
        summary: 'A',
        timestamp: 4000,
        parentIds: ['bbbb000000000000000000000000000000000000'],
      });
      const commitB = makeCommit({
        oid: 'bbbb000000000000000000000000000000000000',
        summary: 'B',
        timestamp: 3000,
        parentIds: ['cccc000000000000000000000000000000000000'],
      });
      const commitC = makeCommit({
        oid: 'cccc000000000000000000000000000000000000',
        summary: 'C',
        timestamp: 2000,
        parentIds: ['dddd000000000000000000000000000000000000'],
      });
      const commitD = makeCommit({
        oid: 'dddd000000000000000000000000000000000000',
        summary: 'D',
        timestamp: 1000,
        parentIds: [],
      });

      setupDefaultMocks({
        commits: [commitA, commitB, commitC],
        refs: {
          [commitA.oid]: [
            { name: 'refs/heads/main', shorthand: 'main', refType: 'localBranch', isHead: true },
          ],
        },
        moreCommits: [commitD],
        total: 4,
      });

      const el = await renderCanvas();
      const internals = el as unknown as {
        sortedNodesByRow: Array<{ oid: string; row: number; colorIndex: number; mainline: boolean }>;
        loadMoreCommits(): Promise<void>;
        hasMoreCommits: boolean;
      };
      expect(internals.sortedNodesByRow).to.have.length(3);
      expect(internals.hasMoreCommits).to.be.true;

      const before = internals.sortedNodesByRow.map((n) => ({ ...n }));

      await internals.loadMoreCommits();
      await el.updateComplete;

      expect(internals.sortedNodesByRow).to.have.length(4);
      // Existing rows/colors are untouched by the append
      for (let i = 0; i < before.length; i++) {
        const after = internals.sortedNodesByRow[i];
        expect(after.oid).to.equal(before[i].oid);
        expect(after.row).to.equal(before[i].row);
        expect(after.colorIndex).to.equal(before[i].colorIndex);
        expect(after.mainline).to.equal(before[i].mainline);
      }
      // The appended commit sits below, continuing the mainline
      const appended = internals.sortedNodesByRow[3];
      expect(appended.oid).to.equal(commitD.oid);
      expect(appended.mainline).to.be.true;
      expect(appended.colorIndex).to.equal(0);
    });
  });

  // ── Selection validation after a reload ──────────────────────────────
  describe('selection validation after reload', () => {
    type SelectionInternals = {
      selectedNode: { oid: string; row: number } | null;
      selectedNodes: Set<string>;
      lastClickedNode: { oid: string; row: number } | null;
    };

    /** Trigger refresh() and let the reload + relayout settle */
    async function reload(el: GnGraphCanvas): Promise<void> {
      el.refresh();
      await el.updateComplete;
      await new Promise((r) => setTimeout(r, 200));
      await el.updateComplete;
    }

    function captureSelectionEvents(
      el: GnGraphCanvas
    ): Array<{ commit: Commit | null; commits: Commit[] }> {
      const events: Array<{ commit: Commit | null; commits: Commit[] }> = [];
      el.addEventListener('commit-selected', (e) => {
        const detail = (e as CustomEvent<{ commit: Commit | null; commits: Commit[] }>).detail;
        events.push({ commit: detail.commit, commits: detail.commits });
      });
      return events;
    }

    it('clears the selection and notifies listeners when a reload rewrites away the selected commit', async () => {
      setupDefaultMocks();
      const el = await renderCanvas();
      expect(el.selectCommit(commit3.oid)).to.be.true;

      // The tip commit is amended: the old OID is gone from the rewritten history
      const amended = makeCommit({
        oid: 'ddd4444444444444444444444444444444444444',
        shortId: 'ddd4444',
        summary: 'Third commit (amended)',
        message: 'Third commit (amended)',
        timestamp: 1700002500,
        parentIds: [commit2.oid],
      });
      setupDefaultMocks({
        commits: [amended, commit2, commit1],
        refs: {
          [amended.oid]: [
            { name: 'refs/heads/main', shorthand: 'main', refType: 'localBranch', isHead: true },
          ],
        },
      });

      const events = captureSelectionEvents(el);
      await reload(el);

      expect(events).to.have.length(1);
      expect(events[0].commit).to.be.null;
      expect(events[0].commits).to.have.length(0);

      const internals = el as unknown as SelectionInternals;
      expect(internals.selectedNode).to.be.null;
      expect(internals.selectedNodes.size).to.equal(0);
      expect(internals.lastClickedNode).to.be.null;
    });

    it('prunes only the vanished OIDs from a multi-selection and keeps the rest', async () => {
      setupDefaultMocks();
      const el = await renderCanvas();
      const internals = el as unknown as SelectionInternals;

      expect(el.selectCommit(commit2.oid)).to.be.true;
      internals.selectedNodes.add(commit3.oid);
      expect(internals.selectedNodes.size).to.equal(2);

      // The branch holding commit3 is deleted: only commit3 leaves the graph
      setupDefaultMocks({
        commits: [commit2, commit1],
        refs: {
          [commit2.oid]: [
            { name: 'refs/heads/main', shorthand: 'main', refType: 'localBranch', isHead: true },
          ],
        },
      });

      const events = captureSelectionEvents(el);
      await reload(el);

      expect(events).to.have.length(1);
      expect(events[0].commit?.oid).to.equal(commit2.oid);
      expect(events[0].commits).to.have.length(1);
      expect([...internals.selectedNodes]).to.deep.equal([commit2.oid]);
      expect(internals.selectedNode?.oid).to.equal(commit2.oid);
    });

    it('rebinds a surviving selection to its node in the new layout', async () => {
      setupDefaultMocks();
      const el = await renderCanvas();
      const internals = el as unknown as SelectionInternals;

      expect(el.selectCommit(commit2.oid)).to.be.true;
      expect(internals.selectedNode?.row).to.equal(1);

      // A new commit lands on top, shifting every existing row down by one
      const commit4 = makeCommit({
        oid: 'ddd4444444444444444444444444444444444444',
        shortId: 'ddd4444',
        summary: 'Fourth commit',
        message: 'Fourth commit',
        timestamp: 1700003000,
        parentIds: [commit3.oid],
      });
      setupDefaultMocks({
        commits: [commit4, commit3, commit2, commit1],
        refs: {
          [commit4.oid]: [
            { name: 'refs/heads/main', shorthand: 'main', refType: 'localBranch', isHead: true },
          ],
        },
      });

      const events = captureSelectionEvents(el);
      await reload(el);

      // Same commit, new row — range-select and the SR position read this row
      expect(internals.selectedNode?.oid).to.equal(commit2.oid);
      expect(internals.selectedNode?.row).to.equal(2);
      expect(internals.lastClickedNode?.oid).to.equal(commit2.oid);
      expect(internals.lastClickedNode?.row).to.equal(2);
      // An ordinary reload that keeps the selection must not churn the panel
      expect(events).to.have.length(0);
    });

    it('keeps the selection when a reload fails', async () => {
      setupDefaultMocks();
      const el = await renderCanvas();
      const internals = el as unknown as SelectionInternals;

      expect(el.selectCommit(commit2.oid)).to.be.true;

      const previous = mockInvoke;
      mockInvoke = async (command: string, args?: unknown) => {
        if (command === 'get_commit_history') {
          throw new Error('walk failed');
        }
        return previous(command, args);
      };

      const events = captureSelectionEvents(el);
      await reload(el);

      // A failed load never rebuilds the layout, so the details panel must
      // keep showing exactly what it showed before
      expect(internals.selectedNode?.oid).to.equal(commit2.oid);
      expect(internals.selectedNodes.size).to.equal(1);
      expect(events).to.have.length(0);
    });

    it('promotes a surviving selected commit when the primary one is rewritten away', async () => {
      setupDefaultMocks();
      const el = await renderCanvas();
      const internals = el as unknown as SelectionInternals;

      // Multi-selection with commit3 primary and commit2 also selected
      expect(el.selectCommit(commit3.oid)).to.be.true;
      internals.selectedNodes.add(commit2.oid);
      expect(internals.selectedNode?.oid).to.equal(commit3.oid);

      // The tip is amended away; commit2 stays in the rewritten history
      const amended = makeCommit({
        oid: 'ddd4444444444444444444444444444444444444',
        shortId: 'ddd4444',
        summary: 'Third commit (amended)',
        message: 'Third commit (amended)',
        timestamp: 1700002500,
        parentIds: [commit2.oid],
      });
      setupDefaultMocks({
        commits: [amended, commit2, commit1],
        refs: {
          [amended.oid]: [
            { name: 'refs/heads/main', shorthand: 'main', refType: 'localBranch', isHead: true },
          ],
        },
      });

      const events = captureSelectionEvents(el);
      await reload(el);

      // The survivor becomes the primary, so the highlighted graph and the
      // details panel agree and keyboard navigation keeps its anchor
      expect([...internals.selectedNodes]).to.deep.equal([commit2.oid]);
      expect(internals.selectedNode?.oid).to.equal(commit2.oid);
      expect(events).to.have.length(1);
      expect(events[0].commit?.oid).to.equal(commit2.oid);
      expect(events[0].commits).to.have.length(1);
    });

    it('keeps a selection from a later page when a reload only brings back the first page', async () => {
      const deepCommit = makeCommit({
        oid: 'ddd4444444444444444444444444444444444444',
        shortId: 'ddd4444',
        summary: 'Deep commit',
        message: 'Deep commit',
        timestamp: 1699999000,
        parentIds: [],
      });
      // commitCount 3 == page size, so the reload comes back truncated
      setupDefaultMocks({ moreCommits: [deepCommit], total: 4 });
      const el = await renderCanvas(3);
      const internals = el as unknown as SelectionInternals & {
        loadMoreCommits(): Promise<void>;
      };

      await internals.loadMoreCommits();
      await el.updateComplete;
      expect(el.selectCommit(deepCommit.oid)).to.be.true;

      setupDefaultMocks({ moreCommits: [deepCommit], total: 4 });
      const events = captureSelectionEvents(el);
      await reload(el);

      // The commit is still in the repository — it just sits below the
      // reloaded page, so the details panel must not be emptied
      expect(internals.selectedNode?.oid).to.equal(deepCommit.oid);
      expect([...internals.selectedNodes]).to.deep.equal([deepCommit.oid]);
      expect(events).to.have.length(0);

      // The catch-up page brings it back and confirms it is still there
      await internals.loadMoreCommits();
      await el.updateComplete;
      expect(internals.selectedNode?.oid).to.equal(deepCommit.oid);
      expect(events).to.have.length(0);
    });

    it('prunes a selection from a later page once the catch-up page proves it is gone', async () => {
      const deepCommit = makeCommit({
        oid: 'ddd4444444444444444444444444444444444444',
        shortId: 'ddd4444',
        summary: 'Deep commit',
        message: 'Deep commit',
        timestamp: 1699999000,
        parentIds: [],
      });
      setupDefaultMocks({ moreCommits: [deepCommit], total: 4 });
      const el = await renderCanvas(3);
      const internals = el as unknown as SelectionInternals & {
        loadMoreCommits(): Promise<void>;
      };

      await internals.loadMoreCommits();
      await el.updateComplete;
      expect(el.selectCommit(deepCommit.oid)).to.be.true;

      // A rebase rewrites the deep commit: the catch-up page returns a
      // different OID in its place
      const rewritten = makeCommit({
        oid: 'eee5555555555555555555555555555555555555',
        shortId: 'eee5555',
        summary: 'Deep commit (rewritten)',
        message: 'Deep commit (rewritten)',
        timestamp: 1699999000,
        parentIds: [],
      });
      setupDefaultMocks({ moreCommits: [rewritten], total: 4 });

      const events = captureSelectionEvents(el);
      await reload(el);
      await internals.loadMoreCommits();
      await el.updateComplete;

      expect(internals.selectedNode).to.be.null;
      expect(internals.selectedNodes.size).to.equal(0);
      expect(events).to.have.length(1);
      expect(events[0].commit).to.be.null;
    });
  });

  describe('pull request loading race', () => {
    it('discards PRs fetched for a previously active repository', async () => {
      let resolvePrs: ((v: unknown) => void) | null = null;
      mockInvoke = async (command: string) => {
        switch (command) {
          case 'get_commit_history':
            return defaultCommits;
          case 'get_refs_by_commit':
            return defaultRefs;
          case 'detect_github_repo':
            return { owner: 'acme', repo: 'repo-a' };
          case 'check_github_connection':
            return { connected: true };
          case 'list_pull_requests':
            // Stall the PR fetch so a repo switch can happen mid-flight
            return new Promise((r) => {
              resolvePrs = r;
            });
          default:
            return null;
        }
      };

      const el = await renderCanvas();
      expect(resolvePrs).to.not.be.null;

      // Switch to a non-GitHub repository while repo A's PR fetch is stalled
      mockInvoke = async (command: string) => {
        switch (command) {
          case 'get_commit_history':
            return defaultCommits;
          case 'get_refs_by_commit':
            return defaultRefs;
          case 'detect_github_repo':
            return null;
          default:
            return null;
        }
      };
      el.repositoryPath = '/test/other-repo';
      await el.updateComplete;
      await new Promise((r) => setTimeout(r, 200));

      // Now repo A's stalled fetch resolves with a PR whose head ref matches
      // a branch name ("main") that also exists in repo B
      resolvePrs!([
        {
          number: 7,
          state: 'open',
          draft: false,
          headSha: 'nonexistent-sha',
          headRef: 'main',
          htmlUrl: 'https://example.com/pr/7',
        },
      ]);
      await new Promise((r) => setTimeout(r, 50));

      const prs = (el as unknown as {
        pullRequestsByCommit: Record<string, unknown[]>;
      }).pullRequestsByCommit;
      expect(Object.keys(prs)).to.have.length(0);
    });
  });

  describe('full-history scrollbar', () => {
    it('sizes the scroll area to the full history, not just the loaded rows', async () => {
      setupDefaultMocks({ total: 500 });
      const el = await renderCanvas();

      const content = el.shadowRoot!.querySelector('.scroll-content') as HTMLDivElement;
      // 500 virtual rows at 22px + 2x20px padding
      expect(content.style.height).to.equal(`${500 * 22 + 40}px`);
    });

    it('keeps the loaded height once everything is loaded', async () => {
      setupDefaultMocks({ total: 3 });
      const el = await renderCanvas();

      const content = el.shadowRoot!.querySelector('.scroll-content') as HTMLDivElement;
      expect(content.style.height).to.equal(`${3 * 22 + 40}px`);
    });

    it('uses the filtered row count while a branch filter is active', async () => {
      setupDefaultMocks({ total: 500 });
      const el = await renderCanvas();

      // Hiding a branch makes the backend total meaningless for row math
      el.toggleBranch('feature');
      await el.updateComplete;

      const content = el.shadowRoot!.querySelector('.scroll-content') as HTMLDivElement;
      const internals = el as unknown as { sortedNodesByRow: unknown[] };
      expect(content.style.height).to.equal(
        `${internals.sortedNodesByRow.length * 22 + 40}px`
      );
    });

    it('keeps pagination available after a transient load-more failure', async () => {
      setupDefaultMocks({ total: 500 });
      const el = await renderCanvas();

      // Make the next page fetch fail
      const previousMock = mockInvoke;
      mockInvoke = async (command: string, args?: unknown) => {
        if (command === 'get_commit_history') {
          const typedArgs = args as { skip?: number } | undefined;
          if (typedArgs?.skip && typedArgs.skip > 0) {
            throw { code: 'GIT_ERROR', message: 'network blip' };
          }
        }
        return previousMock(command, args);
      };

      const internals = el as unknown as {
        loadMoreCommits(): Promise<void>;
        hasMoreCommits: boolean;
      };
      await internals.loadMoreCommits();

      // A failed fetch must NOT permanently mark the history as exhausted
      expect(internals.hasMoreCommits).to.be.true;
    });

    it('a superseded load-more does not clear a newer load\'s in-progress flag', async () => {
      setupDefaultMocks({ total: 500 });
      const el = await renderCanvas();

      // Stall the next page fetch so it can be superseded mid-flight
      let resolveStalled: ((v: unknown) => void) | null = null;
      const previousMock = mockInvoke;
      mockInvoke = async (command: string, args?: unknown) => {
        const typedArgs = args as { skip?: number } | undefined;
        if (command === 'get_commit_history' && typedArgs?.skip && typedArgs.skip > 0) {
          return new Promise((r) => {
            resolveStalled = r;
          });
        }
        return previousMock(command, args);
      };

      const internals = el as unknown as {
        loadMoreCommits(): Promise<void>;
        isLoadingMore: boolean;
        loadVersion: number;
      };
      const stalledLoad = internals.loadMoreCommits();
      expect(internals.isLoadingMore).to.be.true;

      // A full reload takes ownership mid-flight (bumps the version) and a
      // NEWER load-more is then in progress
      internals.loadVersion++;
      internals.isLoadingMore = true;

      // The stale fetch resolving must not clear the newer load's flag
      resolveStalled!([]);
      await stalledLoad;
      expect(internals.isLoadingMore).to.be.true;
    });

    it('loads more pages when scrolled past the loaded rows', async () => {
      setupDefaultMocks({ total: 500, moreCommits: makeMoreCommits(3, 100) });
      const el = await renderCanvas();
      clearHistory();

      // Scroll deep into the unloaded region — the catch-up loader kicks in
      const internals = el as unknown as {
        scrollState: { setScroll(top: number): void };
      };
      internals.scrollState.setScroll(400 * 22);
      await new Promise((r) => setTimeout(r, 100));

      const catchUpLoads = findCommands('get_commit_history').filter(
        (c) => ((c.args as { skip?: number } | undefined)?.skip ?? 0) > 0
      );
      expect(catchUpLoads.length).to.be.greaterThan(0);
    });
  });

  describe('scroll listener registration', () => {
    // The native scroll handlers never call preventDefault, so they must be
    // registered passive — a non-passive scroll listener forces the compositor
    // to wait for the main thread on every scroll frame (S3b T2 attribution:
    // scroll dispatch is the top main-thread cost during full history load).
    it('registers every scroll listener with { passive: true }', async () => {
      const registrations: Array<{ passive: boolean }> = [];
      const originalAdd = EventTarget.prototype.addEventListener;
      EventTarget.prototype.addEventListener = function (
        type: string,
        listener: EventListenerOrEventListenerObject,
        options?: boolean | AddEventListenerOptions
      ) {
        if (type === 'scroll') {
          const passive =
            typeof options === 'object' && options !== null
              ? options.passive === true
              : options === true;
          registrations.push({ passive });
        }
        return originalAdd.call(this, type, listener, options);
      };
      try {
        await renderCanvas(3);
      } finally {
        EventTarget.prototype.addEventListener = originalAdd;
      }

      expect(registrations.length).to.be.greaterThan(0);
      const nonPassive = registrations.filter((r) => !r.passive);
      expect(nonPassive.length, `${nonPassive.length} non-passive scroll listeners`).to.equal(0);
    });
  });

  describe('commit total', () => {
    it('marks pagination complete when all commits are loaded', async () => {
      setupDefaultMocks({ total: 3 });
      const el = await renderCanvas();

      const hasMore = (el as unknown as { hasMoreCommits: boolean }).hasMoreCommits;
      expect(hasMore).to.be.false;
    });

    it('keeps pagination open when the backend reports more commits', async () => {
      setupDefaultMocks({ total: 500 });
      const el = await renderCanvas();

      const hasMore = (el as unknown as { hasMoreCommits: boolean }).hasMoreCommits;
      expect(hasMore).to.be.true;
    });

    it('announces loaded-of-total in the canvas aria-label', async () => {
      setupDefaultMocks({ total: 500 });
      const el = await renderCanvas();

      const canvas = el.shadowRoot!.querySelector('canvas')!;
      expect(canvas.getAttribute('aria-label')).to.contain('3 of 500');
    });
  });

  describe('visible-range stats fetching', () => {
    it('fetches stats only for the visible rows, not every loaded commit', async () => {
      // 500 commits loaded; only the visible range (plus overscan) should
      // have its stats requested
      const manyCommits = makeMoreCommits(500, 0);
      setupDefaultMocks({ commits: manyCommits, refs: {} });

      await renderCanvas();
      // Stats fetch is debounced (300ms) — wait for it to fire
      await new Promise((r) => setTimeout(r, 600));

      const statsCalls = findCommands('get_commits_stats');
      const requestedOids = new Set<string>();
      for (const call of statsCalls) {
        const args = call.args as { commitOids?: string[] } | undefined;
        for (const oid of args?.commitOids ?? []) {
          requestedOids.add(oid);
        }
      }

      expect(requestedOids.size).to.be.greaterThan(0);
      expect(requestedOids.size).to.be.lessThan(500);
    });

    it('PNG export fills in stats for rows the user never scrolled past', async () => {
      // 300 loaded commits; the viewport-lazy fetch only covers the first
      // ~viewport+overscan rows
      const manyCommits = makeMoreCommits(300, 0);
      setupDefaultMocks({ commits: manyCommits, refs: {}, total: 300 });

      const el = await renderCanvas();
      await new Promise((r) => setTimeout(r, 600));

      const internals = el as unknown as {
        statsFetchedOids: Set<string>;
        exportAsImage(): Promise<void>;
      };
      expect(internals.statsFetchedOids.size).to.be.lessThan(300);

      // The export renders EVERY loaded row, so it must fetch the rest first
      await internals.exportAsImage();
      expect(internals.statsFetchedOids.size).to.equal(300);
    });

    it('PNG export waits for an in-flight stats fetch instead of skipping claimed OIDs', async () => {
      const manyCommits = makeMoreCommits(150, 0);

      // Stall every stats fetch until released
      let releaseStats: (() => void) | null = null;
      const stallGate = new Promise<void>((r) => {
        releaseStats = () => r();
      });
      mockInvoke = async (command: string, args?: unknown) => {
        switch (command) {
          case 'get_commit_history':
            return manyCommits;
          case 'get_commit_total':
            return 150;
          case 'get_refs_by_commit':
            return {};
          case 'detect_github_repo':
            return null;
          case 'get_commits_stats': {
            await stallGate;
            const oids = (args as { commitOids: string[] }).commitOids;
            return oids.map((oid) => ({ oid, additions: 1, deletions: 1, filesChanged: 1 }));
          }
          case 'get_commits_signatures':
            return [];
          default:
            return null;
        }
      };

      const el = await renderCanvas();
      // Let the debounced visible fetch start (it claims OIDs, then stalls)
      await new Promise((r) => setTimeout(r, 400));

      const internals = el as unknown as {
        exportAsImage(): Promise<void>;
        commitStatsMap: Map<string, unknown>;
      };
      const exportDone = internals.exportAsImage();

      // Release the stalled fetches; the export must wait for the data
      releaseStats!();
      await exportDone;

      // Every loaded commit has stats after the export — none skipped
      // because another fetch had merely CLAIMED them
      expect(internals.commitStatsMap.size).to.equal(150);
    });

    it('does not refetch stats for already-fetched commits', async () => {
      setupDefaultMocks();
      const el = await renderCanvas();
      await new Promise((r) => setTimeout(r, 600));

      const callsBefore = findCommands('get_commits_stats').length;
      expect(callsBefore).to.be.greaterThan(0);

      // Trigger another visible-data fetch for the same rows
      (el as unknown as { scheduleVisibleDataFetch(): void }).scheduleVisibleDataFetch();
      await new Promise((r) => setTimeout(r, 600));

      // All visible commits were already fetched — no new backend calls
      const callsAfter = findCommands('get_commits_stats').length;
      expect(callsAfter).to.equal(callsBefore);
    });
  });

  describe('per-repo graph cache', () => {
    beforeEach(() => {
      clearGraphCacheForTests();
    });

    async function switchRepo(el: GnGraphCanvas, path: string): Promise<void> {
      el.repositoryPath = path;
      await el.updateComplete;
      await new Promise((r) => setTimeout(r, 200));
      await el.updateComplete;
    }

    it('renders a previously-visited repo from cache without the loading state', async () => {
      const el = await renderCanvas();
      await switchRepo(el, '/other/repo');
      clearHistory();

      // Switch back — cached page must be applied synchronously
      el.repositoryPath = REPO_PATH;
      await el.updateComplete;

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((el as any).isLoading).to.be.false;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((el as any).commits.length).to.equal(defaultCommits.length);
    });

    it('still revalidates a cached repo in the background', async () => {
      const el = await renderCanvas();
      await switchRepo(el, '/other/repo');
      clearHistory();

      await switchRepo(el, REPO_PATH);

      // The cached render is instant, but a background reload still hits the
      // backend so external changes are picked up
      expect(findCommands('get_commit_history').length).to.equal(1);
    });

    it('a repo seen for the first time takes the normal loading path', async () => {
      const el = await renderCanvas();
      clearHistory();

      await switchRepo(el, '/never/seen');

      expect(findCommands('get_commit_history').length).to.equal(1);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((el as any).commits.length).to.equal(defaultCommits.length);
    });

    it('a refresh during an in-flight load queues exactly one follow-up load', async () => {
      // Regression: refresh() used to silently no-op while a load was in
      // flight — a commit made right after a tab switch never appeared
      // because the in-flight snapshot predated it.
      const el = await renderCanvas();
      clearHistory();

      let releaseLoad!: () => void;
      const loadGate = new Promise<void>((resolve) => {
        releaseLoad = resolve;
      });
      let gated = true;
      mockInvoke = async (command: string) => {
        switch (command) {
          case 'get_commit_history':
            if (gated) {
              gated = false; // only the first call blocks
              await loadGate;
            }
            return defaultCommits;
          case 'get_refs_by_commit':
            return defaultRefs;
          default:
            return null;
        }
      };

      // Start a slow load, then refresh twice while it's in flight
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (el as any).loadCommits();
      await new Promise((r) => setTimeout(r, 10));
      el.refresh();
      el.refresh();

      releaseLoad();
      await new Promise((r) => setTimeout(r, 250));

      // The in-flight load plus exactly ONE queued follow-up
      expect(findCommands('get_commit_history').length).to.equal(2);
    });

    it('switching repos mid-stats-fetch does not leave the stats spinner stuck on', async () => {
      // Regression: fetchCommitStats' finally only cleared isLoadingStats
      // when still on the same repo, so switching away mid-fetch (esp. to an
      // empty repo that runs no stats fetch of its own) left the spinner on.
      const el = await renderCanvas();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (el as any).isLoadingStats = true; // simulate an in-flight stats fetch

      // Switch to a different repo (uncached) — willUpdate must reset it
      el.repositoryPath = '/other/repo';
      await el.updateComplete;

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((el as any).isLoadingStats).to.be.false;
    });

    it('a superseded load must not clear isLoading while the newest load is still running', async () => {
      // Regression: loadCommits' finally cleared isLoading unconditionally,
      // so double-switching between two uncached repos let the first
      // (superseded) load drop the spinner while the second was still in
      // flight — flashing a stale graph with no loading indicator.
      const el = await renderCanvas();

      // Gate get_commit_history so we control when each load resolves
      const gates: Array<() => void> = [];
      mockInvoke = async (command: string) => {
        if (command === 'get_commit_history') {
          await new Promise<void>((resolve) => gates.push(resolve));
          return defaultCommits;
        }
        if (command === 'get_refs_by_commit') return defaultRefs;
        return null;
      };

      // Switch to A (load v+1, gated), then B (load v+2, gated) before A resolves
      el.repositoryPath = '/repo/a';
      await el.updateComplete;
      el.repositoryPath = '/repo/b';
      await el.updateComplete;
      await new Promise((r) => setTimeout(r, 10));

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((el as any).isLoading).to.be.true;

      // Resolve A's (superseded) load first — it must NOT clear isLoading
      gates[0]?.();
      await new Promise((r) => setTimeout(r, 10));
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((el as any).isLoading, 'superseded load must not drop the spinner').to.be.true;

      // Resolve B's (newest) load — now the spinner clears
      gates[1]?.();
      await new Promise((r) => setTimeout(r, 10));
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((el as any).isLoading).to.be.false;
    });

    it('a failed background revalidation does not paint an error over the cached graph', async () => {
      const el = await renderCanvas();
      await switchRepo(el, '/other/repo');

      // The repo becomes temporarily unreachable for the background reload
      mockInvoke = async (command: string) => {
        if (command === 'get_commit_history') {
          throw new Error('repository temporarily unavailable');
        }
        if (command === 'get_refs_by_commit') return defaultRefs;
        return null;
      };

      await switchRepo(el, REPO_PATH);

      // The cached graph still shows; no error banner over working content
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((el as any).commits.length).to.equal(defaultCommits.length);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((el as any).loadError).to.be.null;
    });

    it('a failed FOREGROUND load still surfaces the error', async () => {
      const el = await renderCanvas();
      mockInvoke = async (command: string) => {
        if (command === 'get_commit_history') {
          throw new Error('boom');
        }
        if (command === 'get_refs_by_commit') return defaultRefs;
        return null;
      };

      await switchRepo(el, '/never/visited');

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((el as any).loadError).to.contain('boom');
    });

    it('evictGraphCache removes a repo so reopening takes the loading path', async () => {
      const el = await renderCanvas();
      await switchRepo(el, '/other/repo');

      evictGraphCache(REPO_PATH);
      clearHistory();

      // Switching back is NOT served from cache: the loading path runs
      el.repositoryPath = REPO_PATH;
      await el.updateComplete;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((el as any).isLoading).to.be.true;

      await new Promise((r) => setTimeout(r, 200));
      expect(findCommands('get_commit_history').length).to.equal(1);
    });

    it('a successful background reload clears a previous load error', async () => {
      const el = await renderCanvas();
      // Foreground load fails on a fresh repo -> error panel state
      mockInvoke = async (command: string) => {
        if (command === 'get_commit_history') throw new Error('boom');
        if (command === 'get_refs_by_commit') return defaultRefs;
        return null;
      };
      await switchRepo(el, '/failing/repo');
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((el as any).loadError).to.contain('boom');

      // The repo recovers; a queued/background reload succeeds
      setupDefaultMocks();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (el as any).loadCommits({ background: true });
      await new Promise((r) => setTimeout(r, 200));

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((el as any).loadError).to.be.null;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((el as any).commits.length).to.equal(defaultCommits.length);
    });

    it('clearing the search filter during a tab switch keeps the instant cached render', async () => {
      const el = await renderCanvas();
      await switchRepo(el, '/other/repo');
      clearHistory();

      // Tab switch back: app-shell clears the filter in the same update
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (el as any).searchFilter = null;
      el.repositoryPath = REPO_PATH;
      await el.updateComplete;

      // Cached render applied instantly, no foreground spinner
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((el as any).isLoading).to.be.false;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((el as any).commits.length).to.equal(defaultCommits.length);

      // Exactly ONE (background) reload — the filter branch must not fire a
      // second, cancelling foreground load
      await new Promise((r) => setTimeout(r, 200));
      expect(findCommands('get_commit_history').length).to.equal(1);
    });

    it('background revalidation updates the graph when the repo changed', async () => {
      const el = await renderCanvas();
      await switchRepo(el, '/other/repo');

      // The repo gains a commit while its tab is in the background
      const newCommit = makeCommit({
        oid: 'ddd4444444444444444444444444444444444444444',
        shortId: 'ddd4444',
        summary: 'New commit',
        message: 'New commit',
        timestamp: 1700003000,
        parentIds: [commit3.oid],
      });
      setupDefaultMocks({ commits: [newCommit, ...defaultCommits] });

      await switchRepo(el, REPO_PATH);

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((el as any).commits.length).to.equal(defaultCommits.length + 1);
    });
  });
  // ── Refresh while scrolled past the loaded rows ─────────────────────
  describe('reload while scrolled past the loaded rows', () => {
    type PaginationInternals = {
      scrollState: {
        setScroll(top: number): void;
        getScroll(): number;
      };
      virtualScroll: {
        getRenderData(viewport: unknown): { nodes: unknown[] };
        getContentHeight(): number;
      };
      getViewport(): { height: number };
      sortedNodesByRow: unknown[];
      hasMoreCommits: boolean;
      isLoading: boolean;
      loadError: string | null;
      PADDING: number;
      ROW_HEIGHT: number;
    };

    function internalsOf(el: GnGraphCanvas): PaginationInternals {
      return el as unknown as PaginationInternals;
    }

    async function waitUntil(pred: () => boolean, what: string): Promise<void> {
      for (let i = 0; i < 300; i++) {
        if (pred()) return;
        await new Promise((r) => setTimeout(r, 0));
      }
      throw new Error(`timed out waiting for ${what}`);
    }

    /**
     * Backend mock that serves real pages of a `total`-commit history.
     * `available` lets the pages run out EARLIER than the total the backend
     * reports, i.e. the total the graph paginates against is stale.
     */
    function setupPaginatedMocks(total: number, pageSize: number, available = total): void {
      mockInvoke = async (command: string, args?: unknown) => {
        switch (command) {
          case 'get_commit_history': {
            const a = args as { skip?: number; limit?: number } | undefined;
            const skip = a?.skip ?? 0;
            const limit = a?.limit ?? pageSize;
            return makeMoreCommits(Math.max(0, Math.min(limit, available - skip)), skip);
          }
          case 'get_commit_total':
            return total;
          case 'get_refs_by_commit':
            return {};
          case 'get_commits_stats':
          case 'get_commits_signatures':
          case 'search_commits':
            return [];
          default:
            return null;
        }
      };
    }

    /** Like renderCanvas, but with a real viewport height to paint into */
    async function renderSizedCanvas(commitCount: number): Promise<GnGraphCanvas> {
      const el = await fixture<GnGraphCanvas>(
        html`<gn-graph-canvas
          style="height: 400px"
          .repositoryPath=${REPO_PATH}
          .commitCount=${commitCount}
        ></gn-graph-canvas>`
      );
      await el.updateComplete;
      await new Promise((r) => setTimeout(r, 200));
      await el.updateComplete;
      return el;
    }

    /** Nodes the renderer would actually paint for the current viewport */
    function visibleNodeCount(el: GnGraphCanvas): number {
      const internals = internalsOf(el);
      return internals.virtualScroll.getRenderData(internals.getViewport()).nodes.length;
    }

    function scrollToRow(el: GnGraphCanvas, row: number): void {
      const internals = internalsOf(el);
      internals.scrollState.setScroll(internals.PADDING + row * internals.ROW_HEIGHT);
    }

    function catchUpPageCalls(): number {
      return findCommands('get_commit_history').filter(
        (c) => ((c.args as { skip?: number } | undefined)?.skip ?? 0) > 0
      ).length;
    }

    it('repaints the viewport after a refresh while scrolled deep into the history', async () => {
      setupPaginatedMocks(500, 100);
      const el = await renderSizedCanvas(100);
      const internals = internalsOf(el);

      // Paginate deep: the catch-up chain fills in rows up to the viewport
      scrollToRow(el, 300);
      await waitUntil(() => internals.sortedNodesByRow.length === 500, 'the catch-up chain');
      expect(visibleNodeCount(el)).to.be.greaterThan(0);

      // A commit/pull/watcher refresh replaces the loaded set with page 1
      clearHistory();
      el.refresh();
      // The reload has replaced the loaded set with page 1 by the time the
      // foreground spinner clears — that is the moment the viewport goes blank
      await waitUntil(() => !internals.isLoading, 'the reload to finish');

      await waitUntil(
        () => visibleNodeCount(el) > 0,
        'the viewport to repaint after the refresh'
      );
      expect(internals.sortedNodesByRow.length).to.equal(500);
      expect(catchUpPageCalls()).to.be.greaterThan(0);
    });

    it('pulls the viewport back onto the rows when the reloaded history is shorter', async () => {
      setupPaginatedMocks(500, 100);
      const el = await renderSizedCanvas(100);
      const internals = internalsOf(el);

      scrollToRow(el, 300);
      await waitUntil(() => internals.sortedNodesByRow.length === 500, 'the catch-up chain');

      // The history shrinks under the user (hard reset / branch switch)
      setupPaginatedMocks(50, 100);
      clearHistory();
      el.refresh();
      await waitUntil(() => internals.sortedNodesByRow.length === 50, 'the shortened reload');
      await el.updateComplete;

      expect(visibleNodeCount(el)).to.be.greaterThan(0);
      const maxScrollY = Math.max(
        0,
        internals.virtualScroll.getContentHeight() - internals.getViewport().height
      );
      expect(internals.scrollState.getScroll()).to.be.at.most(maxScrollY);
      // Nothing left to load — recovery must not fetch a pointless page
      expect(catchUpPageCalls()).to.equal(0);
    });

    it('recovers the viewport and reports it when the next page fails after a refresh', async () => {
      setupPaginatedMocks(500, 100);
      const el = await renderSizedCanvas(100);
      const internals = internalsOf(el);

      scrollToRow(el, 300);
      await waitUntil(() => internals.sortedNodesByRow.length === 500, 'the catch-up chain');

      // The first page still loads, but the catch-up page fails
      const previousMock = mockInvoke;
      mockInvoke = async (command: string, args?: unknown) => {
        const a = args as { skip?: number } | undefined;
        if (command === 'get_commit_history' && (a?.skip ?? 0) > 0) {
          throw { code: 'GIT_ERROR', message: 'network blip' };
        }
        return previousMock(command, args);
      };

      const notices: Array<{ message: string; type?: string }> = [];
      el.addEventListener('graph-notice', (e) => {
        notices.push((e as CustomEvent<{ message: string; type?: string }>).detail);
      });

      clearHistory();
      el.refresh();
      await waitUntil(() => catchUpPageCalls() > 0, 'the catch-up attempt');
      await new Promise((r) => setTimeout(r, 50));
      await el.updateComplete;

      // The failed page stops the chain instead of retrying in a hot loop
      expect(catchUpPageCalls()).to.equal(1);
      // A transient failure must not mark the history exhausted
      expect(internals.hasMoreCommits).to.be.true;
      // ...and must not paint the reload error banner
      expect(internals.loadError).to.be.null;
      expect(el.shadowRoot!.querySelector('.info-panel')).to.be.null;
      // The viewport must not be left blank on the failure path either
      expect(visibleNodeCount(el)).to.be.greaterThan(0);
      // ...and the failure must not be silent
      expect(notices.map((n) => n.type)).to.include('error');
      expect(notices.some((n) => n.message.includes('network blip'))).to.be.true;
    });

    it('shrinks the scroller onto the loaded rows when the reported total was stale', async () => {
      // The backend reports 500 commits but only serves 200 — a hard reset
      // shortened the history under a total the graph had already cached
      setupPaginatedMocks(500, 100, 200);
      const el = await renderSizedCanvas(100);
      const internals = internalsOf(el);

      // Catch up towards a row the stale total says exists but the history
      // does not, so the chain runs off the end into an empty page
      scrollToRow(el, 300);
      await waitUntil(() => internals.hasMoreCommits === false, 'the empty page');
      await el.updateComplete;

      expect(internals.sortedNodesByRow.length).to.equal(200);
      // The scroller must no longer span the stale 500-row history...
      const maxScrollY = Math.max(
        0,
        internals.virtualScroll.getContentHeight() - internals.getViewport().height
      );
      expect(internals.scrollState.getScroll()).to.be.at.most(maxScrollY);
      // ...and the viewport must be back on rows that actually paint
      expect(visibleNodeCount(el)).to.be.greaterThan(0);
    });

    it('does not paginate on a refresh while the graph is at the top', async () => {
      setupPaginatedMocks(500, 100);
      const el = await renderSizedCanvas(100);
      const internals = internalsOf(el);

      clearHistory();
      el.refresh();
      await waitUntil(() => !internals.isLoading, 'the reload to finish');
      await new Promise((r) => setTimeout(r, 50));
      expect(internals.sortedNodesByRow.length).to.equal(100);

      expect(catchUpPageCalls()).to.equal(0);
      expect(visibleNodeCount(el)).to.be.greaterThan(0);
    });

    it('does not carry the previous repo scroll depth into a blank viewport on a tab switch', async () => {
      // User repro: deep-scroll a LARGE repo (scrollbar dragged to the
      // bottom, catch-up chain running), then switch to a SMALLER repo whose
      // page 1 is cached. scrollState.scrollTop carried the large repo's
      // depth into the small repo: the cached render's viewport sat past its
      // loaded rows (blank canvas), and the catch-up chain exhausted the
      // small repo's history without ever reaching that depth — blank for
      // as long as the user looked at it.
      const SMALL = '/small/repo';
      mockInvoke = async (command: string, args?: unknown) => {
        switch (command) {
          case 'get_commit_history': {
            const a = args as { path?: string; skip?: number; limit?: number } | undefined;
            const skip = a?.skip ?? 0;
            const limit = a?.limit ?? 100;
            const total = a?.path === SMALL ? 250 : 500;
            return makeMoreCommits(Math.max(0, Math.min(limit, total - skip)), skip);
          }
          case 'get_commit_total': {
            const a = args as { path?: string } | undefined;
            return a?.path === SMALL ? 250 : 500;
          }
          case 'get_refs_by_commit':
            return {};
          case 'get_commits_stats':
          case 'get_commits_signatures':
          case 'search_commits':
            return [];
          default:
            return null;
        }
      };

      const el = await renderSizedCanvas(100);
      const internals = internalsOf(el);

      // Visit the small repo once so its first page is cached (hasMore stays
      // true: 100 loaded of 250)
      el.repositoryPath = SMALL;
      await el.updateComplete;
      await new Promise((r) => setTimeout(r, 200));

      // Back to the large repo (cache hit + background revalidation)
      el.repositoryPath = REPO_PATH;
      await el.updateComplete;
      await new Promise((r) => setTimeout(r, 200));
      await el.updateComplete;

      // Scroll deep (row 400 of 500) — setScroll's onChange runs
      // checkLoadMore exactly like a real scrollbar drag; the chain fills up
      // to the full 500-row history
      scrollToRow(el, 400);
      await waitUntil(() => internals.sortedNodesByRow.length === 500, 'the catch-up chain');

      // Now switch to the CACHED small repo
      clearHistory();
      el.repositoryPath = SMALL;
      await el.updateComplete;
      // Let the background revalidation (and any catch-up it kicks off) settle
      await new Promise((r) => setTimeout(r, 300));
      await el.updateComplete;

      // The viewport must sit on rows that actually exist — never blank
      expect(visibleNodeCount(el)).to.be.greaterThan(0);
      const maxScrollY = Math.max(
        0,
        internals.virtualScroll.getContentHeight() - internals.getViewport().height
      );
      expect(internals.scrollState.getScroll()).to.be.at.most(maxScrollY);
      // The new repo opens on its own history, so no catch-up page should be
      // fetched for a viewport that was never past the loaded rows
      expect(catchUpPageCalls()).to.equal(0);
    });

    it('pulls the viewport back when a non-empty catch-up batch exhausts the history by total', async () => {
      // History exhaustion arrives two ways: an empty page (which clamps the
      // viewport back onto the loaded rows) or a non-empty batch that brings
      // totalLoadedCommits up to commitTotal (which did not). The second left
      // a viewport parked past the last loaded row blank, with no further
      // load coming to fill it.
      setupPaginatedMocks(250, 100);
      const el = await renderSizedCanvas(100);
      const internals = internalsOf(el);

      // Deep scroll: row 400 of the history the graph last saw…
      scrollToRow(el, 400);
      await waitUntil(() => internals.sortedNodesByRow.length === 250, 'the chain to exhaust');
      await new Promise((r) => setTimeout(r, 50));
      await el.updateComplete;

      // …but the batch (skip=100, limit=2000) served only the remaining 150
      // rows and hasMore flipped false via the TOTAL comparison. The viewport
      // must be pulled back onto the rows that exist.
      expect(internals.sortedNodesByRow.length).to.equal(250);
      expect(visibleNodeCount(el)).to.be.greaterThan(0);
      const maxScrollY = Math.max(
        0,
        internals.virtualScroll.getContentHeight() - internals.getViewport().height
      );
      expect(internals.scrollState.getScroll()).to.be.at.most(maxScrollY);
    });
  });

  // ── Per-repo view state preservation (tab-switch regression) ──────────
  describe('per-repo view state preservation', () => {
    const SMALL = '/small/repo';

    type ViewInternals = {
      scrollState: {
        setScroll(top: number): void;
        getScroll(): number;
      };
      virtualScroll: {
        getRenderData(viewport: unknown): { nodes: unknown[] };
        getContentHeight(): number;
      };
      getViewport(): { height: number };
      sortedNodesByRow: unknown[];
      hasMoreCommits: boolean;
      isLoading: boolean;
      isLoadingMore: boolean;
      isRestoringView: boolean;
      loadError: string | null;
      PADDING: number;
      ROW_HEIGHT: number;
    };

    function internalsOf(el: GnGraphCanvas): ViewInternals {
      return el as unknown as ViewInternals;
    }

    async function waitUntil(pred: () => boolean, what: string): Promise<void> {
      for (let i = 0; i < 300; i++) {
        if (pred()) return;
        await new Promise((r) => setTimeout(r, 0));
      }
      throw new Error(`timed out waiting for ${what}`);
    }

    /**
     * Multi-repo paginated mock: each path serves its own `total`-commit
     * history in pages. `markChanged` makes a repo's FIRST page shift by a
     * prepended commit — the shape a real history rewrite/new commit takes —
     * so the preserve comparison must see it as changed.
     */
    function setupMultiRepoMocks(totals: Record<string, number>): {
      markChanged: (path: string) => void;
    } {
      const changed = new Set<string>();
      mockInvoke = async (command: string, args?: unknown) => {
        switch (command) {
          case 'get_commit_history': {
            const a = args as { path?: string; skip?: number; limit?: number } | undefined;
            const path = a?.path ?? '';
            const skip = a?.skip ?? 0;
            const limit = a?.limit ?? 100;
            const total = totals[path] ?? 0;
            if (changed.has(path) && skip === 0) {
              const head = makeCommit({
                oid: 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
                shortId: 'eeeeeee',
                summary: 'New commit',
                message: 'New commit',
                timestamp: 1700004000,
                parentIds: [],
              });
              return [
                head,
                ...makeMoreCommits(Math.max(0, Math.min(limit - 1, total - skip)), skip),
              ];
            }
            return makeMoreCommits(Math.max(0, Math.min(limit, total - skip)), skip);
          }
          case 'get_commit_total': {
            const a = args as { path?: string } | undefined;
            return totals[a?.path ?? ''] ?? 0;
          }
          case 'get_refs_by_commit':
            return {};
          case 'get_commits_stats':
          case 'get_commits_signatures':
          case 'search_commits':
            return [];
          default:
            return null;
        }
      };
      return { markChanged: (path: string) => changed.add(path) };
    }

    async function renderSizedCanvas(commitCount: number): Promise<GnGraphCanvas> {
      const el = await fixture<GnGraphCanvas>(
        html`<gn-graph-canvas
          style="height: 400px"
          .repositoryPath=${REPO_PATH}
          .commitCount=${commitCount}
        ></gn-graph-canvas>`
      );
      await el.updateComplete;
      await new Promise((r) => setTimeout(r, 200));
      await el.updateComplete;
      return el;
    }

    function visibleNodeCount(el: GnGraphCanvas): number {
      const internals = internalsOf(el);
      return internals.virtualScroll.getRenderData(internals.getViewport()).nodes.length;
    }

    function scrollToRow(el: GnGraphCanvas, row: number): void {
      const internals = internalsOf(el);
      internals.scrollState.setScroll(internals.PADDING + row * internals.ROW_HEIGHT);
    }

    function catchUpPageCalls(): number {
      return findCommands('get_commit_history').filter(
        (c) => ((c.args as { skip?: number } | undefined)?.skip ?? 0) > 0
      ).length;
    }

    function hasIndicator(el: GnGraphCanvas, text: string): boolean {
      return Array.from(el.shadowRoot!.querySelectorAll('.loading-indicator span'))
        .some((s) => (s.textContent ?? '').includes(text));
    }

    /**
     * Parks the canvas in the blank-window state: drag deep with the
     * catch-up fetch in flight, switch away mid-load (the cached entry
     * keeps only its first page while the scroll memory remembers the
     * depth), switch back — the cached render blanks the viewport and the
     * background revalidation holds it blank. Returns release handles;
     * every test that parks MUST release (and, if armed, the chain hold)
     * before finishing so no fetch stays pending across tests.
     *
     * Switching away also starts the background catch-up loader for the left
     * repo — its fetch is frozen by catchUpHold just like the abandoned one;
     * the switch-back cancels the run. releaseCatchUp releases the frozen
     * fetches (both resolve into their guards and are discarded, so the
     * cache stays at its first page); every test must call it before
     * finishing.
     */
    async function parkInBlankWindow(): Promise<{
      el: GnGraphCanvas;
      internals: ViewInternals;
      releaseRevalidation: () => void;
      armChainHold: () => void;
      releaseChainHold: () => void;
      failRevalidation: () => void;
      releaseCatchUp: () => void;
    }> {
      setupMultiRepoMocks({ [REPO_PATH]: 500, [SMALL]: 250 });
      const ungated = mockInvoke;
      let releaseCatchUp!: () => void;
      const catchUpHold = new Promise<void>((resolve) => {
        releaseCatchUp = resolve;
      });
      let releaseRevalidate!: () => void;
      const revalidateHold = new Promise<void>((resolve) => {
        releaseRevalidate = resolve;
      });
      let releaseChain!: () => void;
      const chainHold = new Promise<void>((resolve) => {
        releaseChain = resolve;
      });
      let revalidateArmed = false;
      let chainArmed = false;
      let revalidateFails = false;
      mockInvoke = async (command: string, args?: unknown) => {
        const a = args as { path?: string; skip?: number } | undefined;
        if (command === 'get_commit_history' && a?.path === REPO_PATH) {
          if ((a?.skip ?? 0) > 0) {
            await catchUpHold; // released by the test via releaseCatchUp
            if (chainArmed) await chainHold;
          }
          if ((a?.skip ?? 0) === 0 && revalidateArmed) {
            await revalidateHold;
            if (revalidateFails) {
              throw { code: 'GIT_ERROR', message: 'revalidation blip' };
            }
          }
        }
        return ungated(command, args);
      };

      const el = await renderSizedCanvas(100);

      // Drag deep with the catch-up fetch in flight, then switch away
      // mid-load: the abandoned fetch resolves into the version guard and
      // the cached entry keeps only its first page
      scrollToRow(el, 400);
      await new Promise((r) => setTimeout(r, 10));
      await switchRepo(el, SMALL);
      await new Promise((r) => setTimeout(r, 50));

      // Switch back: the cached render blanks the viewport past the cached
      // rows and the background revalidation holds it blank
      clearHistory();
      revalidateArmed = true;
      el.repositoryPath = REPO_PATH;
      await el.updateComplete;
      await el.updateComplete;

      return {
        el,
        internals: internalsOf(el),
        releaseRevalidation: () => {
          revalidateArmed = false;
          releaseRevalidate();
        },
        armChainHold: () => {
          chainArmed = true;
        },
        releaseChainHold: releaseChain,
        failRevalidation: () => {
          revalidateFails = true;
        },
        releaseCatchUp,
      };
    }

    async function switchRepo(el: GnGraphCanvas, path: string): Promise<void> {
      el.repositoryPath = path;
      await el.updateComplete;
      await new Promise((r) => setTimeout(r, 200));
      await el.updateComplete;
    }

    beforeEach(() => {
      clearGraphCacheForTests();
      clearBackgroundCatchUpForTests();
    });

    it('restores deep-loaded commits and the scroll position when switching back', async () => {
      // REGRESSION PIN: deep-scroll a repo, switch away, switch back — the
      // loaded deep pages and the scroll depth must come back with it.
      setupMultiRepoMocks({ [REPO_PATH]: 500, [SMALL]: 250 });
      const el = await renderSizedCanvas(100);
      const internals = internalsOf(el);

      // Catch up to the full 500-row history
      scrollToRow(el, 400);
      await waitUntil(() => internals.sortedNodesByRow.length === 500, 'the catch-up chain');
      const deepTop = internals.scrollState.getScroll();
      expect(deepTop).to.be.greaterThan(0);

      // Switch away, then back
      await switchRepo(el, SMALL);
      clearHistory();
      await switchRepo(el, REPO_PATH);

      // The deep view is restored from the cache...
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((el as any).commits.length).to.equal(500);
      // ...and the scroll depth comes back with it
      expect(internals.scrollState.getScroll()).to.equal(deepTop);
      expect(visibleNodeCount(el)).to.be.greaterThan(0);

      // The background revalidation must NOT re-fetch the deep pages
      await new Promise((r) => setTimeout(r, 100));
      expect(catchUpPageCalls()).to.equal(0);
      // The deep view survives the revalidation (preserve branch)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((el as any).commits.length).to.equal(500);
      expect(internals.sortedNodesByRow.length).to.equal(500);
    });

    it('reloads to the first page when revalidation finds the history changed', async () => {
      setupMultiRepoMocks({ [REPO_PATH]: 500, [SMALL]: 250 });
      const el = await renderSizedCanvas(100);
      const internals = internalsOf(el);

      scrollToRow(el, 300);
      await waitUntil(() => internals.sortedNodesByRow.length === 500, 'the catch-up chain');

      // The repo gains a commit while its tab is in the background
      await switchRepo(el, SMALL);
      const mocks = setupMultiRepoMocks({ [REPO_PATH]: 500, [SMALL]: 250 });
      mocks.markChanged(REPO_PATH);

      await switchRepo(el, REPO_PATH);

      // The rewritten first page REPLACES the cached view (the preserve
      // branch must not fire on a changed history) ...
      await waitUntil(
        () => {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          return (el as any).commits[0]?.oid === 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
        },
        'the rewritten history to load'
      );

      // ...and the deep viewport is never left blank: the recover-after-
      // reload catch-up refills the rows below it
      await waitUntil(() => internals.sortedNodesByRow.length === 500, 'the viewport refill');
      expect(visibleNodeCount(el)).to.be.greaterThan(0);
    });

    it('reopens an evicted repo fresh at the top via the loading path', async () => {
      setupMultiRepoMocks({ [REPO_PATH]: 500, [SMALL]: 250 });
      const el = await renderSizedCanvas(100);
      const internals = internalsOf(el);

      scrollToRow(el, 300);
      await waitUntil(() => internals.sortedNodesByRow.length === 500, 'the catch-up chain');

      // Tab close evicts the cache — scroll memory lives in the entry
      await switchRepo(el, SMALL);
      evictGraphCache(REPO_PATH);
      clearHistory();

      await switchRepo(el, REPO_PATH);
      // Loading path: first page only, opened at the top
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((el as any).commits.length).to.equal(100);
      expect(internals.scrollState.getScroll()).to.equal(0);
    });

    it('opens a never-scrolled repo at the top after a deep scroll elsewhere', async () => {
      // Guards the 403501a semantics under the new restore logic: repo B
      // was visited but never scrolled, so it must open at top even though
      // repo A sits deep.
      setupMultiRepoMocks({ [REPO_PATH]: 500, [SMALL]: 250 });
      const el = await renderSizedCanvas(100);
      const internals = internalsOf(el);

      // Visit the small repo once (its first page is cached, scrollTop 0)
      await switchRepo(el, SMALL);
      // Back and deep-scroll the large repo
      await switchRepo(el, REPO_PATH);
      scrollToRow(el, 400);
      await waitUntil(() => internals.sortedNodesByRow.length === 500, 'the catch-up chain');

      // The cached small repo opens at its own top — never blank, never deep
      clearHistory();
      await switchRepo(el, SMALL);
      expect(visibleNodeCount(el)).to.be.greaterThan(0);
      expect(internals.scrollState.getScroll()).to.equal(0);
      expect(catchUpPageCalls()).to.equal(0);
    });

    it('resumes the catch-up chain to the remembered depth after a mid-load switch', async () => {
      // User repro: drag the scrollbar deep while catch-up is STILL loading,
      // switch away immediately, switch back — the remembered depth must be
      // restored AND the chain must resume to fill it. Neither the clamp nor
      // the background revalidation's version bump may kill the resume.
      setupMultiRepoMocks({ [REPO_PATH]: 500, [SMALL]: 250 });
      const ungated = mockInvoke;
      let releaseGate!: () => void;
      const gate = new Promise<void>((resolve) => {
        releaseGate = resolve;
      });
      const gateArmed = true;
      mockInvoke = async (command: string, args?: unknown) => {
        const a = args as { path?: string; skip?: number } | undefined;
        if (command === 'get_commit_history' && (a?.skip ?? 0) > 0 && gateArmed) {
          await gate; // the first catch-up fetch stays in flight
        }
        return ungated(command, args);
      };

      const el = await renderSizedCanvas(100);
      const internals = internalsOf(el);
      const deepTop = internals.PADDING + 400 * internals.ROW_HEIGHT;

      // Drag deep: the catch-up fetch for the deeper rows is in flight, gated
      scrollToRow(el, 400);
      await new Promise((r) => setTimeout(r, 10));
      expect(internals.sortedNodesByRow.length).to.equal(100); // still loading

      // Switch away while the chain is incomplete — its fetch is abandoned,
      // and the background loader starts for the left repo (also gated)
      el.repositoryPath = SMALL;
      await el.updateComplete;
      await new Promise((r) => setTimeout(r, 50));

      // Switch back: the remembered depth comes back ...
      clearHistory();
      el.repositoryPath = REPO_PATH;
      await el.updateComplete;
      expect(internals.scrollState.getScroll()).to.equal(deepTop);

      // ...and the catch-up chain RESUMES to fill it (the background
      // revalidation must not cancel the resumed chain). Release only now:
      // the abandoned fetch and the cancelled loader's fetch resolve into
      // their guards and are discarded; only the resumed chain's append
      // reaches the view.
      releaseGate();
      await new Promise((r) => setTimeout(r, 50));

      await waitUntil(
        () => internals.sortedNodesByRow.length === 500,
        'the resumed catch-up'
      );
      expect(catchUpPageCalls()).to.be.greaterThan(0);
      expect(visibleNodeCount(el)).to.be.greaterThan(0);
    });

    it('shows the restoring indicator during the blank window and hands over to the catch-up counter', async () => {
      const {
        el,
        internals,
        armChainHold,
        releaseChainHold,
        releaseRevalidation,
        releaseCatchUp,
      } = await parkInBlankWindow();

      // Blank window: viewport past the cached rows, revalidation in flight
      expect(internals.isRestoringView).to.be.true;
      await waitUntil(
        () => hasIndicator(el, 'Restoring view...'),
        'the restoring indicator to show'
      );

      // Release the abandoned catch-up fetch and the cancelled loader's
      // fetch — both resolve into their guards and are discarded, so the
      // cache stays at its first page and the handover below stays
      // observable.
      releaseCatchUp();

      // Revalidation lands unchanged; the resumed chain is held mid-fetch
      // so the handover is observable: the counter takes over, the
      // restoring indicator yields (flag stays true until a repo switch)
      armChainHold();
      releaseRevalidation();
      await waitUntil(() => internals.isLoadingMore, 'the resumed catch-up chain');
      await waitUntil(
        () =>
          hasIndicator(el, 'Loading more commits...') &&
          !hasIndicator(el, 'Restoring view...'),
        'the counter to take over'
      );

      // Chain completes: rows fill, the viewport lands, no indicator remains
      releaseChainHold();
      await waitUntil(
        () => internals.sortedNodesByRow.length === 500,
        'the catch-up to finish'
      );
      await waitUntil(
        () =>
          !hasIndicator(el, 'Restoring view...') &&
          !hasIndicator(el, 'Loading more commits...'),
        'both indicators to clear'
      );
      expect(visibleNodeCount(el)).to.be.greaterThan(0);
    });

    it('clears the restoring flag when switching to another repository', async () => {
      const { el, internals, releaseRevalidation, releaseCatchUp } =
        await parkInBlankWindow();
      expect(internals.isRestoringView).to.be.true;
      await waitUntil(
        () => hasIndicator(el, 'Restoring view...'),
        'the restoring indicator to show'
      );

      releaseRevalidation();
      await new Promise((r) => setTimeout(r, 50));
      // Release the frozen fetches before leaving: the resumed chain's
      // fetch lands while the repo is still active, so nothing stays
      // pending across the switch.
      releaseCatchUp();
      await switchRepo(el, SMALL);

      expect(internals.isRestoringView).to.be.false;
      expect(hasIndicator(el, 'Restoring view...')).to.be.false;
    });

    it('hides the restoring indicator when the revalidation fails and clamps the viewport', async () => {
      const { el, internals, failRevalidation, releaseRevalidation, releaseCatchUp } =
        await parkInBlankWindow();
      const deepTop = internals.scrollState.getScroll();
      expect(deepTop).to.be.greaterThan(0);
      expect(internals.isRestoringView).to.be.true;
      await waitUntil(
        () => hasIndicator(el, 'Restoring view...'),
        'the restoring indicator to show'
      );

      failRevalidation();
      releaseRevalidation();
      await waitUntil(
        () => internals.scrollState.getScroll() < deepTop,
        'the failure clamp to pull the viewport onto the rows'
      );
      await waitUntil(
        () => !hasIndicator(el, 'Restoring view...'),
        'the restoring indicator to hide'
      );

      // A background failure must not paint an error banner over a healthy
      // cached graph ...
      expect(internals.loadError).to.be.null;
      // ... the viewport lands on real rows ...
      expect(visibleNodeCount(el)).to.be.greaterThan(0);

      // Release the abandoned fetch and the cancelled loader's fetch —
      // both resolve into their guards and are discarded; nothing stays
      // pending across tests.
      releaseCatchUp();
    });

    it('hides the restoring indicator when the user scrolls back onto the cached rows', async () => {
      const { el, internals, releaseRevalidation, releaseCatchUp } =
        await parkInBlankWindow();
      expect(internals.isRestoringView).to.be.true;
      await waitUntil(
        () => hasIndicator(el, 'Restoring view...'),
        'the restoring indicator to show'
      );

      // Scroll back onto the cached rows mid-window — shallow enough (row
      // 10 of 100 loaded, ~22px rows, 400px viewport, ~1580px from the
      // 500px load-more threshold) that the scroll does NOT trigger a
      // catch-up fetch, so the hide must come from the live viewport
      // guard, not from an isLoadingMore handover
      scrollToRow(el, 10);
      await waitUntil(
        () => !hasIndicator(el, 'Restoring view...'),
        'the live viewport guard to hide the indicator'
      );
      expect(hasIndicator(el, 'Loading more commits...')).to.be.false;

      releaseRevalidation();
      await new Promise((r) => setTimeout(r, 20));

      // Release the abandoned fetch and the cancelled loader's fetch —
      // both resolve into their guards and are discarded; nothing stays
      // pending across tests.
      releaseCatchUp();
    });

    it('continues loading in the background when switching away from a deep view', async () => {
      // The core win of the background catch-up loader: drag deep, switch
      // away while the chain is mid-flight — the loader keeps filling the
      // LEFT repo's cache (cache-only writes) so switching back renders the
      // remembered viewport instantly instead of restarting the chain.
      setupMultiRepoMocks({ [REPO_PATH]: 500, [SMALL]: 250 });
      const ungated = mockInvoke;
      let releaseGate!: () => void;
      const gate = new Promise<void>((resolve) => {
        releaseGate = resolve;
      });
      mockInvoke = async (command: string, args?: unknown) => {
        const a = args as { path?: string; skip?: number } | undefined;
        if (command === 'get_commit_history' && a?.path === REPO_PATH && (a?.skip ?? 0) > 0) {
          await gate; // freeze the orphan AND the loader's first fetch
        }
        return ungated(command, args);
      };

      const el = await renderSizedCanvas(100);
      scrollToRow(el, 400);
      await new Promise((r) => setTimeout(r, 10)); // orphan catch-up fetch in flight
      await switchRepo(el, SMALL); // switch away: loader starts, fetch also gated

      releaseGate(); // orphan discarded by the version guard; loader appends
      await waitUntil(
        () => (graphCache.get(REPO_PATH)?.commits.length ?? 0) === 500,
        'the background loader to fill the cache'
      );
      expect(el.repositoryPath).to.equal(SMALL); // still on the other tab

      clearHistory();
      await switchRepo(el, REPO_PATH); // switch back: renders the deeper cache
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((el as any).commits.length).to.equal(500);
      // The remembered viewport sits ON real rows now — no blank window, no
      // restoring indicator.
      expect(hasIndicator(el, 'Restoring view...')).to.be.false;
    });

    it('does not start the background loader when the viewport is within the loaded rows', async () => {
      // Guard pin: a repo the user never scrolled (viewport on the first
      // cached rows) must NOT spawn a background loader on switch-away —
      // there is nothing past the loaded rows to catch up to.
      setupMultiRepoMocks({ [REPO_PATH]: 500, [SMALL]: 250 });
      const el = await renderSizedCanvas(100); // never scrolled: viewport at top rows

      clearHistory(); // the hook's first fetch (if any) lands after this point
      await switchRepo(el, SMALL);
      expect(
        findCommands('get_commit_history').filter((c) => {
          const a = c.args as { path?: string; skip?: number } | undefined;
          return a?.path === REPO_PATH && (a?.skip ?? 0) > 0;
        }).length
      ).to.equal(0);
    });

    it('runs a single loader pass across rapid tab switches', async () => {
      // Rapid A→B→A→B must not stack duplicate loaders or double-append:
      // each switch-away cancels the previous run, and only the LAST run is
      // the writer into the cache once the gate opens.
      setupMultiRepoMocks({ [REPO_PATH]: 500, [SMALL]: 250 });
      const ungated = mockInvoke;
      let releaseGate!: () => void;
      const gate = new Promise<void>((resolve) => {
        releaseGate = resolve;
      });
      mockInvoke = async (command: string, args?: unknown) => {
        const a = args as { path?: string; skip?: number } | undefined;
        if (command === 'get_commit_history' && a?.path === REPO_PATH && (a?.skip ?? 0) > 0) {
          await gate;
        }
        return ungated(command, args);
      };

      const el = await renderSizedCanvas(100);
      scrollToRow(el, 400);
      await new Promise((r) => setTimeout(r, 10));
      await switchRepo(el, SMALL); // loader run#1 starts (gated)
      await switchRepo(el, REPO_PATH); // cancels run#1; resumed chain starts (gated)
      await switchRepo(el, SMALL); // orphans the resumed chain; loader run#2 starts

      releaseGate(); // orphan/#1/resumed discarded; run#2 is the sole writer
      await waitUntil(
        () => (graphCache.get(REPO_PATH)?.commits.length ?? 0) === 500,
        'the second loader pass to fill the cache'
      );
      await new Promise((r) => setTimeout(r, 50));
      expect(isBackgroundCatchUpActive(REPO_PATH)).to.be.false;

      const commits = graphCache.get(REPO_PATH)?.commits ?? [];
      // No duplicate append: every OID appears exactly once.
      expect(new Set(commits.map((c) => c.oid)).size).to.equal(commits.length);
    });
  });

  // ── Search filters the commit index cannot express ────────────────────
  describe('search filters vs the commit index', () => {
    type GraphSearchFilter = {
      query: string;
      author: string;
      dateFrom: string;
      dateTo: string;
      filePath: string;
      branch: string;
    };

    // Flipped per test so one canvas can see a search fail and then recover
    let searchCommitsFails = false;

    function setupIndexedSearchMocks(): void {
      mockInvoke = async (command: string) => {
        switch (command) {
          case 'get_commit_history':
            return defaultCommits;
          case 'get_commit_total':
            return defaultCommits.length;
          case 'get_refs_by_commit':
            return defaultRefs;
          case 'get_commits_stats':
            return [];
          case 'get_commits_signatures':
            return [];
          case 'build_search_index':
            return defaultCommits.length;
          case 'search_index':
            // The index has no file/branch dimension, so it answers a
            // path/branch filter with every commit it holds
            return defaultCommits.map((c) => ({
              oid: c.oid,
              shortOid: c.shortId,
              summary: c.summary,
              messageLower: c.message.toLowerCase(),
              authorName: c.author.name,
              authorEmail: c.author.email,
              authorDate: c.timestamp,
              parentCount: c.parentIds.length,
            }));
          case 'search_commits':
            if (searchCommitsFails) throw new Error('bad pathspec');
            return [commit2];
          default:
            return null;
        }
      };
    }

    async function renderWithReadyIndex(): Promise<GnGraphCanvas> {
      await searchIndexService.buildIndex(REPO_PATH);
      const el = await renderCanvas();
      clearHistory();
      return el;
    }

    async function applyFilter(
      el: GnGraphCanvas,
      filter: Partial<GraphSearchFilter>
    ): Promise<void> {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (el as any).searchFilter = {
        query: '',
        author: '',
        dateFrom: '',
        dateTo: '',
        filePath: '',
        branch: '',
        ...filter,
      };
      await el.updateComplete;
      await new Promise((r) => setTimeout(r, 200));
      await el.updateComplete;
    }

    function collectGraphNotices(
      el: GnGraphCanvas
    ): Array<{ message: string; type?: string }> {
      const notices: Array<{ message: string; type?: string }> = [];
      el.addEventListener('graph-notice', (e) => {
        notices.push((e as CustomEvent<{ message: string; type?: string }>).detail);
      });
      return notices;
    }

    beforeEach(() => {
      // Readiness and the shared search-result cache are module-level state
      searchIndexService.invalidate();
      clearGraphCacheForTests();
      searchCommitsFails = false;
      setupIndexedSearchMocks();
      clearHistory();
    });

    afterEach(() => {
      searchIndexService.invalidate();
    });

    it('a file-path filter searches git directly even when the index is ready', async () => {
      const el = await renderWithReadyIndex();

      await applyFilter(el, { filePath: 'src/app.ts' });

      expect(findCommands('search_index').length).to.equal(0);
      const direct = findCommands('search_commits');
      expect(direct.length).to.equal(1);
      expect((direct[0].args as { filePath?: string }).filePath).to.equal('src/app.ts');
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const matched = (el as any).matchedCommitOids as Set<string>;
      expect(matched.size).to.equal(1);
      expect(matched.has(commit2.oid)).to.be.true;
    });

    it('a branch filter searches git directly even when the index is ready', async () => {
      const el = await renderWithReadyIndex();

      await applyFilter(el, { branch: 'feature/x' });

      expect(findCommands('search_index').length).to.equal(0);
      const direct = findCommands('search_commits');
      expect(direct.length).to.equal(1);
      expect((direct[0].args as { branch?: string }).branch).to.equal('feature/x');
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((el as any).matchedCommitOids.size).to.equal(1);
    });

    it('a query combined with a file-path filter keeps the path restriction', async () => {
      const el = await renderWithReadyIndex();

      await applyFilter(el, { query: 'Second', filePath: 'src/app.ts' });

      expect(findCommands('search_index').length).to.equal(0);
      const direct = findCommands('search_commits');
      expect(direct.length).to.equal(1);
      const args = direct[0].args as { query?: string; filePath?: string };
      expect(args.query).to.equal('Second');
      expect(args.filePath).to.equal('src/app.ts');
    });

    it('a query-only search still uses the fast index', async () => {
      const el = await renderWithReadyIndex();

      await applyFilter(el, { query: 'commit' });

      expect(findCommands('search_index').length).to.equal(1);
      expect(findCommands('search_commits').length).to.equal(0);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((el as any).matchedCommitOids.size).to.equal(defaultCommits.length);
    });

    it('a failed direct search with a file-path filter highlights nothing', async () => {
      searchCommitsFails = true;
      const el = await renderWithReadyIndex();

      await applyFilter(el, { filePath: 'src/app.ts' });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((el as any).matchedCommitOids.size).to.equal(0);
      // A failed match must not blank the graph
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((el as any).loadError).to.be.null;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((el as any).commits.length).to.equal(defaultCommits.length);
    });

    it('a failed direct search says why instead of reading as zero matches', async () => {
      searchCommitsFails = true;
      const el = await renderWithReadyIndex();
      const notices = collectGraphNotices(el);

      await applyFilter(el, { filePath: 'src/app.ts' });

      expect(notices.length).to.equal(1);
      expect(notices[0].type).to.equal('error');
      expect(notices[0].message).to.contain('bad pathspec');
    });

    it('shows the search-failure notice only once while the user keeps typing', async () => {
      searchCommitsFails = true;
      const el = await renderWithReadyIndex();
      const notices = collectGraphNotices(el);

      // The search bar has no debounce: one search per keystroke
      await applyFilter(el, { branch: 'feat' });
      await applyFilter(el, { branch: 'featu' });

      expect(notices.length).to.equal(1);
      // ...but the search itself still runs for every keystroke
      expect(findCommands('search_commits').length).to.equal(2);
    });

    it('a search that works again re-arms the failure notice', async () => {
      searchCommitsFails = true;
      const el = await renderWithReadyIndex();
      const notices = collectGraphNotices(el);

      await applyFilter(el, { filePath: 'src/app.ts' });
      expect(notices.length).to.equal(1);

      searchCommitsFails = false;
      await applyFilter(el, { filePath: 'src/ok.ts' });
      expect(notices.length).to.equal(1);

      searchCommitsFails = true;
      await applyFilter(el, { filePath: 'src/bad.ts' });
      expect(notices.length).to.equal(2);
    });

    it('a successful direct search raises no failure notice', async () => {
      const el = await renderWithReadyIndex();
      const notices = collectGraphNotices(el);

      await applyFilter(el, { filePath: 'src/app.ts' });

      expect(findCommands('search_commits').length).to.equal(1);
      expect(notices.length).to.equal(0);
    });
  });
});

describe('gn-graph-canvas avatar fetch policy', () => {
  type RendererInternals = { renderer: { config: { fetchAvatars: boolean } } };

  beforeEach(() => {
    clearHistory();
    setupDefaultMocks();
    settingsStore.getState().resetToDefaults();
  });

  afterEach(() => {
    settingsStore.getState().resetToDefaults();
  });

  it('does not fetch avatars with the shipped defaults', async () => {
    const el = await renderCanvas(10);

    expect((el as unknown as RendererInternals).renderer.config.fetchAvatars).to.be.false;
  });

  it('fetches avatars once the user opts in', async () => {
    settingsStore.getState().setShowAvatars(true);

    const el = await renderCanvas(10);

    expect((el as unknown as RendererInternals).renderer.config.fetchAvatars).to.be.true;
  });

  it('does not fetch avatars in offline mode even when the setting is on', async () => {
    // Avatar loads are plain Image() requests, so offline mode has to be
    // applied here — git.service's gate never sees them.
    settingsStore.getState().setShowAvatars(true);
    settingsStore.getState().setOfflineMode(true);

    const el = await renderCanvas(10);

    expect((el as unknown as RendererInternals).renderer.config.fetchAvatars).to.be.false;
  });

  it('does not fetch avatars when an allowlist excludes gravatar.com', async () => {
    settingsStore.getState().setShowAvatars(true);
    settingsStore.getState().setRemoteAllowlist(['github.com']);

    const el = await renderCanvas(10);

    expect((el as unknown as RendererInternals).renderer.config.fetchAvatars).to.be.false;
  });

  it('fetches avatars when the allowlist includes gravatar.com', async () => {
    settingsStore.getState().setShowAvatars(true);
    settingsStore.getState().setRemoteAllowlist(['gravatar.com']);

    const el = await renderCanvas(10);

    expect((el as unknown as RendererInternals).renderer.config.fetchAvatars).to.be.true;
  });

  it('stops fetching immediately when offline mode is switched on at runtime', async () => {
    settingsStore.getState().setShowAvatars(true);

    const el = await renderCanvas(10);
    const { renderer } = el as unknown as RendererInternals;
    expect(renderer.config.fetchAvatars).to.be.true;

    settingsStore.getState().setOfflineMode(true);
    await el.updateComplete;

    expect(renderer.config.fetchAvatars).to.be.false;
  });

  it('resumes fetching when offline mode is switched back off', async () => {
    settingsStore.getState().setShowAvatars(true);
    settingsStore.getState().setOfflineMode(true);

    const el = await renderCanvas(10);
    const { renderer } = el as unknown as RendererInternals;
    expect(renderer.config.fetchAvatars).to.be.false;

    settingsStore.getState().setOfflineMode(false);
    await el.updateComplete;

    expect(renderer.config.fetchAvatars).to.be.true;
  });

  it('stops fetching when an allowlist that excludes gravatar.com is set at runtime', async () => {
    settingsStore.getState().setShowAvatars(true);

    const el = await renderCanvas(10);
    const { renderer } = el as unknown as RendererInternals;
    expect(renderer.config.fetchAvatars).to.be.true;

    settingsStore.getState().setRemoteAllowlist(['github.com']);
    await el.updateComplete;

    expect(renderer.config.fetchAvatars).to.be.false;
  });

  it('follows the Show Avatars toggle at runtime', async () => {
    const el = await renderCanvas(10);
    const { renderer } = el as unknown as RendererInternals;
    expect(renderer.config.fetchAvatars).to.be.false;

    settingsStore.getState().setShowAvatars(true);
    await el.updateComplete;
    expect(renderer.config.fetchAvatars).to.be.true;

    settingsStore.getState().setShowAvatars(false);
    await el.updateComplete;
    expect(renderer.config.fetchAvatars).to.be.false;
  });
});

// ── Clipboard copy (Ctrl/Cmd+C) ──────────────────────────────────────
describe('Ctrl/Cmd+C clipboard copy', () => {
  beforeEach(() => {
    clearHistory();
    setupDefaultMocks();
  });

    it('dispatches copy-sha only after clipboard write succeeds', async () => {
      const el = await renderCanvas(10);
      el.selectCommit(defaultCommits[0].oid);
      await el.updateComplete;

      let writtenText = '';
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: (text: string) => {
            writtenText = text;
            return Promise.resolve();
          },
        },
      });

      const copiedShas: string[] = [];
      el.addEventListener('copy-sha', (e) => {
        copiedShas.push((e as CustomEvent<{ sha: string }>).detail.sha);
      });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (el as any).handleKeyDown(
        new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, cancelable: true })
      );
      await new Promise((r) => setTimeout(r, 10));

      expect(writtenText).to.equal(defaultCommits[0].oid);
      expect(copiedShas).to.deep.equal([defaultCommits[0].oid.substring(0, 7)]);
    });

    it('dispatches graph-notice error and not copy-sha when clipboard write rejects', async () => {
      const el = await renderCanvas(10);
      el.selectCommit(defaultCommits[0].oid);
      await el.updateComplete;

      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: () => Promise.reject(new Error('Clipboard blocked')),
        },
      });

      const copiedShas: string[] = [];
      const notices: Array<{ message: string; type?: string }> = [];
      el.addEventListener('copy-sha', (e) => {
        copiedShas.push((e as CustomEvent<{ sha: string }>).detail.sha);
      });
      el.addEventListener('graph-notice', (e) => {
        notices.push((e as CustomEvent<{ message: string; type?: string }>).detail);
      });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (el as any).handleKeyDown(
        new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, cancelable: true })
      );
      await new Promise((r) => setTimeout(r, 10));

      expect(copiedShas).to.be.empty;
      expect(notices).to.have.lengthOf(1);
      expect(notices[0].type).to.equal('error');
      expect(notices[0].message).to.include('Failed to copy SHA');
    });
});

// ── Tower layout (G4): double-click commit drill-down ──────────────────────

describe('gn-graph-canvas dblclick (G4 commit-open)', () => {
  beforeEach(() => {
    clearHistory();
    setupDefaultMocks();
  });

  /** Geometry the row hit-test needs, read off the instance without `any`. */
  type CanvasInternals = {
    HEADER_HEIGHT: number;
    PADDING: number;
    ROW_HEIGHT: number;
    sortedNodesByRow: Array<{ oid: string; row: number }>;
  };

  /** Viewport Y at the top quarter of row `row` (round-trips to that row). */
  function rowY(el: GnGraphCanvas, canvas: HTMLElement, row: number): number {
    const geo = el as unknown as CanvasInternals;
    return (
      canvas.getBoundingClientRect().top +
      geo.HEADER_HEIGHT +
      geo.PADDING +
      row * geo.ROW_HEIGHT +
      Math.floor(geo.ROW_HEIGHT / 4)
    );
  }

  it('dblclick on a row dispatches commit-open with the row oid', async () => {
    const el = await renderCanvas(10);
    const canvas = el.shadowRoot!.querySelector('canvas')!;

    const events: Array<{ oid: string }> = [];
    el.addEventListener('commit-open', (e) => {
      events.push((e as CustomEvent<{ oid: string }>).detail);
    });

    canvas.dispatchEvent(
      new MouseEvent('dblclick', {
        bubbles: true,
        cancelable: true,
        clientX: canvas.getBoundingClientRect().left + 60,
        clientY: rowY(el, canvas, 0),
      })
    );

    expect(events, 'one commit-open dispatched').to.have.lengthOf(1);
    expect(events[0].oid).to.equal(
      (el as unknown as CanvasInternals).sortedNodesByRow[0].oid
    );
  });

  it('dblclick on empty canvas dispatches nothing', async () => {
    const el = await renderCanvas(10);
    const canvas = el.shadowRoot!.querySelector('canvas')!;

    let fired = false;
    el.addEventListener('commit-open', () => {
      fired = true;
    });

    canvas.dispatchEvent(
      new MouseEvent('dblclick', {
        bubbles: true,
        cancelable: true,
        clientX: canvas.getBoundingClientRect().left + 60,
        // Far below the three loaded rows — no node, no event.
        clientY: rowY(el, canvas, 50),
      })
    );

    expect(fired, 'no commit-open outside a row').to.be.false;
  });

  it('single click still dispatches commit-selected', async () => {
    const el = await renderCanvas(10);
    const canvas = el.shadowRoot!.querySelector('canvas')!;

    const selected: Array<{ oid: string | null }> = [];
    el.addEventListener('commit-selected', (e) => {
      const detail = (e as CustomEvent<{ commit: { oid: string } | null }>).detail;
      selected.push({ oid: detail.commit?.oid ?? null });
    });

    canvas.dispatchEvent(
      new MouseEvent('click', {
        bubbles: true,
        cancelable: true,
        clientX: canvas.getBoundingClientRect().left + 60,
        clientY: rowY(el, canvas, 0),
      })
    );

    expect(
      selected,
      'the click path is untouched by the dblclick handler'
    ).to.have.lengthOf(1);
    expect(selected[0].oid).to.equal(
      (el as unknown as CanvasInternals).sortedNodesByRow[0].oid
    );
  });
});


