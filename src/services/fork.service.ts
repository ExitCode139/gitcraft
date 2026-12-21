/**
 * Fork sync orchestration for the Forks center mode.
 *
 * The account-level surface behind "which of my forks are behind their
 * parents, and bring them up to date": the fork listing plus per-fork compare
 * statuses come from the GitHub API commands in `git/providers.ts`
 * (`list_github_forks` / `get_fork_sync_status` / `sync_fork_branch`), and the
 * sync itself is GitHub's server-side `merge-upstream` — the same endpoint the
 * web "Sync fork" button calls. Nothing here clones anything, so every fork
 * the account owns is syncable whether or not it exists on disk.
 *
 * Orchestration rules, per the 2026-12-19 design:
 * - status refresh is read-only and runs with a small bounded pool, resolving
 *   rows one at a time so the list fills in progressively;
 * - a sync batch is strictly sequential (write operations, no races, gentle on
 *   GitHub's secondary rate limits) and never aborts on one fork's failure —
 *   each fork gets its own outcome;
 * - a 409 from merge-upstream (error code `MERGE_CONFLICT`) is a first-class
 *   outcome: the fork branch diverged and conflicts, and GitCraft stops short
 *   of force-overwriting. The row offers "Resolve on GitHub" instead.
 */

import { msg } from '@lit/localize';
import * as gitService from './git.service.ts';
import type { CommandResult } from '../types/api.types.ts';
import type { ForkPage, ForkSummary, ForkSyncStatus, ForkSyncResult } from './git.service.ts';

export type { ForkPage, ForkSummary, ForkSyncStatus, ForkSyncResult };

/** The error code the backend's `MergeConflict` variant serializes to. */
const MERGE_CONFLICT_CODE = 'MERGE_CONFLICT';

/** Status requests in flight at once — read-only, so a small pool is safe. */
const STATUS_CONCURRENCY = 4;

/** What one fork's most recent sync attempt produced. */
export interface ForkSyncOutcome {
  /**
   * `synced` — the parent's commits landed on the fork branch (merge or
   * fast-forward); `up-to-date` — there was nothing to merge; `conflict` —
   * the fork branch diverged and GitHub refused (409); `error` — anything
   * else failed (message carries GitHub's reason).
   */
  state: 'synced' | 'up-to-date' | 'conflict' | 'error';
  /** The merge_type when synced, otherwise a human-readable message. */
  message: string;
}

/** One row of the Forks view: the fork plus its resolved state. */
export interface ForkRow {
  fork: ForkSummary;
  /** Null until the status resolves; `statusError` when the fetch failed. */
  status: ForkSyncStatus | null;
  statusError: string | null;
  /** Outcome of the most recent sync attempt, if any. */
  sync: ForkSyncOutcome | null;
  /** True while a sync is in flight for this row. */
  syncing: boolean;
}

/** One progress tick of a sync batch. */
export interface SyncAllProgress {
  done: number;
  total: number;
  fork: ForkSummary;
}

/** The tally a sync batch ends with. */
export interface SyncAllSummary {
  synced: number;
  upToDate: number;
  conflicts: number;
  errors: number;
}

/** List the account's forks. The backend walks its pages in one call. */
export async function listForks(): Promise<CommandResult<ForkPage>> {
  const result = await gitService.listGithubForks();
  if (!result.success) {
    return { success: false, error: result.error };
  }
  return { success: true, data: result.data ?? { forks: [], hasMore: false } };
}

/**
 * Resolve one fork's behind/ahead status against its parent. Never throws:
 * the failure comes back as `{ status: null, error }` so one bad fork cannot
 * take down the batch.
 */
export async function fetchForkStatus(
  fork: ForkSummary,
): Promise<{ status: ForkSyncStatus | null; error: string | null }> {
  const result = await gitService.getForkSyncStatus(fork.owner, fork.name);
  if (result.success && result.data) {
    return { status: result.data, error: null };
  }
  return {
    status: null,
    error: result.error?.message ?? msg('Failed to load sync status'),
  };
}

