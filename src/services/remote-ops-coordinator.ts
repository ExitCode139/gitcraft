/**
 * Remote-Ops Coordinator (D4 Task 6)
 *
 * The fetch/pull/push wrappers and the force paths that lived in ui-shell:
 * handleFetch/handlePull/handlePush (thin pinned delegates onto
 * remote-operations.service's runners), the trigger-pull window event, the
 * force-delete/force-push/force-push-tag toast-action paths, cancel-
 * operation, create-stash and the maintenance trio (gc/fsck/prune).
 *
 * The SHARED locks (runRefExclusive / runPushExclusive / runTagPushExclusive),
 * the destructive-claim set, warnRepositoryBusy, refreshConflictDialogRepo
 * and resolvePinnedRepo stay shell-side and arrive through the host
 * closures -- the same shape operation-flow.service uses. forcePush and
 * forcePushTag are reached through the host (NOT internally) because the
 * contract tests replace the shell's methods at runtime and the coordinator
 * must honour the replacement (Ruling T6-1).
 */

import { msg, str } from '@lit/localize';
import { showToast } from './notification.service.ts';
import { showConfirm, showPrompt } from './dialog.service.ts';
import { repositoryStore, type OpenRepository } from '../stores/index.ts';
import { progressService } from './progress.service.ts';
import * as gitService from './git.service.ts';
import { runFetch, runPull, runPush } from './remote-operations.service.ts';
import { checkPushGuardrail } from './push-guardrail.service.ts';
import {
  confirmGarbageCollection,
  confirmPrune,
  summariseFsck,
  tryAcquireMaintenance,
  tryAcquireMaintenanceReadOnly,
  releaseMaintenance,
  isMaintenanceBlocked,
} from '../utils/maintenance-confirms.ts';

/**
 * The shell-side surface the coordinator drives. Every member derefs the
 * shell at call time: the tests replace the whole host, the shell passes
 * closures over its own locks and delegates.
 */
export interface RemoteOpsHost {
  getActiveRepository(): OpenRepository | null;
  resolvePinnedRepo(repoPath?: string): string | null;
  runRefExclusive(repoPath: string, fn: () => Promise<void>): Promise<void>;
  runPushExclusive(repoPath: string, fn: () => Promise<void>): Promise<void>;
  runTagPushExclusive(
    repoPath: string,
    tagName: string,
    fn: () => Promise<void>
  ): Promise<void>;
  /** False when the claim is already held (a duplicate invoke). */
  tryClaimDestructive(claim: string): boolean;
  releaseDestructive(claim: string): void;
  warnRepositoryBusy(): void;
  refreshConflictDialogRepo(pinnedPath: string): void;
  /** Shell DELEGATES -- the contract tests monkeypatch these on the element. */
  forcePush(repoPath: string): Promise<void>;
  forcePushTag(tagName: string, repoPath: string, remote?: string): Promise<void>;
}

export class RemoteOpsCoordinator {
  constructor(private readonly host: RemoteOpsHost) {}

  // ---------------------------------------------------------------------
  // trigger-pull / force-delete (window events from error-suggestion toasts)
  // ---------------------------------------------------------------------

  handleTriggerPull(e: Event): void {
    const repoPath = this.host.resolvePinnedRepo(
      (e as CustomEvent<{ repoPath?: string }>).detail?.repoPath
    );
    if (!repoPath) return;
    void this.handlePull(repoPath);
  }

  handleForceDeleteBranch(e: CustomEvent<{ branchName?: string; repoPath?: string }>): void {
    const branchName = e.detail?.branchName;
    const repoPath = e.detail?.repoPath;
    if (branchName && repoPath) {
      // The SHARED working-tree lock, not a private key. Its sibling
      // handleRefDeleteBranch says why: a delete can run concurrently with a
      // still-running merge or rebase, and this flag is the only thing
      // serializing them. Keying it privately left the toast button live while
      // every menu was greyed out.
      //
      // runRefExclusive reports the refusal itself, which matters here: a toast
      // action button carries no ?disabled binding, and clicking it destroys
      // the toast -- so a silent refusal takes the affordance away with it.
      void this.host.runRefExclusive(repoPath, () =>
        this.forceDeleteBranch(branchName, repoPath)
      );
    }
  }

