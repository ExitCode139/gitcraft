/**
 * Center-pane mode (S4b-1): the left panel's History / Working Copy switch
 * drives `.center-panel.center-wc`, which hides the graph, dock, and right
 * aside (display:none, never unmounted) in favour of the working-copy view.
 *
 * Tower-focus layout ruling (2026-12-13): the startup landing is ALWAYS the
 * working-copy (review + commit) workspace. The stored mode is ignored at
 * startup — a user who once visited History must not be stranded in the graph
 * view on every subsequent launch. In-session mode switching still works and
 * still persists, but only the startup landing is pinned.
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
type MockInvoke = (command: string, args?: unknown) => Promise<unknown>;

let cbId = 0;
/** Command-name ledger: the refresh-wiring test asserts on get_status landing. */
const invokeCalls: string[] = [];
const mockInvoke: MockInvoke = (command: string) => {
  invokeCalls.push(command);
  // G4 drill-down file click needs a real file list; see commitFilesOverride.
  if (command === 'get_commit_files' && commitFilesOverride) {
    return Promise.resolve(commitFilesOverride);
  }
  return Promise.resolve(null);
};

(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: unknown) => mockInvoke(command, args),
  transformCallback: () => cbId++,
};

// ── Imports (after Tauri mock) ─────────────────────────────────────────────
import { expect, fixture, html } from '@open-wc/testing';
import type { AppShell } from '../ui/chrome/ui-shell.ts';
import '../ui/chrome/ui-shell.ts';
import type { CommitFileEntry } from '../types/git.types.ts';
import { uiStore, repositoryStore } from '../stores/index.ts';
import { searchIndexService } from '../services/search-index.service.ts';
import { clearAllCaches } from '../services/cache.service.ts';

const MODE_KEY = 'gitcraft-center-mode';

/* eslint-disable @typescript-eslint/no-explicit-any */

function mockRepo(path: string, name: string) {
  return {
    path,
    name,
    isValid: true,
    isBare: false,
    headRef: 'main',
    detachedHeadOid: null,
    state: 'clean' as const,
    isShallow: false,
    isPartialClone: false,
    cloneFilter: null,
  };
}

/**
 * Per-test fixture for get_commit_files (G4 drill-down file click). Null =
 * the default null-mock behavior; only tests that need the detail view's
 * file list set this, and beforeEach resets it.
 */
let commitFilesOverride: CommitFileEntry[] | null = null;

async function mountShell(): Promise<AppShell> {
  const el = await fixture<AppShell>(html`<ui-shell></ui-shell>`);
  // The main layout only renders with an active repository (same guard the
  // multi-repo suite drives directly), so seed one before asserting.
  (el as any).activeRepository = { repository: mockRepo('/repo/active', 'active') };
  // Let connectedCallback's initial pass (store subscriptions, any deferred
  // renders) settle so the asserted state reflects a steady shell.
  await new Promise((r) => setTimeout(r, 50));
  await el.updateComplete;
  return el;
}

