# Startup Performance Fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stop the hours-long cleanup-scan CPU burn at repo open and cut the initial commit-stats stall from ~13s to ~2s on large repos.

**Architecture:** Two-tier cleanup scan (cheap ancestor-set pass by default; explicit deep rebase/squash pass with one shared merge-base per branch) + parallelized per-commit stats inside the existing blocking-pool closure. Frontend stops auto-firing the scan; the sidebar badge reflects the last scan published by the cleanup dialog.

**Tech Stack:** Rust (git2/libgit2, tokio via `blocking_git`), TypeScript + Lit 3, web-test-runner, cargo test.

**Spec:** `docs/superpowers/specs/2026-12-13-startup-perf-fixes-design.md`

## Global Constraints

- Commit identity: `GitCraft Dev <dev@gitcraft.local>` (`git -c user.name="GitCraft Dev" -c user.email="dev@gitcraft.local" commit ...`); English conventional-commit messages.
- UI copy in English. No new git.exe dependency (libgit2 only). No new Tauri commands — only a parameter on the existing `get_cleanup_candidates`.
- Non-ASCII-containing files: only `edit`/`write` tools, never shell redirection.
- TDD: failing test first (except pure refactors, which use the existing suite as the green baseline).
- Build gate: `Finished 2 bundles`. Install gate: NSIS `/S` silent install to `$env:LOCALAPPDATA\GitCraft`.
- Do NOT commit `src-tauri/target-sym/` (forensic build artifacts).
- Test commands (run from `gitcraft/`): frontend suite `npx.cmd web-test-runner "<glob>"`, full frontend `npm test` (contract + web-test-runner), typecheck `npm run typecheck`, lint `npx.cmd eslint <files>`; Rust (from `gitcraft/src-tauri/`): `cargo test <name-filter>`.
- Windows PowerShell: execution policy blocks `.ps1`; use `npx.cmd`/`npm.cmd`.

## Review Focus

- Remote branch whose tip equals HEAD's tip → cheap pass must call it merged (equal-OID case; `git branch --merged` semantics). Pinned by Task 2 test 1.
- Remote branch with unrelated history (no merge base) → cheap pass: not merged; deep pass: `None`, no panic. Pinned by Task 2 test 4.
- Symbolic remote ref `origin/HEAD` and empty repos → still skipped / no candidates. Pinned by Task 2 test 5 (reuses existing skips).
- Stats parallelization must preserve input order and skip-counter semantics, and must not deadlock when commits < workers. Pinned by Task 5 tests.
- Repo/tab switch or close while a deep scan is in flight → stale results must not overwrite the new repo's lists (existing `loadGeneration` guard must also cover the deep path). Pinned by Task 4 test 3.

---

### Task 0: Commit Slice B (pre-existing, unrelated, tests already green)

**Files:** (already modified in working tree)
- `src/app-shell.ts`, `src/components/graph/gn-graph-canvas.ts`, `src/graph/canvas-renderer.ts`, `src/graph/graph-column.ts`
- `src/__tests__/app-shell-center-mode.test.ts`, `src/graph/__tests__/canvas-renderer.test.ts`, `src/graph/__tests__/graph-column.test.ts`

**Interfaces:** none — isolates prior work so this plan's commits stay reviewable.

- [ ] **Step 1: Verify Slice B suite is green**

Run: `npx.cmd web-test-runner "src/graph/__tests__/*.test.ts" "src/components/graph/__tests__/*.test.ts" "src/__tests__/app-shell-center-mode.test.ts"`
Expected: all pass (baseline was 391/391 on the graph suites).

- [ ] **Step 2: Commit**

```
git add src/app-shell.ts src/components/graph/gn-graph-canvas.ts src/graph/canvas-renderer.ts src/graph/graph-column.ts src/__tests__/app-shell-center-mode.test.ts src/graph/__tests__/canvas-renderer.test.ts src/graph/__tests__/graph-column.test.ts
git commit -m "feat: hide graph column in History mode for a Tower-style commit list"
```

