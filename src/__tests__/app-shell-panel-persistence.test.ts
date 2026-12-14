/**
 * Panel geometry persistence for the app-shell layout (P1-S1 Task 2).
 *
 * The welcome screen has no panels, but a repository session does: left/right
 * widths AND visibility flags must survive a restart. Before this wiring the
 * visibility flags were hard-coded `true` (app-shell.ts), so a user who
 * collapsed both panels got them back on every launch. These tests pin the
 * round-trip: stored value → hydrated store/DOM, and store toggle → stored
 * value, plus the corrupt-value fallbacks that keep a bad localStorage entry
 * from bricking the layout.
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
type MockInvoke = (command: string, args?: unknown) => Promise<unknown>;

let cbId = 0;
const mockInvoke: MockInvoke = () => Promise.resolve(null);

(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: unknown) => mockInvoke(command, args),
  transformCallback: () => cbId++,
};

// ── Imports (after Tauri mock) ─────────────────────────────────────────────
import { expect } from '@open-wc/testing';
import type { AppShell } from '../ui/chrome/ui-shell.ts';
import '../ui/chrome/ui-shell.ts';
import { dialogs } from '../stores/dialog.store.ts';
import { uiStore } from '../stores/ui.store.ts';
import type { Repository } from '../types/git.types.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */

function mockRepo(): Repository {
  return {
    path: '/repo/one',
    name: 'one',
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

function createAppShell(withRepo = false): AppShell {
  const el = document.createElement('ui-shell') as AppShell;
  if (withRepo) {
    (el as any).activeRepository = { repository: mockRepo() };
  }
  return el;
}

const DEFAULT_PANELS = {
  left: { isVisible: true, width: 250, isCollapsed: false },
  right: { isVisible: true, width: 350, isCollapsed: false },
  bottom: { isVisible: false, width: 200, isCollapsed: false },
} as const;

beforeEach(() => {
  localStorage.clear();
  dialogs.reset();
  // Panel visibility lives in a module singleton — a previous test that
  // toggled it would otherwise leak into the next one.
  uiStore.setState({ panels: DEFAULT_PANELS, toasts: [] });
});

describe('app-shell panel persistence', () => {
  it('hydrates panel visibility from localStorage on connect', async () => {
    localStorage.setItem('gn-left-panel-visible', '0');
    const el = createAppShell(true);
    document.body.appendChild(el);
    try {
      await el.updateComplete;
      expect(uiStore.getState().panels.left.isVisible).to.be.false;
      const leftPanel = el.shadowRoot!.querySelector('.left-panel') as HTMLElement;
      expect(leftPanel.classList.contains('hidden')).to.be.true;
    } finally {
      el.remove();
    }
  });

  it('persists visibility toggles back to localStorage', async () => {
    const el = createAppShell(true);
    document.body.appendChild(el);
    try {
      await el.updateComplete;
      uiStore.getState().togglePanel('left');
      expect(localStorage.getItem('gn-left-panel-visible')).to.equal('0');
      uiStore.getState().togglePanel('left');
      expect(localStorage.getItem('gn-left-panel-visible')).to.equal('1');
    } finally {
      el.remove();
    }
  });

  // S5b Task 8: the right panel's visibility hydration died with the panel —
  // its persistence key is now ignored on read (never migrated), per the
  // design doc's cleanup section. The left panel's hydration above still pins
  // the store-mirrors-persisted-flag contract.

  it('out-of-range stored width falls back to the default', () => {
    localStorage.setItem('gn-left-panel-width', '9999');
    const el = createAppShell();
    expect((el as any).leftPanelWidth).to.equal(280);
  });

  it('hydrates a valid stored width', () => {
    localStorage.setItem('gn-left-panel-width', '342');
    const el = createAppShell();
    expect((el as any).leftPanelWidth).to.equal(342);
  });
});

describe('app-shell detail dock geometry (Task 5)', () => {
  /** Drive the shared resize machinery without real pointer events. */
  function dragHorizontal(el: AppShell, type: 'dock' | 'dockFile', startX: number, endX: number) {
    const shell = el as any;
    shell.handleResizeStart({ preventDefault() {}, clientX: startX, clientY: 0 }, type);
    shell.resizePendingClientX = endX;
    shell.resizePendingClientY = null;
    shell.applyPendingResize();
    shell.handleResizeEnd();
  }

  it('dock width drag persists to gn-detail-dock-width and clamps to [240,640]', () => {
    const el = createAppShell();
    // Dragging LEFT grows the dock: it sits right of the divider, so moving
    // the divider away from it (leftward) hands that space to the dock.
    // delta -700 from default 360 → overshoot, clamps at 640.
    dragHorizontal(el, 'dock', 1000, 300);
    expect((el as any).detailDockWidth).to.equal(640);
    expect(localStorage.getItem('gn-detail-dock-width')).to.equal('640');
    // Far overshoot rightward clamps at 240, never writes garbage.
    dragHorizontal(el, 'dock', 300, 100000);
    expect((el as any).detailDockWidth).to.equal(240);
    // Leftward overshoot clamps at 640.
    dragHorizontal(el, 'dock', 1000, -10000);
    expect((el as any).detailDockWidth).to.equal(640);
    expect(localStorage.getItem('gn-detail-dock-width')).to.equal('640');
  });

  it('stored out-of-range dock width falls back to 360', () => {
    localStorage.setItem('gn-detail-dock-width', '9999');
    const el = createAppShell();
    expect((el as any).detailDockWidth).to.equal(360);
  });

  it('dock file column width persists to gn-dock-file-width, clamps [200,400]', () => {
    const el = createAppShell();
    dragHorizontal(el, 'dockFile', 280, 700); // delta +420 from default 280 → clamp 400
    expect((el as any).detailDockFileWidth).to.equal(400);
    expect(localStorage.getItem('gn-dock-file-width')).to.equal('400');
  });

  it('detail dock visibility toggles from the palette and persists', async () => {
    const el = createAppShell(true);
    document.body.appendChild(el);
    try {
      await el.updateComplete;
      // The dock only shows in graph mode (Tower-focus layout). Startup is
      // pinned to working-copy now, so seed-a-stored-mode no longer reaches
      // graph; switch in-session instead. This drives the visibility toggle —
      // not the mode gate — which is what this test pins.
      (el as any).handleModeChange(
        new CustomEvent('mode-change', { detail: 'graph' })
      );
      await el.updateComplete;
      const cmd = (el as any)
        .getPaletteCommands()
        .find((c: { id: string }) => c.id === 'toggle-detail-dock');
      expect(cmd, 'palette command exists').to.exist;
      expect(cmd.label).to.equal('Toggle Detail Pane');

      cmd.action();
      await el.updateComplete;
      expect((el as any).detailDockVisible).to.be.false;
      expect(localStorage.getItem('gn-detail-dock-visible')).to.equal('0');
      const dock = el.shadowRoot!.querySelector('gn-detail-dock') as HTMLElement;
      expect(dock.style.display, 'hidden, not unmounted').to.equal('none');

      cmd.action();
      await el.updateComplete;
      expect(localStorage.getItem('gn-detail-dock-visible')).to.equal('1');
      expect(dock.style.display).to.not.equal('none');
    } finally {
      el.remove();
    }
  });
});