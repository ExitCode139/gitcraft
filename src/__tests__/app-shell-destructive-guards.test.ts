/**
 * Guards on destructive gestures in app-shell.
 *
 * The Abort banner's double-click flag was claimed AFTER its confirm, so it
 * did not guard the case its own comment named. The rest cover the shared
 * working-tree lock every mutating surface claims (banner, keyboard
 * shortcuts, sidebar, palette, toasts) and the repo each pinned confirm
 * targets.
 */

const invokeCallArgs: Array<{ command: string; args: Record<string, unknown> }> = [];
const mockResponses: Record<string, (args: Record<string, unknown>) => unknown> = {};

let cbId = 0;
(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: Record<string, unknown>) => {
    invokeCallArgs.push({ command, args: args || {} });
    const handler = mockResponses[command];
    return Promise.resolve(handler ? handler(args || {}) : null);
  },
  transformCallback: () => cbId++,
};

import { expect } from '@open-wc/testing';
import type { AppShell } from '../ui/chrome/ui-shell.ts';
import '../ui/chrome/ui-shell.ts';
import { dialogs } from '../stores/dialog.store.ts';
// Side-effect import so showPrompt finds the singleton already in the DOM.
import '../ui/dialogs/ui-prompt-dialog.ts';
import type { UiPromptDialog } from '../ui/dialogs/ui-prompt-dialog.ts';
import { uiStore, repositoryStore } from '../stores/index.ts';
import type { Repository, StatusEntry } from '../types/git.types.ts';
import { tryAcquireRefOp, isRefOpRunning, resetRefOpLocks } from '../utils/ref-lock.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * The stash shortcut/palette path asks for an optional stash message. '' is
 * "OK with nothing typed", which keeps git's default naming; null is a
 * dismissal.
 */
function setupMockPrompt(value: string | null): void {
  let dialog = document.querySelector<UiPromptDialog>('ui-prompt-dialog');
  if (!dialog) {
    dialog = document.createElement('ui-prompt-dialog') as UiPromptDialog;
    document.body.appendChild(dialog);
  }
  dialog.open = async () => value;
}

function cleanupMockPrompt(): void {
  const dialog = document.querySelector('ui-prompt-dialog');
  if (dialog) dialog.remove();
}

function mockRepo(path: string, name: string, state = 'clean'): Repository {
  return {
    path,
    name,
    isValid: true,
    isBare: false,
    headRef: 'main',
    detachedHeadOid: null,
    state,
    isShallow: false,
    isPartialClone: false,
    cloneFilter: null,
  } as Repository;
}

/** The shape repositoryStore keeps per open repository. */
function emptyRepoData(repo: Repository) {
  return {
    repository: repo,
    branches: [],
    currentBranch: null,
    remotes: [],
    tags: [],
    stashes: [],
    status: [] as StatusEntry[],
    stagedFiles: [],
    unstagedFiles: [],
  };
}

// Which dialogs are open is module state, and several tests here drive a shell
// that is never connected to the document (so its connectedCallback reset never
// runs). Clear it per test to keep the isolation each instance used to get for
// free from its own `@state()` flags.
beforeEach(() => {
  dialogs.reset();
});

