/**
 * Center-pane mode (S4b-1): the left panel's History / Working Copy switch
 * drives `.center-panel.center-wc`, which hides the graph, dock, and right
 * aside (display:none, never unmounted) in favour of the working-copy view.
 *
 * The mode survives restarts via localStorage; corrupt values clamp to 'graph'
 * rather than stranding the user in an unknown pane.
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

  it('renders the graph pane by default (no center-wc class)', async () => {
    const el = await mountShell();
    const center = el.shadowRoot!.querySelector('.center-panel');
    expect(center).to.exist;
    expect(center!.classList.contains('center-wc')).to.be.false;
    expect(el.shadowRoot!.querySelector('.graph-area')).to.exist;
  });

  it('clamps a corrupt stored mode back to graph', async () => {
    localStorage.setItem(MODE_KEY, 'banana');
    const el = await mountShell();
    const center = el.shadowRoot!.querySelector('.center-panel');
    expect(center!.classList.contains('center-wc')).to.be.false;
    const graphArea = el.shadowRoot!.querySelector('.graph-area') as HTMLElement;
    expect(getComputedStyle(graphArea).display).to.not.equal('none');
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
});
/* eslint-enable @typescript-eslint/no-explicit-any */