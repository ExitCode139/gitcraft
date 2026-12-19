# Branches Review center mode (2026-12-19)

> §12 sidebar wrap-up, final item. The bottom-bar `+`/gear item was ruled OUT on
> 2026-12-19 (recorded in DESIGN.md §12); this design covers the remaining
> deferred item, the **Branches Review mode row**.

## Goal

Add a **Branches Review** mode row to the sidebar's Workspace block. Clicking it
switches the center pane to a new `branches-review` mode: a persistent branch
comparison review surface — pick a base and a compare branch, see ahead/behind,
the commits unique to each side, and the changed files; a commit row routes into
the graph.

This is the §12 note's "分支变更审查视图" (branch-changes review view). The user
confirmed the shape: the existing Compare Branches capability, upgraded from a
one-shot dialog to a persistent center-pane review surface, reusing
`compare_branches`.

## Approach

**New center component `ui-branches-review`** (`src/ui/center/`), self-contained:

- props: `repositoryPath`.
- loads branches (`gitService.getBranches`), fills two `<select>` pickers (base +
  compare) plus a swap button; defaults base = HEAD branch, compare = first other
  branch (the dialog's defaults).
- **auto-compares once on load** — open the mode and immediately see the current
  branch vs. its base; a **Compare** button re-runs after a ref change.
- comparison via `gitService.compareBranches(repo, base, compare, {
  includeCommits: true, includeFiles: true })` — the shared service, no logic
  duplication.
- renders: summary (Ahead / Behind / Merge base / Files changed / Lines),
  "N commits only on \<compare\>", "N commits only on \<base\>", "Changed files",
  and an "identical refs" state.
- a commit row click dispatches composed `show-commit` `{ oid, repositoryPath }`
  — the shell's existing top-level listener routes it to the graph (the same
  contract the compare dialog uses).
- stale guards: a request generation ignores out-of-order compare results; a
  `repositoryPath` change resets state and reloads.

**Center mode wiring (`ui-shell.ts`):**

- `CENTER_MODES += 'branches-review'` (the type and the validation set derive
  from the const, so persisted-mode validation follows automatically).
- conditional mount, same pattern as stashes / pull-requests:
  `${centerMode === 'branches-review' ? <div class="center-mode-pane">
  <ui-branches-review …/></div> : ''}`.
- the graph stays mounted-but-hidden via the existing `.center-hidden-graph`.

**Sidebar mode row (`ui-sidebar.ts`):**

- `SidebarMode` union `+= 'branches-review'`.
- a "Branches Review" row in the Workspace block (after Pull Requests), active
  when `centerMode === 'branches-review'`, dispatching `mode-change` with the new
  mode via the existing `handleModeChange`; a new `ICON.review`.

## Non-goals

- **No changes to `ui-compare-branches-dialog`** — it stays the quick / palette
  entry; the center mode is a separate persistent surface. No shared-renderer
  extraction this wave: the overlap is presentation-only and the core logic is
  the shared service. Extracting a shared result component is a follow-up if the
  duplication bites.
- **No AI "Explain Comparison" in the center mode** — it stays in the dialog;
  keeps the center component focused. Follow-up candidate.
- **No Rust changes** — `compare_branches` / `get_branches` are complete.
- No bottom-bar change (ruled out 2026-12-19).

## Test plan

- `ui-branches-review.test.ts`: picker fill + defaults, auto-compare on load,
  ahead/behind/files render, identical state, commit click → `show-commit`, swap,
  ref-change clears the result, compare error surfaces.
- sidebar: the Branches Review row is present, dispatches `mode-change`
  `'branches-review'`, and shows the active state.
- Per-commit gates: unit 0 failed, typecheck 0, eslint on touched files, targeted
  e2e; full sweep + three-step build + NSIS before push.