describe('app-shell destructive guards', () => {
  beforeEach(() => {
    resetRefOpLocks();
    invokeCallArgs.length = 0;
    for (const k of Object.keys(mockResponses)) delete mockResponses[k];
    uiStore.setState({ toasts: [] });
    repositoryStore.getState().reset();
    setupMockPrompt('');
  });

  afterEach(() => {
    repositoryStore.getState().reset();
    cleanupMockPrompt();
  });

  function shellOnRepo(state = 'clean'): AppShell {
    const el = document.createElement('ui-shell') as AppShell;
    (el as any).activeRepository = { repository: mockRepo('/repo/one', 'one', state) };
    return el;
  }

  describe('the Abort banner double-click guard', () => {
    it('a double-click raises one confirm and runs one abort', async () => {
      // The flag used to be claimed after the confirm, and there is an IPC
      // round trip between the click and the native dialog taking focus — so a
      // second click landed while it was still false.
      let confirms = 0;
      mockResponses['plugin:dialog|message'] = () => {
        confirms++;
        return 'Ok';
      };
      const el = shellOnRepo('merge');

      await Promise.all([
        (el as any).handleAbortOperation(),
        (el as any).handleAbortOperation(),
      ]);

      expect(confirms, 'one prompt, not two').to.equal(1);
      expect(
        invokeCallArgs.filter((c) => c.command === 'abort_merge').length,
        'the second abort would run against an already-restored tree',
      ).to.equal(1);
    });

    it('declining releases the guard so Abort still works afterwards', async () => {
      mockResponses['plugin:dialog|message'] = () => 'Cancel';
      const el = shellOnRepo('merge');

      await (el as any).handleAbortOperation();
      expect(invokeCallArgs.some((c) => c.command === 'abort_merge')).to.equal(false);

      mockResponses['plugin:dialog|message'] = () => 'Ok';
      await (el as any).handleAbortOperation();

      expect(
        invokeCallArgs.filter((c) => c.command === 'abort_merge').length,
        'a declined abort must not wedge the button',
      ).to.equal(1);
    });

    it('an unabortable state is rejected without claiming the guard', async () => {
      mockResponses['plugin:dialog|message'] = () => 'Ok';
      const el = shellOnRepo('clean');

      await (el as any).handleAbortOperation();

      expect((el as any).abortInProgress, 'the flag is not left set').to.equal(false);
      expect(invokeCallArgs.some((c) => c.command.startsWith('abort_'))).to.equal(false);
    });
  });

  describe('closing the diff pane with unsaved editor text', () => {
    function shellWithDirtyEditor(path: string): AppShell {
      const el = shellOnRepo();
      // `diffView` is a @query getter, so it has to be shadowed on the
      // instance. This stands in for a mounted ui-diff-view whose inline
      // editor holds typed text.
      Object.defineProperty(el, 'diffView', {
        configurable: true,
        get: () => ({ hasUnsavedEdits: true, editingPath: path }),
      });
      dialogs.open('diff');
      return el;
    }

    it('the × button says the edits were discarded rather than dropping them silently', async () => {
      // The editor guards every teardown it can see — Cancel confirms, a file
      // change warns — but ×, Escape and a tab switch are owned by app-shell
      // and just set showDiff = false, unmounting the editor with the text in
      // it. Escape is the sharpest case: the editor says "Esc to cancel" while
      // the header says "Close diff (Esc)".
      const el = shellWithDirtyEditor('src/main.ts');
      uiStore.setState({ toasts: [] });

      (el as any).handleCloseDiff();

      const warning = uiStore.getState().toasts.find((t) => t.type === 'warning');
      expect(warning, 'the loss is reported').to.not.be.undefined;
      expect(warning!.message).to.contain('src/main.ts');
      expect(dialogs.isOpen('diff'), 'and the pane still closes').to.equal(false);
    });

    it('a clean editor closes quietly', async () => {
      const el = shellOnRepo();
      Object.defineProperty(el, 'diffView', {
        configurable: true,
        get: () => ({ hasUnsavedEdits: false, editingPath: null }),
      });
      dialogs.open('diff');
      uiStore.setState({ toasts: [] });

      (el as any).handleCloseDiff();

      expect(uiStore.getState().toasts.length, 'nothing was lost, so nothing is said').to.equal(0);
    });

    it('opening Blame from the commit panel warns the same way', async () => {
      // A fourth app-shell-owned gesture that unmounts the same pane. The ×
      // and the tab switch were guarded; this one swaps ui-diff-view for
      // ui-blame-view through the same `showDiff = false`.
      const el = shellWithDirtyEditor('src/main.ts');
      uiStore.setState({ toasts: [] });

      (el as any).handleShowBlame(
        new CustomEvent('show-blame', { detail: { filePath: 'src/other.ts' } }),
      );

      const warning = uiStore.getState().toasts.find((t) => t.type === 'warning');
      expect(warning, 'the loss is reported').to.not.be.undefined;
      expect(warning!.message).to.contain('src/main.ts');
      expect(dialogs.isOpen('blame'), 'and blame still opens').to.equal(true);
    });

    it('opening file history from the commit panel warns the same way', async () => {
      // Same swap as Blame: the History button in the commit panel replaces
      // ui-diff-view in the center pane, so it drops the typed text with it.
      const el = shellWithDirtyEditor('src/main.ts');
      uiStore.setState({ toasts: [] });

      (el as any).handleShowFileHistory(
        new CustomEvent('show-file-history', { detail: { filePath: 'src/other.ts' } }),
      );

      const warning = uiStore.getState().toasts.find((t) => t.type === 'warning');
      expect(warning, 'the loss is reported').to.not.be.undefined;
      expect(warning!.message).to.contain('src/main.ts');
      expect(dialogs.isOpen('fileHistory'), 'and the history pane still opens').to.equal(true);
    });

    it('closing with no diff open says nothing', async () => {
      const el = shellOnRepo();
      uiStore.setState({ toasts: [] });

      (el as any).handleCloseDiff();

      expect(uiStore.getState().toasts.length).to.equal(0);
    });
  });

  describe('the auto-stash conflict identifies its stash by oid', () => {
    // checkout_with_autostash resolves its own entry by oid because a stash
    // pushed by another surface or a terminal renumbers the list. The result
    // struct dropped that oid, so every frontend caller passed stashIndex: 0
    // and the conflict dialog captured whatever sat at position 0 — then
    // dropped it on Complete, destroying a stash the checkout never created.
    it('carries stashOid from the checkout result into the dialog config', async () => {
      const el = shellOnRepo();
      (el as any).handleAutoStashToast(
        {
          success: true,
          stashed: true,
          stashApplied: false,
          stashConflict: true,
          stashOid: 'deadbeefcafe',
          message: 'conflicts',
        },
        'feature',
        '/repo/one',
      );

      expect((el as any).conflictDialogConfig?.stashOid).to.equal('deadbeefcafe');
    });

    it('leaves stashOid null when the backend reported none', async () => {
      const el = shellOnRepo();
      (el as any).handleAutoStashToast(
        {
          success: true,
          stashed: true,
          stashApplied: false,
          stashConflict: true,
          stashOid: null,
          message: 'conflicts',
        },
        'feature',
        '/repo/one',
      );

      expect((el as any).conflictDialogConfig?.stashOid).to.equal(null);
    });
  });

  describe('the operation banner Abort shares the working-tree lock', () => {
    // An abort is a full working-tree restore, and the banner is the only
    // always-visible non-modal destructive control — so a hard reset from the
    // graph could run beside it, and a sidebar discard could start during the
    // abort's confirm round trip.
    it('is inert while another surface holds the lock', async () => {
      mockResponses['plugin:dialog|confirm'] = () => 'Ok';
      mockResponses['plugin:dialog|message'] = () => 'Ok';
      const el = shellOnRepo('cherrypick');
      tryAcquireRefOp('/repo/one');
      invokeCallArgs.length = 0;

      await (el as any).handleAbortOperation();

      expect(
        invokeCallArgs.some((c) => /^abort_/.test(c.command)),
        'the abort must not run beside another working-tree operation',
      ).to.equal(false);
    });

    it('claims and releases the lock around its own work', async () => {
      mockResponses['plugin:dialog|confirm'] = () => 'Ok';
      mockResponses['plugin:dialog|message'] = () => 'Ok';
      const el = shellOnRepo('cherrypick');

      let heldDuringAbort = false;
      mockResponses['abort_cherry_pick'] = () => {
        heldDuringAbort = isRefOpRunning('/repo/one');
        return null;
      };

      await (el as any).handleAbortOperation();

      expect(heldDuringAbort, 'the sidebar would have seen a free lock').to.equal(true);
      expect(isRefOpRunning('/repo/one'), 'released afterwards').to.equal(false);
    });

    it('a declined confirm releases the lock', async () => {
      mockResponses['plugin:dialog|confirm'] = () => 'Cancel';
      mockResponses['plugin:dialog|message'] = () => 'Cancel';
      const el = shellOnRepo('cherrypick');

      await (el as any).handleAbortOperation();

      expect(isRefOpRunning('/repo/one'), 'a stuck lock would wedge the repo').to.equal(false);
    });
  });

  describe('the keyboard-only surfaces share the working-tree lock', () => {
    // Ctrl+Shift+S and the Force Delete toast action have no rendered control
    // in a list or menu, so the lock sweep never enumerated them — the same
    // stale-enumeration pattern the earlier rounds kept closing. `git stash
    // push` resets the working tree to HEAD and renumbers the stash list; a
    // force delete is the most commit-destructive local operation there is.
    it('create stash is inert while another surface holds the lock', async () => {
      const el = shellOnRepo();
      tryAcquireRefOp('/repo/one');
      invokeCallArgs.length = 0;

      await (el as any).handleCreateStash();

      expect(
        invokeCallArgs.some((c) => c.command === 'create_stash'),
        'a stash must not reset the tree beside another operation',
      ).to.equal(false);
      // Ctrl+Shift+S has no rendered control at all, so a silent refusal is
      // indistinguishable from "the stash was created".
      expect(
        uiStore.getState().toasts.some((t) => /already running/i.test(t.message)),
        'the refusal must be audible',
      ).to.equal(true);
    });

    // Without `-m` every stash falls back to git's "WIP on <branch>: <sha>
    // <subject>" — the commit it was based on, not the stashed work. The panel
    // button and this shortcut run the same operation and report the same
    // "Stash created", so both must be nameable.
    it('a stash started from the shortcut/palette can be named', async () => {
      setupMockPrompt('hotfix wip');
      const el = shellOnRepo();

      await (el as any).handleCreateStash();

      const calls = invokeCallArgs.filter((c) => c.command === 'create_stash');
      expect(calls.length, 'the stash must still be created').to.equal(1);
      expect(calls[0].args.message, 'the typed name must reach git').to.equal('hotfix wip');
    });

    it('cancelling the stash prompt creates no stash and frees the lock', async () => {
      setupMockPrompt(null);
      const el = shellOnRepo();

      await (el as any).handleCreateStash();

      expect(
        invokeCallArgs.some((c) => c.command === 'create_stash'),
        'a dismissed prompt must not reset the working tree',
      ).to.equal(false);
      expect(isRefOpRunning('/repo/one'), 'a stuck lock would wedge the repo').to.equal(false);
    });

    it('create stash holds and releases the lock', async () => {
      const el = shellOnRepo();
      let heldDuringStash = false;
      mockResponses['create_stash'] = () => {
        heldDuringStash = isRefOpRunning('/repo/one');
        return null;
      };

      await (el as any).handleCreateStash();

      expect(heldDuringStash, 'other surfaces would have seen a free lock').to.equal(true);
      expect(isRefOpRunning('/repo/one'), 'released afterwards').to.equal(false);
    });

    it('force delete from a suggestion toast is inert while the lock is held', async () => {
      mockResponses['plugin:dialog|confirm'] = () => 'Ok';
      mockResponses['plugin:dialog|message'] = () => 'Ok';
      const el = shellOnRepo();
      tryAcquireRefOp('/repo/one');
      invokeCallArgs.length = 0;

      (el as any).handleForceDeleteBranch(
        new CustomEvent('x', {
          detail: { branchName: 'feature', repoPath: '/repo/one' },
        }),
      );
      await new Promise((r) => setTimeout(r, 20));

      expect(
        invokeCallArgs.some((c) => c.command === 'delete_branch'),
        'an irreversible delete must not run beside a ref rewrite',
      ).to.equal(false);
      // A toast action button has no ?disabled binding, and clicking it
      // destroys the toast — so a silent refusal takes the affordance away
      // with it and the user is left with no branch deleted and no message.
      expect(
        uiStore.getState().toasts.some((t) => /already running/i.test(t.message)),
        'the refusal must be audible',
      ).to.equal(true);
    });
  });

  describe('the graph branch label shares the lock and says so', () => {
    // The canvas draws its ref labels itself, so this control can render no
    // disabled state — a silent refusal is indistinguishable from a dead
    // click. It is also a SINGLE left-click, the easiest checkout in the app
    // to fire twice.
    it('is inert with a message while another surface holds the lock', async () => {
      const el = shellOnRepo();
      tryAcquireRefOp('/repo/one');
      invokeCallArgs.length = 0;
      uiStore.setState({ toasts: [] });

      await (el as any).handleCheckoutBranchFromGraph(
        new CustomEvent('checkout-branch', { detail: { branchName: 'feature' } }),
      );

      expect(
        invokeCallArgs.some((c) => c.command === 'checkout_with_autostash'),
        'two auto-stash checkouts cross-apply each other\u2019s stashes',
      ).to.equal(false);
      expect(
        uiStore.getState().toasts.some((t) => /already running/i.test(t.message)),
        'a dead click with no message is indistinguishable from a broken app',
      ).to.equal(true);
    });

    it('releases the lock so a later checkout works', async () => {
      const el = shellOnRepo();

      await (el as any).handleCheckoutBranchFromGraph(
        new CustomEvent('checkout-branch', { detail: { branchName: 'feature' } }),
      );

      expect(isRefOpRunning('/repo/one'), 'a stuck lock would wedge the repo').to.equal(false);
    });
  });

  describe('push is serialized', () => {
    // The shortcut has no e.repeat guard, so holding Ctrl+Shift+U fires it
    // many times a second. Its force-push sibling was hardened against exactly
    // this and shares the key, so Push and Force Push are mutually exclusive
    // on one repo too.
    it('a second push is refused while the first is in flight', async () => {
      const el = shellOnRepo();
      let started = 0;
      mockResponses['push'] = () => {
        started++;
        return new Promise(() => {});
      };

      void (el as any).handlePush();
      void (el as any).handlePush();
      await new Promise((r) => setTimeout(r, 20));

      expect(started, 'auto-repeat must not launch concurrent pushes').to.equal(1);
    });
  });

  describe('pull is serialized', () => {
    // Three surfaces reach handlePull — Ctrl+Shift+P, the palette and the
    // "Pull Now" toast action — and none guarded a second call. The backend's
    // ensure_pullable only refuses when a merge is ALREADY unresolved; two
    // pulls that both start clean both pass it, and the second calls
    // repo.merge() on top of the first, deleting MERGE_HEAD and leaving a
    // conflicted index abort_merge then refuses to clean up. Keyboard
    // auto-repeat alone fires this many times a second.
    it('a second pull is refused while the first is in flight', async () => {
      const el = shellOnRepo();
      let started = 0;
      mockResponses['pull'] = () => {
        started++;
        return new Promise(() => {
          /* never resolves — the first pull is still running */
        });
      };
      invokeCallArgs.length = 0;

      void (el as any).handlePull();
      void (el as any).handlePull();
      await new Promise((r) => setTimeout(r, 20));

      expect(started, 'the second pull must not reach the backend').to.equal(1);
      // Reached from a shortcut, the palette and a toast action — none of
      // which carries a ?disabled binding.
      expect(
        uiStore.getState().toasts.some((t) => /already running/i.test(t.message)),
        'the refusal must be audible',
      ).to.equal(true);
    });

    it('holds the shared working-tree lock, so the sidebar is disabled too', async () => {
      // Keying pull separately serialized pull against pull but left every
      // sidebar checkout, discard and reset enabled beside it — and a
      // fast-forward pull runs checkout_tree and moves the branch ref.
      const el = shellOnRepo();
      let heldDuringPull = false;
      mockResponses['pull'] = () => {
        // What ui-branch-list and gn-file-status read to gate their controls.
        heldDuringPull = isRefOpRunning('/repo/one');
        return null;
      };

      await (el as any).handlePull();

      expect(heldDuringPull, 'the sidebar would have seen a free lock').to.equal(true);
      expect(isRefOpRunning('/repo/one'), 'released afterwards').to.equal(false);
    });

    it('a later pull works once the first finished', async () => {
      const el = shellOnRepo();
      let started = 0;
      mockResponses['pull'] = () => {
        started++;
        return null;
      };

      await (el as any).handlePull();
      await (el as any).handlePull();

      expect(started, 'a stuck claim would block pulling for the session').to.equal(2);
    });
  });

  describe('the toast-driven destructive actions claim before their confirm', () => {
    // These three live only on an error-suggestion toast's action button, so
    // they never got the claim-before-confirm guard every dialog-hosted
    // destructive button has. The toast container now guards the double-click
    // itself, but a second dispatch from any source must still be inert.
    function shellWithStoreRepo(): AppShell {
      const el = shellOnRepo();
      repositoryStore.setState({
        openRepositories: [{ repository: mockRepo('/repo/one', 'one') }],
        activeIndex: 0,
      } as any);
      return el;
    }

    it('a second force-push event during the confirm is inert', async () => {
      let confirms = 0;
      mockResponses['plugin:dialog|message'] = () => {
        confirms++;
        return 'Cancel';
      };
      mockResponses['plugin:dialog|confirm'] = () => 'Cancel';
      const el = shellWithStoreRepo();
      document.body.appendChild(el);
      try {
        await (el as any).updateComplete;
        const evt = (): CustomEvent =>
          new CustomEvent('force-push', { detail: { repoPath: '/repo/one' } });
        window.dispatchEvent(evt());
        window.dispatchEvent(evt());
        await new Promise((r) => setTimeout(r, 50));

        expect(confirms, 'one prompt, not two').to.equal(1);
      } finally {
        el.remove();
      }
    });

    it('a second force-delete event during the confirm is inert', async () => {
      let confirms = 0;
      mockResponses['plugin:dialog|message'] = () => {
        confirms++;
        return 'Cancel';
      };
      mockResponses['plugin:dialog|confirm'] = () => 'Cancel';
      const el = shellWithStoreRepo();
      document.body.appendChild(el);
      try {
        await (el as any).updateComplete;
        const evt = (): CustomEvent =>
          new CustomEvent('force-delete-branch', {
            detail: { branchName: 'feature', repoPath: '/repo/one' },
          });
        window.dispatchEvent(evt());
        window.dispatchEvent(evt());
        await new Promise((r) => setTimeout(r, 50));

        expect(confirms).to.equal(1);
      } finally {
        el.remove();
      }
    });

    it('the claim is released, so the action can be retried', async () => {
      let confirms = 0;
      mockResponses['plugin:dialog|message'] = () => {
        confirms++;
        return 'Cancel';
      };
      mockResponses['plugin:dialog|confirm'] = () => 'Cancel';
      const el = shellWithStoreRepo();
      document.body.appendChild(el);
      try {
        await (el as any).updateComplete;
        window.dispatchEvent(
          new CustomEvent('force-push', { detail: { repoPath: '/repo/one' } }),
        );
        await new Promise((r) => setTimeout(r, 50));
        window.dispatchEvent(
          new CustomEvent('force-push', { detail: { repoPath: '/repo/one' } }),
        );
        await new Promise((r) => setTimeout(r, 50));

        expect(confirms, 'declining must not wedge the action forever').to.equal(2);
      } finally {
        el.remove();
      }
    });
  });

  describe('checkout from a graph branch label', () => {
    it('a double-click issues one checkout', async () => {
      // A SINGLE left-click on the label reaches this, so it is the easiest
      // checkout in the app to fire twice. checkout_with_autostash stashes,
      // applies index 0 and drops index 0 — and a stash index is a position, so
      // two runs cross-apply and cross-drop each other's work.
      let resolveCheckout: ((v: unknown) => void) | undefined;
      mockResponses['checkout_with_autostash'] = () =>
        new Promise((r) => {
          resolveCheckout = r;
        });
      const el = shellOnRepo();
      const evt = (): CustomEvent =>
        new CustomEvent('checkout-branch', { detail: { branchName: 'feature' } });

      const first = (el as any).handleCheckoutBranchFromGraph(evt());
      const second = (el as any).handleCheckoutBranchFromGraph(evt());
      await new Promise((r) => setTimeout(r, 10));
      (resolveCheckout as ((v: unknown) => void) | undefined)?.({
        success: true,
        stashed: false,
      });
      await Promise.all([first, second]);

      expect(
        invokeCallArgs.filter((c) => c.command === 'checkout_with_autostash').length,
        'the second click is swallowed',
      ).to.equal(1);
    });

    it('the flag is released so a later checkout still works', async () => {
      mockResponses['checkout_with_autostash'] = () => ({ success: true, stashed: false });
      const el = shellOnRepo();
      const evt = (): CustomEvent =>
        new CustomEvent('checkout-branch', { detail: { branchName: 'feature' } });

      await (el as any).handleCheckoutBranchFromGraph(evt());
      invokeCallArgs.length = 0;
      await (el as any).handleCheckoutBranchFromGraph(evt());

      expect(
        invokeCallArgs.filter((c) => c.command === 'checkout_with_autostash').length,
      ).to.equal(1);
    });
  });

  describe('the command palette checkout shares the graph lock', () => {
    it('is inert while another graph operation is running', async () => {
      // The third checkout surface — round 33 folded the ref menu's and the
      // graph label's into this lock and left the palette's out.
      const el = shellOnRepo();
      tryAcquireRefOp('/repo/one');
      invokeCallArgs.length = 0;

      await (el as any).handleCheckoutBranch(
        new CustomEvent('checkout-branch', {
          detail: { branch: 'feature', repositoryPath: '/repo/one' },
        }),
      );

      expect(
        invokeCallArgs.some((c) => c.command === 'checkout_with_autostash'),
        'two auto-stash checkouts cross-apply each other stashes',
      ).to.equal(false);
    });

    it('releases the lock so a later checkout works', async () => {
      mockResponses['checkout_with_autostash'] = () => ({ success: true, stashed: false });
      const el = shellOnRepo();

      await (el as any).handleCheckoutBranch(
        new CustomEvent('checkout-branch', {
          detail: { branch: 'feature', repositoryPath: '/repo/one' },
        }),
      );

      expect(isRefOpRunning('/repo/one')).to.equal(false);
      expect(invokeCallArgs.some((c) => c.command === 'checkout_with_autostash')).to.equal(true);
    });
  });

  // The banner's Skip confirms only when there IS resolution work to lose. That
  // decision has to be made about the repository the skip will run against —
  // handleSkipOperation resolves `state` and `path` from the pinned repo, but
  // the confirm was reading the ACTIVE tab's conflicted files, so with a pinned
  // path the two disagree in both directions.
  describe('the banner Skip confirm follows the repo it is skipping', () => {
    function conflicted(path: string): StatusEntry {
      return { path, status: 'conflicted', isStaged: false, isConflicted: true };
    }

    function twoRepos(
      oneStatus: StatusEntry[],
      twoStatus: StatusEntry[]
    ): AppShell {
      const one = {
        ...emptyRepoData(mockRepo('/repo/one', 'one', 'cherrypick')),
        status: oneStatus,
      };
      const two = {
        ...emptyRepoData(mockRepo('/repo/two', 'two', 'cherrypick')),
        status: twoStatus,
      };
      repositoryStore.setState({ openRepositories: [one, two], activeIndex: 0 });
      const el = document.createElement('ui-shell') as AppShell;
      (el as any).activeRepository = one;
      return el;
    }

    it('confirms when the PINNED repo has conflicts, even though the active tab has none', async () => {
      mockResponses['plugin:dialog|message'] = () => 'Ok';
      const el = twoRepos([], [conflicted('CONFLICT.md')]);

      await (el as any).handleSkipOperation('/repo/two');

      expect(
        invokeCallArgs.some((c) => c.command === 'plugin:dialog|message'),
        'the resolutions in /repo/two would have been discarded on one click',
      ).to.equal(true);
      const skips = invokeCallArgs.filter((c) => c.command === 'skip_cherry_pick');
      expect(skips.length).to.equal(1);
      expect(skips[0].args).to.deep.equal({ path: '/repo/two' });
    });

    it('does not confirm when only the ACTIVE tab has conflicts', async () => {
      mockResponses['plugin:dialog|message'] = () => 'Ok';
      const el = twoRepos([conflicted('CONFLICT.md')], []);

      await (el as any).handleSkipOperation('/repo/two');

      expect(
        invokeCallArgs.some((c) => c.command === 'plugin:dialog|message'),
        'an empty stop must not be gated behind another repo\u2019s conflicts',
      ).to.equal(false);
      expect(invokeCallArgs.filter((c) => c.command === 'skip_cherry_pick').length).to.equal(1);
    });

    it('spells the state the way the rest of the UI does', async () => {
      mockResponses['plugin:dialog|message'] = () => 'Ok';
      const el = twoRepos([], [conflicted('CONFLICT.md')]);

      await (el as any).handleSkipOperation('/repo/two');

      const confirm = invokeCallArgs.find((c) => c.command === 'plugin:dialog|message');
      expect(
        JSON.stringify(confirm?.args),
        'the banner beside this says "Cherry-pick in progress"',
      ).to.contain('cherry-pick');
      expect(JSON.stringify(confirm?.args)).to.not.contain('cherrypick');
      const toast = uiStore.getState().toasts.find((t) => t.type === 'success');
      expect(toast?.message).to.equal('Skipped cherry-pick');
    });
  });
});
