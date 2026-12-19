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

  it('dock width drag persists to gn-detail-dock-width and clamps to [240,640] on a small window', () => {
    const el = createAppShell();
    // The dock divider only drags the dock in graph mode; in the non-graph
    // modes it sizes the stable center column (pinned in the describe below).
    (el as any).centerMode = 'graph';
    // jsdom's innerWidth is 1024, so the window-proportional cap floors at
    // the historical 640 — narrow windows keep the old behavior exactly.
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

  it('dock width drag grows past 640 when the window is wide (cap = window − left − center minimum)', () => {
    // Pretend a maximized 1920px screen: the cap is 1920 − 280 (left panel)
    // − 420 (center 400px floor + handles/borders) = 1220, and the
    // fresh-install default widens to 480.
    const original = Object.getOwnPropertyDescriptor(window, 'innerWidth');
    Object.defineProperty(window, 'innerWidth', { value: 1920, configurable: true });
    try {
      const el = createAppShell();
      (el as any).centerMode = 'graph';
      expect((el as any).detailDockWidth, 'wide-screen default').to.equal(480);
      // delta -700 from 480 → 1180: past the old 640 ceiling but under the
      // dynamic cap, so it lands exactly where the pointer says.
      dragHorizontal(el, 'dock', 1000, 300);
      expect((el as any).detailDockWidth).to.equal(1180);
      expect(localStorage.getItem('gn-detail-dock-width')).to.equal('1180');
      // Far overshoot clamps at the dynamic cap, leaving the center column
      // its 400px minimum (1920 − 280 − 1220 − 8 = 412px actual).
      dragHorizontal(el, 'dock', 1000, -10000);
      expect((el as any).detailDockWidth).to.equal(1220);
      expect(localStorage.getItem('gn-detail-dock-width')).to.equal('1220');
    } finally {
      if (original) Object.defineProperty(window, 'innerWidth', original);
      else delete (window as any).innerWidth;
    }
  });

  it('stored out-of-range dock width falls back to the default', () => {
    localStorage.setItem('gn-detail-dock-width', '9999');
    const el = createAppShell();
    expect((el as any).detailDockWidth).to.equal(360);
  });

  it('hydrates a wide stored dock width within the new ceiling', () => {
    // A width dragged on a big monitor survives the round-trip; if the app
    // later opens on a smaller window, the dock's flex-shrink yields it
    // gracefully down to its 240px floor rather than clamping on read.
    localStorage.setItem('gn-detail-dock-width', '1200');
    const el = createAppShell();
    expect((el as any).detailDockWidth).to.equal(1200);
  });

  it('a dock width a wide-screen drag can produce survives the restart', () => {
    // 1858 is a real-world value: on a 2560px window the drag cap is
    // 2560 − 280 (left) − 420 (center reserve) = 1860, so every drag up to
    // 1860 is legitimate. The persistence guard must not sit below what a
    // drag can produce, or the stored width is silently discarded on the
    // next launch and the dock reopens at its default.
    localStorage.setItem('gn-detail-dock-width', '1858');
    const el = createAppShell();
    expect((el as any).detailDockWidth).to.equal(1858);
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
      const dock = el.shadowRoot!.querySelector('ui-right-pane') as HTMLElement;
      expect(dock.style.display, 'hidden, not unmounted').to.equal('none');

      cmd.action();
      await el.updateComplete;
      expect(localStorage.getItem('gn-detail-dock-visible')).to.equal('1');
      expect(dock.style.display).to.not.equal('none');
    } finally {
      el.remove();
    }
  });

  /** Drive the shared resize machinery vertically, without real pointer events. */
  function dragVertical(
    el: AppShell,
    clientY0: number,
    clientY1: number,
    headerHeight: number
  ) {
    const shell = el as any;
    shell.handleDockHeaderResizeStart({ detail: { clientY: clientY0, headerHeight } });
    shell.resizePendingClientX = 0;
    shell.resizePendingClientY = clientY1;
    shell.applyPendingResize();
    shell.handleResizeEnd();
  }

  it('dock header drag persists to gn-dock-header-height and clamps [120, cap]', () => {
    localStorage.clear();
    const el = createAppShell();
    // jsdom reports offsetHeight 0 for the pane, so the measured ceiling
    // falls back to the fixed 520. Dragging DOWN from 200 by +160 lands
    // exactly where the pointer says.
    dragVertical(el, 100, 260, 200);
    expect((el as any).detailDockHeaderHeight).to.equal(360);
    expect(localStorage.getItem('gn-dock-header-height')).to.equal('360');
    // Overshoot UP clamps at the 120px floor, never writes garbage.
    dragVertical(el, 500, 100, 360);
    expect((el as any).detailDockHeaderHeight).to.equal(120);
    expect(localStorage.getItem('gn-dock-header-height')).to.equal('120');
    // Overshoot DOWN clamps at the fallback ceiling.
    dragVertical(el, 100, 100000, 200);
    expect((el as any).detailDockHeaderHeight).to.equal(520);
    expect(localStorage.getItem('gn-dock-header-height')).to.equal('520');
  });

  it('dock header reset returns to auto and persists 0', () => {
    localStorage.clear();
    const el = createAppShell();
    (el as any).detailDockHeaderHeight = 300;
    (el as any).handleDockHeaderReset();
    expect((el as any).detailDockHeaderHeight).to.equal(0);
    expect(localStorage.getItem('gn-dock-header-height')).to.equal('0');
  });

  it('hydrates a stored header height; 0 (the default) means auto', () => {
    localStorage.clear();
    localStorage.setItem('gn-dock-header-height', '260');
    const el = createAppShell();
    expect((el as any).detailDockHeaderHeight).to.equal(260);
    localStorage.clear();
    const fresh = createAppShell();
    expect((fresh as any).detailDockHeaderHeight, 'fresh installs stay auto').to.equal(0);
  });
});

