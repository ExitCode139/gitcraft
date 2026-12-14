# Tower Layout Adoption — Design

Date: 2026-12-14
Status: builder-checked (2026-12-14); pending user approval
Prototype: `docs/prototypes/2026-12-13-tower-replica.html` (committed d913748, approved UI direction)
Predecessor: lane-graph removal (commit 3702273) — History is now a pure Tower-style commit list.

## Intent & why

The Tower replica prototype was approved as the UI direction ("这个版本比现在的清爽太多了").
The lane graph is gone; this design adopts the prototype's core interactions into GitCraft
itself so the app behaves like the approved prototype: a sidebar that filters the center
commit list, an always-visible detail pane, ref clicks that filter instead of jumping, and
a double-click drill-down into a commit's files.

Agreed shape (user, 2026-12-14): four sequential increments, each independently shippable
and tested ("按这个分步吧").

## Goals

- G1: The right detail pane (`gn-detail-dock`) is visible in every center mode, with an
  empty-state prompt when nothing is selected.
- G2: "Reveal in History" context action on branch and tag rows.
- G3: Sidebar branch/tag selection filters the center commit list to that ref's history.
  The standalone `tags` center mode is retired (tag click = ref filter, no mode jump).
- G4: Double-clicking a commit swaps the center area to a granular commit-detail view
  (file list with +/- stats); the right pane shows the selected file's diff; "Back to
  history" returns to the list.

## Non-goals

