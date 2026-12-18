/**
 * P3-a K5: shell wiring for the new keyboard bindings 鈥?new tag, branch
 * switch (prefilled palette), and redo-last-action 鈥?plus the single
 * undo/redo implementation shared by the palette and the keyboard.
 *
 * Tests 5-6 dispatch REAL key events through keyboardService so the whole
 * chain is pinned (service dispatch 鈫?registered action 鈫?shell handler 鈫? * target); tests 7-8 pin handleRedoLastGitAction's git call, toast and
 * busy-guard semantics (the palette entries will call the same method).
 */

// 鈹€鈹€ Tauri mock (must be set before any imports) 鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€
type MockInvoke = (command: string, args?: unknown) => Promise<unknown>;

let cbId = 0;
const invokeCalls: Array<{ command: string; args?: unknown }> = [];
let mockInvoke: MockInvoke = () => Promise.resolve(null);

(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: unknown) => {
    invokeCalls.push({ command, args });
    return mockInvoke(command, args);
  },
  transformCallback: () => cbId++,
};
(globalThis as Record<string, unknown>).__TAURI_EVENT_PLUGIN_INTERNALS__ = {
  convertCallback: () => 0,
  unregisterListener: () => {},
};

// 鈹€鈹€ Imports (after Tauri mock) 鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€
import { expect } from '@open-wc/testing';
import type { AppShell } from '../ui/chrome/ui-shell.ts';
import '../ui/chrome/ui-shell.ts';
import { dialogs } from '../stores/dialog.store.ts';
import { uiStore } from '../stores/ui.store.ts';
import type { Repository } from '../types/git.types.ts';
import { resetRefOpLocks, tryAcquireRefOp, releaseRefOp } from '../utils/ref-lock.ts';
import { collectUnhandledRejections } from '../test-utils/unhandled-rejections.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */

const REPO_PATH = '/repo/one';

function mockRepo(): Repository {
  return {
    path: REPO_PATH,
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

function makeShell(): AppShell {
  const el = document.createElement('ui-shell') as AppShell;
  (el as any).activeRepository = { repository: mockRepo() };
  return el;
}

function pressCombo(key: string, opts: { ctrl?: boolean; shift?: boolean } = {}): void {
  document.dispatchEvent(
    new KeyboardEvent('keydown', {
      key,
      ctrlKey: !!opts.ctrl,
      shiftKey: !!opts.shift,
      bubbles: true,
      cancelable: true,
    }),
  );
}

beforeEach(() => {
  invokeCalls.length = 0;
  mockInvoke = () => Promise.resolve(null);
  dialogs.reset();
  uiStore.setState({ toasts: [] });
  localStorage.removeItem('gitcraft-keyboard-settings');
  resetRefOpLocks();
});

describe('app-shell P3-a keyboard wiring', () => {
  it('Ctrl+Shift+T opens the create-tag dialog', async () => {
    const el = makeShell();
    document.body.appendChild(el);
    try {
      await el.updateComplete;

      // The tag dialog is mounted with the repository; stub the element's
      // open() so the pin is "the binding reached the dialog", not a render.
      let opened = 0;
      (el.createTagDialog as any).open = () => { opened++; };

      pressCombo('t', { ctrl: true, shift: true });
      await el.updateComplete;

      expect(opened, 'the tag dialog opened via the binding').to.equal(1);
    } finally {
      await collectUnhandledRejections(() => { el.remove(); });
    }
  });

  it('Ctrl+Shift+B opens the palette prefilled with the switch-branch query', async () => {
    const el = makeShell();
    document.body.appendChild(el);
    try {
      await el.updateComplete;

      const queries: string[] = [];
      (el as any).openCommandPalette = (initialQuery = '') => {
        queries.push(initialQuery);
        return Promise.resolve();
      };

      pressCombo('b', { ctrl: true, shift: true });
      await el.updateComplete;

      expect(queries, 'the palette opened once').to.have.lengthOf(1);
      // Same constant the branch list's context menu uses (R4): one channel,
      // one query string.
      expect(queries[0], 'prefilled with the switch-branch query').to.equal('Switch to ');
    } finally {
      await collectUnhandledRejections(() => { el.remove(); });
    }
  });

  it('handleRedoLastGitAction runs redo_last_action, toasts and refreshes', async () => {
    mockInvoke = (command: string) => {
      if (command === 'redo_last_action') {
        return Promise.resolve({ description: 'rebase onto main' });
      }
      return Promise.resolve(null);
    };
    const el = makeShell();
    document.body.appendChild(el);
    try {
      await el.updateComplete;

      let refreshed = 0;
      (el as any).handleRefresh = () => { refreshed++; return Promise.resolve(); };

      await (el as any).handleRedoLastGitAction();

      const redos = invokeCalls.filter((c) => c.command === 'redo_last_action');
      expect(redos, 'redo_last_action ran once').to.have.lengthOf(1);
      expect((redos[0].args as { path?: string })?.path, 'on the active repo').to.equal(REPO_PATH);
      expect(refreshed, 'the tree refreshed after the redo').to.equal(1);

      const toasts = uiStore.getState().toasts;
      const success = toasts.find((t) => t.type === 'success');
      expect(success, 'a success toast surfaced').to.exist;
      expect(success!.message).to.contain('rebase onto main');
    } finally {
      await collectUnhandledRejections(() => { el.remove(); });
    }
  });

  it('F6 cycles focus between the center pane and the dock (P3-b)', async () => {
    const el = makeShell();
    document.body.appendChild(el);
    try {
      await el.updateComplete;

      const root = el.shadowRoot!;
      const workingCopy = root.querySelector('ui-working-copy');
      const dock = root.querySelector('ui-right-pane');
      expect(workingCopy, 'the center pane is mounted').to.not.equal(null);
      expect(dock, 'the dock is mounted').to.not.equal(null);

      // First press: center (the first Changes row, so s/u stay local).
      pressCombo('F6');
      const firstRow = workingCopy!.shadowRoot!.querySelector('.wc-file');
      expect(
        root.activeElement === firstRow || root.activeElement === workingCopy,
        'focus landed on the center surface',
      ).to.be.true;

      // Second press: the dock.
      pressCombo('F6');
      expect(
        dock!.contains(root.activeElement) || root.activeElement === dock,
        'focus moved to the dock',
      ).to.be.true;

      // Third press: back to the center.
      pressCombo('F6');
      expect(
        workingCopy!.contains(root.activeElement) || root.activeElement === workingCopy,
        'focus returned to the center',
      ).to.be.true;
    } finally {
      await collectUnhandledRejections(() => { el.remove(); });
    }
  });

  it('handleRedoLastGitAction refuses while the repo is busy', async () => {
    const el = makeShell();
    document.body.appendChild(el);
    try {
      await el.updateComplete;

      let warned = 0;
      (el as any).warnRepositoryBusy = () => { warned++; };

      expect(tryAcquireRefOp(REPO_PATH), 'the lock is held by a running operation').to.be.true;
      try {
        await (el as any).handleRedoLastGitAction();
      } finally {
        releaseRefOp(REPO_PATH);
      }

      expect(warned, 'the busy guard warned').to.equal(1);
      expect(
        invokeCalls.filter((c) => c.command === 'redo_last_action'),
        'no git call ran behind the lock',
      ).to.have.lengthOf(0);
    } finally {
      await collectUnhandledRejections(() => { el.remove(); });
    }
  });
});