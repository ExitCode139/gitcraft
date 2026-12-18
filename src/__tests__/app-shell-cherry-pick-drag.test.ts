/**
 * P2b slice 1: shell wiring for the commit→branch cherry-pick drag.
 *
 * The branch list dispatches 'cherry-pick-request' (bubbles + composed, from
 * the HEAD row's drop handler); the shell must open the cherry-pick dialog
 * with the carried commit. This is the dialog's FIRST caller — it was mounted
 * in the shell but never `.open()`ed before slice 1.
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
import type { Repository, Commit } from '../types/git.types.ts';
import { collectUnhandledRejections } from '../test-utils/unhandled-rejections.ts';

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

function makeCommit(oid: string): Commit {
  return {
    oid,
    shortId: oid.slice(0, 7),
    message: `commit ${oid}`,
    summary: `commit ${oid}`,
    body: null,
    parentIds: [],
    timestamp: 1700000000,
    author: { name: 'Ada', email: 'ada@example.com', timestamp: 1700000000 },
    committer: { name: 'Ada', email: 'ada@example.com', timestamp: 1700000000 },
  };
}

// Dialog open-state is module-level; clear per test (same discipline as the
// other app-shell wiring files).
beforeEach(() => {
  dialogs.reset();
  uiStore.setState({ toasts: [] });
});

describe('app-shell cherry-pick drag wiring', () => {
  it('opens the cherry-pick dialog with the carried commit on cherry-pick-request', async () => {
    const el = document.createElement('ui-shell') as AppShell;
    (el as any).activeRepository = { repository: mockRepo() };
    document.body.appendChild(el);
    try {
      await el.updateComplete;

      const dialog = el.shadowRoot!.querySelector('ui-cherry-pick-dialog') as any;
      expect(dialog, 'the dialog is rendered (slice 1 is its first caller)').to.not.equal(null);
      const opened: unknown[] = [];
      dialog.open = (commit: unknown) => {
        opened.push(commit);
      };

      const commit = makeCommit('oid-drag');
      const aside = el.shadowRoot!.querySelector('aside');
      expect(aside, 'the sidebar aside is rendered').to.not.equal(null);
      aside!.dispatchEvent(
        new CustomEvent('cherry-pick-request', {
          detail: { commit },
          bubbles: true,
          composed: true,
        }),
      );

      expect(opened, 'the dialog opened once').to.have.lengthOf(1);
      expect(opened[0], 'with the exact commit the branch list carried').to.equal(commit);
    } finally {
      const rejections = await collectUnhandledRejections(() => {
        el.remove();
      });
      expect(rejections, 'teardown must not reject').to.deep.equal([]);
    }
  });
});