  async forceDeleteBranch(branchName: string, repoPath: string): Promise<void> {
    // The repo comes from the event, NOT from activeRepository. This runs from
    // an 8-second error toast, and nothing clears toasts on a repository
    // switch -- so resolving the repo at click time force-deleted from whichever
    // tab was active by then. With two repos both holding a branch of the same
    // name, that discarded unmerged commits in the repo the user never aimed
    // at, under a confirm quoting facts measured in the other one.
    const repo = repositoryStore
      .getState()
      .openRepositories.find((r) => r.repository.path === repoPath);
    if (!repo) {
      showToast(
        msg(str`Cannot force delete ${branchName}: its repository is no longer open`),
        'warning'
      );
      return;
    }

    // This fires from the "Force Delete" action on an error-suggestion toast,
    // i.e. one click away from an ordinary delete that just failed as unmerged.
    // Force-deleting discards commits that exist on no other ref, so it needs
    // its own gate -- the sidebar escalation (ui-branch-list.ts) re-confirms
    // here too, and the toast button must not be the cheaper route to the same
    // irreversible outcome.
    const confirmed = await showConfirm(
      msg('Force Delete Branch'),
      msg(str`"${branchName}" in ${repo.repository.name} has commits that are not `) +
        msg(str`merged anywhere else. Force deleting it discards those commits `) +
        msg(str`permanently — they will be recoverable only through the reflog. `) +
        msg(str`Continue?`),
      'warning'
    );

    if (!confirmed) return;

    try {
      const result = await gitService.deleteBranch(repoPath, branchName, true);
      if (result.success) {
        this.host.refreshConflictDialogRepo(repoPath);
        showToast(msg(str`Force deleted branch ${branchName}`), 'success');
      } else {
        showToast(result.error?.message || msg('Force delete failed'), 'error');
      }
    } catch (err) {
      showToast(
        msg(str`Force delete failed: ${err instanceof Error ? err.message : msg('Unknown error')}`),
        'error'
      );
    }
  }

  // ---------------------------------------------------------------------
  // force-push / force-push-tag (window events from rejected-push toasts)
  // ---------------------------------------------------------------------

  handleForcePush(e: Event): void {
    const repoPath = this.host.resolvePinnedRepo(
      (e as CustomEvent<{ repoPath?: string }>).detail?.repoPath
    );
    if (!repoPath) return;
    void this.host.runPushExclusive(repoPath, () => this.host.forcePush(repoPath));
  }

  async forcePush(repoPath: string): Promise<void> {
    const repo = repositoryStore
      .getState()
      .openRepositories.find((r) => r.repository.path === repoPath);
    if (!repo) return;

    // Names the BRANCH, not just the repository: this is the one operation in
    // the app that can discard commits belonging to someone else, so the
    // confirm has to say which ref it is about to overwrite.
    const branch = repo.currentBranch?.shorthand ?? repo.repository.headRef;
    const confirmed = await showConfirm(
      msg('Force Push'),
      msg(str`This replaces "${branch}" on the remote of ${repo.repository.name} with your `) +
        msg(str`local commits. Any commits on the remote that you do not have will be `) +
        msg(str`removed from it. The push is refused if the remote has moved since your `) +
        msg(str`last fetch.`),
      'error'
    );
    if (!confirmed) return;
    // The same guardrail plain pushes go through: force-pushing agent output
    // must not be the way around it.
    if (!(await checkPushGuardrail(repoPath))) return;

    const opId = progressService.startOperation('push', msg('Force pushing to remote...'), {
      cancellable: true,
    });
    const result = await gitService.push({
      path: repoPath,
      forceWithLease: true,
      silent: true,
      operationId: opId,
    });
    if (result.success) {
      progressService.completeOperation(opId);
      // No success toast here: the backend emits remote-operation-completed and
      // setupRemoteOperationListeners toasts it -- naming the branch and remote,
      // which this one could not. Adding a second stacked two messages on one
      // click, the same rule handleFetch/handlePull/handlePush already follow.
      this.host.refreshConflictDialogRepo(repoPath);
    } else {
      progressService.failOperation(opId);
      if (gitService.isOperationCancelled(result.error)) {
        showToast(msg('Force push cancelled'), 'info');
      } else if (!gitService.isNetworkGateRefusal(result.error)) {
        // NOT through showErrorWithSuggestion: a force push that is itself
        // rejected would match the same branch that produced this toast and
        // offer Force Push again, an unbounded loop over the one action that
        // discards remote commits.
        showToast(result.error?.message || msg('Force push failed'), 'error');
      }
    }
  }