- No sidebar redesign beyond wiring (the nav tree stays; only tag hosting moves, see G3).
- No multi-ref combined history (prototype's Ctrl+click) — single-ref filter only;
  possible follow-up.
- No full working-copy/stash/PR → right-pane wiring in G1 (minimal version: always
  visible + empty state). Per-view wiring is a follow-up increment.
- No menubar/toolbar redesign, no remote-activity progress UI.
- No Rust changes and no new Tauri commands: reuse `get_commit_files`, `searchCommits`,
  `get_commit_history`, and the existing reachability walk.

## Constraints (standing project gates)

- TDD red→green per increment; full regression 0 failures; typecheck 0 errors;
  eslint 0 errors on touched files; `tauri:build` "Finished 2 bundles"; NSIS `/S`
  silent install for acceptance.
- Commit identity `GitCraft Dev <dev@gitcraft.local>`; English conventional commits;
  one atomic commit per increment.
- UI copy in English; non-ASCII-containing files only via edit/write tools.
- Minimize churn in `app-shell.ts` (~6700 lines) and `gn-graph-canvas.ts` (~4000 lines):
  new behavior lives in components; the shell only wires events.

## Current-state anchors (verified 2026-12-14)

- Left sidebar: `gn-left-panel` (`src/components/sidebar/gn-left-panel.ts:23`) — nav tree:
  Working Copy, History → Local (`gn-branch-list`) + Tags mode button, Stashes, Pull
  Requests, Worktrees/Submodules/Git Flow, Remote, Settings. Hosted at app-shell.ts:6529.
- Center modes: `CENTER_MODES = ['graph','working-copy','stashes','pull-requests','tags']`
  (app-shell.ts:253); `handleModeChange` (app-shell.ts:5036); `mode-change` dispatched by
  gn-left-panel (gn-left-panel.ts:630); persisted as `gitcraft-center-mode`; startup forced
  to working-copy (app-shell.ts:5179). Graph canvas is keep-alive, hidden via
  `.center-hidden-graph` (always mounted).
- Right pane: no separate always-visible pane — `gn-detail-dock` (app-shell.ts:6803;
  `src/components/panels/gn-detail-dock.ts:40`). Permanently mounted but `display:none`
  unless `centerMode==='graph' && detailDockVisible` (app-shell.ts:6794/6804; visibility
  key `gn-detail-dock-visible`). Views: diff / blame / fileHistory (`getDockView`,
  app-shell.ts:5090). Width drag persisted.
- Branch click today: `branch-selected` → `handleBranchSelected` (app-shell.ts:5097) →
  `revealCommitInGraph` (app-shell.ts:6359) → canvas `selectCommit` — scrolls to one
  commit only. No branch→filter wiring exists.
- Reachability filter already exists: `getVisibleCommits()` (gn-graph-canvas.ts:2004)
  walks parent chains from tips (visible branches, HEAD, tags) within the loaded set —
  the hidden-branches feature. G3 reuses this walk with a single tip.
- `searchCommits` accepts a `branch` arg (used for search highlighting only).
  `GetCommitHistoryCommand` (api.types.ts:118): path/startOid/limit/skip/allBranches —
  no branch arg.
- `get_commit_files` (`src/services/git/diff-blame.ts:74`) → `CommitFileEntry[]` — the
  data path for G4's file list. `get_commit_file_diff` exists for the dock diff.
- Context menus exist on `gn-branch-list` / `gn-tag-list` rows (`.context-menu-item`).
- No dblclick handler in gn-graph-canvas; no "Reveal in History" anywhere in src.

## Approaches considered

1. **All five behaviors at once** — rejected: app-shell + canvas + sidebar + dock all
   change together; long red period, hard to bisect or revert.
2. **Filtering only, defer the rest** — rejected: leaves the cheap wins (G1/G2) on the
   table and delays the Tower feel.
3. **Four sequential increments (CHOSEN, user-approved)** — G1 → G2 → G3 → G4, each with
   its own TDD cycle, gates, and atomic commit. Quick wins first; the core filtering
   change lands with the mode retirement that depends on it; the largest new view is last.

## Increment designs

### Step 1 — Always-visible right pane (G1)

- Remove the `centerMode==='graph'` gate on `gn-detail-dock`; keep the
  `detailDockVisible` toggle as the user's escape hatch (default visible).
- Content rule (one sentence): the dock shows its existing selection-driven content
  whenever there is content; a new empty-state prompt appears only when there is none.
  - Graph mode: 100% unchanged — commit selected → details/diff; no selection → the
    working file list (Staged/Unstaged/Untracked) that ships today (app-shell.ts:6806).
    That list stays; G1 does not remove it.
  - Non-graph modes: commit selected (or diff file active) → the same
    selection-driven content (free — the binding is already selection-based);
    nothing selected → empty-state prompt ("Select a commit to see its details"),
    because per-view wiring is a follow-up non-goal.
- Width drag + persistence unchanged.
- Pins: dock visible in all five modes; empty-state prompt in non-graph modes with no
  commit selected and no diff active; graph-mode no-selection working file list
  unchanged; non-graph modes with a persisted selection show the commit content, not
  the prompt; toggle still hides/shows; resize persists.

### Step 2 — Reveal in History (G2)

- New context-menu item "Reveal in History" on `gn-branch-list` and `gn-tag-list` rows.
- Dispatches `reveal-in-history` `{ refType, refName, oid }` (composed, bubbling).
- app-shell handler: switch `centerMode` to `'graph'`, then reuse the existing
  `revealCommitInGraph(oid)` path (canvas `selectCommit` + scroll). If the oid is not in
  the loaded window, emit the existing `graph-notice` error (same feedback pattern as
  jumpToHead misses).
- Order note: G2 lands before G3, so "reveal" simply selects/scrolls; after G3 it must
  also clear any active ref filter (see G3).
- Pins: menu item on branch + tag rows; event shape; mode switch + reveal; error notice
  on miss; after G3 lands, reveal clears the ref filter.

### Step 3 — Sidebar ref filtering + tags mode retirement (G3)

**Filter semantics.** New canvas property `refFilter: { refType, name, oid } | null`.
`getVisibleCommits()` filters to commits reachable from `refFilter.oid` — the existing
parent walk with a single tip. Two truncation cases, decided explicitly:

- **(a) Tip not in the loaded window** (`!commitByOid.has(refFilter.oid)`): the walk
  finds nothing → **empty list** plus a `graph-notice` naming the ref, e.g.
  "'feature/x' is older than the loaded history." This is the only case that fires
  the notice — an empty result needs an explanation.
- **(b) Tip loaded, ancestors fall outside the window** (the common case for side
  branches older than the paginated window): the walk truncates at the window boundary
  exactly like today's hidden-branches walk → **partial list, no notice** (silently
  accepted limitation; avoids notice spam on ordinary branches).

A `startOid` re-fetch for deep branches (which would also eliminate case (a)) is a
possible follow-up, not in this step.

