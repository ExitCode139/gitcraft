/**
 * P2b slice 4: shell wiring for the stash→HEAD-branch apply drag.
 *
 * ui-branch-list dispatches 'stash-apply-request' (bubbles + composed, from
 * the drop handler on the HEAD row) carrying the dragged Stash. The shell
 * relays it to the stashes center pane's public applyStashFromDrag — the
 * stash panel's own apply flow (lock, oid-resolved index, apply_stash,
 * conflict dialog, refresh event) — via a @query reference (S4-R3). The
 * wiring under test is exactly that relay: no git work in the shell.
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
import type { Repository, Stash } from '../types/git.types.ts';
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

describe('app-shell stash-apply-request wiring', () => {
  it('relays stash-apply-request to the mounted stash panel', async () => {
    const el = document.createElement('ui-shell') as AppShell;
    (el as any).activeRepository = { repository: mockRepo() };
    document.body.appendChild(el);
    try {
      await el.updateComplete;

      // The stash list mounts only in the stashes center mode — a stash drag
      // can only happen there (design §6.3), which is exactly the mode the
      // relay serves.
      (el as any).handleModeChange(
        new CustomEvent('mode-change', { detail: 'stashes' }),
      );
      await el.updateComplete;

      const stashList = el.shadowRoot!.querySelector('ui-stash-list');
      expect(stashList, 'the stash list is mounted in stashes mode').to.not.equal(null);

      // Stub the panel's public entry point and pin the call: the wiring
      // under test is "stash-apply-request → stashList.applyStashFromDrag".
      const applied: Stash[] = [];
      (stashList as any).applyStashFromDrag = (stash: Stash) => {
        applied.push(stash);
      };

      const stash: Stash = { index: 0, message: 'WIP on main', oid: 'oid-wire' };
      // ui-branch-list lives nested inside ui-sidebar; the composed event
      // bubbles through the sidebar into the shell's aside listener exactly
      // like the real drop path, so dispatching from the sidebar host pins
      // the same relay.
      const sidebar = el.shadowRoot!.querySelector('ui-sidebar');
      expect(sidebar, 'the sidebar is mounted').to.not.equal(null);
      sidebar!.dispatchEvent(
        new CustomEvent('stash-apply-request', {
          detail: { stash },
          bubbles: true,
          composed: true,
        }),
      );

      expect(applied, 'the relay called the panel once').to.have.lengthOf(1);
      expect(applied[0], 'with the carried stash').to.deep.equal(stash);
    } finally {
      const rejections = await collectUnhandledRejections(() => {
        el.remove();
      });
      expect(rejections, 'teardown must not reject').to.deep.equal([]);
    }
  });
});