  handleForcePushTag(
    e: CustomEvent<{ tagName?: string; repoPath?: string; remote?: string }>
  ): void {
    const detail = e.detail;
    const tagName = detail?.tagName;
    const repoPath = this.host.resolvePinnedRepo(detail?.repoPath);
    // The remote the rejected push was aimed at. Re-resolving it here would
    // force-move the tag on whatever the backend picks -- for a fork checkout
    // that is `origin`, not the `upstream` the user chose -- and report success.
    const remote = detail?.remote;
    if (!tagName || !repoPath) return;
    // The SHARED tag-push key, not a private one. This slot is held across the
    // "this moves the remote tag" confirm, and the sidebar's Push and the graph
    // ref menu's Push Tag claim the same key -- so neither can push the tag out
    // from under the force push the user is authorising.
    void this.host.runTagPushExclusive(repoPath, tagName, () =>
      this.host.forcePushTag(tagName, repoPath, remote)
    );
  }

  async forcePushTag(
    tagName: string,
    repoPath: string,
    remote?: string
  ): Promise<void> {
    const repo = repositoryStore
      .getState()
      .openRepositories.find((r) => r.repository.path === repoPath);
    if (!repo) return;

    const remoteResult = await gitService.getPushRemote(repoPath, remote);
    if (!remoteResult.success || !remoteResult.data) {
      showToast(
        msg(str`Could not determine the tag destination: ${remoteResult.error?.message ?? msg('Unknown error')}`),
        'error'
      );
      return;
    }
    const destination = remoteResult.data;

    const confirmed = await showConfirm(
      msg('Force Push Tag'),
      msg(str`This moves the tag "${tagName}" on "${destination}" in `) +
        msg(str`${repo.repository.name} to your local commit. Anyone who already fetched `) +
        msg(str`the tag keeps the old one until they delete it locally.`),
      'error'
    );
    if (!confirmed) return;

    const result = await gitService.pushTag({
      path: repoPath,
      name: tagName,
      force: true,
      // Always explicit: the destination was resolved above, so the confirm,
      // the toast and git.service's allowlist/token lookups all name the same
      // remote.
      remote: destination,
    });
    if (result.success) {
      showToast(msg(str`Force pushed tag ${tagName} to ${destination}`), 'success');
      this.host.refreshConflictDialogRepo(repoPath);
    } else if (!gitService.isNetworkGateRefusal(result.error)) {
      // Plain toast, same reason as forcePush: routing through the suggestion
      // service would offer Force Push Tag again.
      showToast(result.error?.message || msg('Force push tag failed'), 'error');
    }
  }

  // ---------------------------------------------------------------------
  // fetch / pull / push (shortcut + palette + toolbar convergence point)
  // ---------------------------------------------------------------------

  handleFetch(): Promise<void> {
    // Pinned before the runner's awaits: a fetch is a slow network op, so if
    // the user switches tabs while it runs the refresh and any error must name
    // the repo the fetch ran ON, not whichever tab is active when it returns.
    const repoPath = this.host.getActiveRepository()?.repository.path;
    if (!repoPath) return Promise.resolve();
    // The lock, the cancellable progress row, the failure reporting and the
    // refresh all live in remote-operations.service, shared with the context
    // dashboard's and the toolbar's Fetch/Pull/Push buttons -- the only
    // mouse-reachable routes to these three operations, which used to run
    // their own divergent copies of all of it. The runner starts the row with
    // `{cancellable: true}` and hands its id to the backend, so the row's
    // Cancel button really aborts the transfer whichever surface started it.
    // The coalescing that matters here is still in force: keyboardService has
    // no e.repeat guard, so HOLDING Ctrl+Shift+F fires many times a second,
    // and every repeat used to launch a fully concurrent fetch.
    //
    // No has-a-remote check here either, and deliberately: these three
    // handlers are where the shortcut, the palette and the native menu
    // converge, and a check written HERE would still leave the dashboard's
    // direct calls to the runner out. The runner refuses a repository with no
    // remote itself, with the toolbar's own wording.
    return runFetch(repoPath);
  }

