# Sidebar top-level sections: Worktrees + Submodules — Design

Date: 2026-12-19
Status: approved by momentum directive ("开工吧,不切片了" — state compactly, proceed)
Scope: the two §12 deferred P4 items that share one shape — top-level sidebar
sections backed by an already-complete service + dialog. Branches Review and
the bottom-bar visual are explicitly NOT in this wave.

## Intent & why

DESIGN.md §12 records four Tower-parity items deferred into P4. Two of them —
the sidebar **Worktrees** and **Submodules** top-level sections — are pure UI
slices: their backends are done and their dialogs exist.

- Worktrees: `getWorktrees`/`addWorktree` in `git.service`, `ui-worktree-dialog`,
  and `src/utils/worktree-tabs.ts` (open/switch + close-removed-tab helpers).
  A `gn-worktree-list` component once existed and was deleted in the sidebar
  rewrite ("the prototype has no worktrees section"); the helpers survived.
  This wave re-establishes the section on the CURRENT sidebar model.
- Submodules: Rust `commands/submodule.rs` exposes get/add/init/update/sync/
  deinit/remove; TS `getSubmodules` in `git/services/remotes.ts`;
  `ui-submodule-dialog` covers the action flows. (§12's note "Rust 侧需列
  submodule 的命令" is stale — the command exists.)

Tower shows both as top-level sidebar sections (§12, from the user-provided
full sidebar screenshot); GitCraft's sidebar has neither.

## Goals

- A collapsible **Worktrees** section in `ui-sidebar`: every worktree of the
  active repo (branch, path, locked/prunable state), row actions reusing the
  existing tab helpers and remove flow.
- A collapsible **Submodules** section: every submodule of the active repo,
  row actions delegating to the existing submodule dialog flows.
- Both follow the sidebar's established guardrails: collapsed bodies stay
  mounted, per-repo expansion memory (`KNOWN_SECTIONS`), tab-switch clears
  state, events bubble composed, copy through `msg()`.

## Non-goals

- No Branches Review row (needs a reuse-surface inventory against the PR
  list/detail first — separate wave).
- No bottom-bar `+ ⌄`/gear visual (P4 polish wave, per §12 "待 P4 视觉收尾时定").
- No Rust changes — both backends are complete.
- No dialog changes; the sections consume existing flows, they don't replace
  the dialogs.
- No badges on the new sections (PR-section precedent: no provider-agnostic
  count source worth a second read; a worktree/submodule count is one cheap
  read we already do, but badges are display-only noise for a list this size —
  revisit in the visual-polish wave if Tower parity demands).

## Constraints

- Same per-commit gates: unit 0 failed, typecheck 0, eslint on touched files,
  targeted e2e; full sweep + three-step build + NSIS before push.
- One atomic commit per section (worktrees, then submodules).
- `fr.xlf`/lit-localize: new `msg()` strings get trans-units via
  `localize:extract` + build (the i18n coverage contract enforces it).
- Never push without the full sweep; never commit the untracked
  2026-12-15 followup-cleanup spec.

## Approaches considered

- **A. One bundled commit for both sections** — rejected: they are independent
  features with independent failure modes; §12's recording principle treats
  deferred items as separate plan entries. Two atomic commits keep each gate
  meaningful and reverts surgical.
- **B. Inline `.side-row` entries in `ui-sidebar.ts`** — rejected: the
  Branches/Tags precedent is an embedded list component (`ui-branch-list`,
  `ui-tag-list`) that owns its own refresh/state; inlining would put worktree
  lifecycle into the sidebar host and duplicate what the list components
  already solve.
- **C. Two new embedded list components (`ui-worktree-list`,
  `ui-submodule-list`)** — chosen: mirrors the established pattern exactly,
  keeps the sidebar host a composition root, and each list owns its refresh
  + state + action dispatch.

## The design

### Worktrees section (commit 1)

- `src/ui/sidebar/ui-worktree-list.ts`: new component. On connect and on
  `repository-refresh` it reads `getWorktrees(repoPath)`; on repo tab switch
  it clears (guardrail 3).
- Rows: primary = branch name (detached HEAD → short sha), secondary = path;
  state markers for locked (with reason) and prunable, using existing token
  styles. Rows use the `ui-context-menu` primitive for actions (Tower
  vocabulary, migrated-menu precedent).
- Row actions: **Open in tab** (`openOrSwitchWorktreeTab` from
  `worktree-tabs.ts`), **Remove** (existing remove flow — the same one the
  worktree dialog uses — followed by `closeRemovedWorktreeTab`). A remove of
  the currently open tab goes through the existing confirm path; no new
  confirmation UI.
- Sidebar integration: a `Worktrees` `.sec-label` section placed with the
  ref-like sections (after Tags, before the Stashes/PR mode rows);
  `KNOWN_SECTIONS += 'worktrees'`, default open. Adding worktrees stays at
  its existing entry point (the dialog); the section is list + actions, not a
  second add UI.
- Empty state: a single muted row ("No worktrees") — the section is always
  shown because every repo technically has its main worktree.

### Submodules section (commit 2)

- `src/ui/sidebar/ui-submodule-list.ts`: new component; reads
  `getSubmodules(repoPath)` on connect + `repository-refresh`.
- Rows: primary = submodule name, secondary = path; state from the
  `Submodule` shape (init'd vs not, checkout state the Rust side already
  reports).
- Row actions delegate to the existing `ui-submodule-dialog` flows
  (update/init/sync/deinit/remove) — the section dispatches the same events
  the dialog consumes; no duplicated action logic.
- Sidebar integration: `Submodules` `.sec-label` section after Worktrees;
  `KNOWN_SECTIONS += 'submodules'`. **Hidden entirely when the repo has no
  submodules** — submodules are opt-in per repo, and a permanently-empty
  section in the 250px column is noise (builder's call; Tower's exact empty
  treatment is unverifiable from the repo, and hiding is the reversible,
  less-noisy default).

### Both

- Events bubble composed out of the shadow root like every embedded list.
- Copy through `msg()`; `localize:extract` + bundle rebuild for the new
  strings (i18n coverage contract).
- Unit tests per component (render/refresh/action dispatch, sidebar
  integration incl. expansion memory + hidden-when-empty for submodules);
  e2e for the sidebar section behaviour on a mocked repo.

## What's left to the builder

- Exact row chrome (state-chip styling) within existing tokens.
- Whether the worktree section's Open action also focuses the repo tab
  (default: yes, via `openOrSwitchWorktreeTab`'s existing behaviour).
- Any event-name alignment discovered while wiring (follow the branch-list
  naming convention).

## Size

Small-to-medium: two new sidebar list components + sidebar integration +
tests. No Rust, no dialogs, no store changes beyond what the helpers already
expose.

## Builder's decisions (recorded 2026-12-19 while implementing)

- **i18n item voided.** The design said "copy through `msg()`", but every
  existing sidebar component (`ui-sidebar`, `ui-branch-list`, `ui-tag-list`)
  uses literal English strings — zero `msg()` calls. The new lists follow that
  convention, so no `localize:extract` / `fr.xlf` work is needed for this wave.
- **Placement: after Remotes, not "before the Stashes/PR rows".** The design's
  placement note assumed a layout this sidebar does not have. The actual order
  is Workspace mode rows → Branches → Tags → Remotes → (new) Worktrees →
  `#side-bottom`. Adding Worktrees after Remotes is purely additive and leaves
  every existing section where it is.
- **Three commits, not two.** The worktree dialog's remove flow carried
  hard-won invariants (main/open guards, shared op lock, dirty force
  escalation, tab close) that the sidebar must reuse rather than duplicate.
  Extracting it into `utils/worktree-removal.ts` is a behavior-preserving
  refactor that stands on its own, so it ships as its own commit ahead of the
  Worktrees section; the Submodules section follows.
- **`worktrees-changed` forwarding.** The sidebar host forwards the list's
  `worktrees-changed` as a PLAIN window `repository-refresh` (no
  `sidebar-panel` marker) so the branch list's worktree badges stay in sync —
  unlike `handleBranchListRefresh`, whose marker is ignored by the very list
  that triggered it, here the stale consumer (branch badges) is a different
  list than the one that acted.
- **Submodules delegate; they do not mirror the Worktrees actions.** The
  design's "row actions delegate to the existing dialog, no duplicated action
  logic" settled it: submodule init/update/add carry network-policy guards and
  multi-step flows that `ui-submodule-dialog` owns and tests, so the section
  exposes status visibility plus a row-click → `manage-submodules` entry point
  instead of direct per-row actions. (Worktrees, by contrast, got direct
  open/remove because those flows are simple and network-free.)
- **Hidden-when-empty lives in the host, not the list.** The section is hidden
  entirely when the repo has no submodules, so the list cannot be the one to
  report the count (it would not be mounted to report). The sidebar host reads
  the count itself — the same pattern as the stash badge — on connect, on a
  repository tab switch, and on `repository-refresh`. The shell's
  `refreshConflictDialogRepo → handleRefresh` broadcast means a submodule added
  via the dialog re-shows the section without a tab switch.