describe('app-shell center-pane mode', () => {
  beforeEach(() => {
    localStorage.clear();
    uiStore.setState({ toasts: [] });
    repositoryStore.getState().reset();
    searchIndexService.invalidate();
    clearAllCaches();
    invokeCalls.length = 0;
    commitFilesOverride = null;
  });

  it('renders the working-copy pane by default (no stored mode)', async () => {
    const el = await mountShell();
    const center = el.shadowRoot!.querySelector('.center-panel');
    expect(center).to.exist;
    expect(
      center!.classList.contains('center-wc'),
      'default landing is working-copy'
    ).to.be.true;
    const graphArea = el.shadowRoot!.querySelector('.graph-area') as HTMLElement;
    expect(graphArea, 'graph area stays mounted').to.exist;
    expect(getComputedStyle(graphArea).display, 'graph hidden in default wc').to.equal(
      'none'
    );
  });

  it('clamps a corrupt stored mode to working-copy', async () => {
    localStorage.setItem(MODE_KEY, 'banana');
    const el = await mountShell();
    expect((el as any).centerMode, 'centerMode clamped').to.equal('working-copy');
  });

  // Tower-focus layout ruling: the app must ALWAYS land on the working-copy
  // (review + commit) workspace at startup. The center mode is no longer
  // restored from localStorage — a user who once visited History must not be
  // stranded in the graph view on every subsequent launch. In-session mode
  // switching still works; only the startup landing is pinned.
  it('always lands on working-copy at startup even when another mode is stored', async () => {
    localStorage.setItem(MODE_KEY, 'graph');
    const el = await mountShell();
    expect(
      (el as any).centerMode,
      'startup mode forced to working-copy regardless of stored value'
    ).to.equal('working-copy');
    const center = el.shadowRoot!.querySelector('.center-panel');
    expect(
      center!.classList.contains('center-wc'),
      'working-copy pane is the active one'
    ).to.be.true;
  });

  it('always lands on working-copy at startup from any stored mode', async () => {
    for (const stored of ['graph', 'stashes', 'pull-requests']) {
      localStorage.clear();
      localStorage.setItem(MODE_KEY, stored);
      const el = await mountShell();
      expect(
        (el as any).centerMode,
        `stored '${stored}' must not override the working-copy landing`
      ).to.equal('working-copy');
    }
  });

  it('hides the graph pane when the stored mode is working-copy', async () => {
    localStorage.setItem(MODE_KEY, 'working-copy');
    const el = await mountShell();
    const center = el.shadowRoot!.querySelector('.center-panel');
    expect(center!.classList.contains('center-wc')).to.be.true;
    const graphArea = el.shadowRoot!.querySelector('.graph-area') as HTMLElement;
    expect(graphArea, 'graph area stays mounted').to.exist;
    expect(getComputedStyle(graphArea).display).to.equal('none');
  });

  // Graph lane removal (2026-12-14): the lane graph is gone entirely, so
  // ui-commit-list is ALWAYS a pure commit list (Tower-style) — the
  // showGraphLanes toggle no longer exists.
  it('graph canvas has no showGraphLanes toggle (lane graph removed)', async () => {
    const el = await mountShell();
    const canvas = el.shadowRoot!.querySelector('ui-commit-list') as unknown as Record<
      string,
      unknown
    >;
    expect(canvas, 'graph canvas mounted').to.exist;
    expect(canvas.showGraphLanes, 'showGraphLanes toggle removed').to.be.undefined;
  });

  // ── Task 9 (S4b-5): refresh wiring ───────────────────────────────────────

  it('center-wc keeps ui-commit-list mounted under a display:none ancestor', async () => {
    localStorage.setItem(MODE_KEY, 'working-copy');
    const el = await mountShell();
    const canvas = el.shadowRoot!.querySelector('ui-commit-list');
    expect(canvas, 'graph canvas stays mounted in wc mode').to.exist;
    const graphArea = el.shadowRoot!.querySelector('.graph-area') as HTMLElement;
    expect(getComputedStyle(graphArea).display).to.equal('none');
  });

  it('wc-committed triggers a status re-read (get_status lands)', async () => {
    localStorage.setItem(MODE_KEY, 'working-copy');
    const el = await mountShell();
    // The wc view's own initial load already ran; start from a clean ledger.
    invokeCalls.length = 0;

    window.dispatchEvent(new CustomEvent('wc-committed'));
    // refreshWorkingTreeState debounces 300ms before dispatching
    // status-refresh; give the chain generous room to land.
    await new Promise((r) => setTimeout(r, 600));
    await el.updateComplete;

    expect(invokeCalls, 'get_status invoked after wc-committed').to.include(
      'get_status'
    );
  });

  it('mode round-trip adds no open_repository invoke', async () => {
    const el = await mountShell();
    const opensBefore = invokeCalls.filter((c) => c === 'open_repository').length;

    // Drive the same path the left panel's switch uses: announce mode-change
    // on the shell (handleModeChange owns the state flip + persistence).
    (el as any).handleModeChange(
      new CustomEvent('mode-change', { detail: 'working-copy' })
    );
    await el.updateComplete;
    (el as any).handleModeChange(
      new CustomEvent('mode-change', { detail: 'graph' })
    );
    await el.updateComplete;
    await new Promise((r) => setTimeout(r, 50));

    const opensAfter = invokeCalls.filter((c) => c === 'open_repository').length;
    expect(opensAfter, 'no re-open on mode round-trip').to.equal(opensBefore);
  });

  // ── P1-S5 Task 2: four-mode center pane (S5a) ───────────────────────────

  it('clamps a bogus persisted mode to working-copy (four-value whitelist)', async () => {
    localStorage.setItem(MODE_KEY, 'bogus');
    const el = await mountShell();
    expect((el as any).centerMode, 'centerMode clamped').to.equal('working-copy');
  });

  it('ignores an invalid mode-change detail', async () => {
    const el = await mountShell();
    (el as any).handleModeChange(
      new CustomEvent('mode-change', { detail: 'bogus' })
    );
    await el.updateComplete;
    expect((el as any).centerMode, 'mode unchanged').to.equal('working-copy');
    expect(
      localStorage.getItem(MODE_KEY) === 'bogus',
      'invalid mode not persisted'
    ).to.be.false;
  });

  it('stashes mode mounts the stash host and hides the graph', async () => {
    const el = await mountShell();
    (el as any).handleModeChange(
      new CustomEvent('mode-change', { detail: 'stashes' })
    );
    await el.updateComplete;

    const center = el.shadowRoot!.querySelector('.center-panel') as HTMLElement;
    expect(
      center.classList.contains('center-hidden-graph'),
      'hidden-graph class in stashes mode'
    ).to.be.true;
    const graphArea = el.shadowRoot!.querySelector('.graph-area') as HTMLElement;
    expect(graphArea, 'graph area stays mounted').to.exist;
    expect(getComputedStyle(graphArea).display, 'graph hidden').to.equal('none');

    const stashHost = el.shadowRoot!.querySelector('ui-stash-list');
    expect(stashHost, 'stash host mounted').to.exist;
    expect((stashHost as any).repositoryPath).to.equal('/repo/active');
  });

  it('pull-requests mode mounts the PR host with the lazy-load trigger set', async () => {
    const el = await mountShell();
    (el as any).handleModeChange(
      new CustomEvent('mode-change', { detail: 'pull-requests' })
    );
    await el.updateComplete;

    const prHost = el.shadowRoot!.querySelector('ui-pr-list');
    expect(prHost, 'PR host mounted').to.exist;
    expect((prHost as any).expanded, 'expanded lazy-load trigger').to.be.true;
    expect((prHost as any).repositoryPath).to.equal('/repo/active');
  });

  // P3-d R1: the rebase banner carries the way back to the todo list. The
  // conflict guard lives in the dialog (it reads get_rebase_state), so the
  // button itself renders for every rebase state.
  it('the rebase banner offers Manage Todo, which opens the dialog in resume mode', async () => {
    const el = await mountShell();
    // Seed the repo through the store too: the tab-close sweep dismisses any
    // repo-scoped dialog pinned to a repo that is not in openRepositories,
    // and openInProgress pins exactly this path.
    const repo = { ...mockRepo('/repo/active', 'active'), state: 'rebase-interactive' };
    repositoryStore.getState().addRepository(repo as any);
    repositoryStore.getState().setActiveByPath('/repo/active');
    (el as any).activeRepository = { repository: repo };
    await el.updateComplete;

    const button = el.shadowRoot!.querySelector('.manage-todo-btn');
    expect(button, 'the banner carries the todo entry').to.exist;
    expect(button!.textContent, 'spelled like the dialog mode').to.contain('Todo');

    button!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await el.updateComplete;
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;

    const dialog = el.shadowRoot!.querySelector('ui-interactive-rebase-dialog') as any;
    expect(dialog, 'the dialog exists').to.exist;
    expect(
      dialog.shadowRoot!.querySelector('ui-modal')?.open,
      'it opened in resume mode',
    ).to.equal(true);
  });

  it('a clean repository shows no todo button', async () => {
    const el = await mountShell();
    expect(el.shadowRoot!.querySelector('.manage-todo-btn'), 'no banner, no button').to.equal(null);
  });

  // ── P3-c: list → detail drill-down inside the pull-requests mode ────────
  const PR_ROW = {
    key: 'github-7',
    number: 7,
    title: 'A pull request',
    author: 'octocat',
    url: 'https://github.com/octo/gitcraft/pull/7',
    sourceBranch: 'feature/x',
    targetBranch: 'main',
    draft: false,
    status: null,
  };

  it('a pr-detail-request from the list swaps in the detail; back returns', async () => {
    const el = await mountShell();
    (el as any).handleModeChange(
      new CustomEvent('mode-change', { detail: 'pull-requests' })
    );
    await el.updateComplete;

    const prHost = el.shadowRoot!.querySelector('ui-pr-list')!;
    prHost.dispatchEvent(
      new CustomEvent('pr-detail-request', {
        detail: { pr: PR_ROW },
        bubbles: true,
        composed: true,
      })
    );
    await el.updateComplete;

    const detail = el.shadowRoot!.querySelector('ui-pr-detail') as any;
    expect(detail, 'the detail mounted').to.exist;
    expect(detail.pullRequest).to.include({ number: 7 });
    expect(detail.repositoryPath, 'pinned to the active repo').to.equal('/repo/active');
    expect(
      el.shadowRoot!.querySelector('ui-pr-list'),
      'the list unmounted while the detail is open',
    ).to.equal(null);

    detail.dispatchEvent(
      new CustomEvent('pr-detail-back', { bubbles: true, composed: true })
    );
    await el.updateComplete;

    expect(el.shadowRoot!.querySelector('ui-pr-detail'), 'the detail left').to.equal(null);
    expect(el.shadowRoot!.querySelector('ui-pr-list'), 'the list is back').to.exist;
  });

  it('a mode switch leaves the PR drill-down', async () => {
    const el = await mountShell();
    (el as any).handleModeChange(
      new CustomEvent('mode-change', { detail: 'pull-requests' })
    );
    await el.updateComplete;
    el.shadowRoot!
      .querySelector('ui-pr-list')!
      .dispatchEvent(
        new CustomEvent('pr-detail-request', {
          detail: { pr: PR_ROW },
          bubbles: true,
          composed: true,
        })
      );
    await el.updateComplete;
    expect(el.shadowRoot!.querySelector('ui-pr-detail'), 'drilled in').to.exist;

    (el as any).handleModeChange(
      new CustomEvent('mode-change', { detail: 'stashes' })
    );
    await el.updateComplete;
    expect(
      el.shadowRoot!.querySelector('ui-pr-detail'),
      'the drill-down cleared with the mode',
    ).to.equal(null);

    // Coming back lands on the list, not the stale detail.
    (el as any).handleModeChange(
      new CustomEvent('mode-change', { detail: 'pull-requests' })
    );
    await el.updateComplete;
    expect(el.shadowRoot!.querySelector('ui-pr-list'), 'the list on return').to.exist;
    expect(el.shadowRoot!.querySelector('ui-pr-detail'), 'no stale detail').to.equal(null);
  });

  // Tower layout (G3): the tags CENTER mode is retired — 'tags' is no longer
  // a valid mode, so a mode-change announcement carrying it is rejected
  // (handleModeChange's CENTER_MODE_SET guard) and nothing changes. The tag
  // list now lives in the sidebar's Tags tree child.
  it("mode-change 'tags' is a no-op", async () => {
    const el = await mountShell();
    const opensBefore = invokeCalls.filter((c) => c === 'open_repository').length;

    (el as any).handleModeChange(
      new CustomEvent('mode-change', { detail: 'tags' })
    );
    await el.updateComplete;
    await new Promise((r) => setTimeout(r, 50));

    expect((el as any).centerMode, 'still on the working-copy landing').to.equal(
      'working-copy'
    );
    const opensAfter = invokeCalls.filter((c) => c === 'open_repository').length;
    expect(opensAfter, 'a rejected mode re-opens nothing').to.equal(opensBefore);
    const center = el.shadowRoot!.querySelector('.center-panel') as HTMLElement;
    expect(
      center.querySelector('ui-tag-list') === null,
      'the center hosts no tag list (the sidebar hosts its own copy now)'
    ).to.be.true;
  });

  // The sidebar's tag list follows the ACTIVE repository — driven through the
  // store, because the clear/repin behavior rides the store subscription.
  it('sidebar tag list follows the active repository on a tab switch', async () => {
    const el = await mountShell();
    repositoryStore.getState().addRepository(mockRepo('/repo/other', 'other') as any);
    repositoryStore.getState().setActiveByPath('/repo/other');
    await el.updateComplete;
    await new Promise((r) => setTimeout(r, 50));

    const leftPanel = el.shadowRoot!.querySelector('ui-sidebar')!;
    const tagList = leftPanel.shadowRoot!.querySelector('ui-tag-list') as any;
    expect(tagList, 'tag list mounted in the sidebar').to.exist;
    expect(tagList.repositoryPath, 'repinned to the new repo').to.equal('/repo/other');
  });

  // ── Tower layout (G3): sidebar ref filtering ─────────────────────────────

  // branch-selected raised on the left-panel host (the aside owns the
  // binding; events dispatched on the shell element never reach it).
  function selectBranch(el: AppShell, name: string, oid: string, isRemote = false): void {
    el.shadowRoot!.querySelector('ui-sidebar')!.dispatchEvent(
      new CustomEvent('branch-selected', {
        detail: {
          branch: {
            name,
            shorthand: name,
            isHead: false,
            isRemote,
            upstream: null,
            targetOid: oid,
            isStale: false,
          },
        },
        bubbles: true,
        composed: true,
      })
    );
  }

  async function settleShell(el: AppShell): Promise<void> {
    await el.updateComplete;
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;
  }

  it('tag-selected from the sidebar filters history', async () => {
    const el = await mountShell();
    el.shadowRoot!.querySelector('ui-sidebar')!.dispatchEvent(
      new CustomEvent('tag-selected', {
        detail: {
          tag: { name: 'v1.0', targetOid: 'abc123def456', message: null, tagger: null, isAnnotated: false },
        },
        bubbles: true,
        composed: true,
      })
    );
    await settleShell(el);

    const chip = el.shadowRoot!.querySelector('.ref-filter-chip');
    expect(chip, 'the filter chip shows the tag').to.exist;
    expect(chip!.textContent).to.include('History: v1.0');
    const center = el.shadowRoot!.querySelector('.center-panel');
    expect(
      center!.classList.contains('center-hidden-graph'),
      'the graph becomes the visible pane'
    ).to.be.false;
    const canvas = el.shadowRoot!.querySelector('ui-commit-list') as any;
    expect(canvas.refFilter).to.deep.equal({
      refType: 'tag',
      name: 'v1.0',
      oid: 'abc123def456',
    });
    const dock = el.shadowRoot!.querySelector('ui-right-pane') as any;
    // Tower-focus ruling (user, 2026-12-16): history mode shows ONLY history.
    // A ref filter leaves nothing selected, so the dock must NOT keep the
    // working-copy list — it shows the commit prompt instead.
    expect(dock.mode, 'graph mode with nothing selected shows the commit prompt').to.equal(
      'empty'
    );
  });

  it('branch-selected filters instead of scrolling', async () => {
    const el = await mountShell();
    selectBranch(el, 'feature', 'aaa123def456');
    await settleShell(el);

    const chip = el.shadowRoot!.querySelector('.ref-filter-chip');
    expect(chip, 'the chip names the branch').to.exist;
    expect(chip!.textContent).to.include('History: feature');
    let canvas = el.shadowRoot!.querySelector('ui-commit-list') as any;
    expect(canvas.refFilter.refType, 'a local branch filters localBranch').to.equal(
      'localBranch'
    );
    expect(canvas.refFilter.name).to.equal('feature');

    // A remote branch filters remoteBranch — the ref TYPES differ so the
    // canvas walk can tell them apart later.
    selectBranch(el, 'origin/main', 'bbb123def456', true);
    await settleShell(el);
    canvas = el.shadowRoot!.querySelector('ui-commit-list') as any;
    expect(canvas.refFilter.refType).to.equal('remoteBranch');
    expect(canvas.refFilter.name).to.equal('origin/main');
  });

  it('chip clear button restores the full list', async () => {
    const el = await mountShell();
    selectBranch(el, 'feature', 'aaa123def456');
    await settleShell(el);

    const clearBtn = el.shadowRoot!.querySelector(
      '.ref-filter-chip-clear'
    ) as HTMLButtonElement;
    expect(clearBtn, 'the chip carries a clear button').to.exist;
    expect(clearBtn.getAttribute('aria-label')).to.equal('Clear ref filter');
    clearBtn.click();
    await settleShell(el);

    expect(
      el.shadowRoot!.querySelector('.ref-filter-chip') === null,
      'the chip is gone'
    ).to.be.true;
    const canvas = el.shadowRoot!.querySelector('ui-commit-list') as any;
    expect(canvas.refFilter, 'the canvas filter is cleared').to.equal(null);
  });

  it('History node click clears the filter', async () => {
    const el = await mountShell();
    // The left panel renders its tree from repositoryStore (reset in
    // beforeEach) — seed it so the History header exists to click. The path
    // matches mountShell's direct assignment, so the store subscription sees
    // no repo change and clears nothing.
    repositoryStore.getState().addRepository(mockRepo('/repo/active', 'active') as any);
    repositoryStore.getState().setActiveByPath('/repo/active');
    await el.updateComplete;
    await new Promise((r) => setTimeout(r, 50));

    selectBranch(el, 'feature', 'aaa123def456');
    await settleShell(el);
    expect(
      el.shadowRoot!.querySelector('.ref-filter-chip'),
      'the filter is active before the click'
    ).to.exist;

    const leftPanel = el.shadowRoot!.querySelector('ui-sidebar')!;
    // Tower rewrite Task 8: the old panel's history tree-header is the
    // sidebar's History mode row.
    const historyHeader = leftPanel.shadowRoot!.querySelector(
      '[data-view=\'history\']'
    ) as HTMLElement;
    expect(historyHeader, 'History header rendered').to.exist;
    historyHeader.click();
    await settleShell(el);

    expect(
      el.shadowRoot!.querySelector('.ref-filter-chip') === null,
      'clicking History resets the filter'
    ).to.be.true;
  });

  it('ref filter persists across mode switches', async () => {
    const el = await mountShell();
    selectBranch(el, 'feature', 'aaa123def456');
    await settleShell(el);

    (el as any).handleModeChange(
      new CustomEvent('mode-change', { detail: 'working-copy' })
    );
    await settleShell(el);
    (el as any).handleModeChange(
      new CustomEvent('mode-change', { detail: 'graph' })
    );
    await settleShell(el);

    const chip = el.shadowRoot!.querySelector('.ref-filter-chip');
    expect(chip, 'the chip survives the round-trip').to.exist;
    expect(chip!.textContent).to.include('History: feature');
    const canvas = el.shadowRoot!.querySelector('ui-commit-list') as any;
    expect(canvas.refFilter.name, 'the filter binding is unchanged').to.equal('feature');
  });

  it('branch with an unloaded tip toasts and shows an empty list', async () => {
    const el = await mountShell();
    selectBranch(el, 'ancient', 'deadbeefdeadbeef');
    await settleShell(el);

    const toast = uiStore
      .getState()
      .toasts.find((t) => t.message.includes('older than the loaded history'));
    expect(toast, 'the older-than toast fires').to.exist;
    expect(toast!.type).to.equal('info');

    const canvas = el.shadowRoot!.querySelector('ui-commit-list') as any;
    expect(
      canvas.hasLoadedCommit('deadbeefdeadbeef'),
      'the tip is outside the loaded window — nothing to narrow to'
    ).to.be.false;
    expect(
      el.shadowRoot!.querySelector('.ref-filter-chip'),
      'the chip still shows so the user can clear it'
    ).to.exist;
  });

  // Task-2 integration: revealing while a filter is active must clear the
  // filter FIRST and let the canvas re-layout before selecting (Review Focus
  // #3). The canvas cannot load real commits under the null mock, so the
  // reveal itself is captured with a stub — the same pattern as the
  // tag-selected test; what this pins is the clear-before-select ORDERING.
  it('reveal-in-history clears an active filter', async () => {
    const el = await mountShell();
    selectBranch(el, 'feature', 'aaa123def456');
    await settleShell(el);

    let revealed: unknown = 'not-called';
    (el as any).revealCommitInGraph = (oid: string) => { revealed = oid; };

    el.shadowRoot!.querySelector('ui-sidebar')!.dispatchEvent(
      new CustomEvent('reveal-in-history', {
        detail: { refType: 'branch', refName: 'main', oid: 'bbb123def456' },
        bubbles: true,
        composed: true,
      })
    );
    await settleShell(el);

    expect(
      el.shadowRoot!.querySelector('.ref-filter-chip') === null,
      'the active filter is cleared by the reveal'
    ).to.be.true;
    expect(revealed, 'the reveal still runs with the ref oid').to.equal('bbb123def456');
  });

  it('stash host follows the active repository path on a tab switch', async () => {
    const el = await mountShell();
    (el as any).handleModeChange(
      new CustomEvent('mode-change', { detail: 'stashes' })
    );
    await el.updateComplete;

    (el as any).activeRepository = { repository: mockRepo('/repo/other', 'other') };
    await el.updateComplete;

    const stashHost = el.shadowRoot!.querySelector('ui-stash-list') as any;
    expect(stashHost, 'stash host still mounted').to.exist;
    expect(stashHost.repositoryPath, 'host repinned to new repo').to.equal(
      '/repo/other'
    );
  });

  it('stashes round-trip adds no open_repository invoke', async () => {
    const el = await mountShell();
    const opensBefore = invokeCalls.filter((c) => c === 'open_repository').length;

    (el as any).handleModeChange(
      new CustomEvent('mode-change', { detail: 'stashes' })
    );
    await el.updateComplete;
    (el as any).handleModeChange(
      new CustomEvent('mode-change', { detail: 'graph' })
    );
    await el.updateComplete;
    await new Promise((r) => setTimeout(r, 50));

    const opensAfter = invokeCalls.filter((c) => c === 'open_repository').length;
    expect(opensAfter, 'no re-open on stashes round-trip').to.equal(opensBefore);
  });

  // ── Tower Focus: detail dock as a full-height right column ───────────────

  it('dock is a direct child of .main-content, not of .center-panel', async () => {
    const el = await mountShell();
    (el as any).handleModeChange(
      new CustomEvent('mode-change', { detail: 'graph' })
    );
    await el.updateComplete;
    expect(
      el.shadowRoot!.querySelector('.main-content > ui-right-pane'),
      'dock sits beside the center panel'
    ).to.exist;
    // Boolean form on purpose: a failing `.to.be.null` with a DOM element as
    // the actual value hangs the test browser during chai serialization.
    expect(
      el.shadowRoot!.querySelector('.center-panel > ui-right-pane') === null,
      'dock no longer lives inside the center panel'
    ).to.be.true;
  });

  // Tower layout (G1, 2026-12-14): the dock is visible in EVERY center mode;
  // display:none exists only as the detailDockVisible escape hatch.
  it('dock visible in working-copy mode', async () => {
    const el = await mountShell(); // default landing is working-copy
    const dock = el.shadowRoot!.querySelector('ui-right-pane') as HTMLElement;
    expect(dock, 'dock stays mounted (never unmounted)').to.exist;
    expect(getComputedStyle(dock).display, 'visible in wc mode').to.not.equal('none');
  });

  it('dock visible in graph mode', async () => {
    const el = await mountShell();
    (el as any).handleModeChange(
      new CustomEvent('mode-change', { detail: 'graph' })
    );
    await el.updateComplete;
    const dock = el.shadowRoot!.querySelector('ui-right-pane') as HTMLElement;
    expect(getComputedStyle(dock).display, 'visible in graph mode').to.not.equal(
      'none'
    );
  });

  // Review Focus 2 (G1) names wc/stashes/PR explicitly — pin all three
  // non-graph modes, not just the default landing.
  it('dock visible in stashes mode', async () => {
    const el = await mountShell();
    (el as any).handleModeChange(
      new CustomEvent('mode-change', { detail: 'stashes' })
    );
    await el.updateComplete;
    const dock = el.shadowRoot!.querySelector('ui-right-pane') as HTMLElement;
    expect(dock, 'dock stays mounted (never unmounted)').to.exist;
    expect(getComputedStyle(dock).display, 'visible in stashes mode').to.not.equal(
      'none'
    );
  });

  it('dock visible in pull-requests mode', async () => {
    const el = await mountShell();
    (el as any).handleModeChange(
      new CustomEvent('mode-change', { detail: 'pull-requests' })
    );
    await el.updateComplete;
    const dock = el.shadowRoot!.querySelector('ui-right-pane') as HTMLElement;
    expect(dock, 'dock stays mounted (never unmounted)').to.exist;
    expect(
      getComputedStyle(dock).display,
      'visible in pull-requests mode'
    ).to.not.equal('none');
  });

  it('dock yields under horizontal pressure instead of being clipped', async () => {
    // Review ruling (width budget): the dock is the rightmost flex-shrink:0
    // column; without an explicit shrink allowance a too-narrow window clips
    // its right edge. It must yield like the left panel does, stopping at its
    // 240px floor. G1 makes the dock visible in every mode, so the budget is
    // pinned in graph AND working-copy.
    const el = await mountShell();
    for (const mode of ['graph', 'working-copy']) {
      (el as any).handleModeChange(
        new CustomEvent('mode-change', { detail: mode })
      );
      await el.updateComplete;
      const dock = el.shadowRoot!.querySelector('ui-right-pane') as HTMLElement;
      expect(getComputedStyle(dock).flexShrink, `dock can shrink (${mode})`).to.equal('1');
      expect(getComputedStyle(dock).minWidth, `yielding stops at the floor (${mode})`).to.equal(
        '240px'
      );
    }
  });

  // ── Tower layout (G1): dock content rules ────────────────────────────────

  it('dock shows the empty-state prompt in working-copy mode with no selection', async () => {
    const el = await mountShell();
    const dock = el.shadowRoot!.querySelector('ui-right-pane') as unknown as {
      mode: string;
      shadowRoot: ShadowRoot | null;
    };
    expect(dock.mode, 'empty mode drives the prompt').to.equal('empty');
    expect(
      dock.shadowRoot!.textContent,
      'prompt copy is pinned'
    ).to.include('Select a commit to see its details');
  });

  // Tower-focus ruling (user, 2026-12-16): "查看 history 就只查看 history" —
  // history mode shows ONLY history. The G1 behavior (graph mode keeps the
  // working-copy file list in the dock) is overturned: with nothing selected
  // the dock shows the commit prompt, never the unstaged/working list. This
  // also retires the "can I stage from here?" confusion — the working list
  // (and its diff/Stage affordances) simply is not present in history mode.
  it('dock shows the commit prompt — NOT the working list — in graph mode with no selection', async () => {
    const el = await mountShell();
    (el as any).handleModeChange(
      new CustomEvent('mode-change', { detail: 'graph' })
    );
    await el.updateComplete;
    const dock = el.shadowRoot!.querySelector('ui-right-pane') as unknown as {
      mode: string;
      showFileList: boolean;
      shadowRoot: ShadowRoot | null;
    };
    expect(
      dock.mode,
      'graph mode with no selection shows the commit prompt'
    ).to.equal('empty');
    expect(
      dock.shadowRoot!.textContent,
      'the prompt copy is the commit one'
    ).to.include('Select a commit to see its details');
    expect(
      dock.shadowRoot!.querySelector('.rp-file'),
      'no working-copy file rows in history mode'
    ).to.be.null;
    expect(
      dock.shadowRoot!.textContent,
      'no Unstaged/Staged working groups in history mode'
    ).to.not.include('Unstaged');
    expect(dock.showFileList, 'the file-list column is off with nothing selected').to.be
      .false;
  });

  // The mirror image: once a commit IS selected, history mode is commit-
  // focused — the file-list column comes back, but as the COMMIT's file list.
  it('graph mode with a selected commit shows the commit list, not the working list', async () => {
    const el = await mountShell();
    (el as any).handleModeChange(
      new CustomEvent('mode-change', { detail: 'graph' })
    );
    await el.updateComplete;
    const canvas = el.shadowRoot!.querySelector('ui-commit-list')!;
    canvas.dispatchEvent(
      new CustomEvent('commit-selected', {
        detail: {
          commit: { oid: 'abc1234def', summary: 'Selected commit' },
          commits: [],
          refs: [],
        },
        bubbles: true,
        composed: true,
      })
    );
    await el.updateComplete;
    const dock = el.shadowRoot!.querySelector('ui-right-pane') as unknown as {
      mode: string;
      showFileList: boolean;
    };
    expect(dock.mode, 'the selection drives commit mode').to.equal('commit');
    expect(dock.showFileList, 'the commit file-list column is on').to.be.true;
  });

  it('dock drops a commit selection when switching to working-copy', async () => {
    const el = await mountShell();
    (el as any).handleModeChange(
      new CustomEvent('mode-change', { detail: 'graph' })
    );
    await el.updateComplete;
    const canvas = el.shadowRoot!.querySelector('ui-commit-list')!;
    canvas.dispatchEvent(
      new CustomEvent('commit-selected', {
        detail: {
          commit: { oid: 'abc1234def', summary: 'Selected commit' },
          commits: [],
          refs: [],
        },
        bubbles: true,
        composed: true,
      })
    );
    await el.updateComplete;
    const dockSel = () =>
      el.shadowRoot!.querySelector('ui-right-pane') as unknown as {
        mode: string;
        shadowRoot: ShadowRoot | null;
      };
    expect(dockSel().mode, 'graph mode shows the selected commit').to.equal('commit');

    (el as any).handleModeChange(
      new CustomEvent('mode-change', { detail: 'working-copy' })
    );
    await el.updateComplete;
    const dock = dockSel();
    // The stale commit detail must NOT linger: commit details are graph-mode
    // content, so switching to working-copy drops them (the user reported the
    // old "selection follows across modes" behavior as a bug).
    expect(dock.mode, 'working-copy drops the stale commit').to.not.equal('commit');
    expect(
      dock.shadowRoot!.textContent,
      'the commit subject is gone'
    ).to.not.include('Selected commit');
  });

  // ── Tower layout (G2): Reveal in History from the sidebar ref menus ─────

  // The canvas cannot load real commits under the null mock, so the reveal
  // itself is captured with a stub — the same pattern as the tag-selected
  // test above. What this pins is the SHELL wiring: mode switch first, then
  // reveal with the ref's oid, and no stray toast.
  it('reveal-in-history switches to graph and reveals the commit', async () => {
    const el = await mountShell();
    let revealed: unknown = 'not-called';
    (el as any).revealCommitInGraph = (oid: string) => { revealed = oid; };

    const leftPanel = el.shadowRoot!.querySelector('ui-sidebar')!;
    leftPanel.dispatchEvent(
      new CustomEvent('reveal-in-history', {
        detail: { refType: 'branch', refName: 'main', oid: 'abc123def4567890' },
        bubbles: true,
        composed: true,
      })
    );
    await el.updateComplete;
    await new Promise((r) => setTimeout(r, 50));

    const center = el.shadowRoot!.querySelector('.center-panel');
    expect(
      center!.classList.contains('center-hidden-graph'),
      'the graph is visible after the reveal'
    ).to.be.false;
    expect(revealed, 'the branch tip oid is revealed').to.equal('abc123def4567890');
    expect(
      uiStore.getState().toasts.some((t) => t.message.includes('not loaded')),
      'a found commit must not toast a miss'
    ).to.be.false;
  });

  it('reveal-in-history toasts when the oid is not loaded', async () => {
    const el = await mountShell();
    const leftPanel = el.shadowRoot!.querySelector('ui-sidebar')!;
    leftPanel.dispatchEvent(
      new CustomEvent('reveal-in-history', {
        detail: { refType: 'branch', refName: 'main', oid: 'deadbeefdeadbeef' },
        bubbles: true,
        composed: true,
      })
    );
    await el.updateComplete;
    await new Promise((r) => setTimeout(r, 50));

    const toast = uiStore
      .getState()
      .toasts.find((t) => t.message.includes('not loaded'));
    expect(toast, 'the unloaded-oid miss is reported').to.exist;
    expect(toast!.type).to.equal('info');
  });

  // ── Tower layout (G4): double-click commit drill-down ─────────────────────

  const DRILL_OID = 'd'.repeat(40);

  /** commit-open is bound on the <ui-commit-list> element — dispatch there. */
  function openDrillDown(el: AppShell, oid: string = DRILL_OID): void {
    el.shadowRoot!.querySelector('ui-commit-list')!.dispatchEvent(
      new CustomEvent('commit-open', {
        detail: { oid },
        bubbles: true,
        composed: true,
      })
    );
  }

  it('commit-open mounts the detail view and hides (not unmounts) the canvas', async () => {
    const el = await mountShell();
    openDrillDown(el);
    await settleShell(el);

    const graphArea = el.shadowRoot!.querySelector('.graph-area')!;
    const detail = graphArea.querySelector('ui-commit-detail') as any;
    expect(detail, 'detail view mounted inside .graph-area').to.exist;
    expect(detail.commitOid, 'bound to the drilled oid').to.equal(DRILL_OID);

    const canvas = el.shadowRoot!.querySelector('ui-commit-list') as HTMLElement;
    expect(canvas, 'canvas stays mounted (keep-alive)').to.exist;
    expect(canvas.style.display, 'canvas hidden, not unmounted').to.equal('none');
  });

  it('back-to-history returns to the list', async () => {
    const el = await mountShell();
    openDrillDown(el);
    await settleShell(el);

    const detail = el.shadowRoot!.querySelector('ui-commit-detail') as any;
    const back = detail.shadowRoot!.querySelector('.cdv-back') as HTMLElement;
    back.click();
    await settleShell(el);

    expect(
      el.shadowRoot!.querySelector('ui-commit-detail') === null,
      'detail view gone'
    ).to.be.true;
    const canvas = el.shadowRoot!.querySelector('ui-commit-list') as HTMLElement;
    expect(canvas.style.display, 'canvas visible again').to.not.equal('none');
  });

  it('mode switch clears the drill-down', async () => {
    const el = await mountShell();
    openDrillDown(el);
    await settleShell(el);

    (el as any).handleModeChange(
      new CustomEvent('mode-change', { detail: 'working-copy' })
    );
    await settleShell(el);

    expect(
      el.shadowRoot!.querySelector('ui-commit-detail') === null,
      'detail view gone after the mode switch'
    ).to.be.true;
    expect(
      (el.shadowRoot!.querySelector('ui-commit-list') as HTMLElement).style.display,
      'canvas visible again'
    ).to.not.equal('none');
  });

  it('History header click clears the drill-down', async () => {
    const el = await mountShell();
    // The left panel renders its tree from repositoryStore (reset in
    // beforeEach) — seed it so the History header exists to click. The path
    // matches mountShell's direct assignment, so the store subscription sees
    // no repo change and clears nothing.
    repositoryStore.getState().addRepository(mockRepo('/repo/active', 'active') as any);
    repositoryStore.getState().setActiveByPath('/repo/active');
    await settleShell(el);

    openDrillDown(el);
    await settleShell(el);
    expect(
      el.shadowRoot!.querySelector('ui-commit-detail'),
      'drill-down open before the click'
    ).to.exist;

    const leftPanel = el.shadowRoot!.querySelector('ui-sidebar')!;
    const historyHeader = leftPanel.shadowRoot!.querySelector(
      "[data-view='history']"
    ) as HTMLElement;
    expect(historyHeader, 'History header rendered').to.exist;
    historyHeader.click();
    await settleShell(el);

    expect(
      el.shadowRoot!.querySelector('ui-commit-detail') === null,
      'clicking History leaves the drill-down'
    ).to.be.true;
  });

  it('file click routes the diff to the dock', async () => {
    commitFilesOverride = [
      { path: 'src/a.ts', oldPath: null, status: 'modified', additions: 3, deletions: 1 },
    ];
    const el = await mountShell();
    openDrillDown(el);
    await settleShell(el);

    // The detail view fetched the file list through the override above —
    // wait for the row, then click it (the REAL row path, not a synthetic
    // event dispatch).
    const detail = el.shadowRoot!.querySelector('ui-commit-detail') as any;
    let row: Element | null = null;
    for (let i = 0; i < 60 && !row; i++) {
      row = detail.shadowRoot!.querySelector('.file-row');
      if (!row) await new Promise((r) => setTimeout(r, 20));
    }
    expect(row, 'the file row rendered').to.exist;
    (row as HTMLElement).click();
    await settleShell(el);

    const dock = el.shadowRoot!.querySelector('ui-right-pane') as any;
    expect(dock.mode, 'dock switched to commit mode').to.equal('commit');
    expect(dock.view, 'dock shows the diff view').to.equal('diff');
    expect((el as any).diffCommitFile).to.deep.equal({
      commitOid: DRILL_OID,
      filePath: 'src/a.ts',
    });
  });

  it('repo switch clears the drill-down', async () => {
    const el = await mountShell();
    openDrillDown(el);
    await settleShell(el);
    expect(
      el.shadowRoot!.querySelector('ui-commit-detail'),
      'drill-down open before the switch'
    ).to.exist;

    // addRepository activates the new repo by default — THAT is the switch
    // (a subsequent setActiveByPath on the same path would be a no-op).
    repositoryStore.getState().addRepository(mockRepo('/repo/other', 'other') as any);
    await settleShell(el);

    expect(
      el.shadowRoot!.querySelector('ui-commit-detail') === null,
      'the drill-down died with the tab switch'
    ).to.be.true;
  });
});
/* eslint-enable @typescript-eslint/no-explicit-any */