  handlePull(pinnedRepoPath?: string): Promise<void> {
    // pinnedRepoPath comes from a suggestion toast's Pull Now, which must pull
    // the repo whose push failed even if the user has since switched tabs.
    const repoPath = pinnedRepoPath ?? this.host.getActiveRepository()?.repository.path;
    if (!repoPath) return Promise.resolve();
    // Claims the SHARED working-tree lock inside the runner, not a private
    // key: a pull's fast-forward runs checkout_tree and its merge and rebase
    // paths rewrite the tree outright, so it must exclude every sidebar
    // checkout, discard and reset -- not just other pulls. The runner also owns
    // the cancellable progress row and the MERGE_CONFLICT/REBASE_CONFLICT
    // routing into the resolution dialog.
    return runPull(repoPath);
  }

  handlePush(): Promise<void> {
    const repoPath = this.host.getActiveRepository()?.repository.path;
    if (!repoPath) return Promise.resolve();
    // The runner claims the same push slot handleForcePush holds across its
    // confirm, which is what keeps Push and Force Push mutually exclusive on
    // one repository.
    return runPush(repoPath);
  }

  handleCancelOperation(e: CustomEvent<{ id: string }>): void {
    progressService.cancelOperation(e.detail.id);
  }

  // ---------------------------------------------------------------------
  // create stash (shortcut + palette)
  // ---------------------------------------------------------------------

  handleCreateStash(): Promise<void> {
    const active = this.host.getActiveRepository();
    if (!active) return Promise.resolve();
    // Pinned: if the user switches tabs while the stash is being created, the
    // refresh must target the repo that was stashed, not the active tab.
    const repoPath = active.repository.path;
    // `git stash push` resets the working tree to HEAD and prepends to the
    // stash list, renumbering every entry -- a full working-tree mutation. The
    // shortcut fires through open dialogs, and it was for a long time the only
    // route to a stash at all, so it was never in the enumeration the lock
    // sweep worked from.
    return this.host.runRefExclusive(repoPath, () => this.createStashOnRepo(repoPath));
  }

  private async createStashOnRepo(repoPath: string): Promise<void> {
    // Prompted here too, not only in the stash panel: the shortcut, the palette
    // and the panel button run the same operation and report the same "Stash
    // created", so a keyboard-started stash must be nameable as well --
    // otherwise it is an indistinguishable "WIP on <branch>". null is a
    // dismissal; '' keeps git's default name. The lock is claimed by
    // runRefExclusive before this runs and released in its finally, so the
    // cancel path needs no extra bookkeeping.
    const message = await showPrompt(
      msg('Stash Changes'),
      msg('Message for this stash (optional):'),
      '',
      'WIP'
    );
    if (message === null) return;
    const stashMessage = message.trim();

    // includeUntracked matches the stash-list button (ui-stash-list.ts): both
    // surfaces report an identical "Stash created", so they must stash the same
    // set -- otherwise the shortcut silently leaves untracked files behind and
    // the divergence only surfaces during a later checkout or clean.
    const result = await gitService.createStash({
      path: repoPath,
      // Undefined, not '': the backend only falls back to git's WIP name when
      // no message is sent (src-tauri/src/commands/stash.rs).
      message: stashMessage || undefined,
      includeUntracked: true,
    });
    if (result.success) {
      if (result.data === null) {
        // Clean working tree: nothing to stash -- informational, not an error.
        showToast(msg('No local changes to save'), 'info');
        return;
      }
      showToast(msg('Stash created'), 'success');
      this.host.refreshConflictDialogRepo(repoPath);
    } else {
      showToast(result.error?.message ?? msg('Failed to create stash'), 'error');
    }
  }

  // ---------------------------------------------------------------------
  // maintenance (palette + Repository Health dialog + ref context menu)
  // ---------------------------------------------------------------------