(If the working-tree diff suggests different wording, keep it English conventional-commit; do not include any other files.)

---

### Task 1: Refactor `MergeDetector::detect` to one shared merge-base

**Files:**
- Modify: `gitcraft/src-tauri/src/services/merge_detection.rs` (`detect()` at :75-96)
- Test: same file, `mod tests` (:286+)

**Interfaces:**
- Produces: `MergeDetector::detect(&mut self, branch: Oid) -> Result<Option<MergeKind>, git2::Error>` — signature UNCHANGED; Task 2 and `delete_branch` keep calling it as-is. Behavior unchanged; merge-base count per call drops from up to 3 to 1.

This is a behavior-preserving refactor: the existing test suite IS the specification.

- [ ] **Step 1: Baseline — run existing tests green**

Run (from `gitcraft/src-tauri`): `cargo test services::merge_detection`
Expected: all pass. Record the count.

- [ ] **Step 2: Rewrite `detect()`**

Replace the `graph_descendant_of` + separate `merge_base` calls with one computation:

```rust
pub fn detect(&mut self, branch: Oid) -> Result<Option<MergeKind>, git2::Error> {
    if branch == self.target {
        return Ok(Some(MergeKind::Ancestor));
    }
    let merge_base = match self.repo.merge_base(branch, self.target) {
        Ok(oid) => oid,
        // Unrelated histories: nothing to compare against.
        Err(e) if e.code() == git2::ErrorCode::NotFound => return Ok(None),
        Err(e) => return Err(e),
    };
    // merge_base == branch  <=>  branch is an ancestor of target
    // (same semantics as the former graph_descendant_of(target, branch),
    // which recomputed this merge base internally).
    if merge_base == branch {
        return Ok(Some(MergeKind::Ancestor));
    }
    if self.is_rebase_merged(branch)? {
        return Ok(Some(MergeKind::Rebase));
    }
    if self.is_squash_merged(branch, merge_base)? {
        return Ok(Some(MergeKind::Squash));
    }
    Ok(None)
}
```

Keep the doc comment on `detect` accurate (it no longer calls `graph_descendant_of`). Remove the now-unused `merge_base` computation at old :80-85.

- [ ] **Step 3: Run tests**

Run: `cargo test services::merge_detection`
Expected: all pass, same count as baseline (ancestor / rebase / squash / unrelated / loose-objects tests all unchanged).

- [ ] **Step 4: Commit**

```
git add src-tauri/src/services/merge_detection.rs
git commit -m "refactor: compute a single shared merge-base in MergeDetector::detect"
```

---

### Task 2: Two-tier `get_cleanup_candidates` (cheap ancestor pass + opt-in deep pass)

**Files:**
- Modify: `gitcraft/src-tauri/src/commands/branch_cleanup.rs` (command at :64-340, tests at :343+)
- Test: same file, `mod tests`

**Interfaces:**
- Consumes: Task 1's `detect()` (unchanged signature).
- Produces: `pub async fn get_cleanup_candidates(path: String, stale_days: Option<i64>, deep: Option<bool>) -> Result<Vec<CleanupCandidate>>`. `deep` omitted/`None`/`Some(false)` = cheap pass; `Some(true)` = deep pass. Task 3's frontend passes `{ path, staleDays, deep }`.
- New private helper in the same file: `fn reachable_oid_set(repo: &git2::Repository, head: git2::Oid) -> Result<std::collections::HashSet<git2::Oid>, git2::Error>` — one unsorted revwalk (`push(head)`, no sorting) collecting every OID into a `HashSet`.

- [ ] **Step 1: Write the failing tests** (append to `mod tests`; recipe patterns copied from `merge_detection.rs` tests and `TestRepo` helpers `create_remote_branch(name, target_oid)`, `checkout_branch`, `squash_onto_head`)

