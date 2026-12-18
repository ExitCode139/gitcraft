/**
 * Pure commit-reorder computation (P2b slice 2).
 *
 * Turns "drag commit X onto commit Y, above/below" into the arguments of the
 * backend's `reorder_commits(path, base_commit, commit_order)` command.
 *
 * Universe: the HEAD-REACHABLE set of the loaded sequence — NOT the whole
 * list. The backend validates `commit_order` against
 * `revwalk(HEAD).hide(base_commit)` (history_rewrite.rs:298-319), so a
 * side-branch commit sitting in the all-branches list would either fail that
 * check or reorder the wrong history. Without a HEAD (detached) there is no
 * well-defined universe, so the drop is refused.
 *
 * Segment boundary: the FIRST index where the old and the new sequence
 * differ — not min(dragged, target). Dragging a commit above the root's
 * successor leaves the root untouched; min() would sweep the root in and
 * misreport `no-base`. Everything at or above the first diff is replayed,
 * so `base` is the exclusive parent of the oldest affected commit and
 * `commit_order` is the whole old→new tail above it (the backend replays all
 * of it, rewriting OIDs even for unchanged members).
 *
 * Well-definedness: with no merge inside the replayed segment the universe
 * is a single-parent chain, so the insertion-index model below is exact. A
 * merge inside the segment is refused (`merge-in-range`) because the backend
 * replay linearizes merges (merge_trees on parent(0)) — Q2 ruling: ranges
 * containing merges belong to interactive rebase.
 */
import type { Commit } from '../../types/git.types.ts';

/** Why a drop cannot produce a reorder. */
export type ReorderFailureReason =
  | 'not-reachable' // no HEAD, or dragged/target outside the HEAD-reachable set
  | 'merge-in-range' // a replayed segment member has >1 parents (Q2)
  | 'no-base' // the oldest affected commit is a root — no exclusive parent
  | 'noop'; // the drop would not change the sequence

export type ReorderComputation =
  | { ok: true; base: string; commitOrder: string[] }
  | { ok: false; reason: ReorderFailureReason };

/**
 * @param sequenceNewestFirst the loaded commit list, newest first (list order)
 * @param headOid the HEAD commit oid, or null (detached / unknown)
 * @param draggedOid the commit being dragged
 * @param targetOid the commit row it is dropped onto
 * @param insertSide 'above' = the dragged commit lands visually above the
 *   target (younger); 'below' = visually below (older)
 */
export function computeReorder(
  sequenceNewestFirst: Commit[],
  headOid: string | null,
  draggedOid: string,
  targetOid: string,
  insertSide: 'above' | 'below',
): ReorderComputation {
  if (headOid === null) return { ok: false, reason: 'not-reachable' };

  const byOid = new Map(sequenceNewestFirst.map((c) => [c.oid, c]));
  if (!byOid.has(headOid)) return { ok: false, reason: 'not-reachable' };

  // HEAD-reachable universe, bounded by the loaded sequence (the component
  // refuses drops while history is incomplete, so the bound is complete in
  // practice; the bound keeps the walk total on partial data).
  const reachable = new Set<string>();
  const stack = [headOid];
  while (stack.length > 0) {
    const oid = stack.pop()!;
    if (reachable.has(oid)) continue;
    reachable.add(oid);
    for (const parent of byOid.get(oid)?.parentIds ?? []) {
      if (byOid.has(parent)) stack.push(parent);
    }
  }
  if (!reachable.has(draggedOid) || !reachable.has(targetOid)) {
    return { ok: false, reason: 'not-reachable' };
  }

  // Sequence order preserved (newest first), then reversed to old→new.
  const reachableInOrder = sequenceNewestFirst.filter((c) => reachable.has(c.oid));
  const old = [...reachableInOrder].reverse();
  const p = old.findIndex((c) => c.oid === draggedOid);
  const t = old.findIndex((c) => c.oid === targetOid);

  // 'above' = visually higher = younger = later in old→new coordinates.
  let insertIdx = insertSide === 'above' ? t + 1 : t;
  const withoutDragged = old.filter((c) => c.oid !== draggedOid);
  if (p < insertIdx) insertIdx--;
  const next = [...withoutDragged];
  next.splice(insertIdx, 0, old[p]);

  // First differing index = the oldest affected commit. No difference → the
  // drop is a no-op (R9: the UI treats it like a forbidden slot).
  let k = -1;
  for (let i = 0; i < old.length; i++) {
    if (old[i].oid !== next[i].oid) {
      k = i;
      break;
    }
  }
  if (k === -1) return { ok: false, reason: 'noop' };

  const segment = next.slice(k);
  if (segment.some((c) => c.parentIds.length > 1)) {
    return { ok: false, reason: 'merge-in-range' };
  }

  const base = old[k].parentIds[0];
  if (base === undefined) return { ok: false, reason: 'no-base' };

  return { ok: true, base, commitOrder: segment.map((c) => c.oid) };
}