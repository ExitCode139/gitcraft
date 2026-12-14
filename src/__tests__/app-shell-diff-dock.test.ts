/**
 * Diff-in-dock integration tests (P1-S1 Task 4).
 *
 * The diff/blame/file-history panes used to be ABSOLUTE overlays covering the
 * whole center panel. They now live inside the permanently-mounted detail
 * dock under the graph. The dialogStore flags ('diff'/'blame'/'fileHistory')
 * keep their exact semantics — palette, Esc, repo-scoped sweeps are
 * untouched — only the render location changed.
 *
 * The sharpest regression this file guards: `warnIfDiscardingEdits` reads the
 * shell's `diffView` query, which used to be `@query('gn-diff-view')` over
 * the SHELL's shadow root. Once the view moved into the dock's shadow root
 * that query silently finds nothing and the unsaved-edits warning dies —
 * exactly the failure mode Review Focus #1 names.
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
import type { Repository, StatusEntry } from '../types/git.types.ts';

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

function dock(el: AppShell): Element | null {
  return el.shadowRoot!.querySelector('gn-detail-dock');
}

beforeEach(() => {
  localStorage.clear();
  dialogs.reset();
  uiStore.setState({ toasts: [] });
});

describe('app-shell diff-in-dock', () => {
  it('renders the detail dock in the center panel and no full-screen overlay', async () => {
    const el = createAppShell(true);
    document.body.appendChild(el);
    try {
      await el.updateComplete;
      expect(dock(el), 'the dock is mounted').to.not.equal(null);
      expect(
        el.shadowRoot!.querySelector('.diff-area'),
        'the old absolute overlay is gone'
      ).to.equal(null);
    } finally {
      el.remove();
    }
  });

  it('opens a working-tree diff INSIDE the dock, not over the graph', async () => {
    const el = createAppShell(true);
    document.body.appendChild(el);
    try {
      await el.updateComplete;
      const file: StatusEntry = {
        path: 'src/a.ts',
        status: 'modified',
        isStaged: false,
        isConflicted: false,
      };
      // Same route the right-panel file list takes: handler → state → flag.
      (el as any).handleFileSelected(
        new CustomEvent('file-selected', { detail: { file } })
      );
      await el.updateComplete;

      expect(dialogs.isOpen('diff')).to.be.true;
      const innerDiff = dock(el)!.shadowRoot!.querySelector('gn-diff-view');
      expect(innerDiff, 'gn-diff-view lives inside the dock').to.not.equal(null);
      expect(el.shadowRoot!.querySelector('.diff-area')).to.equal(null);
    } finally {
      el.remove();
    }
  });

  it('the dock switches to commit mode for a commit file diff and back on close', async () => {
    const el = createAppShell(true);
    document.body.appendChild(el);
    try {
      await el.updateComplete;
      (el as any).handleCommitFileSelected(
        new CustomEvent('commit-file-selected', {
          detail: { commitOid: 'abc1234567', filePath: 'x.ts' },
        })
      );
      await el.updateComplete;

      const dockEl = dock(el) as any;
      expect(dockEl.mode).to.equal('commit');
      expect(dockEl.commitOid).to.equal('abc1234567');

      (el as any).handleCloseDiff();
      await el.updateComplete;
      // Tower layout (G1): this shell sits in working-copy mode with no
      // selection — closing the diff returns the dock to the empty-state
      // prompt (the old 'working' idle only applies in graph mode).
      expect(dockEl.mode, 'back to the G1 idle state when the diff closes').to.equal('empty');
    } finally {
      el.remove();
    }
  });

  it('closing the diff through the dock header keeps the unsaved-edits warning alive', async () => {
    const el = createAppShell(true);
    document.body.appendChild(el);
    try {
      await el.updateComplete;
      (el as any).handleFileSelected(
        new CustomEvent('file-selected', {
          detail: { file: { path: 'a.ts', status: 'modified', isStaged: false, isConflicted: false } },
        })
      );
      await el.updateComplete;

      // The editor inside gn-diff-view reports unsaved edits; the shell's
      // diffView lookup must still find it THROUGH the dock's shadow root.
      Object.defineProperty(el, 'diffView', {
        configurable: true,
        value: { hasUnsavedEdits: true, editingPath: 'a.ts' },
      });

      dock(el)!.shadowRoot!
        .querySelector('.dock-close-btn')!
        .dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
      await el.updateComplete;

      expect(dialogs.isOpen('diff')).to.be.false;
      const warning = uiStore
        .getState()
        .toasts.find((t) => t.message.includes('Unsaved edits'));
      expect(warning, 'the discard warning still fires').to.exist;
    } finally {
      el.remove();
    }
  });

  it('the dock stays mounted when the diff closes (no remount dead-letter)', async () => {
    const el = createAppShell(true);
    document.body.appendChild(el);
    try {
      await el.updateComplete;
      const dockEl = dock(el);
      (el as any).handleFileSelected(
        new CustomEvent('file-selected', {
          detail: { file: { path: 'a.ts', status: 'modified', isStaged: false, isConflicted: false } },
        })
      );
      await el.updateComplete;
      (el as any).handleCloseDiff();
      await el.updateComplete;
      expect(dock(el), 'the dock element is the SAME node after open/close').to.equal(dockEl);
    } finally {
      el.remove();
    }
  });
});