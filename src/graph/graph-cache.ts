/**
 * Per-repository cache of the last loaded commit page. Switching back to an
 * already-visited tab renders instantly from this cache while a background
 * reload revalidates it — without it every tab switch pays a full backend
 * history walk. Bounded LRU so many open repos can't grow memory unbounded.
 *
 * Shared module so the background catch-up loader (hidden-tab cache-only
 * writes) and the canvas read/write the SAME Map instance.
 */
import type { Commit, RefsByCommit } from '../types/git.types.ts';

export interface GraphCacheEntry {
  /** OIDs of the FIRST page as fetched, in order — the revalidation
   *  baseline. `commits` may hold deeper pages, so the unchanged check
   *  must run against this prefix, not the whole set. */
  firstPageOids: string[];
  /** ALL loaded commits (first page + every catch-up page), graph order. */
  commits: Commit[];
  refsByCommit: RefsByCommit;
  hasMore: boolean;
  /** True history total from the backend walk (scrollbar span). Null when
   *  it has not resolved yet. */
  commitTotal: number | null;
  /** Scroll depth remembered for this repo (restored on tab switch). */
  scrollTop: number;
}

const GRAPH_CACHE_MAX_REPOS = 8;
// Map iteration order is insertion order; re-inserting on write keeps the
// oldest entry first for LRU eviction.
export const graphCache = new Map<string, GraphCacheEntry>();

export function cacheGraphPage(path: string, entry: GraphCacheEntry): void {
  graphCache.delete(path);
  graphCache.set(path, entry);
  if (graphCache.size > GRAPH_CACHE_MAX_REPOS) {
    const oldest = graphCache.keys().next().value;
    if (oldest !== undefined) {
      graphCache.delete(oldest);
    }
  }
}

/**
 * Evict a repo's cached graph page — called when its tab closes so a
 * different repository later opened at the same path can't flash the old
 * repo's graph before revalidation.
 */
export function evictGraphCache(path: string): void {
  graphCache.delete(path);
}

/** Test hook: clear the module-level graph cache */
export function clearGraphCacheForTests(): void {
  graphCache.clear();
}
