/**
 * Cleanup-dialog ownership (SRC FIX #12):
 *
 * The sidebar hosts TWO ui-branch-list instances — the local list and the
 * Tower Remote section (`.scope='remote'`). Only the LOCAL list owns the
 * branch-cleanup dialog: the remote list browses remote branches and has
 * nothing to clean up. Before the fix the ownership guard keyed on
 * `remoteName` (the per-remote VIEW-mode prop) alone, so a remote-scope
 * instance passed the guard, registered the `open-branch-cleanup` window
 * listener AND rendered its own dialog — the palette's single open event
 * fanned out into two stacked cleanup dialogs (duplicate rows, strict-mode
 * violations).
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
type MockInvoke = (command: string, args?: unknown) => Promise<unknown>;

let cbId = 0;
let mockInvoke: MockInvoke = () => Promise.resolve(null);

(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: unknown) => {
    return mockInvoke(command, args);
  },
  transformCallback: () => cbId++,
};

// ── Imports (after Tauri mock) ─────────────────────────────────────────────
import { expect, fixture, html } from '@open-wc/testing';
import type { UiBranchList } from '../ui-branch-list.ts';
import '../ui-branch-list.ts';

const REPO_PATH = '/test/repo-cleanup-ownership';

function makeBranch(name: string, isRemote = false) {
  return {
    name,
    shorthand: name,
    isHead: false,
    isRemote,
    upstream: null,
    targetOid: 'abc123',
    aheadBehind: null,
    isStale: false,
  };
}

async function settle(el: UiBranchList): Promise<void> {
  await el.updateComplete;
  await new Promise((r) => setTimeout(r, 0));
  await el.updateComplete;
}

describe('ui-branch-list cleanup-dialog ownership', () => {
  beforeEach(() => {
    mockInvoke = (command: string) => {
      if (command === 'get_branches') {
        return Promise.resolve([makeBranch('main'), makeBranch('origin/main', true)]);
      }
      if (command === 'get_remotes') return Promise.resolve([{ name: 'origin' }]);
      if (command === 'get_hidden_branches') return Promise.resolve([]);
      if (command === 'get_branch_sort_mode') return Promise.resolve('name');
      if (command === 'get_cleanup_candidates') return Promise.resolve([]);
      if (command === 'plugin:dialog|message') return Promise.resolve('Ok');
      return Promise.resolve(null);
    };
  });

  it('the local instance hosts the cleanup dialog', async () => {
    const el = await fixture<UiBranchList>(
      html`<ui-branch-list .repositoryPath=${REPO_PATH}></ui-branch-list>`
    );
    await settle(el);

    expect(
      el.shadowRoot!.querySelector('ui-branch-cleanup-dialog') !== null,
      'the local (owner) list renders the cleanup dialog'
    ).to.be.true;
  });

  it('a remote-scope instance hosts no cleanup dialog', async () => {
    const el = await fixture<UiBranchList>(
      html`<ui-branch-list
        .repositoryPath=${REPO_PATH}
        .scope=${'remote'}
      ></ui-branch-list>`
    );
    await settle(el);

    expect(
      el.shadowRoot!.querySelector('ui-branch-cleanup-dialog') === null,
      'the Remote section list must not render a cleanup dialog'
    ).to.be.true;
  });

  it('the palette open event reaches exactly ONE dialog when both instances are mounted', async () => {
    // The sidebar's real shape: a local list AND a remote-scope list for the
    // same repository. The single `open-branch-cleanup` window event the
    // shell dispatches must fan out into exactly one dialog, not two.
    const local = await fixture<UiBranchList>(
      html`<ui-branch-list .repositoryPath=${REPO_PATH}></ui-branch-list>`
    );
    const remote = await fixture<UiBranchList>(
      html`<ui-branch-list
        .repositoryPath=${REPO_PATH}
        .scope=${'remote'}
      ></ui-branch-list>`
    );
    await settle(local);
    await settle(remote);

    window.dispatchEvent(new CustomEvent('open-branch-cleanup'));
    await settle(local);
    await settle(remote);

    const dialogs = [
      ...local.shadowRoot!.querySelectorAll('ui-branch-cleanup-dialog'),
      ...remote.shadowRoot!.querySelectorAll('ui-branch-cleanup-dialog'),
    ];
    expect(dialogs.length, 'exactly one cleanup dialog across both lists').to.equal(1);
    expect(
      local.shadowRoot!.querySelector('ui-branch-cleanup-dialog') !== null,
      'the one dialog belongs to the local list'
    ).to.be.true;

    // The listener half of the fix (review follow-up): the element count
    // alone only pins the template guard — the event must also OPEN exactly
    // one dialog, the owner's. ui-modal.open is a reflected property, so the
    // open state is DOM-observable as [open] — but it lives inside the
    // DIALOG's own shadow root, which querySelectorAll does not pierce.
    const openModals =
      local
        .shadowRoot!.querySelector('ui-branch-cleanup-dialog')
        ?.shadowRoot?.querySelectorAll('ui-modal[open]') ?? [];
    expect(openModals.length, "the owner's dialog reached its open state").to.equal(1);
  });
});
