/**
 * Operation Flow Service (D4 Task 5)
 *
 * The conflict/operation half of ui-shell: the merge/rebase/cherry-pick
 * completion events, the pinned conflict-dialog open, the abort/skip
 * guards and the pinned-repo resolver. The @state conflict fields, the
 * progress subscription and the ref lock stay shell-side; everything the
 * service writes arrives through the host closures (the same shape
 * repo-telemetry.service uses). The state tables and operationLabel are
 * EXPORTED because the operation banner's template consumes them directly.
 */

import { msg, str } from '@lit/localize';
import { showToast, notifyWarning } from './notification.service.ts';
import { showConfirm } from './dialog.service.ts';
import { dialogs } from '../stores/dialog.store.ts';
import { repositoryStore, type OpenRepository } from '../stores/index.ts';
import { settingsStore } from '../stores/settings.store.ts';
import { loggers } from '../utils/logger.ts';
import * as gitService from './git.service.ts';
import type { GitflowFinishContext } from '../ui/dialogs/ui-conflict-resolution-dialog.ts';
import type { RepositoryState } from '../types/git.types.ts';

const log = loggers.ui;

/** The conflict dialog's operation vocabulary. */
export type ConflictOperationType =
  | 'merge'
  | 'rebase'
  | 'cherry-pick'
  | 'revert'
  | 'stash';

/**
 * Repository states an abort can drive.
 *
 * The banner's Abort button and handleAbortOperation BOTH read this, so the
 * UI can never offer an abort the handler will refuse. States like bisect or
 * an in-progress mailbox apply have no abort command here (a bisect exits via
 * the bisect dialog's Reset).
 */
export const ABORTABLE_STATES: readonly RepositoryState[] = [
  'cherrypick',
  'merge',
  'rebase',
  'rebase-interactive',
  'rebase-merge',
  'revert',
];

/**
 * Repository states that have a working skip command.
 *
 * The banner's Skip button and handleSkipOperation BOTH read this, so the UI
 * can never offer a skip the handler will refuse. Rebase is intentionally
 * absent: `skip_rebase_commit` exists in the backend but is not wired to this
 * control, and listing it here without a switch arm would render a dead
 * button.
 */
export const SKIPPABLE_STATES: readonly RepositoryState[] = [
  'cherrypick',
  'revert',
];

/**
 * How a repository state reads in user-facing prose.
 *
 * The stored state is git's own token, so the raw value produces "Skipped
 * cherrypick" / "Abort cherrypick?" -- wording that appears nowhere else in
 * the app. The banner beside these controls already says "Cherry-pick in
 * progress", and the conflict dialog's own Skip/Abort toasts say
 * "cherry-pick"; this keeps the banner's confirms and toasts consistent with
 * both.
 */
export function operationLabel(state: RepositoryState): string {
  return state === 'cherrypick' ? 'cherry-pick' : state;
}

/** These operations can have conflicts that need resolution. */
export function canResolveConflicts(state: string): boolean {
  return [
    'cherrypick',
    'merge',
    'rebase',
    'rebase-interactive',
    'rebase-merge',
    'revert',
  ].includes(state);
}

/**
 * Derive which operation the current index conflicts belong to from the
 * repository state. A CLEAN state with conflicted files means a stash apply
 * conflicted -- the only conflict source that leaves no in-progress state.
 * Returns null for states this dialog cannot drive (an external `git am` /
 * `git bisect`): its Complete does not run their --continue and its
 * stash-flavored Abort would discard the conflicted files while leaving the
 * operation wedged mid-flight.
 */
export function deriveConflictOperationType(
  state: string
): ConflictOperationType | null {
  if (state === 'cherrypick') return 'cherry-pick';
  if (state === 'rebase' || state === 'rebase-interactive' || state === 'rebase-merge')
    return 'rebase';
  if (state === 'revert') return 'revert';
  if (state === 'merge') return 'merge';
  if (state === 'clean') return 'stash';
  return null;
}