**Branch click.** `gn-branch-list` click → app-shell sets `refFilter` on the canvas,
switches to graph mode, and clears `selectedCommit` (the prototype's `sel-branch` sets
`commitOid = null`; filter-only, no commit auto-selected) — replacing today's
scroll-to-commit. Clicking the History tree node (or the chip's ×) clears the filter
and restores the full list. `refFilter` persists across mode switches (by analogy with
`selectedCommit`) and is cleared on repository switch (its oid belongs to the old repo).

**Tags.** My call (flagged for user review): re-host the tag list under the left panel's
Tags tree node as an expandable list (reusing `gn-tag-list`), mirroring the prototype
and the Local-branches pattern; tag click sets `refFilter` + graph mode. The standalone
`tags` center mode is removed from `CENTER_MODES` and its wiring (including create-tag
routing) moves to the sidebar host. Alternative considered: keep the tags pane and only
make tag clicks filter there — rejected because it keeps two ways to reach tags and
never matches the approved prototype.

**Active filter display.** A dismissible chip near the list ("History: main ×") so the
user can see and clear the filter; placement (canvas toolbar vs graph-area header) is
builder call, pinned by tests: clearing returns the full list.

**Pins:** branch click filters (no scroll-jump) and clears the commit selection; History
click clears; tag click filters; tags mode gone from CENTER_MODES (persisted-mode
validation clamps a stored 'tags' to graph — defensive; startup forces working-copy
today); chip reflects + clears the filter; tip-not-loaded → empty list + notice;
tip-loaded partial walk → no notice; hidden-branches behavior unchanged when no
refFilter is set.

### Step 4 — Double-click commit detail (G4)

- Canvas: dblclick handler on rows → dispatch `commit-open` `{ oid }` (composed).
  Single-click behavior (commit-selected → dock) unchanged.
- app-shell: drill-down state `openCommitOid` (not a persisted center mode — mode stays
  'graph'). When set, the graph area renders a commit-detail host instead of the canvas
  (same keep-alive pattern: canvas hidden, detail shown). "← Back to history" clears
  `openCommitOid`.
- New component `gn-commit-detail` (center host): header (subject, author, date, oid) +
  file list with +/- stats from `get_commit_files` (`CommitFileEntry[]`). Clicking a file
  shows that file's diff in the right dock (reusing the existing dock diff view /
  `get_commit_file_diff`).
- Pins: dblclick dispatches commit-open; detail view lists files with stats; file click
  updates the dock diff; Back returns to the list; single-click unchanged; repo switch
  or mode switch clears the drill-down.

## Builder check (2026-12-14)

A fresh reviewer read this doc and spot-checked the current-state anchors against the
code (dock gating, `branch-selected` → `revealCommitInGraph`, the single-tip
reachability walk with its `hiddenBranches.size === 0` fast path, no canvas dblclick,
`CommitFileEntry` carrying additions/deletions, `get_commit_file_diff`, startup landing
on working-copy). All claims verified accurate. Two questions needed answers;
resolutions:

1. **G1 no-selection content** — resolved: graph mode keeps today's working file list
   (a shipped feature this design does not remove); the empty-state prompt appears only
   in non-graph modes with nothing selected. Non-graph modes with a persisted selection
   show the commit content. Reflected in the Step-1 content rule and pins.
2. **G3 notice condition** — resolved: the deep-history notice fires only when the ref's
   tip is not in the loaded window (empty result needs an explanation); tip-loaded
   partial walks truncate silently, matching today's hidden-branches behavior. Reflected
   in the Step-3 filter semantics.

Reviewer-resolved details folded into the design: branch click is filter-only (clears
selection); `refFilter` persists across mode switches and clears on repo switch; the
'tags' clamp is defensive (startup forces working-copy).

## Cross-cutting verification

Per increment: red test first, then green; full `npm test` 0 failures; `npm run typecheck`
0 errors; eslint 0 errors on touched files; `npm run tauri:build` "Finished 2 bundles";
NSIS `/S` silent install (payload hash-checked). One atomic conventional commit per
increment. (Frontend-only changes throughout; no Rust touched.)

## Risks & mitigations

- **Retiring the tags mode** (G3) is user-visible. Mitigation: tag list re-hosted in the
  sidebar with all tag actions; stored-mode validation clamps 'tags' → graph.
- **Reachability within the loaded window** (G3) can show partial history for deep
  branches. Mitigation: explicit notice when the tip is unloaded; follow-up startOid
  re-fetch if it bites.
- **Always-visible dock** (G1) changes every mode's layout. Mitigation: keep the toggle +
  persisted width; empty state keeps non-graph modes honest.
- **Large files** (app-shell, canvas): new logic lives in components; shell wiring only.

## Left to the builder

- Chip placement for the active ref filter (G3).
- Exact empty-state copy for the dock (G1), English, Tower-flavored.
- Dock diff-view reuse details for per-file diffs (G4).
- Test file organization per increment (mirror existing `__tests__` patterns).