```rust
#[tokio::test]
async fn test_remote_branch_at_head_is_merged_in_cheap_scan() {
    let repo = TestRepo::with_initial_commit();
    let head = repo.head_oid();
    repo.create_remote_branch("origin/same", head);
    repo.create_commit("main moves", &[("f.txt", "x")]); // head advances; origin/same is now an ancestor

    let result = get_cleanup_candidates(repo.path_str(), None, None).await.unwrap();
    assert!(result.iter().any(|c| c.name == "origin/same" && c.category == "merged"));
    // Cheap pass never computes ahead/behind for remote rows.
    let row = result.iter().find(|c| c.name == "origin/same").unwrap();
    assert!(row.ahead_behind.is_none());
}

#[tokio::test]
async fn test_remote_squash_merged_needs_deep_scan() {
    let t = TestRepo::with_initial_commit();
    let main = t.current_branch();
    let base = t.head_oid();
    t.create_branch("feature");
    t.checkout_branch("feature");
    t.create_commit("feat", &[("a.txt", "a1"), ("b.txt", "b")]);
    t.checkout_branch(&main);
    let repo = t.repo();
    let feature_tip = { // oid of feature tip
        let r = git2::Repository::open(t.path_str()).unwrap();
        r.revparse_single("feature").unwrap().peel_to_commit().unwrap().id()
    };
    t.create_remote_branch("origin/feature", feature_tip);
    t.squash_onto_head(feature_tip, base);

    // Cheap pass: not an ancestor -> no merged candidate at all.
    let cheap = get_cleanup_candidates(t.path_str(), Some(0), None).await.unwrap();
    assert!(!cheap.iter().any(|c| c.name == "origin/feature" && c.category == "merged"));

    // Deep pass: squash-merged is detected.
    let deep = get_cleanup_candidates(t.path_str(), Some(0), Some(true)).await.unwrap();
    let row = deep.iter().find(|c| c.name == "origin/feature").unwrap();
    assert_eq!(row.category, "merged");
    assert_eq!(row.merge_kind, Some(MergeKind::Squash));
}

#[tokio::test]
async fn test_remote_unrelated_history_is_not_merged() {
    let repo = TestRepo::with_initial_commit();
    // Unrelated orphan branch as a remote ref.
    let orphan = {
        let mut idx = repo.index().unwrap();
        repo.commit("orphan", &mut idx, Some(&git2::Signature::now("t", "t@t").unwrap()),
                   Some(&git2::Signature::now("t", "t@t").unwrap()), "unrelated", 0).unwrap()
    };
    repo.reference("refs/remotes/origin/orphan", orphan, true,
                   &git2::Signature::now("t", "t@t").unwrap()).unwrap();

    for deep in [None, Some(true)] {
        let result = get_cleanup_candidates(repo.path_str(), Some(0), deep).await.unwrap();
        assert!(!result.iter().any(|c| c.name == "origin/orphan" && c.category == "merged"));
    }
}
```

