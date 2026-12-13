# Design: Startup Performance Fixes (cleanup scan + commit stats)

Date: 2026-12-13 · Status: proposed (awaiting approval) · Scope approved by user: "主修复 + stats"

## Intent & why

Investigation (`.planning/2026-12-13-gitcraft-startup-perf-investigation/`) proved two startup costs on
large repos (vscode: 173k HEAD commits, 203k total, 6,448 remote refs, 1.8 GiB pack):

1. **Sustained single-core burn (root cause).** Opening a repo auto-fires `get_cleanup_candidates`
   (sidebar branch-list badge). It runs per remote branch: `graph_ahead_behind` + `detect()`
   (`graph_descendant_of` + `merge_base` again) — up to **4 full merge-base BFS per branch × 6,448
   branches ≈ hours** of 100% CPU, plus hundreds of MB of pack pages touched (WS growth). Measured:
   symbolized stacks in `merge_detection.rs:76 → graph.c/merge.c → odb/pack/inflate`; forensic
   instance burned 104% CPU for 7.5+ min with zero logs.
   Key datum: **6,162 of 6,448 remote branches are NOT ancestors of main** — merge-base sharing
   alone (~3x) is not enough; scan semantics must change.
2. **13 s initial stats stall.** `get_commits_stats` diffs 100 commits serially on one thread
   (find_commit + tree diff + rename detection + blob-reading stats) ≈ 130 ms/commit.

## Goals

- Opening a repo must not start an hours-long CPU burn. Startup CPU returns to idle shortly after
  the visible fetches settle.
- Initial graph stats fetch drops from ~13 s to a few seconds on large repos.
- Cleanup dialog still lists deletion candidates within seconds.
- No deletion becomes unsafe: classification only moves toward "not merged" (conservative), never
  the other way.

## Non-goals

- Search-index revwalk optimization (deferred; secondary cost, not the culprit).
- Any git.exe dependency (app stays libgit2-only).
- Changing what `delete_branch` checks at delete time (single-branch deep check stays).

## Constraints

- TDD: red test first, then implementation; full regression green; typecheck + eslint clean on
  touched files; build gate `Finished 2 bundles`; NSIS silent install for user acceptance.
- UI copy in English. Slice B (uncommitted, unrelated) ships as its own earlier commit.
- Existing tests that encode current scan behavior (`gn-branch-list-merged-remote.test.ts`,
  dialog tests, `app-shell-*` tests) must be updated deliberately, not silenced.

## Approach

### Fix 1 — cleanup scan: cheap pass by default, deep pass on demand

**Alternatives considered**

- *A. Merge-base sharing only (3 merge-bases → 1 per branch).* Rejected: 6,162 × ~0.6 s ≈ 1 h —
  still pathological; dialog would hang with no progress.
- *B. Recency filter (deep-detect only branches active in last N days).* Rejected as the primary
  lever: silently drops squash/rebase-merged old branches from the merged list with no user control.
- *C. (chosen) Two-tier scan.* Cheap pass classifies everything in seconds; expensive rebase/squash
  detection becomes an explicit, bounded user action.

**Design**

- Backend `get_cleanup_candidates(path, stale_days, deep: Option<bool> = false)`:
  - Build a **reachability set**: one unsorted revwalk from HEAD collecting all reachable OIDs into
    a `HashSet` (~203k entries; single pass, seconds on vscode).
  - **Local branches**: unchanged behavior (few branches; full detect + ahead/behind).
  - **Remote branches (cheap pass, `deep != Some(true)`)**:
    - `merged` ⇔ tip ∈ reachability set (replaces graph_ahead_behind + detect; ancestor-merged is
      exactly "safe to delete", same semantics as `git branch -d`).
    - `stale` / `gone`: unchanged (tip timestamp + config lookups, already cheap).
    - `ahead_behind`: `None` for remote rows (UI shows nothing there); computing it needs a
      merge-base per branch — the exact cost we are removing.
  - **Deep pass (`deep = Some(true)`)**: for remote branches not classified merged, run the full
    detector with **one shared merge-base** per branch (see merge_detection refactor), so a branch
    is classified `merged` via Rebase/Squash when applicable. Caller-driven; dialog shows progress.
- `services/merge_detection.rs` refactor: `detect()` computes `merge_base(branch, target)` once:
  - `Err(NotFound)` → `None` (unrelated histories, unchanged);
  - `mb == branch` → `Ancestor` (replaces `graph_descendant_of`, which recomputed the same merge
    base internally);
  - else `is_rebase_merged(branch)` then `is_squash_merged(branch, mb)` reusing `mb`.
  Net: 4 merge-bases/branch → 1 in deep mode; 0 in cheap mode for merged rows.
- Frontend `gn-branch-list.ts`:
  - Remove the auto fire-and-forget scan from `loadBranches()` (`getCoalescedCleanupCandidates`
    call + await). Branch list renders from `getBranches`/`getRemotes`/`getStacks` as before.
  - Badge ("Clean up" count) reflects the **last scan result for that repo**, kept in a shared
    in-memory store (repository store field or small module-level map); empty on fresh start →
    badge hidden until a scan has run.
  - Scan runs when the user opens the Branch Cleanup dialog (its existing `loadCleanupData`), and
    the dialog publishes results back so the sidebar badge updates.
- Frontend `gn-branch-cleanup-dialog.ts`:
  - Default load = cheap pass (seconds).
  - New English-labeled action, e.g. **"Check rebase/squash merges"** → invokes
    `get_cleanup_candidates` with `deep: true`, with a progress/loading state; results merge into
    the merged tab. Delete-time behavior untouched.

**Trade-off accepted**: on repos with heavy squash-merge workflows, the merged tab initially shows
only ancestor-merged branches; the rest appear after the explicit deep check. Direction is safe
(false "not merged" never risks deleting unmerged work).

### Fix 2 — get_commits_stats: parallelize per commit

- Alternative considered: shrink the initial visible batch/overscan — rejected, it only hides the
  stall; scrolling still pays 130 ms/commit.
- Chosen: inside the existing `blocking_git` closure, process commits with
  `std::thread::scope`, `min(available_parallelism(), 8)` workers, each opening its own
  `git2::Repository` (handles are not `Send`; libgit2 is safe with independent handles).
  Results are re-collected in input order. All semantics preserved (rename detection, stats(),
  skip counters, WARN log shape).
- Expected: 100 commits × 130 ms serial ≈ 13 s → ~2 s on an 8-core box.

## What the user decided

- Scope: main fix + stats (search-index optimization deferred).
- Lazy badge (no auto scan at startup) — approved in scope.
- Slice B ships separately, committed first.

## Left to the builder (plan phase)

- Exact store/module for sharing cleanup results between dialog and sidebar.
- Deep-pass progress UX wording + cancellation behavior.
- Worker count details and error aggregation in the stats parallelization.
- Test updates for behavior-encoding tests listed in Constraints.