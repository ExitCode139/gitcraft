/**
 * Pure reorder computation (P2b slice 2, Task 1).
 *
 * computeReorder turns a drag of one commit onto another into the backend
 * `reorder_commits(path, base_commit, commit_order)` arguments:
 * - the universe is the HEAD-REACHABLE set (the backend validates
 *   commit_order against revwalk(HEAD).hide(base) — a side-branch commit in
 *   the list would fail that check or reorder the wrong history);
 * - the affected segment starts at the FIRST index where the old and the new
 *   sequence differ (NOT min(dragged, target): dragging a commit above the
 *   root's successor must not sweep the root into the segment);
 * - base is the exclusive parent of the oldest affected commit;
 * - commit_order runs oldest→newest over the whole segment above base.
 *
 * Guards mirror the backend contract: merge commits inside the replayed
 * segment are refused (replay linearizes merges — Q2 ruling), a missing base
 * (root swept in) is refused, and anything outside the HEAD-reachable set or
 * without a HEAD is refused.
 */
import { expect } from '@open-wc/testing';
import type { Commit } from '../../../types/git.types.ts';
import { computeReorder } from '../commit-reorder.ts';

function c(oid: string, ...parentIds: string[]): Commit {
  return {
    oid,
    shortId: oid.slice(0, 7),
    message: oid,
    summary: oid,
    body: null,
    parentIds,
    timestamp: 0,
    author: { name: 'Ada Lovelace', email: 'ada@example.com', timestamp: 0 },
    committer: { name: 'Ada Lovelace', email: 'ada@example.com', timestamp: 0 },
  };
}

/** Linear chain, oldest→newest: the first commit is a root (no parents). */
function linear(...oids: string[]): Commit[] {
  return oids.map((oid, i) => c(oid, ...(i === 0 ? [] : [oids[i - 1]])));
}

/** The component hands over the list order: newest first. */
function newestFirst(oldestToNewest: Commit[]): Commit[] {
  return [...oldestToNewest].reverse();
}

describe('computeReorder (P2b slice 2)', () => {
  it('moves a commit up one slot', () => {
    // old→new [A, B, C]; drag B above C → [A, C, B]; segment above A.
    const seq = newestFirst(linear('A', 'B', 'C'));
    expect(computeReorder(seq, 'C', 'B', 'C', 'above')).eql({
      ok: true,
      base: 'A',
      commitOrder: ['C', 'B'],
    });
  });

  it('moves a commit down one slot and rewrites the whole segment', () => {
    // old→new [A, B, C, D]; drag C below B → [A, C, B, D]; segment above A
    // includes D — everything above base is rewritten (backend replays all).
    const seq = newestFirst(linear('A', 'B', 'C', 'D'));
    expect(computeReorder(seq, 'D', 'C', 'B', 'below')).eql({
      ok: true,
      base: 'A',
      commitOrder: ['C', 'B', 'D'],
    });
  });

  it('drags the tip commit to the top', () => {
    // old→new [A, B, C, D]; drag D above A → [A, D, B, C]; first diff at B.
    const seq = newestFirst(linear('A', 'B', 'C', 'D'));
    expect(computeReorder(seq, 'D', 'D', 'A', 'above')).eql({
      ok: true,
      base: 'A',
      commitOrder: ['D', 'B', 'C'],
    });
  });

  it('refuses when the root commit would enter the segment', () => {
    // old→new [A(root), B, C, D]; drag A below D → [B, C, A, D]; first diff
    // at index 0 — A is the root, no exclusive parent exists.
    const seq = newestFirst(linear('A', 'B', 'C', 'D'));
    expect(computeReorder(seq, 'D', 'A', 'D', 'below')).eql({
      ok: false,
      reason: 'no-base',
    });
  });

  it('refuses a no-op drop (commit already in the slot)', () => {
    // C is already above B — dropping it there changes nothing.
    const seq = newestFirst(linear('A', 'B', 'C'));
    expect(computeReorder(seq, 'C', 'C', 'B', 'above')).eql({
      ok: false,
      reason: 'noop',
    });
  });

  it('refuses a self drop', () => {
    const seq = newestFirst(linear('A', 'B', 'C'));
    expect(computeReorder(seq, 'C', 'C', 'C', 'above')).eql({
      ok: false,
      reason: 'noop',
    });
  });

  it('refuses a range containing a merge commit (Q2)', () => {
    // old→new [A, M(2 parents), B]; drag B above A → [A, B, M]; M is inside
    // the replayed segment — replay would linearize it.
    const seq = newestFirst([c('A'), c('M', 'A', 'side1'), c('B', 'M')]);
    expect(computeReorder(seq, 'B', 'B', 'A', 'above')).eql({
      ok: false,
      reason: 'merge-in-range',
    });
  });

  it('allows a merge that sits below the segment', () => {
    // old→new [X(merge), A, B, C]; drag C above A → [X, A, C, B]; the segment
    // [C, B] above base A holds no merge — X is never replayed.
    const seq = newestFirst([
      c('X', 'X1', 'X2'),
      c('A', 'X'),
      c('B', 'A'),
      c('C', 'B'),
    ]);
    expect(computeReorder(seq, 'C', 'C', 'A', 'above')).eql({
      ok: true,
      base: 'A',
      commitOrder: ['C', 'B'],
    });
  });

  it('refuses moving the root commit itself', () => {
    // old→new [A(root), B]; drag A above B → [B, A]; first diff at index 0.
    const seq = newestFirst(linear('A', 'B'));
    expect(computeReorder(seq, 'B', 'A', 'B', 'above')).eql({
      ok: false,
      reason: 'no-base',
    });
  });

  it('refuses a side-tip commit outside the HEAD-reachable set', () => {
    // S hangs off A on an unmerged branch — not reachable from head C.
    const seq = [
      c('C', 'B'),
      c('B', 'A'),
      c('A'),
      c('S', 'A'),
    ];
    expect(computeReorder(seq, 'C', 'S', 'A', 'above')).eql({
      ok: false,
      reason: 'not-reachable',
    });
  });

  it('refuses a target outside the HEAD-reachable set', () => {
    const seq = [
      c('C', 'B'),
      c('B', 'A'),
      c('A'),
      c('S', 'A'),
    ];
    expect(computeReorder(seq, 'C', 'B', 'S', 'above')).eql({
      ok: false,
      reason: 'not-reachable',
    });
  });

  it('refuses without a HEAD (detached or unknown)', () => {
    const seq = newestFirst(linear('A', 'B', 'C'));
    expect(computeReorder(seq, null, 'C', 'A', 'above')).eql({
      ok: false,
      reason: 'not-reachable',
    });
  });

  it('keeps the segment a set-equal oldest→newest tail (backend contract)', () => {
    // old→new [A, B, C, D, E]; drag D above E → [A, B, C, E, D]; segment
    // above C is exactly {E, D} in old→new order — the set the backend's
    // revwalk(HEAD).hide(base) validation expects.
    const chain = linear('A', 'B', 'C', 'D', 'E');
    const seq = newestFirst(chain);
    const result = computeReorder(seq, 'E', 'D', 'E', 'above');
    expect(result).eql({ ok: true, base: 'C', commitOrder: ['E', 'D'] });
    if (result.ok) {
      // Set equality with the old segment above base — the backend validates
      // commit_order against revwalk(HEAD).hide(base); the order itself is
      // old→new (E, now just above C, replays first).
      expect([...result.commitOrder].sort()).eql(['D', 'E'].sort());
    }
  });
});