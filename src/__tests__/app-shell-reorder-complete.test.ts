/**
 * P2b slice 2: shell wiring for the commit→commit reorder drag.
 *
 * The commit list runs the reorder itself and dispatches 'reorder-complete'
 * (bubbles + composed, from the drop handler) carrying the repo it operated
 * on. The shell must route it to the canonical refresh path —
 * refreshConflictDialogRepo → handleRefresh → commitList.refresh — mirroring
 * handleRebaseComplete. The pinned path matters: a mid-operation tab switch
 * must refresh the ORIGINATING repo, not whichever tab is active on landing.
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
type MockInvoke = (command: string, args?: unknown) => Promise<unknown>;

let cbId = 0;
const mockInvoke: MockInvoke = () => Promise.resolve(null);

(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: unknown) => mockInvoke(command, args),
  transformCallback: () => cbId++,
};
(globalThis as Record<string, unknown>).__TAURI_EVENT_PLUGIN_INTERNALS__ = {
  convertCallback: () => 0,
  unregisterListener: () => {},
};

// ── Imports (after Tauri mock) ─────────────────────────────────────────────
import { expect } from '@open-wc/testing';
import type { AppShell } from '../ui/chrome/ui-shell.ts';
import '../ui/chrome/ui-shell.ts';
import { dialogs } from '../stores/dialog.store.ts';
import { uiStore } from '../stores/ui.store.ts';
import type { Repository } from '../types/git.types.ts';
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

// Dialog open-state and toasts are module-level; clear per test (same
// discipline as the other app-shell wiring files).
beforeEach(() => {
  dialogs.reset();
  uiStore.setState({ toasts: [] });
});

describe('app-shell reorder-complete wiring', () => {
  it('routes reorder-complete to the canonical refresh with the carried repo path', async () => {
    const el = document.createElement('ui-shell') as AppShell;
    (el as any).activeRepository = { repository: mockRepo() };
    document.body.appendChild(el);
    try {
      await el.updateComplete;

      const list = el.shadowRoot!.querySelector('ui-commit-list');
      expect(list, 'the commit list is mounted').to.not.equal(null);

      // Stub the canonical refresh entry point and pin the call: the wiring
      // under test is "reorder-complete → refreshConflictDialogRepo(path)".
      const refreshed: Array<string | null> = [];
      (el as any).refreshConflictDialogRepo = (pinned: string | null) => {
        refreshed.push(pinned);
      };

      list!.dispatchEvent(
        new CustomEvent('reorder-complete', {
          detail: { repositoryPath: '/repo/one' },
          bubbles: true,
          composed: true,
        }),
      );

      expect(refreshed, 'the refresh routed once').to.have.lengthOf(1);
      expect(refreshed[0], 'with the pinned repo path').to.equal('/repo/one');
    } finally {
      const rejections = await collectUnhandledRejections(() => {
        el.remove();
      });
      expect(rejections, 'teardown must not reject').to.deep.equal([]);
    }
  });
});