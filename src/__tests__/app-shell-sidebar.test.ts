/**
 * App-shell wiring for the P1-S2 sidebar groups.
 *
 * The left panel forwards three event families that the shell must answer:
 *  - `manage-remotes`      → open the Remotes dialog
 *  - `manage-submodules`   → open the Submodules dialog
 *  - `file-selected`       → open the working-tree diff in the detail dock
 *                              (same path the file list already uses)
 *
 * These events are composed+bubbling from the group components through
 * <gn-left-panel> up to the <aside> binding area, so dispatching them on the
 * aside element itself exercises the exact listener wiring the app uses.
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

async function shellWithAside(): Promise<{ el: AppShell; aside: HTMLElement }> {
  const el = document.createElement('ui-shell') as AppShell;
  (el as any).activeRepository = { repository: mockRepo() };
  document.body.appendChild(el);
  try {
    await el.updateComplete;
    const aside = el.shadowRoot!.querySelector('.left-panel') as HTMLElement;
    expect(aside, 'left panel aside rendered').to.exist;
    return { el, aside };
  } catch (err) {
    el.remove();
    throw err;
  }
}

beforeEach(() => {
  localStorage.clear();
  dialogs.reset();
  uiStore.setState({ toasts: [] });
});

afterEach(() => {
  document.querySelectorAll('ui-shell').forEach((n) => n.remove());
  dialogs.reset();
});

describe('app-shell sidebar wiring (P1-S2)', () => {
  it('manage-remotes opens the Remotes dialog', async () => {
    const { el, aside } = await shellWithAside();
    try {
      expect(dialogs.isOpen('remotes'), 'closed before').to.be.false;
      aside.dispatchEvent(
        new CustomEvent('manage-remotes', { bubbles: true, composed: true })
      );
      expect(dialogs.isOpen('remotes'), 'Remotes dialog open').to.be.true;
    } finally {
      el.remove();
    }
  });

  it('manage-submodules opens the Submodules dialog', async () => {
    const { el, aside } = await shellWithAside();
    try {
      expect(dialogs.isOpen('submodules'), 'closed before').to.be.false;
      aside.dispatchEvent(
        new CustomEvent('manage-submodules', { bubbles: true, composed: true })
      );
      expect(dialogs.isOpen('submodules'), 'Submodules dialog open').to.be.true;
    } finally {
      el.remove();
    }
  });

  it('file-selected opens the working-tree diff', async () => {
    const { el, aside } = await shellWithAside();
    try {
      expect(dialogs.isOpen('diff'), 'closed before').to.be.false;
      aside.dispatchEvent(
        new CustomEvent('file-selected', {
          bubbles: true,
          composed: true,
          detail: {
            file: {
              path: 'src/main.ts',
              status: 'modified',
              isStaged: false,
              isConflicted: false,
            },
          },
        })
      );
      expect(dialogs.isOpen('diff'), 'diff open').to.be.true;
      expect((el as any).diffFile?.path).to.equal('src/main.ts');
    } finally {
      el.remove();
    }
  });
});