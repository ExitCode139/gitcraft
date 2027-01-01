# D4 — Big-file splits: design spec

Date: 2027-01-01 · Status: drafted (builder-check pending) ·
Branch: Batch D item 6 · Base: master `07984bc`

## 1. Origin and scope

The 2026-12-22 audit's low-risk list named three structural
refactors: the `ui-shell.ts` god component (~6.9k lines), the four
PR dialogs' parallel IPC duplication, and `ui-bitbucket-dialog.ts`
(2,187 lines, "the one big i18n gap"). Batch D approved all seven
items; D4 is the structural one.

**Recon drift (2027-01-01, ses_d2f812a48ffeLldkF92uin1rP3):**

- `ui-shell.ts` is **6,924 lines** today — the "~6.9k" is exact.
- The Bitbucket dialog's i18n gap **was already closed** by
  `851ccc4 feat(i18n): migrate Bitbucket dialog and flag unmigrated UI
  files in coverage contract`: 88 `msg()` calls, 8 `str` templates,
  `@localized()`, and the blind-spot guard in
  `scripts/i18n-coverage.mjs:243-338` now pins the fix. Item 3's
  rationale is void; only its 2,131-line size remains.
- The PR-dialog duplication is the real mass: twelve fetch methods +
  ~15 handler pairs + six render-tab methods + copy-pasted CSS,
  **~1,800-2,400 duplicated lines** across the four dialogs. The
  stale-guard fetch state machine is verbatim-identical in all four
  (github `loadPullRequests` 1,040-1,111 vs bitbucket 889-938 vs
  gitlab 994-1043 vs azure 1,093-1,152).
- The audit's "big-file" claim was **frontend-only**: the
  2026-12-22 remediation design
  (`docs/superpowers/specs/2026-12-22-audit-remediation-design.md:19`)
  names exactly these refactors and no Rust file.

**User decisions (2027-01-01):**

1. **Scope shrinks to two blocks** — ui-shell split + PR-dialog
   dedup. Bitbucket participates via Task 1's controller/CSS hoist,
   not as a project of its own.
2. **Pure logic extraction** — `render()` and all DOM stay in
   `ui-shell.ts`; render sub-components are a later item.
3. **Atomic commit per cluster** (house style).
4. **All five ui-shell clusters** plus the controller: telemetry,
   geometry, palette, conflict flow, remote-ops.

## 2. Extraction strategy

### 2.1 The delegation contract

`src/__tests__/app-shell-*.test.ts` — **38 files** (recon said 37;
tree-verified 38), 12,705 lines — mount `<ui-shell>` and reach into
internals via `(el as any).member`: ~480 call sites across ~80
distinct members. **These members are the API.** The rule for every
task:

> Every member a test touches either STAYS on the shell (as a field or
> a thin delegate into the extracted module) or the test file moves
> with the code. No third option: a moved member without a moved test
> is a silent contract break that only a real click finds.

Default posture: **the shell keeps the surface**. Extracted modules
own the logic; the shell keeps the fields the tests (and render) read
and delegates the methods. A module-internal map/timer that no test
touches moves outright; a field a test touches stays (or gets a
getter delegate).

### 2.2 Teardown symmetry

Every listener, timer, interval, or RAF moved out of `ui-shell.ts`
moves its `disconnectedCallback` counterpart (2,493-2,578) with it —
either as a `dispose()`/`stop()` call from the shell's teardown or as
the listener's new registration site. A moved listener without its
teardown leaks across remounts and tests.

### 2.3 i18n

`msg` ids are hashes of source text (`scripts/i18n-coverage.mjs`
`generateMsgId`): **moving** strings between files preserves ids;
**re-wording** detaches a translation. Rules:

- Extracted code reuses every `msg(...)`/`str` string **verbatim**.
- A new `src/ui/**` file carrying `msg()` calls needs a
  `docs/localisation.md` bullet (parity test
  `i18n-coverage.test.mjs:152`) and the `@lit/localize` import
  (blind-spot test :211).
- **Preferred posture: extracted modules are msg-free** — the shell
  (or the dialog) passes user-facing fallback strings as parameters.
  Fewer moving parts, no doc-list churn. Where a module genuinely
  needs its own copy, the doc bullet is added in the same commit.

### 2.4 Contracts and lint

- `ipc-contract.mjs` `DYNAMIC_ALLOWLIST` pins
  `src/services/tauri-api.ts` + `src/services/git/shared.ts` by path.
  D4 renames neither and adds no dynamic-invoke forwarder.
