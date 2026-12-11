/**
 * Background catch-up loader: keeps a repo's graphCache entry deep while
 * its tab is hidden, so switching back renders the remembered viewport
 * immediately instead of restarting the catch-up chain on the visible path.
 *
 * Cache-only writes — no rendering, no layout, no store, no events, no
 * toasts — so the loop costs near nothing on the main thread while the tab
 * is hidden. The visible catch-up chain (loadMoreCommits) stays the single
 * owner of everything on screen; this module only fills the cache.
 */
import { getCommitHistory } from '../services/git/repository.ts';
import { graphCache } from './graph-cache.ts';

interface LoaderRun {
  cancelled: boolean;
}

const activeLoads = new Map<string, LoaderRun>();

const BASE_BATCH_SIZE = 2000;
const MAX_BATCH_SIZE = 16000;

/**
 * Start (or join) the background catch-up for `path` until its cache entry
 * reaches `targetRows`. Idempotent: a path with an active run is left alone
 * (rapid tab switches can't stack duplicate loaders).
 */
export function startBackgroundCatchUp(path: string, targetRows: number): void {
  if (!path || activeLoads.has(path)) return;
  const run: LoaderRun = { cancelled: false };
  activeLoads.set(path, run);
  void runLoop(path, run, targetRows);
}

/**
 * Cancel `path`'s background catch-up. The in-flight fetch (if any) is
 * discarded when it lands — its result must never append behind a read the
 * visible path is about to make.
 */
export function cancelBackgroundCatchUp(path: string): void {
  const run = activeLoads.get(path);
  if (run) {
    run.cancelled = true;
    activeLoads.delete(path);
  }
}

/** Test hook: whether `path` has an active run. */
export function isBackgroundCatchUpActive(path: string): boolean {
  return activeLoads.has(path);
}

/** Test hook: cancel every active run and clear the registry. */
export function clearBackgroundCatchUpForTests(): void {
  for (const run of activeLoads.values()) run.cancelled = true;
  activeLoads.clear();
}

async function runLoop(path: string, run: LoaderRun, targetRows: number): Promise<void> {
  let batchSize = BASE_BATCH_SIZE;
  try {
    while (!run.cancelled) {
      const entry = graphCache.get(path);
      // Evicted (tab closed / LRU) or history exhausted: nothing left to do.
      if (!entry || !entry.hasMore) return;
      const loaded = entry.commits.length;
      if (loaded >= targetRows) return; // target reached
      const result = await getCommitHistory({
        path,
        limit: batchSize,
        skip: loaded,
        allBranches: true,
      });
      // Cancelled while in flight: discard the result.
      if (run.cancelled) return;
      const current = graphCache.get(path);
      // Evicted while the fetch was in flight.
      if (!current) return;
      // Transient failure: stop the chain, no hot retry (a later visible
      // scroll retry is the recovery path, same policy as loadMoreCommits).
      if (!result.success || !result.data) return;
      if (result.data.length === 0) {
        // History exhausted: mark it so the indicator/visible path learns.
        current.hasMore = false;
        return;
      }
      current.commits = [...current.commits, ...result.data];
      current.hasMore =
        current.commitTotal !== null
          ? current.commits.length < current.commitTotal
          : result.data.length >= batchSize;
      batchSize = Math.min(MAX_BATCH_SIZE, batchSize * 2);
    }
  } catch {
    // Defensive: this loop is fire-and-forget (`void runLoop(...)`), so any
    // throw — a cache read blowing up, an unexpected backend contract — would
    // become an unhandled rejection. The loader is cache-only best-effort;
    // the visible scroll path is the recovery, so die quietly.
  } finally {
    // Only remove OUR run: a cancel-then-start may have replaced it.
    if (activeLoads.get(path) === run) activeLoads.delete(path);
  }
}