/**
 * Refresh every row's status, resolving rows one at a time (bounded pool) so
 * the caller can render progressively. Rows are mutated in place; the caller
 * re-renders from `onRowResolved`.
 */
export async function refreshStatuses(
  rows: ForkRow[],
  onRowResolved: (row: ForkRow) => void,
): Promise<void> {
  let next = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const i = next++;
      if (i >= rows.length) return;
      const row = rows[i];
      const { status, error } = await fetchForkStatus(row.fork);
      row.status = status;
      row.statusError = error;
      onRowResolved(row);
    }
  };
  const workers = Array.from(
    { length: Math.min(STATUS_CONCURRENCY, rows.length) },
    () => worker(),
  );
  await Promise.all(workers);
}

/** Whether a row's fork has incoming parent commits worth syncing. */
export function forkNeedsSync(row: ForkRow): boolean {
  return row.status !== null && row.status.behindBy > 0;
}

/**
 * Sync one fork's default branch, server-side. Maps the backend's outcomes:
 * `mergeType: none` is "already up to date", a `MERGE_CONFLICT` error is the
 * diverged-and-conflicting state, everything else that fails is an error with
 * GitHub's message.
 */
export async function syncFork(
  fork: ForkSummary,
  branch: string,
): Promise<ForkSyncOutcome> {
  const result: CommandResult<ForkSyncResult> =
    await gitService.syncForkBranch(fork.owner, fork.name, branch);
  if (result.success && result.data) {
    if (result.data.mergeType === 'none') {
      return {
        state: 'up-to-date',
        message: result.data.message || msg('Already up to date'),
      };
    }
    return { state: 'synced', message: result.data.message };
  }
  if (result.error?.code === MERGE_CONFLICT_CODE) {
    return {
      state: 'conflict',
      message: msg(
        'The fork branch has diverged and conflicts with the parent. Resolve it on GitHub.',
      ),
    };
  }
  return { state: 'error', message: result.error?.message ?? msg('Sync failed') };
}

/**
 * Apply a sync outcome to its row: record it, clear the in-flight flag, and —
 * for a win — zero the behind count so the row stops offering Sync and the
 * header counts stay honest without a re-fetch. The fork may still carry its
 * own commits, so "ahead" survives a synced result.
 */
export function applySyncOutcome(row: ForkRow, outcome: ForkSyncOutcome): void {
  row.sync = outcome;
  row.syncing = false;
  if (outcome.state === 'synced' || outcome.state === 'up-to-date') {
    const ahead = row.status?.aheadBy ?? 0;
    row.status = {
      status: ahead > 0 ? 'ahead' : 'identical',
      behindBy: 0,
      aheadBy: ahead,
    };
  }
}

/**
 * Sync every fork that is behind, strictly sequentially. Each fork's outcome
 * lands on its row as it finishes (`onRowSynced`), and the batch ticks
 * `onProgress` after each. One fork's failure never stops the rest.
 */
export async function syncAll(
  rows: ForkRow[],
  onProgress: (progress: SyncAllProgress) => void,
  onRowSynced: (row: ForkRow) => void,
): Promise<SyncAllSummary> {
  const targets = rows.filter(forkNeedsSync);
  const summary: SyncAllSummary = { synced: 0, upToDate: 0, conflicts: 0, errors: 0 };
  let done = 0;

  for (const row of targets) {
    const branch = row.fork.defaultBranch;
    if (!branch) {
      applySyncOutcome(row, {
        state: 'error',
        message: msg('The fork has no default branch to sync.'),
      });
      summary.errors++;
      onRowSynced(row);
      onProgress({ done: ++done, total: targets.length, fork: row.fork });
      continue;
    }
    row.syncing = true;
    onRowSynced(row);
    const outcome = await syncFork(row.fork, branch);
    applySyncOutcome(row, outcome);
    switch (outcome.state) {
      case 'synced':
        summary.synced++;
        break;
      case 'up-to-date':
        summary.upToDate++;
        break;
      case 'conflict':
        summary.conflicts++;
        break;
      case 'error':
        summary.errors++;
        break;
    }
    onRowSynced(row);
    onProgress({ done: ++done, total: targets.length, fork: row.fork });
  }
  return summary;
}