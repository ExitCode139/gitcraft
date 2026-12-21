import { msg, str } from '@lit/localize';
import type { Worktree } from '../services/git.service.ts';
import { removeWorktree } from '../services/git.service.ts';
import { showConfirm } from '../services/dialog.service.ts';
import { tryAcquireRefOpOrWarn, releaseRefOp } from './ref-lock.ts';
import { closeRemovedWorktreeTab } from './worktree-tabs.ts';

/**
 * The guarded `git worktree remove` flow, shared by the worktree dialog and
 * the sidebar Worktrees section so the hard-won invariants live in exactly
 * one place:
 *
 * - The main worktree and the currently-open worktree are refused (removing
 *   the open one would leave every subsequent command failing on a directory
 *   that is gone).
 * - The shared worktree op lock is claimed BEFORE the first confirm — the
 *   confirm is an IPC round trip that takes focus, and without the claim a
 *   second surface could stack a second removal for the same path.
 * - A dirty-worktree refusal escalates to a force confirm naming the work at
 *   stake; declining keeps the worktree and explains why.
 * - A successful removal closes any repo tab open on the removed path.
 *
 * Callers keep their own UI state (the dialog's `loading`/`removingPath`,
 * the sidebar's row states) and react to the outcome; `onRemovalStarted`
 * fires once, after the confirms and before the first native remove, so a
 * caller can flip into its "operation running" state at exactly the moment
 * the old inline flow did.
 */
export type RemoveWorktreeOutcome =
  | { status: 'removed' }
  /** The user declined a confirm prompt — nothing was removed, no message. */
  | { status: 'cancelled' }
  /** Another surface holds the shared worktree op lock (already warned). */
  | { status: 'busy' }
  /** A guard refused before any prompt; `error` is the reason to show. */
  | { status: 'blocked'; error: string }
  /** Git refused (or the force step did); `error` is the reason to show. */
  | { status: 'failed'; error: string };

export async function runRemoveWorktreeFlow(
  repoPath: string,
  worktree: Worktree,
  isCurrent: boolean,
  onRemovalStarted?: () => void,
): Promise<RemoveWorktreeOutcome> {
  if (worktree.isMain) {
    return { status: 'blocked', error: msg('Cannot remove the main worktree') };
  }
  // `git worktree remove` deliberately allows removing the worktree you are
  // standing IN — it refuses only the main one. This app has a second
  // constraint git does not: repositoryPath must keep existing. Opening a
  // linked worktree as the repository is supported, and `git worktree list`
  // always prints the MAIN worktree first regardless of where it runs, so the
  // open one gets isMain:false — removing it would leave the open tab pointing
  // at a deleted directory.
  if (isCurrent) {
    return {
      status: 'blocked',
      error: msg('Cannot remove the worktree you currently have open. Open a different worktree first.'),
    };
  }
  if (!tryAcquireRefOpOrWarn(repoPath)) return { status: 'busy' };

  try {
    const confirmed = await showConfirm(
      msg('Remove Worktree'),
      msg(str`Remove the worktree at "${worktree.path}"? Its working directory will be deleted; committed work stays in the repository.`),
      'warning'
    );
    if (!confirmed) return { status: 'cancelled' };

    onRemovalStarted?.();

    let result = await removeWorktree(repoPath, worktree.path);

    // git refuses to remove a worktree holding uncommitted or untracked work
    // and tells the user to pass --force — a flag never exposed directly, so
    // the flow offers the same force escalation the branch-delete paths do,
    // naming what is at stake.
    if (!result.success && isDirtyWorktreeError(result.error?.message)) {
      const forced = await showConfirm(
        msg('Remove Worktree'),
        msg(str`The worktree at "${worktree.path}" contains modified or untracked files. Removing it will permanently discard that work. Continue?`),
        'error'
      );
      if (!forced) {
        // NOT silent: blanking the message left the list unchanged with no
        // explanation, so the git refusal that says why the worktree is still
        // there vanished with the prompt.
        return {
          status: 'failed',
          error: msg('Removal cancelled — the worktree still contains modified or untracked files.'),
        };
      }
      result = await removeWorktree(repoPath, worktree.path, true);
    }

    if (result.success) {
      closeRemovedWorktreeTab(worktree.path);
      return { status: 'removed' };
    }
    return { status: 'failed', error: result.error?.message || msg('Failed to remove worktree') };
  } finally {
    releaseRefOp(repoPath);
  }
}

/** git's refusal when a worktree still holds working-tree state. */
function isDirtyWorktreeError(message?: string): boolean {
  if (!message) return false;
  return /contains modified or untracked files/i.test(message);
}