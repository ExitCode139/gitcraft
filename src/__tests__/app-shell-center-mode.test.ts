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
  return Promise.resolve(null);
};

(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: unknown) => mockInvoke(command, args),
  transformCallback: () => cbId++,
};

// ── Imports (after Tauri mock) ─────────────────────────────────────────────
import { expect, fixture, html } from '@open-wc/testing';
import type { AppShell } from '../app-shell.ts';
import '../app-shell.ts';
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

async function mountShell(): Promise<AppShell> {
  const el = await fixture<AppShell>(html`<gn-app-shell></gn-app-shell>`);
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
    for (const stored of ['graph', 'stashes', 'pull-requests', 'tags']) {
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

  // Tower-focus layout ruling (2026-12-13): the graph canvas hides its lane
  // column so History reads as a pure commit list (Tower-style). The shell
  // passes showGraphLanes=false down to it.
  it('passes showGraphLanes=false to the graph canvas (Tower-style commit list)', async () => {
    const el = await mountShell();
    const canvas = el.shadowRoot!.querySelector('gn-graph-canvas') as unknown as {
      showGraphLanes: boolean;
    };
    expect(canvas, 'graph canvas mounted').to.exist;
    expect(canvas.showGraphLanes, 'graph lanes hidden').to.be.false;
  });

  // ── Task 9 (S4b-5): refresh wiring ───────────────────────────────────────

  it('center-wc keeps gn-graph-canvas mounted under a display:none ancestor', async () => {
    localStorage.setItem(MODE_KEY, 'working-copy');
    const el = await mountShell();
    const canvas = el.shadowRoot!.querySelector('gn-graph-canvas');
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

    const stashHost = el.shadowRoot!.querySelector('gn-stash-list');
    expect(stashHost, 'stash host mounted').to.exist;
    expect((stashHost as any).repositoryPath).to.equal('/repo/active');
  });

  it('pull-requests mode mounts the PR host with the lazy-load trigger set', async () => {
    const el = await mountShell();
    (el as any).handleModeChange(
      new CustomEvent('mode-change', { detail: 'pull-requests' })
    );
    await el.updateComplete;

    const prHost = el.shadowRoot!.querySelector('gn-pull-request-list');
    expect(prHost, 'PR host mounted').to.exist;
    expect((prHost as any).expanded, 'expanded lazy-load trigger').to.be.true;
    expect((prHost as any).repositoryPath).to.equal('/repo/active');
  });

  it('tags mode mounts the tag host, hides the graph, and routes create-tag', async () => {
    const el = await mountShell();
    (el as any).handleModeChange(
      new CustomEvent('mode-change', { detail: 'tags' })
    );
    await el.updateComplete;

    const center = el.shadowRoot!.querySelector('.center-panel') as HTMLElement;
    expect(
      center.classList.contains('center-hidden-graph'),
      'hidden-graph class in tags mode'
    ).to.be.true;
    const graphArea = el.shadowRoot!.querySelector('.graph-area') as HTMLElement;
    expect(getComputedStyle(graphArea).display, 'graph hidden').to.equal('none');

    const tagHost = el.shadowRoot!.querySelector('gn-tag-list');
    expect(tagHost, 'tag host mounted').to.exist;
    expect((tagHost as any).repositoryPath).to.equal('/repo/active');

    // The center pane must wire create-tag itself: the left-panel binding
    // does not cover events raised inside the center.
    const dlg = (el as any).createTagDialog as { open?: (t?: string) => void } | undefined;
    expect(dlg, 'create-tag dialog present').to.exist;
    let opened: unknown = 'not-called';
    dlg!.open = (target?: string) => { opened = target ?? null; };
    tagHost!.dispatchEvent(
      new CustomEvent('create-tag', {
        detail: { targetRef: 'v9' },
        bubbles: true,
        composed: true,
      })
    );
    await el.updateComplete;
    expect(opened, 'create-tag routed to the dialog with its targetRef').to.equal('v9');
  });

  it('tags round-trip adds no open_repository invoke', async () => {
    const el = await mountShell();
    const opensBefore = invokeCalls.filter((c) => c === 'open_repository').length;

    (el as any).handleModeChange(
      new CustomEvent('mode-change', { detail: 'tags' })
    );
    await el.updateComplete;
    (el as any).handleModeChange(
      new CustomEvent('mode-change', { detail: 'working-copy' })
    );
    await el.updateComplete;
    await new Promise((r) => setTimeout(r, 50));

    const opensAfter = invokeCalls.filter((c) => c === 'open_repository').length;
    expect(opensAfter, 'no re-open on tags round-trip').to.equal(opensBefore);
  });

  it('tag host follows the active repository path on a tab switch', async () => {
    const el = await mountShell();
    (el as any).handleModeChange(
      new CustomEvent('mode-change', { detail: 'tags' })
    );
    await el.updateComplete;

    (el as any).activeRepository = { repository: mockRepo('/repo/other', 'other') };
    await el.updateComplete;

    const tagHost = el.shadowRoot!.querySelector('gn-tag-list') as any;
    expect(tagHost, 'tag host still mounted').to.exist;
    expect(tagHost.repositoryPath, 'host repinned to new repo').to.equal(
      '/repo/other'
    );
  });

  it('tag-selected in the tags pane switches to graph and reveals the commit', async () => {
    const el = await mountShell();
    (el as any).handleModeChange(
      new CustomEvent('mode-change', { detail: 'tags' })
    );
    await el.updateComplete;

    // Reveal must land on a VISIBLE graph — the bare aside handler revealed
    // inside the hidden canvas; the center handler switches mode first.
    let revealed: unknown = 'not-called';
    (el as any).revealCommitInGraph = (oid: string) => { revealed = oid; };

    const tagHost = el.shadowRoot!.querySelector('gn-tag-list')!;
    tagHost.dispatchEvent(
      new CustomEvent('tag-selected', {
        detail: { tag: { name: 'v1', targetOid: 'abc123' } },
        bubbles: true,
        composed: true,
      })
    );
    await el.updateComplete;

    expect((el as any).centerMode, 'mode switched to graph').to.equal('graph');
    expect(revealed, 'commit revealed in the graph').to.equal('abc123');
  });

  it('stash host follows the active repository path on a tab switch', async () => {
    const el = await mountShell();
    (el as any).handleModeChange(
      new CustomEvent('mode-change', { detail: 'stashes' })
    );
    await el.updateComplete;

    (el as any).activeRepository = { repository: mockRepo('/repo/other', 'other') };
    await el.updateComplete;

    const stashHost = el.shadowRoot!.querySelector('gn-stash-list') as any;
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
      el.shadowRoot!.querySelector('.main-content > gn-detail-dock'),
      'dock sits beside the center panel'
    ).to.exist;
    // Boolean form on purpose: a failing `.to.be.null` with a DOM element as
    // the actual value hangs the test browser during chai serialization.
    expect(
      el.shadowRoot!.querySelector('.center-panel > gn-detail-dock') === null,
      'dock no longer lives inside the center panel'
    ).to.be.true;
  });

  it('dock hidden but mounted in working-copy mode', async () => {
    const el = await mountShell(); // default landing is working-copy
    const dock = el.shadowRoot!.querySelector('gn-detail-dock') as HTMLElement;
    expect(dock, 'dock stays mounted (never unmounted)').to.exist;
    expect(getComputedStyle(dock).display, 'hidden in wc mode').to.equal('none');
  });

  it('dock visible in graph mode', async () => {
    const el = await mountShell();
    (el as any).handleModeChange(
      new CustomEvent('mode-change', { detail: 'graph' })
    );
    await el.updateComplete;
    const dock = el.shadowRoot!.querySelector('gn-detail-dock') as HTMLElement;
    expect(getComputedStyle(dock).display, 'visible in graph mode').to.not.equal(
      'none'
    );
  });

  // Review Focus 2 names wc/stashes/PR explicitly — pin all three non-graph
  // modes, not just the default landing.
  it('dock hidden but mounted in stashes mode', async () => {
    const el = await mountShell();
    (el as any).handleModeChange(
      new CustomEvent('mode-change', { detail: 'stashes' })
    );
    await el.updateComplete;
    const dock = el.shadowRoot!.querySelector('gn-detail-dock') as HTMLElement;
    expect(dock, 'dock stays mounted (never unmounted)').to.exist;
    expect(getComputedStyle(dock).display, 'hidden in stashes mode').to.equal(
      'none'
    );
  });

  it('dock hidden but mounted in pull-requests mode', async () => {
    const el = await mountShell();
    (el as any).handleModeChange(
      new CustomEvent('mode-change', { detail: 'pull-requests' })
    );
    await el.updateComplete;
    const dock = el.shadowRoot!.querySelector('gn-detail-dock') as HTMLElement;
    expect(dock, 'dock stays mounted (never unmounted)').to.exist;
    expect(
      getComputedStyle(dock).display,
      'hidden in pull-requests mode'
    ).to.equal('none');
  });

  it('dock yields under horizontal pressure instead of being clipped', async () => {
    // Review ruling (width budget): the dock is the rightmost flex-shrink:0
    // column; without an explicit shrink allowance a too-narrow window clips
    // its right edge. It must yield like the left panel does, stopping at its
    // 240px floor.
    const el = await mountShell();
    (el as any).handleModeChange(
      new CustomEvent('mode-change', { detail: 'graph' })
    );
    await el.updateComplete;
    const dock = el.shadowRoot!.querySelector('gn-detail-dock') as HTMLElement;
    expect(getComputedStyle(dock).flexShrink, 'dock can shrink').to.equal('1');
    expect(getComputedStyle(dock).minWidth, 'yielding stops at the floor').to.equal(
      '240px'
    );
  });
});
/* eslint-enable @typescript-eslint/no-explicit-any */