describe('center column width and proportional window resize', () => {
  it('the dock divider sizes the stable center column in non-graph modes', () => {
    localStorage.clear();
    const el = createAppShell();
    const shell = el as any;
    expect(shell.centerPanelWidth).to.equal(480);
    shell.handleResizeStart({ preventDefault() {}, clientX: 1000, clientY: 0 }, 'dock');
    shell.resizePendingClientX = 1120; // +120 rightward
    shell.resizePendingClientY = null;
    shell.applyPendingResize();
    shell.handleResizeEnd();
    expect(shell.centerPanelWidth).to.equal(600);
    expect(localStorage.getItem('gn-center-panel-width')).to.equal('600');
  });

  it('the dock divider keeps dragging the dock in graph mode', () => {
    localStorage.clear();
    const el = createAppShell();
    const shell = el as any;
    shell.centerMode = 'graph';
    shell.handleResizeStart({ preventDefault() {}, clientX: 1000, clientY: 0 }, 'dock');
    shell.resizePendingClientX = 900; // -100 leftward → dock +100
    shell.resizePendingClientY = null;
    shell.applyPendingResize();
    shell.handleResizeEnd();
    expect(shell.detailDockWidth).to.equal(460);
    expect(localStorage.getItem('gn-detail-dock-width')).to.equal('460');
  });

  it('window resize scales the user-set widths proportionally and persists them', async () => {
    localStorage.clear();
    const el = createAppShell();
    const shell = el as any;
    const original = Object.getOwnPropertyDescriptor(window, 'innerWidth');
    try {
      Object.defineProperty(window, 'innerWidth', { value: 1200, configurable: true });
      shell.handleWindowResize(); // baseline pass
      Object.defineProperty(window, 'innerWidth', { value: 1500, configurable: true });
      shell.handleWindowResize(); // factor 1.25
      expect(shell.leftPanelWidth).to.equal(350);
      expect(shell.centerPanelWidth).to.equal(600);
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(localStorage.getItem('gn-left-panel-width')).to.equal('350');
      expect(localStorage.getItem('gn-center-panel-width')).to.equal('600');
    } finally {
      if (original) Object.defineProperty(window, 'innerWidth', original);
      else delete (window as any).innerWidth;
      el.remove();
    }
  });
});