Note: `MergeKind` must be in scope in the test module (`use super::*;` already brings `MergeKind` via the command file's imports — add `use crate::services::merge_detection::MergeKind;` if not).

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test commands::branch_cleanup`
Expected: COMPILE ERROR (function takes 2 args, tests pass 3) — that is the red state; then after adding the parameter with cheap-pass behavior, the squash test fails until the deep pass exists.

- [ ] **Step 3: Implement**

In `branch_cleanup.rs`:

1. Signature: add `deep: Option<bool>` as third parameter. Inside: `let deep = deep.unwrap_or(false);`
2. After `head_oid` is established and before the local-branch loop, build the reachability set once:
   `let reachable = reachable_oid_set(&repo, head_oid)?;`
3. Local-branch loop: **unchanged** (still full `merge_detector.detect` + ahead/behind).
4. Remote-branch loop (:244-336) becomes two tiers:
   - Keep: symbolic-ref skip, name parsing, HEAD skip, head-tracking skip, tip lookup, `find_commit` timestamp/author, `is_protected`, stale check — all unchanged.
   - `let is_ancestor = reachable.contains(&branch_oid);`
   - Cheap pass (`!deep`): `merge_kind = if is_ancestor { Some(MergeKind::Ancestor) } else { None }`; `ahead_behind = None`; skip `graph_ahead_behind` and `merge_detector.detect` entirely.
   - Deep pass (`deep`): `ahead_behind = repo.graph_ahead_behind(branch_oid, head_oid)` and `merge_kind = if is_ancestor { Some(MergeKind::Ancestor) } else { merge_detector.detect(branch_oid).unwrap_or(None) }` — the ancestor short-circuit avoids a merge-base for already-proven ancestors.
   - Category emission unchanged: merged when `merge_kind.is_some()`, stale when stale.
5. Helper:

```rust
fn reachable_oid_set(repo: &git2::Repository, head: git2::Oid)
    -> Result<std::collections::HashSet<git2::Oid>, git2::Error> {
    let mut walk = repo.revwalk()?;
    walk.push(head)?;
    let mut set = std::collections::HashSet::new();
    for oid in walk {
        if let Ok(o) = oid { set.insert(o); }
    }
    Ok(set)
}
```

6. Update the command's doc comment: cheap pass classifies ancestor-merged/stale/gone in one reachability pass; deep pass adds rebase/squash detection and ahead/behind for remote rows.

- [ ] **Step 4: Run tests**

Run: `cargo test commands::branch_cleanup`
Expected: all new + existing tests pass (existing 2-arg call sites in tests must be updated to pass `None` — mechanical).

Also run: `cargo test services::merge_detection` (still green) and `cargo test` full suite once at the end of this task if time permits.

- [ ] **Step 5: Commit**

```
git add src-tauri/src/commands/branch_cleanup.rs
git commit -m "perf: two-tier cleanup scan with cheap ancestor pass and opt-in deep merge detection"
```

---

### Task 3: Frontend — stop auto-scanning; badge from published scan results

**Files:**
- Modify: `gitcraft/src/services/git/branches-tags.ts` (:130-138)
- Create: `gitcraft/src/services/cleanup-scan.service.ts`
- Modify: `gitcraft/src/components/sidebar/gn-branch-list.ts` (:1149-1171, :1190-1193, :1377-1384, :963-964)
- Test: Create `gitcraft/src/components/sidebar/__tests__/gn-branch-list-cleanup-lazy.test.ts`

**Interfaces:**
- Consumes: Task 2's `deep` parameter.
- Produces:
  - `getCleanupCandidates(path: string, staleDays?: number, deep?: boolean): Promise<CommandResult<CleanupCandidate[]>>` (branches-tags.ts, re-exported via gitService).
  - `cleanup-scan.service.ts`:
    ```ts
    export interface CleanupScanResult { names: Set<string>; failed: boolean; }
    export function publishCleanupScanResult(repoPath: string, result: CleanupScanResult): void;
    export function getCleanupScanResult(repoPath: string): CleanupScanResult | undefined;
    export function clearCleanupScanResult(repoPath: string): void;
    export function subscribeCleanupScanResults(fn: (repoPath: string) => void): () => void;
    ```
    Module-level `Map<string, CleanupScanResult>` + listener set; `publish` also notifies listeners; `clear` deletes + notifies (used on repo drop).

- [ ] **Step 1: Write the failing test** (`gn-branch-list-cleanup-lazy.test.ts`, follow the mock-invoke pattern of the existing `gn-branch-list-merged-remote.test.ts`)

Assertions:
1. After the branch list loads a repo, `get_cleanup_candidates` was **NOT** invoked (spy on the mocked invoke command list), and the Clean-up badge is not rendered (`getCleanupCandidateCount() === 0` / badge absent).
2. After `publishCleanupScanResult(path, { names: new Set(['a','b']), failed: false })` fires, the badge shows 2 without any new load.
3. After `publishCleanupScanResult(path, { names: new Set(), failed: true })`, the failed indicator renders (existing `cleanupCheckFailed` UI path).

Use boolean-style assertions (`expect(x === true, 'msg').to.be.true`) to avoid hanging the test browser.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx.cmd web-test-runner "src/components/sidebar/__tests__/gn-branch-list-cleanup-lazy.test.ts"`
Expected: FAIL (auto-scan still fires / no publish plumbing).

- [ ] **Step 3: Implement**

1. `branches-tags.ts`: add `deep?: boolean` parameter; pass `deep` in the invoke args (only when defined, mirroring the `token` pattern at :115-117).
2. Create `cleanup-scan.service.ts` with the interfaces above (plain module state, no store dependency).
3. `gn-branch-list.ts`:
   - Delete `getCoalescedCleanupCandidates` (:1154-1171), `inFlightCleanupScan` (:1149-1152), the `cleanupPromise` kickoff (:1185-1193) and its await block (:1377-1384).
   - After a successful branches load for the current repo (where `cleanupCandidateNames` used to be set): `const cached = getCleanupScanResult(loadedPath); this.cleanupCandidateNames = cached ? new Set(cached.names) : new Set(); this.cleanupCheckFailed = cached?.failed ?? false;`
   - In `connectedCallback`: `this._cleanupUnsub = subscribeCleanupScanResults((p) => { if (p === this.repositoryPath) { /* re-read getCleanupScanResult and update the two @state fields */ } });`; in `disconnectedCallback`: call it. Declare `private _cleanupUnsub?: () => void;`.
   - Keep the error-path reset at :1219 and :963-964 behavior consistent (repo switch clears to empty; the subscribe callback covers cross-component updates).

- [ ] **Step 4: Run tests**

Run: `npx.cmd web-test-runner "src/components/sidebar/__tests__/*.test.ts"`
Expected: new test passes; existing sidebar tests pass — EXCEPT any that mock/assert the auto-scan (e.g. `gn-sidebar-lock-rerender.test.ts`, `gn-branch-list-merged-remote.test.ts` if it drives the badge): update those tests to the new contract (publish results instead of expecting an automatic `get_cleanup_candidates` call). Do not delete assertions about merged-branch rendering — only the auto-scan trigger.

- [ ] **Step 5: Commit**

```
git add src/services/git/branches-tags.ts src/services/cleanup-scan.service.ts src/components/sidebar/gn-branch-list.ts src/components/sidebar/__tests__/gn-branch-list-cleanup-lazy.test.ts <any updated sidebar tests>
git commit -m "feat: lazy cleanup scan with published badge results instead of auto-scan on load"
```

---

### Task 4: Cleanup dialog — deep-check action + result publishing

**Files:**
- Modify: `gitcraft/src/components/dialogs/gn-branch-cleanup-dialog.ts` (`loadCleanupData` at :698+, tabs/header render near :1531)
- Test: `gitcraft/src/components/dialogs/__tests__/gn-branch-cleanup-dialog.test.ts`

**Interfaces:**
- Consumes: Task 2 `deep` param via Task 3's `getCleanupCandidates(path, staleDays, deep)`; Task 3's `publishCleanupScanResult`.
- Produces: dialog behavior only (no new exports). `loadCleanupData(preserveSelection = false, deep = false)`.

- [ ] **Step 1: Write the failing tests** (append to the existing dialog test file, same mock-invoke pattern)

1. Opening the dialog invokes `get_cleanup_candidates` with `deep` falsy/absent (cheap pass).
2. Clicking the new "Check rebase/squash merges" button invokes `get_cleanup_candidates` with `deep: true`, and on success the merged list reflects the deep results (mock returns a squash-merged candidate; assert it appears).
3. Stale-result guard: simulate repo switch (`pinnedRepoPath` change / close) while the deep call is in flight; the late result must not overwrite lists (existing `loadGeneration` guard covers it — assert no update).
4. After a successful load (cheap or deep), `publishCleanupScanResult` was called with the candidate names (spy on the service or observe sidebar-independent store effect — simplest: spy via module mock).

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx.cmd web-test-runner "src/components/dialogs/__tests__/gn-branch-cleanup-dialog.test.ts"`
Expected: FAIL (no button, no deep param, no publish).

- [ ] **Step 3: Implement**

1. `loadCleanupData(preserveSelection = false, deep = false)`: pass `deep` to `gitService.getCleanupCandidates(repoPath, staleBranchDays, deep || undefined)`.
2. On success (after the generation guard), call `publishCleanupScanResult(repoPath, { names: new Set(result.data.map(c => c.name)), failed: false })`; on the `!result.success` branch call `publishCleanupScanResult(repoPath, { names: new Set(), failed: true })` (keeping the existing `loadFailed` UI).
3. New `@state() private deepChecking = false;` and a header/footer button (English label: **"Check rebase/squash merges"**), disabled while `loading || deepChecking`, title attr explaining it runs deeper rebase/squash detection. Handler: `this.deepChecking = true; try { await this.loadCleanupData(false, true); } finally { this.deepChecking = false; }`. Show a subtle "Checking…" text while `deepChecking`.
4. Respect existing `loadGeneration`/`isOpen`/`pinnedRepoPath` guards for the deep path (they already wrap `loadCleanupData` — just don't bypass them).

- [ ] **Step 4: Run tests**

Run: `npx.cmd web-test-runner "src/components/dialogs/__tests__/*.test.ts"`
Expected: all pass.

- [ ] **Step 5: Commit**

```
git add src/components/dialogs/gn-branch-cleanup-dialog.ts src/components/dialogs/__tests__/gn-branch-cleanup-dialog.test.ts
git commit -m "feat: deep rebase/squash merge check action in branch cleanup dialog"
```

---

### Task 5: Parallelize `get_commits_stats`

**Files:**
- Modify: `gitcraft/src-tauri/src/commands/diff.rs` (:790-888, tests at :1338+)
- Test: same file, `mod tests`

**Interfaces:**
- Consumes: nothing new.
- Produces: `get_commits_stats` signature UNCHANGED (`path: String, commit_oids: Vec<String>`) — Task 3's frontend needs no change. Result order = input order; skip counters and WARN log shape unchanged.

- [ ] **Step 1: Write the failing tests**

```rust
#[tokio::test]
async fn test_get_commits_stats_matches_sequential_on_many_commits() {
    // Build a repo with 24 commits, each adding known line counts
    // (e.g. commit i adds i+1 lines to files_{i}.txt), then:
    let result = get_commits_stats(repo.path_str(), oids.clone()).await.unwrap();
    assert_eq!(result.len(), oids.len());
    // order preserved:
    for (i, stat) in result.iter().enumerate() { assert_eq!(stat.oid, oids[i]); }
    // stats correct:
    for (i, stat) in result.iter().enumerate() {
        assert_eq!(stat.additions, (i + 1) as i32 /* or whatever CommitStats field type is */);
    }
}

#[tokio::test]
async fn test_get_commits_stats_empty_and_single() {
    // empty vec -> empty result; single oid -> correct stats (guards worker-count edge cases)
}
```

Match `CommitStats` field types from the existing struct (`additions`/`deletions`/`files_changed` — check actual types at the struct definition before writing assertions).

- [ ] **Step 2: Run tests to verify they fail** (or pass-by-accident: the sequential implementation already returns correct results — then the RED state is a **performance/ordering canary**: also add an assertion-free structural test that the parallel path is used, OR accept Step 1 tests as characterization tests and make RED = a temporary broken parallel scaffold. Pragmatic TDD: write the tests, confirm they pass against sequential code as a characterization baseline, then implement parallelism and confirm they STILL pass. Record this deviation in the commit message.)

- [ ] **Step 3: Implement**

Inside the existing `blocking_git` closure, replace the serial `for oid_str in &commit_oids` loop with:

```rust
let worker_count = std::thread::available_parallelism()
    .map(|n| n.get())
    .unwrap_or(1)
    .min(8)
    .max(1);
let worker_count = worker_count.min(commit_oids.len().max(1));
// Partition indices round-robin (or contiguous chunks) across workers.
// std::thread::scope(|s| { for chunk in chunks { s.spawn(move || {
//     let repo = git2::Repository::open(&path)?;  // own handle per thread
//     ... existing per-oid body (find_commit, trees, diff, detect_renames, stats,
//         skip counters local to this worker) ...
//     (index, CommitStats-or-skip) per oid
// }); } })
// Merge: Vec<Option<CommitStats>> sized commit_oids.len(), fill by index,
// sum skip counters across workers, preserve the WARN log and zero-stats counting.
```

Constraints: per-oid body logic copied verbatim (rename detection, stats fallback 0/0/0, skip categories); `path` cloned per worker; results deterministic by index; empty input short-circuits before spawning.

- [ ] **Step 4: Run tests**

Run: `cargo test commands::diff`
Expected: new + existing diff tests pass. Optional sanity: time `get_commits_stats` on the vscode repo via a quick throwaway test or manual run — expect roughly 13s → ~2-4s for 100 commits.

- [ ] **Step 5: Commit**

```
git add src-tauri/src/commands/diff.rs
git commit -m "perf: parallelize get_commits_stats across worker threads"
```

---### Task 6: Full verification, housekeeping, build, install

**Files:**
- Modify: `gitcraft/.gitignore` (only if `target-sym` is not already ignored)

- [ ] **Step 1: Housekeeping**

Check `.gitignore` covers `src-tauri/target-sym/` (add one line next to the existing target ignore if not). Commit: `chore: ignore forensic symbol build directory`.

- [ ] **Step 2: Full regression**

- Rust: `cargo test` (from `gitcraft/src-tauri`) — expected 0 failures.
- Contracts: `npm run test:contract` (from `gitcraft/`) — if the IPC contract test pins `get_cleanup_candidates` parameters, update `scripts/ipc-contract.test.mjs` accordingly and re-run. If the i18n coverage test requires the new UI string, register it per the existing pattern.
- Frontend full: `npm test` — expected all pass (baseline 7311 + new tests).
- Typecheck: `npm run typecheck` — 0 errors.
- Lint touched files: `npx.cmd eslint src/components/sidebar/gn-branch-list.ts src/components/dialogs/gn-branch-cleanup-dialog.ts src/services/cleanup-scan.service.ts src/services/git/branches-tags.ts` — 0/0.

- [ ] **Step 3: Build**

Run: `npm.cmd run tauri:build` (from `gitcraft/`)
Expected: `Finished 2 bundles` and NSIS installer produced.

- [ ] **Step 4: Silent install**

Run: `& "$env:LOCALAPPDATA\..\Local\Temp\...\GitCraft_0.1.0_x64-setup.exe" /S` — use the actual installer path `gitcraft/src-tauri/target/release/bundle/nsis/GitCraft_0.1.0_x64-setup.exe` with `/S`. Wait for exit; verify `$env:LOCALAPPDATA\GitCraft\gitcraft.exe` timestamp updated. (Ask the user before launching it.)

- [ ] **Step 5: Hand off for user acceptance**

Tell the user what to check: open vscode repo → CPU should settle to idle within a minute (no sustained 100%); graph stats appear within ~2-3s instead of 13s; Clean-up badge appears only after opening the Branch Cleanup dialog; "Check rebase/squash merges" button works.

---

## Self-review notes

- Spec coverage: Fix 1 cheap pass (Task 2) + lazy frontend (Task 3) + deep button (Task 4) + merge-base sharing (Task 1); Fix 2 parallel stats (Task 5); Slice B separate-first commit (Task 0); verification/install (Task 6). Search-index optimization explicitly deferred (non-goal).
- Type consistency: `deep: Option<bool>` (Rust) ↔ `deep?: boolean` (TS) ↔ invoke key `deep` (tauri camelCase passthrough — parameter name is single-word so no case conversion issue). `publishCleanupScanResult` names identical across Tasks 3/4.
- Deviation recorded: Task 5 Step 2 accepts characterization-test RED (documented in-step).