/**
 * A suggestion toast lives 8 seconds and nothing clears toasts on a repo
 * switch, so an action clicked from one must run against the repo that
 * FAILED -- not whichever tab happens to be active by then.
 *
 * Pure-ish: the active path is passed in (Task 6's coordinator and the shell
 * delegate each deref their own view). A pinned path that is no longer OPEN
 * resolves to null (with a toast) rather than silently retargeting.
 */
export function resolvePinnedRepo(
  repoPath: string | null | undefined,
  activePath: string | null
): string | null {
  if (!repoPath) return activePath;
  const open = repositoryStore
    .getState()
    .openRepositories.some((r) => r.repository.path === repoPath);
  if (!open) {
    showToast(msg('That repository is no longer open'), 'warning');
    return null;
  }
  return repoPath;
}

/**
 * The shell-side surface the service drives. Every member derefs the shell at
 * call time: the tests replace the whole host, the shell passes closures over
 * its own @state fields and methods.
 */
export interface OperationFlowHost {
  getActiveRepository(): OpenRepository | null;
  getConflictOperationType(): ConflictOperationType;
  setConflictOperationType(type: ConflictOperationType): void;
  setConflictStashIndex(index: number): void;
  setConflictStashOid(oid: string | null): void;
  setConflictDropStashOnComplete(drop: boolean): void;
  setConflictSquashMerge(squash: boolean): void;
  setConflictGitflowFinish(context: GitflowFinishContext | null): void;
  setConflictInitialFilePath(path: string | null): void;
  setConflictStashSourceCertain(certain: boolean): void;
  /** Reset the completion semantics to defaults (shell method). */
  resetConflictDetailState(): void;
  claimRefOperation(path: string): boolean;
  releaseRefOperation(path: string): void;
  warnRepositoryBusy(): void;
  refreshConflictDialogRepo(pinnedPath: string | null): void;
  /** The open conflict dialog's pinned repoPath, or null while shut. */
  getConflictDialogRepoPath(): string | null;
  getAbortInProgress(): boolean;
  setAbortInProgress(inProgress: boolean): void;
  getSkipInProgress(): boolean;
  setSkipInProgress(inProgress: boolean): void;
  revealCommitInGraph(oid: string): void;
  /** The shell's staged conflict* fields, sampled together for the dialog open. */
  getConflictSnapshot(): {
    initialFilePath: string | null;
    stashSourceCertain: boolean;
    stashIndex: number;
    stashOid: string | null;
    dropStashOnComplete: boolean;
    squashMerge: boolean;
    gitflowFinish: GitflowFinishContext | null;
  };
}

export class OperationFlowService {
  constructor(private readonly host: OperationFlowHost) {}

  // Handle merge-conflict events from branch list (e.g., sidebar merge
  // resulting in conflicts)
  handleMergeConflict(e?: Event): void {
    const detail = (
      e as CustomEvent<{ repositoryPath?: string; operationType?: 'merge' | 'rebase' }> | undefined
    )?.detail;
    // A pull configured to rebase raises REBASE_CONFLICT, and the dialog's
    // Complete/Abort actions differ per operation -- continuing a rebase is not
    // committing a merge. Dispatchers that omit the type are all merges, so the
    // default keeps them working unchanged.
    this.host.setConflictOperationType(detail?.operationType ?? 'merge');
    this.host.resetConflictDetailState();
    this.openConflictDialogPinned(detail?.repositoryPath);
    this.host.refreshConflictDialogRepo(detail?.repositoryPath ?? null);
  }

