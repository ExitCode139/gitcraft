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
import type { AppShell } from '../app-shell.ts';
import '../app-shell.ts';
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
  const el = document.createElement('gn-app-shell') as AppShell;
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

  it('hydrates the right panel visibility independently', async () => {
    localStorage.setItem('gn-right-panel-visible', '0');
    const el = createAppShell(true);
    document.body.appendChild(el);
    try {
      await el.updateComplete;
      expect(uiStore.getState().panels.right.isVisible).to.be.false;
      expect(uiStore.getState().panels.left.isVisible).to.be.true;
    } finally {
      el.remove();
    }
  });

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
  function dragVertical(el: AppShell, startY: number, endY: number) {
    const shell = el as any;
    shell.handleResizeStart({ preventDefault() {}, clientX: 0, clientY: startY }, 'dock');
    shell.resizePendingClientX = 0;
    shell.resizePendingClientY = endY;
    shell.applyPendingResize();
    shell.handleResizeEnd();
  }

  function dragHorizontal(el: AppShell, type: 'dockFile', startX: number, endX: number) {
    const shell = el as any;
    shell.handleResizeStart({ preventDefault() {}, clientX: startX, clientY: 0 }, type);
    shell.resizePendingClientX = endX;
    shell.resizePendingClientY = null;
    shell.applyPendingResize();
    shell.handleResizeEnd();
  }

  it('dock height drag persists to gn-detail-dock-height and clamps to [120,600]', () => {
    const el = createAppShell();
    // Dragging UP grows the dock (the graph pane above keeps its height and
    // the divider follows the pointer): delta -360 from default 240 → 600.
    dragVertical(el, 460, 100);
    expect((el as any).detailDockHeight).to.equal(600);
    expect(localStorage.getItem('gn-detail-dock-height')).to.equal('600');
    // Far overshoot downward clamps at 120, never writes garbage.
    dragVertical(el, 100, 100000);
    expect((el as any).detailDockHeight).to.equal(120);
    // Upward overshoot clamps at 600.
    dragVertical(el, 460, -10000);
    expect((el as any).detailDockHeight).to.equal(600);
    expect(localStorage.getItem('gn-detail-dock-height')).to.equal('600');
  });

  it('stored out-of-range dock height falls back to 240', () => {
    localStorage.setItem('gn-detail-dock-height', '9999');
    const el = createAppShell();
    expect((el as any).detailDockHeight).to.equal(240);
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