- `error-code-contract.mjs` and i18n extraction are directory-walk
  scans — rename-safe.
- ESLint `overlay-stack-membership` scans `src/ui/dialogs/**`,
  `src/ui/panels/**`, `src/ui/mcp/**`, `src/ui/welcome/**` — **not**
  `src/ui/chrome/`. Dialog-side extracts must not strand an Escape
  listener outside the push/remove/isTopOverlay pattern; shell-side
  extracts are unconstrained.
- e2e selector invariants (the stable surface): element tag names,
  class hooks (`.pr-item`, `.capped-list-hint`, `.error`,
  `.token-form`, `.btn`, `.load-more`, `.main-content`,
  `.center-panel`), and event hosts (`ui-shell`, window events).
  Logic-only moves are selector-proof; render moves are not — and D4
  moves no render (R-D4-2).

### 2.5 Gates per task

Frontend-only item (R-D4-11), so per task: `npm test`,
`test:contract`, `typecheck`, `lint`, `build`. E2E spot-runs per task
on the specs whose surface the task touches (list per task below),
with the R-D1D-3 warmup discipline (port-owner check + warmup run
first). Cargo only at the wrap-up boundary (nothing Rust moves, but
the lockfile-adjacent convention holds).

## 3. Rulings

- **R-D4-1** — Scope shrinks to two blocks (ui-shell + PR dedup);
  Bitbucket's i18n rationale is void (`851ccc4` + the coverage guard);
  it participates via Task 1 only.
- **R-D4-2** — Pure logic extraction. `render()` and all DOM stay in
  their elements; render sub-components are a later item.
- **R-D4-3** — Atomic commit per cluster: six tasks, six commits.
- **R-D4-4** — All five ui-shell clusters selected (telemetry,
  geometry, palette, conflict flow, remote-ops) plus the controller.
- **R-D4-5** — Delegation contract (§2.1): the shell keeps every
  tested member; tests do not move unless a member is pure-private
  AND unreferenced by any test (builder-check verifies per cluster).
- **R-D4-6** — Teardown symmetry (§2.2): every moved listener/timer
  moves its teardown.
- **R-D4-7** — The controller models BOTH pagination modes: github's
  append + requestId guard + Load-more, and the other three's capped
  30-item lists with hint disclosure. Parameterized, not flattened
  (github e2e :729-776 pins per-tab pagination independence).
- **R-D4-8** — Msg ids ride text hashes: strings reused verbatim;
  extracted modules are msg-free where possible (fallbacks passed in);
  a `docs/localisation.md` bullet only where a new `src/ui/**` file
  genuinely carries `msg()`.
- **R-D4-9** — e2e selector invariants are the stable surface
  (§2.4); per-task e2e spot-runs with warmup.
- **R-D4-10** — Recon count drift: app-shell test files are 38
  (tree-verified), not 37; the spec uses tree counts throughout.
- **R-D4-11** — Frontend-only. The audit named no Rust file; provider
  command files (`github.rs` 3,840 etc.) mirror the dialogs but stay.
- **R-D4-12** — Task order: dialogs first (independent of the shell
  tasks), then shell clusters cleanest → riskiest: telemetry,
  geometry, palette, conflict flow, remote-ops.

## 4. Task 1 — shared provider-list controller (+ CSS/hint hoist)

**Moves:** the stale-guard fetch state machine out of twelve methods
across the four dialogs:

| Dialog | PR/MR fetch | Issues | Pipelines/runs |
|---|---|---|---|
| github (2,965) | `loadPullRequests` 1,040-1,111 (+pagination) | `loadIssues` 1,218 | `loadWorkflowRuns` 1,152 |
| gitlab (2,363) | `loadMergeRequests` 994-1,043 | `loadIssues` 1,085 | `loadPipelines` 1,127 |
| bitbucket (2,131) | `loadPullRequests` 889-938 | `loadIssues` 977 | `loadPipelines` 1,020 |
| azure (2,684) | `loadPullRequests` 1,093-1,152 | `loadWorkItems` 1,192 | `loadPipelineRuns` 1,236 |