  /**
   * Open the conflict dialog with the staged conflict* fields snapshotted
   * and pinned to the repository that is active NOW. Refuses to retarget an
   * ALREADY-OPEN dialog: a new conflicting operation on another repo (or
   * even this one) must not hijack an in-flight resolution's repo,
   * operation type, or completion semantics.
   */
  openConflictDialogPinned(repoPathOverride?: string): void {
    // The conflicting operation ran on a repo path captured BEFORE its
    // await -- pass that path in. Falling back to the active repo is only
    // safe for synchronous open paths; after an await the user may have
    // switched tabs, and pinning the now-active repo would trap them in a
    // dialog whose Complete/Abort target a repo with no operation at all.
    const repoPath =
      repoPathOverride ?? this.host.getActiveRepository()?.repository.path;
    if (!repoPath) return;
    // The tab may have been CLOSED during the operation's await -- a dialog
    // pinned to a closed repo would float over the empty screen with a
    // post-close refresh that no-ops. The repo on disk still holds the
    // in-progress operation; re-opening the tab surfaces it again.
    if (
      repoPath !== this.host.getActiveRepository()?.repository.path &&
      !repositoryStore
        .getState()
        .openRepositories.some((r) => r.repository.path === repoPath)
    ) {
      showToast(
        msg('Conflicts were detected in a repository whose tab was closed — reopen it to resolve them'),
        'warning'
      );
      return;
    }
    if (dialogs.isOpen('conflict')) {
      showToast(
        msg('A conflict resolution is already in progress — finish or close it first'),
        'warning'
      );
      return;
    }
    const snapshot = this.host.getConflictSnapshot();
    dialogs.open('conflict', {
      repoPath,
      operationType: this.host.getConflictOperationType(),
      initialFilePath: snapshot.initialFilePath,
      stashSourceCertain: snapshot.stashSourceCertain,
      stashIndex: snapshot.stashIndex,
      stashOid: snapshot.stashOid,
      dropStashOnComplete: snapshot.dropStashOnComplete,
      squashMerge: snapshot.squashMerge,
      gitflowFinish: snapshot.gitflowFinish,
    });
  }

  closeConflictDialog(): void {
    dialogs.close('conflict');
  }

  // Handle gitflow events (init, feature/release/hotfix operations) to trigger
  // refresh
  handleGitflow(e: Event): void {
    // Pinned refresh, like every other operation completion: the gitflow
    // command ran on the repo the panel showed at click time, which may be
    // backgrounded by the time it finishes.
    const detail = (e as CustomEvent<{ repositoryPath?: string }>).detail;
    this.host.refreshConflictDialogRepo(detail?.repositoryPath ?? null);
  }

  // Handle show-commit events (e.g., from reflog dialog "Show in graph")
  handleShowCommit(e: Event): boolean {
    const customEvent = e as CustomEvent<{ oid: string; repositoryPath?: string }>;
    if (!customEvent.detail?.oid) return false;
    const repoPath = customEvent.detail.repositoryPath;
    if (repoPath && this.host.getActiveRepository()?.repository.path !== repoPath) {
      showToast(
        msg('Repository changed — switch back to that repository tab to view this commit in the graph'),
        'info',
        4000
      );
      return false;
    }
    this.host.revealCommitInGraph(customEvent.detail.oid);
    return true;
  }

  handleRebaseComplete(e: Event): void {
    const detail = (e as CustomEvent<{ repositoryPath?: string }>).detail;
    this.host.refreshConflictDialogRepo(detail?.repositoryPath ?? null);
  }

  /** The window 'trigger-abort' event: pinned resolve, then the guarded abort. */
  handleTriggerAbort(e: Event): void {
    const repoPath = resolvePinnedRepo(
      (e as CustomEvent<{ repoPath?: string }>).detail?.repoPath,
      this.host.getActiveRepository()?.repository.path ?? null
    );
    if (!repoPath) return;
    void this.handleAbortOperation(repoPath);
  }

  handleCherryPickComplete(e: CustomEvent): void {
    const { sourceCommit, noCommit, repositoryPath } = e.detail;
    if (noCommit) {
      showToast(
        msg(str`Staged changes from ${sourceCommit.oid.substring(0, 7)}`),
        'success'
      );
    } else {
      showToast(
        msg(str`Cherry-picked ${sourceCommit.oid.substring(0, 7)}`),
        'success'
      );
    }
    // Pinned refresh: after a mid-operation tab switch the cherry-pick
    // completed on the ORIGINATING repo -- refreshing the active tab would
    // leave that repo's graph and state stale until the file watcher fires.
    this.host.refreshConflictDialogRepo(repositoryPath ?? null);
  }