  async handleRunGc(aggressive = false): Promise<void> {
    const active = this.host.getActiveRepository();
    if (!active) return;

    // Pinned before the confirm await, like every other destructive handler --
    // and because reading it afterwards would also re-dereference a possibly
    // null activeRepository inside a floating promise.
    const repoPath = active.repository.path;

    // Checked before the confirm so a destructive prompt is never shown for a
    // run the shared claim below was always going to refuse.
    if (isMaintenanceBlocked(repoPath)) {
      this.host.warnRepositoryBusy();
      return;
    }

    // Claimed BEFORE the confirm, not only checked. showConfirm is an IPC round
    // trip before the native dialog takes focus, and the palette entry can be
    // re-invoked through it -- so a double-invoke read and dismissed the same
    // "permanently deletes unreachable objects" warning twice for one gesture.
    // The claim's owner releases it, including on a declined confirm.
    const claim = `maintenance:${repoPath}`;
    if (!this.host.tryClaimDestructive(claim)) return;
    try {
      // Shared with the Repository Health dialog so the two surfaces that reach
      // this command cannot drift apart on whether it is gated.
      if (!(await confirmGarbageCollection(aggressive))) return;

      // Claimed AFTER the confirm (a declined confirm must not hold the slot) and
      // shared with the Repository Health dialog, which reaches the same three
      // commands. Only the dialog tracked concurrency, so a palette run could
      // start a second gc over the dialog's -- or race a prune against it on the
      // objects directory, which git does not serialise at all.
      if (!tryAcquireMaintenance(repoPath)) {
        this.host.warnRepositoryBusy();
        return;
      }

      try {
        // silent: the service toasts by default; this handler owns the message.
        const result = await gitService.runGc({ path: repoPath, aggressive, silent: true });
        showToast(
          result.success
            ? aggressive
              ? msg('Aggressive garbage collection completed')
              : msg('Garbage collection completed')
            : msg(str`Garbage collection failed: ${result.error?.message ?? msg('Unknown error')}`),
          result.success ? 'success' : 'error'
        );
      } finally {
        releaseMaintenance(repoPath);
      }
    } finally {
      this.host.releaseDestructive(claim);
    }
  }

  async handleRunFsck(): Promise<void> {
    const active = this.host.getActiveRepository();
    if (!active) return;

    const repoPath = active.repository.path;

    // Read-only: fsck writes nothing, so it must not take the exclusive
    // working-tree lock -- see tryAcquireMaintenanceReadOnly.
    if (!tryAcquireMaintenanceReadOnly(repoPath)) {
      this.host.warnRepositoryBusy();
      return;
    }

    // silent: the service toasts by default; this handler owns the message.
    const result = await gitService
      .runFsck({ path: repoPath, full: true, silent: true })
      .finally(() => releaseMaintenance(repoPath));

    // Reporting IS this command's purpose, so report what git actually said.
    // `git fsck` exits 0 while printing "dangling commit" / "unreachable blob"
    // warnings, and run_fsck packs that output into `message` -- asserting a
    // clean bill of health from the exit code alone would hide it.
    showToast(
      result.success
        ? summariseFsck(result.data?.message)
        : msg(str`Repository integrity check failed: ${result.error?.message ?? msg('Unknown error')}`),
      result.success ? 'success' : 'error'
    );
  }

  async handleRunPrune(): Promise<void> {
    const active = this.host.getActiveRepository();
    if (!active) return;

    const repoPath = active.repository.path;

    if (isMaintenanceBlocked(repoPath)) {
      this.host.warnRepositoryBusy();
      return;
    }

    // Claimed before the confirm -- see handleRunGc.
    const claim = `maintenance:${repoPath}`;
    if (!this.host.tryClaimDestructive(claim)) return;
    try {
      if (!(await confirmPrune())) return;

      if (!tryAcquireMaintenance(repoPath)) {
        this.host.warnRepositoryBusy();
        return;
      }

      // silent: the service toasts by default; this handler owns the message.
      const result = await gitService
        .runPrune({ path: repoPath, silent: true })
        .finally(() => releaseMaintenance(repoPath));
      showToast(
        result.success
          ? msg('Pruned unreachable objects')
          : msg(str`Prune failed: ${result.error?.message ?? msg('Unknown error')}`),
        result.success ? 'success' : 'error'
      );
    } finally {
      this.host.releaseDestructive(claim);
    }
  }
}