/**
 * Feedback for note writes made in the commit details panel.
 *
 * ui-commit-details owns the notes UI but has no toast of its own, so — like
 * `copy-sha` before it — it announces a successful write with a bubbling
 * `notes-changed` event and app-shell turns that into the confirmation the
 * user sees. Since S5b Task 6 the panel lives in the detail dock's header
 * (commit mode), not the right panel — this covers both halves: the handler's
 * wording, and the binding that carries the event from the dock-hosted panel
 * to the handler.
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
let cbId = 0;
(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: () => Promise.resolve(null),
  transformCallback: () => cbId++,
};

// ── Imports (after Tauri mock) ─────────────────────────────────────────────
import { expect, waitUntil } from '@open-wc/testing';
import type { AppShell } from '../ui/chrome/ui-shell.ts';
import '../ui/chrome/ui-shell.ts';
import { uiStore, repositoryStore } from '../stores/index.ts';
import type { Repository, Commit } from '../types/git.types.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */

function mockRepo(path: string, name: string): Repository {
  return {
    path,
    name,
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

function notesChangedEvent(action: 'added' | 'updated' | 'removed'): CustomEvent {
  return new CustomEvent('notes-changed', {
    detail: { action, commitOid: 'abc123def4567890', notesRef: 'refs/notes/commits' },
    bubbles: true,
    composed: true,
  });
}

function toastMessages(): string[] {
  return uiStore.getState().toasts.map((t) => t.message);
}

function makeCommit(oid: string): Commit {
  const sig = { name: 'Test User', email: 'test@example.com', timestamp: 0 };
  return {
    oid,
    shortId: oid.slice(0, 7),
    message: 'summary\n',
    summary: 'summary',
    body: null,
    author: sig,
    committer: sig,
    parentIds: [],
    timestamp: 0,
  };
}

describe('app-shell note-change feedback', () => {
  beforeEach(() => {
    uiStore.setState({ toasts: [] });
    repositoryStore.getState().reset();
  });

  afterEach(() => {
    repositoryStore.getState().reset();
  });

  const cases: Array<[('added' | 'updated' | 'removed'), string]> = [
    ['added', 'Note added to abc123d'],
    ['updated', 'Note updated on abc123d'],
    ['removed', 'Note removed from abc123d'],
  ];

  for (const [action, message] of cases) {
    it(`confirms a note that was ${action}`, () => {
      const el = document.createElement('ui-shell') as AppShell;
      (el as any).handleNotesChanged(notesChangedEvent(action));

      expect(toastMessages()).to.deep.equal([message]);
      expect(uiStore.getState().toasts[0].type).to.equal('success');
    });
  }

  it('is wired to the dock: a notes-changed from the dock-hosted details panel reaches the handler', async () => {
    const el = document.createElement('ui-shell') as AppShell;
    repositoryStore.getState().addRepository(mockRepo('/repo/one', 'one'), { activate: true });
    document.body.appendChild(el);

    try {
      await el.updateComplete;
      // The dock appears once the shell syncs the active repository from the
      // store (zustand subscribes are change-only, so that sync is not
      // synchronous with the append). The sync counts as a repo switch and
      // clears selection state, so the commit selection is set AFTER it —
      // the same order the user's gestures produce.
      await waitUntil(
        () => el.shadowRoot!.querySelector('ui-right-pane') !== null,
        'the dock renders for an open repository',
      );
      // The details panel lives in the detail dock's header in COMMIT mode,
      // and commit details are graph-mode content (the dock no longer pins a
      // selected commit in working-copy mode). Switch to graph first — the
      // order the user's gestures produce — then select the commit.
      (el as any).handleModeChange(
        new CustomEvent('mode-change', { detail: 'graph' }),
      );
      await el.updateComplete;
      (el as any).selectedCommit = makeCommit('abc123def4567890');
      (el as any).diffCommitFile = { commitOid: 'abc123def4567890', filePath: 'a.ts' };
      await waitUntil(
        () => {
          const dock = el.shadowRoot!.querySelector('ui-right-pane');
          return dock?.shadowRoot?.querySelector('ui-commit-details') !== null;
        },
        'the dock header hosts the commit details panel',
      );
      const dock = el.shadowRoot!.querySelector('ui-right-pane');
      await (dock as unknown as { updateComplete: Promise<unknown> }).updateComplete;

      const details = dock!.shadowRoot!.querySelector('ui-commit-details');
      expect(details, 'the commit details panel renders in the dock header').to.exist;

      // Session restore may have toasted on mount; only the note matters here.
      uiStore.setState({ toasts: [] });
      details!.dispatchEvent(notesChangedEvent('added'));

      await waitUntil(
        () => toastMessages().includes('Note added to abc123d'),
        'a toast confirms the note write',
      );
    } finally {
      el.remove();
    }
  });
});