**Destination:** `src/ui/dialogs/provider-list-controller.ts` — a
plain module (not a base-class method; the base is already 1,584
lines) exporting a `runProviderListLoad` (name implementer's choice)
parameterized by:

- the service call (already shared: `gitService.*` →
  `providers.ts` → `invokeProviderCommand`),
- a target-capture/guard descriptor (repo path, detected repo,
  account id — the verbatim pattern),
- an optional requestId ref (github) and account resolver
  (gitlab `accountServingInstance`, azure `accountServingOrg`),
- a page mode: `append` (github: `prPage`, `hasMorePrs`,
  `isLoadingMorePrs`, `renderLoadMore` 2,288) or `capped` (page size
  30 + hint state).

**Also hoisted:** the copy-pasted `.pr-item` / `.issue-item` /
`.capped-list-hint` CSS blocks (github 202-217, bitbucket 91-106,
azure 141-156) and `renderCappedListHint` (gitlab 2,088, bitbucket
1,884, azure inline ×3) into `ui-provider-dialog-base.ts`.

**Contract surface:**

- Dialog unit tests pin `invokeHistory` command names/args
  (github test 958-1,003, 2,134-2,339) — the service-call contract.
  The controller must issue the SAME calls with the SAME args.
- e2e: `.pr-item` counts (bitbucket :352), capped hints (gitlab
  :362-385, azure :746-959), Load-more + per-tab independence
  (github :729-776), error text `.error-message` (bitbucket :156),
  provider-issue-creation class hooks (:110-138).
- Render stays in each dialog → selectors safe.
- The controller is msg-free (R-D4-8): each dialog passes its
  `msg('Failed to load pull requests')`-equivalent fallback (ids
  stable — same text, same hash).

**Guard-semantics preservation (builder-check focus #5):** github's
requestId guard and gitlab/azure's account resolution are REAL
differences — the parameterization carries them, never averages them
away.

**E2E spot-runs:** github-dialog, gitlab-dialog, bitbucket-dialog,
azure-devops-dialog, provider-issue-creation.

**Commit:** `refactor(dialogs): shared provider-list fetch controller`
— expected net ~400-600 lines removed across 5 files.

## 5. Task 2 — telemetry / auto-fetch / badge extraction

**Moves (cluster 2):**

- Event/handler region 1,474-1,766: `handleWatcherEvent` (1,474),
  `startAutoFetchLogged` (1,543), `stopAutoFetchLogged` (1,595),
  `ensureAutoFetchRunning` (1,613), `hydrateRepoBadges` (1,641),
  badge queue 1,673-1,733, `scheduleRemotesReload` (1,734),
  `handleRefsChanged` (1,748).
- Setup region 5,341-5,527: `setupAutoFetch` (5,341),
  `setupAutoFetchListeners` (5,408), `reportAutoFetchFailure`
  (5,432), `applyAheadBehind` (5,451), `handleAutoFetchCompleted`
  (5,464), `handleRemoteUpdatesAvailable` (5,494),
  `loadRepositoryRemotes` (5,512).
- Focus handler 2,378-2,408.
- Teardown counterparts in `disconnectedCallback` (2,493-2,578),
  incl. 2,510-2,526.

**Destination:** `src/services/repo-telemetry.service.ts` (name
implementer's choice). Pure logic: timers, maps, sequences, store
writes. Owned state: `badgeHydrationTimers/Seq/Queue/Active`,
`autoFetchStartSeq`, `autoFetchOperationChains`,
`remotesReloadTimers`, `focusFetchInFlight`,
`lastOfflineMode/lastAutoFetchInterval/lastRemoteAllowlistKey`,
`deferredRefsRefreshPending`, `autoFetchFailureReported`.

**Stays on shell (tested members, R-D4-5):** `handleAutoFetchCompleted`
(×18 tests), `handleRemoteUpdatesAvailable`, `applyAheadBehind`,
`start/stopAutoFetchLogged`, `setupAutoFetch(+Listeners)`,
`handleWatcherEvent` (×6), `watchedRepoPaths` (×7), `staleRepoPaths`
(×12) — as delegates or fields per the builder-check's per-member
verdict.

**Contract surface:** `app-shell-remote-feedback.test.ts` (51
internal calls), `app-shell-refresh-cache-invalidation.test.ts`,
`app-shell-working-tree-refresh.test.ts`.

**E2E spot-runs:** repo-tabs (auto-fetch touches tab state),
panel-layout (shell skeleton unchanged — regression guard only).

**Commit:** `refactor(shell): extract repo telemetry and auto-fetch
to a service` — ~450-550 lines out.

## 6. Task 3 — panel geometry extraction

**Moves (cluster 5):** resize math 3,818-4,048: `handleResizeStart`
(3,818), `handleDockFileResizeStart` (3,847),
`handleDockHeaderResizeStart` (3,866), `handleDockHeaderReset`
(3,885), `handleResizeMove` (3,890), `applyPendingResize` (3,907),
`dockWidthCap` (3,963), `handleResizeEnd` (3,969),
`cancelPendingResizeFrame` (3,999), `handleWindowResize` (4,014),
`schedulePersistPanelWidths` (4,039); constants 312-322
(`MAX_DETAIL_DOCK_WIDTH`, `defaultDetailDockWidth`, ...); bound
handlers 1,321-1,328.

**Destination:** `src/utils/panel-geometry.ts` — companion to the
existing `utils/divider-drag.ts` and `utils/panel-persistence.ts`.
Clamp/cap math, RAF scheduling, persistence kick.

**Stays on shell:** the `@state` width fields (`leftPanelWidth`,
`detailDockWidth/FileWidth/HeaderHeight/Visible`, `centerPanelWidth`,
`outputPanelHeight`) and the render style bindings; the window/
document listeners stay registered on the shell (they write shell
fields) and delegate the math.

**Contract surface:** `app-shell-panel-persistence.test.ts` (24
calls: `detailDockWidth`×9, `leftPanelWidth`×9,
`detailDockHeaderHeight`×6).

**E2E spot-runs:** panel-layout (the skeleton contract),
keyboard (resize-adjacent shortcuts guard).

**Commit:** `refactor(shell): extract panel geometry to a util` —
~250 lines out.

## 7. Task 4 — palette extraction

**Moves (cluster 6):** `openCommandPalette` (4,980),
`handleCommandPaletteClose` (5,051), `requiresRepository` (5,056),
`dispatchToToolbar` (5,156), `getPaletteCommands` (5,197), palette
handlers 5,758-5,847 (`handleCheckoutBranch` 5,758,
`checkoutBranchFromPalette` 5,774, `handleOpenFileFromPalette`
5,791, `handleWorkspaceOpenRepoFile` 5,814); `handleToggleSearch`
(4,854), `openSearchDialog` (4,890); state 934-975.

**Destination:** extend `src/palette-commands.ts` (223 lines, already
holds `buildPaletteCommands`) or a sibling
`src/services/command-palette-loader.ts` — async load + cache +
request-id race guard + dispatch table. Implementer's choice.

**Stays on shell:** `paletteBranches`, `paletteTrackedFiles`,
`graphPaletteCommits/Tags/RepositoryPath`,
`commandPaletteRequestId/RepositoryPath/Query` (tested fields);
`getPaletteCommands` (×18), `openCommandPalette` (×6) as delegates.

**Contract surface:** `app-shell-palette-integrations.integration.test.ts`
(41), `palette-branch-source` (8), `palette-p3d` (7),
`palette-open-file` (3), `palette-open-location` (2); e2e
command-palette.spec.ts (10).

**E2E spot-runs:** command-palette, welcome (palette entry points).

**Commit:** `refactor(shell): extract command palette loading` —
~300 lines out.

## 8. Task 5 — conflict / operation-flow extraction

**Moves (cluster 3):** event entries 1,768-1,941
(`handleOpenConflictDialogEvent`, `handleMergeConflictEvent`,
`openConflictDialogPinned` 1,826, `closeConflictDialog` 1,880,
`handleGitflowEvent`, `handleShowCommitEvent`); completion/derivation
2,952-3,300 (`handleCherryPickComplete/Conflict`,
`handleRebaseComplete` 2,970, `deriveConflictOperationType` 3,029,
`openConflictDialogFromState` 3,050, `handleAbortOperation` 3,083,
`handleSkipOperation` 3,185, `resolvePinnedRepo` 3,270);
`handleTriggerAbort` 3,622; `handleConflictResolved/Aborted`
3,775-3,797; `refreshConflictDialogRepo` 3,798.

**Destination:** `src/services/operation-flow.service.ts` — derivation
(`deriveConflictOperationType`, `canResolveConflicts` 3,010) is pure;
dispatch rides `gitService` + `dialogStore` (already a store, so
extraction keeps working) + toasts.

**Stays on shell (R-D4-5):** `conflictOperationType` (×6),
`conflictStashIndex/Oid/DropStashOnComplete`, `conflictSquashMerge`,
`progressOperations`, `abortInProgress/skipInProgress`,
`openConflictDialogFromState` (×9), `handleAbortOperation` (×8),
`refreshConflictDialogRepo` (×7), `handleAutoStashToast` (×5),
`handleOpenConflictDialogEvent` (×5), the `@query` conflict-dialog
ref — delegates/fields per builder-check.

**Contract surface:** `app-shell-destructive-guards.test.ts` (46),
`app-shell-center-mode.test.ts` (37),
`app-shell-pull-stash-copy.integration.test.ts` (28). Toast wording =
msg ids — reuse verbatim (R-D4-8).

**E2E spot-runs:** dialogs (conflict dialog open/close), repo-tabs.

**Commit:** `refactor(shell): extract conflict and operation flow` —
~500-600 lines out.

## 9. Task 6 — remote-ops orchestrator consolidation

**Moves (cluster 4):** `handleTriggerPull` (3,282),
`handleForceDeleteBranch`/`forceDeleteBranch` 3,290-3,361;
`handleForcePush`/`forcePush` 3,640-3,704, `handleForcePushTag`/
`forcePushTag` 3,705-3,774; `handleFetch` (5,528), `handlePull`
(5,553), `handlePush` (5,567), `handleCancelOperation` (5,576),
`handleCreateStash`/`createStashOnRepo` 5,580-5,633, `handleRunGc`
(5,634), `handleRunFsck` (5,692), `handleRunPrune` (5,721).

**Destination:** the shell residue is the lock/progress/toast wrapper
around `remote-operations.service.ts` + `utils/maintenance-confirms.ts`
+ `utils/ref-lock.ts`. Extract to a shell-adjacent module (name
implementer's choice) that owns the wrapper; the service calls stay.

**Stays on shell:** window event registrations (`trigger-pull`,
`force-delete-branch`, `force-push`, `force-push-tag`) and the
delegates `handleFetch` (×4), `handlePull` (×11), `handlePush` (×10),
`handleCreateStash` (×7), `forcePush` (×8), `forcePushTag` (×6),
`forceDeleteBranch` (×4), `handleRunGc/Prune` (×2 each).

**Contract surface:** ref-lock ordering, destructive-confirm toasts,
progress rows; suggestion recovery (`showErrorWithSuggestion` + the
D6 `code` channel — the codes ride `result.error`).

**E2E spot-runs:** repo-tabs, panel-layout, app-menu (event-host
regression guard).

**Commit:** `refactor(shell): consolidate the remote-ops wrapper` —
~500 lines out.

## 10. Wrap-up (after Task 6)

- Whole-branch review subagent (explicit model if default resolution
  reports "not ready" — R-D6-12) → ONE fix pass for Critical/Important
  → Minors to ledger + final message.
- Ledgers: item ledger completion lines (real head7) + batch ledger
  D4 COMPLETE line.
- Push master (standing consent) + CI waiter on the new sha (180s
  cadence, rate-limit guard; advisory-gate lesson: a fresh RUSTSEC can
  redden rust on any push — reproduce with local `cargo audit` before
  arguing).
- Smoke file `.superpowers/sdd/2027-01-01-d4-big-file-splits/smoke.md`:
  PR tabs in all four dialogs (lists, capped hints, Load-more, error
  states), badges/auto-fetch after open, panel resize + persistence
  across restart, palette (branch/file/commit/tag commands), conflict
  flows (merge/rebase/cherry-pick abort-skip), remote ops (fetch/pull/
  push/gc/prune + force paths), telemetry teardown across tab switch.
- End-state expectation: ui-shell 6,924 → ~4,300-4,800; each dialog
  sheds 150-300 lines.

## 11. Builder-check focus list

1. **The `(el as any)` surface is the API** — ~80 distinct members
   across 38 `src/__tests__/app-shell-*.test.ts` files. Verify the
   per-cluster member inventory against the tree (recon's list is a
   map, not a proof) and name the delegation verdict per member.
2. **Msg ids = text hashes.** Verbatim reuse; msg-free modules where
   possible; doc bullet only where a new `src/ui/**` file carries
   `msg()`.
3. **E2E selector invariants** (§2.4): tag names, class hooks, event
   hosts. Logic-only moves are safe.
4. **GitHub pagination ≠ capped lists** (R-D4-7): the controller
   carries both modes; per-tab pagination independence is pinned.
5. **Guard semantics**: requestId (github) vs accountServing*
   (gitlab/azure) vs triple-check (bitbucket) — parameterized, not
   averaged.
6. **ipc-contract DYNAMIC_ALLOWLIST** path pins — no forwarder moves;
   no new entry expected.
7. **overlay-stack-membership** — dialog-side extracts must not
   strand Escape listeners; chrome is out of scope.
8. **Teardown symmetry** (R-D4-6) — per-cluster teardown counterpart
   audit.
9. **Anchor verification** — every line anchor in §4-§9 re-verified
   against the tree at 07984bc before the spec is approved.
10. **Gates** — npm test 6,898 baseline, contract 121, cargo 3,077+13;
    eslint on touched dialog files; i18n-coverage after any file split.