  handleCherryPickConflict(e: Event): void {
    const detail = (e as CustomEvent<{ repositoryPath?: string }>).detail;
    this.showCherryPickConflict(detail?.repositoryPath);
  }

  /**
   * The one "a cherry-pick stopped on conflicts" surface, shared by the
   * cherry-pick dialog's event and the graph's batch pick. Both leave the
   * repository in the same state, so both must reach the same dialog -- a
   * second mechanism for the batch case would have to re-implement continue,
   * skip and abort.
   */
  showCherryPickConflict(repositoryPath?: string): void {
    // Show conflict resolution dialog
    this.host.setConflictOperationType('cherry-pick');
    this.host.resetConflictDetailState();
    this.openConflictDialogPinned(repositoryPath);
    notifyWarning(
      msg('Cherry-pick Conflict'),
      msg('Conflicts detected during cherry-pick. Please resolve conflicts to continue.'),
      !settingsStore.getState().showNativeNotifications
    );
    this.host.refreshConflictDialogRepo(repositoryPath ?? null);
  }

  handleConflictResolved(): void {
    const pinnedPath = this.host.getConflictDialogRepoPath();
    this.closeConflictDialog();
    this.host.refreshConflictDialogRepo(pinnedPath);
  }

  handleConflictAborted(): void {
    const pinnedPath = this.host.getConflictDialogRepoPath();
    this.closeConflictDialog();
    this.host.refreshConflictDialogRepo(pinnedPath);
  }

  /** `pinnedRepoPath` is optional, so this must NEVER be bound directly as an
   * event handler -- a MouseEvent would arrive in that slot and the lookup
   * would silently find no repo, making Abort do nothing. Bind it as
   * `() => handleAbortOperation()`. */
  async handleAbortOperation(pinnedRepoPath?: string): Promise<void> {
    if (this.host.getAbortInProgress()) return;

    // An abort discards the in-progress operation AND any conflict resolution,
    // so a toast action must target the repo that failed, not the active tab.
    const repo = pinnedRepoPath
      ? repositoryStore
          .getState()
          .openRepositories.find((r) => r.repository.path === pinnedRepoPath)
      : this.host.getActiveRepository();
    if (!repo) return;

    const state = repo.repository.state;
    const path = repo.repository.path;
    let result;

    // Reject an unabortable state BEFORE prompting -- otherwise the user
    // confirms a destructive action that was never going to run.
    if (!ABORTABLE_STATES.includes(state)) {
      showToast(msg(str`Cannot abort operation: ${state}`), 'error');
      return;
    }

    // Aborting throws away every conflict resolution made so far and restores
    // the pre-operation working tree. The conflict dialog's own Abort button
    // gates this behind an explicit confirmation panel; the banner button
    // reaches the same command, so it needs the same gate rather than being a
    // one-click path to the identical loss.
    // Claimed BEFORE the confirm, not after. There is an IPC round trip between
    // the click and the native dialog actually opening and taking focus, so a
    // double-click landed a second call while the flag was still false and
    // raised two abort prompts -- the second then ran against an
    // already-restored tree with a stale `state` and reported a failure for an
    // operation that had in fact succeeded.
    //
    // The claim is on the SHARED working-tree lock, not just this banner's own
    // flag. An abort is a full working-tree restore, and this is the only
    // always-visible non-modal destructive control.
    if (!this.host.claimRefOperation(path)) {
      this.host.warnRepositoryBusy();
      return;
    }
    this.host.setAbortInProgress(true);

    const confirmed = await showConfirm(
      msg(str`Abort ${operationLabel(state)}?`),
      msg(
        str`This discards all conflict resolutions and restores the working tree to `
      ) + msg(str`its state before the ${operationLabel(state)} began. This cannot be undone.`),
      'warning'
    );

    if (!confirmed) {
      this.host.setAbortInProgress(false);
      this.host.releaseRefOperation(path);
      return;
    }

    try {
      switch (state) {
        case 'cherrypick':
          result = await gitService.abortCherryPick({ path });
          break;
        case 'merge':
          result = await gitService.abortMerge({ path });
          break;
        case 'rebase':
        case 'rebase-interactive':
        case 'rebase-merge':
          result = await gitService.abortRebase({ path });
          break;
        case 'revert':
          result = await gitService.abortRevert({ path });
          break;
        default:
          // Unreachable while ABORTABLE_STATES gates entry above. Kept explicit
          // so that adding a state to that list without adding a case here
          // fails loudly instead of silently running an unrelated abort.
          showToast(msg(str`Cannot abort operation: ${state}`), 'error');
          return;
      }

      if (result.success) {
        showToast(msg(str`Aborted ${operationLabel(state)}`), 'success');
        // `path` was captured before the abort await -- pin the refresh to it
        // so a mid-abort tab switch doesn't refresh the wrong repo.
        this.host.refreshConflictDialogRepo(path);
      } else {
        log.error('Abort failed:', result.error);
        showToast(result.error?.message || msg('Abort failed'), 'error');
      }
    } finally {
      this.host.setAbortInProgress(false);
      this.host.releaseRefOperation(path);
    }
  }

