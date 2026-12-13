/**
 * Cleanup-scan result sharing between the branch-cleanup dialog and the
 * sidebar's "Clean up" badge.
 *
 * The cleanup scan is expensive on repos with thousands of remote branches,
 * so it runs only when the user opens the cleanup dialog (or its explicit
 * deep-check action) — never automatically at repo open. This module keeps
 * the LAST scan result per repo in memory so the sidebar badge can reflect
 * it across component lifetimes without triggering a scan of its own.
 */

export interface CleanupScanResult {
  /** Candidate branch names from the last scan. */
  names: Set<string>;
  /** True when the last scan failed (distinct from "no candidates"). */
  failed: boolean;
}

const results = new Map<string, CleanupScanResult>();
const listeners = new Set<(repoPath: string) => void>();

function notify(repoPath: string): void {
  for (const fn of listeners) {
    fn(repoPath);
  }
}

/** Publish (or replace) the last scan result for a repo and notify listeners. */
export function publishCleanupScanResult(
  repoPath: string,
  result: CleanupScanResult,
): void {
  results.set(repoPath, result);
  notify(repoPath);
}

/** The last published scan result for a repo, if any. */
export function getCleanupScanResult(repoPath: string): CleanupScanResult | undefined {
  return results.get(repoPath);
}

/** Drop the cached result (e.g. when a repo is closed or dropped). */
export function clearCleanupScanResult(repoPath: string): void {
  if (results.delete(repoPath)) {
    notify(repoPath);
  }
}

/** Subscribe to publishes/clears for any repo. Returns an unsubscribe fn. */
export function subscribeCleanupScanResults(
  fn: (repoPath: string) => void,
): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}