  /** `pinnedRepoPath` is optional, so this must NEVER be bound directly as an
   * event handler -- see handleAbortOperation. */
  async handleSkipOperation(pinnedRepoPath?: string): Promise<void> {
    if (this.host.getSkipInProgress()) return;

    const repo = pinnedRepoPath
      ? repositoryStore
          .getState()
          .openRepositories.find((r) => r.repository.path === pinnedRepoPath)
      : this.host.getActiveRepository();
    if (!repo) return;

    const state = repo.repository.state;
    const path = repo.repository.path;
    let result;

    // Reject an unskippable state BEFORE doing anything, so the handler can
    // never run a skip the banner was not offering.
    if (!SKIPPABLE_STATES.includes(state)) {
      showToast(msg(str`Cannot skip operation: ${state}`), 'error');
      return;
    }

    // Same shared working-tree lock the banner's Abort claims, and for the
    // same reason: a skip restores the working tree, so a graph reset or a
    // sidebar discard must not run beside it.
    if (!this.host.claimRefOperation(path)) {
      this.host.warnRepositoryBusy();
      return;
    }
    this.host.setSkipInProgress(true);

    try {
      // Skip only discards the CURRENT pick -- commits already applied stay.
      // When there are conflicted files there IS resolution work to lose, so
      // gate it like Abort; on an empty stop there is nothing to lose and a
      // scary confirm would be pure friction. Gated on the TARGETED repo's
      // status, not the active tab's -- a pinned path is a different repo.
      if ((repo.status ?? []).some((f) => f.isConflicted)) {
        const confirmed = await showConfirm(
          msg(str`Skip ${operationLabel(state)}?`),
          msg(
            str`This commit will not be applied and the conflict resolutions for it are `
          ) +
            msg(str`discarded. Commits already applied stay, and the rest of the range continues.`),
          'warning'
        );
        if (!confirmed) return;
      }

      switch (state) {
        case 'cherrypick':
          result = await gitService.skipCherryPick({ path });
          break;
        case 'revert':
          result = await gitService.skipRevert({ path });
          break;
        default:
          // Unreachable while SKIPPABLE_STATES gates entry above.
          showToast(msg(str`Cannot skip operation: ${state}`), 'error');
          return;
      }

      if (result.success) {
        showToast(msg(str`Skipped ${operationLabel(state)}`), 'success');
        // `path` was captured before the skip await -- pin the refresh to it.
        this.host.refreshConflictDialogRepo(path);
      } else {
        log.error('Skip failed:', result.error);
        showToast(result.error?.message || msg('Skip failed'), 'error');
      }
    } finally {
      this.host.setSkipInProgress(false);
      this.host.releaseRefOperation(path);
    }
  }
}