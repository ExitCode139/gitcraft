# Sidebar Local/Remote Split Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reshape the left sidebar into two flat, default-expanded blocks — Local and Remote — where left-clicking a remote row expands/collapses its remote branches in place, with no prefix sub-groups anywhere.

**Architecture:** `gn-branch-list` (Local block owner) remains the only component calling `getBranches`; it already mirrors the full branch array into `repositoryStore` per repo path. `gn-remote-list` subscribes to `repositoryStore`, and each expanded remote row embeds a second `gn-branch-list` instance in a new "view mode" (`remoteName` + `branches` props) that renders that remote's branches flat and never fetches. Mutations inside a view-mode instance reload through the existing `repository-refresh` window event, so the owner reloads once and the store mirror feeds every embedded list.

**Tech Stack:** Lit 3 (custom elements, shadow DOM), zustand vanilla store (`repositoryStore`), @open-wc testing helpers, web-test-runner + Chromium.

**Spec:** `docs/superpowers/specs/2026-12-13-sidebar-local-remote-split-design.md`

## Global Constraints

- UI copy in English; user communicates in Chinese.
- Frontend-only change: no Rust edits, no new Tauri commands.
- Files with non-ASCII content are edited only with the `edit`/`write` tools (PowerShell mangles UTF-8).
- Commit identity `GitCraft Dev <dev@gitcraft.local>`; English conventional commits.
- Test runner: `npx.cmd web-test-runner "<glob>"` from `gitcraft/`; typecheck `npm.cmd run typecheck`; eslint on touched files must stay 0 errors.
- Final gate: `npm.cmd run tauri:build` prints `Finished 2 bundles`, then NSIS `/S` silent install for user acceptance.
- TDD: every task writes the failing test first, confirms RED, implements, confirms GREEN, commits.

## Review Focus

- Repo switch while a remote is collapsed: expansion state and branch counts are per-repo-path, never shared between tabs (test in Task 2).
- Two remotes expanded at once: each embedded list shows only its own remote's branches (test in Task 2).
- Collapse unmounts the embedded list and re-expand remounts it with fresh store data, not stale props (test in Task 2).
- A mutation (checkout / delete remote branch) inside an embedded list must reload via the owner, not a second `get_branches` invoke (test in Task 1).
- Search filtering inside one embedded list must not leak into another embedded list (separate instances) (test in Task 2).
- The new full-bleed toggle row (remote row) must carry the focus-ring inset so the scroll container cannot clip it; the a11y probe test moves to it (test in Task 3).

---

### Task 1: gn-branch-list view mode

**Files:**
- Modify: `src/components/sidebar/gn-branch-list.ts` (props near :715; `loadBranches` :1170; `handleRepositoryRefresh` :902; `renderBody` :3274; `renderControls` :3046; mutation handlers that call `this.loadBranches()`, e.g. :1621, :1803)
- Test: `src/components/sidebar/__tests__/gn-branch-list-view-mode.test.ts` (create)

**Interfaces:**
- Consumes: existing `Branch` type, `filterBranches`/`sortBranches`/`renderBranchItem`/`handleCheckout`/`handleContextMenu` already in `gn-branch-list.ts`.
- Produces: `gn-branch-list` accepts two new props used by Task 2:
  - `@property({ attribute: 'remote-name' }) remoteName: string | null = null`
  - `@property({ attribute: false }) branches: Branch[] | null = null`
  When `remoteName` is set the instance is a VIEW: it never calls `getBranches`, renders only a search box + flat list of `(this.branches ?? []).filter(b => b.isRemote && b.name.startsWith(remoteName + '/'))` sorted+filtered, and its mutating handlers dispatch `window` `repository-refresh` with `{ repoPath }` (no `source` field) instead of self-reloading.

- [ ] **Step 1: Write the failing test** (`gn-branch-list-view-mode.test.ts`)

Mock `__TAURI_INTERNALS__` before imports (project pattern). Three tests:
1. `renders only the requested remote's branches, flat`: invoke mock answers `get_branches` with `[main(local), origin/a, origin/feature/b, upstream/c]`; fixture `<gn-branch-list .repositoryPath="/r" .branches=<same array> .remoteName="origin">`; expect exactly 2 `.branch-item` rows named `a` and `feature/b` (shorthand), zero `.subgroup-header`, zero rows named `c` or `main`.
2. `never invokes get_branches`: same fixture; after settle, `invokeHistory` contains no `get_branches` entry.
3. `checkout dispatches repository-refresh and does not re-fetch`: listen `window` `repository-refresh`; dblclick the `a` row; expect the checkout command in `invokeHistory`, a refresh event with `detail.repoPath === '/r'` and no `source`, and still no second `get_branches`.

- [ ] **Step 2: Run to verify RED** — `npx.cmd web-test-runner "src/components/sidebar/__tests__/gn-branch-list-view-mode.test.ts"`; expect 3 failures.

- [ ] **Step 3: Implement view mode** in `gn-branch-list.ts`:
  - Add the two properties above.
  - `loadBranches()`: first line `if (this.remoteName) return;`.
  - `handleRepositoryRefresh`: add `if (this.remoteName) return;` after the existing source/repoPath guards (view instances react only to prop updates).
  - Extract the search-input markup of `renderControls` into `private renderSearchBox()` (same `filterText` binding); `renderControls` calls it plus the existing sort/new-branch controls.
  - `renderBody()`: when `this.remoteName` is set return `html` with `renderSearchBox()` + one `<ul class="branch-list" role="list">` of `this.sortBranches(this.filterBranches(viewBranches)).map(b => this.renderBranchItem(b))`; skip stacks/local/remote sections and all other controls.
  - Add `private dispatchOwnerRefresh(repoPath: string): void` dispatching `repository-refresh` `{ repoPath }`.
  - In every mutating handler that currently ends with `await this.loadBranches()` (checkout :1621, delete-remote :1803, track/merge/rebase/delete/hide paths): when `this.remoteName` is set call `this.dispatchOwnerRefresh(repoPath)` instead of `await this.loadBranches()` (keep the existing `dispatchBranchesChanged(repoPath)` and feature events).

- [ ] **Step 4: Run test to verify GREEN** — same command; 3 passed.

- [ ] **Step 5: Run the existing branch-list suites** — `npx.cmd web-test-runner "src/components/sidebar/__tests__/gn-branch-list*.test.ts" "src/components/__tests__/gn-branch-list*.test.ts"`; all green (view mode is additive).

- [ ] **Step 6: Commit** — `feat: view mode for gn-branch-list renders one remote's flat branch list`

---

### Task 2: gn-remote-list expansion with embedded view-mode lists

**Files:**
- Modify: `src/components/sidebar/gn-remote-list.ts` (row render :219-233; state :95-103; lifecycle :111-126)
- Test: `src/components/sidebar/__tests__/gn-remote-list-expand.test.ts` (create)

**Interfaces:**
- Consumes: Task 1 props `remoteName`, `branches`; `repositoryStore.subscribe` pattern (see `gn-worktree-list.ts:408`); `Remote` type.
- Produces: `gn-remote-list` renders, per remote: chevron + name + url + count badge, `tabindex=0 role=button aria-expanded`, `--gn-focus-ring-offset: -2px` on the row; left click / Enter / Space toggle expansion; default EXPANDED for every remote; collapse state stored per repo path in `private collapsedRemotes: Map<string, Set<string>>` (session-only, not persisted); expanded body = `<gn-branch-list .repositoryPath .branches .remoteName>` (import `./gn-branch-list.ts`), unmounted while collapsed; `@state() private branches: Branch[] | null` fed by the store subscription keyed on `repositoryPath`.

- [ ] **Step 1: Write the failing test** (`gn-remote-list-expand.test.ts`)

Mock tauri (`get_remotes`, `get_branches` for the embedded owner list is NOT needed — the embedded instance is view mode) and seed `repositoryStore` via `repositoryStore.setState` with one open repo `/r` whose `branches` include `origin/a`, `origin/feature/b`, `upstream/c`. Tests:
1. `remote row shows count and embedded flat list by default`: row text contains `origin` and `2`; shadow contains one `gn-branch-list` with attribute-set property `remoteName === 'origin'` (read via `querySelector('gn-branch-list').remoteName`); its shadow shows 2 rows and no `.subgroup-header`.
2. `left click collapses and re-expands`: click row → no `gn-branch-list` child; click again → child back with same `remoteName`.
3. `state is per repo path`: seed a second repo `/r2` with 1 remote branch; rebind `.repositoryPath='/r2'`; origin row count for r2 reflects r2's branches and the collapsed set from r1 does not apply.
4. `count badge follows store updates`: `repositoryStore.setState` replacing `/r` branches with one more remote branch → badge text updates without any rebind.
5. `filtering one embedded list does not affect the other`: expand two remotes (`origin`, `upstream`); type into the first embedded list's search; the second still shows all its rows.

- [ ] **Step 2: Run to verify RED** — expect 5 failures.

- [ ] **Step 3: Implement** in `gn-remote-list.ts`:
  - Import `./gn-branch-list.ts`, `repositoryStore`, `Branch` type.
  - `connectedCallback`: subscribe `repositoryStore` (`this.unsubscribeRepo = repositoryStore.subscribe(() => this.syncBranches())`), call `syncBranches()`; `willUpdate` on `repositoryPath` change also re-syncs; `disconnectedCallback` unsubscribes. `syncBranches()` reads `repositoryStore.getState().openRepositories.find(r => r.repository.path === this.repositoryPath)?.branches ?? null` into `this.branches`.
  - `private collapsed: Map<string, Set<string>>`; `private isCollapsed(name)` / `toggleRemote(name)` keyed by `this.repositoryPath`.
  - Row markup: chevron svg (`.expanded` class when open), `.remote-name`, `.remote-url`, `.remote-count` badge = `this.branches?.filter(b => b.isRemote && b.name.startsWith(remote.name + '/')).length ?? 0`; add `tabindex=0 role=button aria-expanded` + `--gn-focus-ring-offset: -2px` to `.remote-row` CSS; `@click` toggle, `@contextmenu` unchanged (stopPropagation), `@keydown` Enter/Space toggle.
  - Expanded body: `${!this.isCollapsed(remote.name) && this.branches ? html`<gn-branch-list .repositoryPath=${this.repositoryPath} .branches=${this.branches} .remoteName=${remote.name}></gn-branch-list>` : ''}`.
  - Keep Fetch/Prune/Manage menu and `announceRefresh` untouched.

- [ ] **Step 4: Run to verify GREEN** — 5 passed.

- [ ] **Step 5: Run existing remote-list suite** — `npx.cmd web-test-runner "src/components/sidebar/__tests__/gn-remote-list*.test.ts"`; green (old tests keep passing: right-click menu unchanged).

- [ ] **Step 6: Commit** — `feat: expandable remote rows embed a flat remote branch list`

---

### Task 3: gn-branch-list drops remote groups; local list flattens

**Files:**
- Modify: `src/components/sidebar/gn-branch-list.ts` (state :715 `remoteGroups`, :727 `expandedGroups`; load :1304-1366; `renderLocalGroup` :2706; `renderRemoteSubgroup` :2751; remote render :3287-3318; CSS `.group-header` :98, `.subgroup-header` :183; helpers `toggleGroup`/`autoExpandGroup`/`collapseKey`/`renderPrefixIcon`)
- Modify: `src/components/__tests__/gn-branch-list.test.ts` (:369-390 subgroup tests)
- Modify: `src/styles/__tests__/a11y-styles.test.ts` (:147-154 probe)
- Test: `src/components/sidebar/__tests__/gn-branch-list-flat.test.ts` (create)

**Interfaces:**
- Consumes: nothing new; removes what Task 2 superseded.
- Produces: owner `gn-branch-list` renders ONLY: search box, sort controls, stacks overlay (when stacks exist), and ONE flat `.branch-list` of local branches (HEAD first, then `sortMode`), hidden-branch filtering applied. No `.group-header`, no `.subgroup-header`, no remote rows anywhere in this component.

- [ ] **Step 1: Write the failing test** (`gn-branch-list-flat.test.ts`)

Mock `get_branches` returning `[main(local, head), feature/x(local), origin/a, origin/feature/b]`. Tests:
1. `local branches render in one flat list`: exactly 2 `.branch-item` rows (`main`, `feature/x`), zero `.subgroup-header`, zero `.group-header`, one `.branch-list` containing both rows.
2. `remote branches never render here`: no row whose text is `a` or `feature/b` among `.branch-item`s.
3. `search still filters the flat list`: type `main` → 1 row; clear → 2 rows.
4. `sort toggle still applies`: switch sort to date-asc via the sort menu → row order follows the mocked dates.

- [ ] **Step 2: Run to verify RED** — tests 1-2 fail (groups/remote rows still render), 3-4 may pass.

- [ ] **Step 3: Implement**:
  - Delete `remoteGroups` state + its assignment blocks (:1304-1366 remote mapping, :969, :1210 resets), remote group render (:3287-3318), `renderRemoteSubgroup`, `renderLocalGroup` (replace local section with a single flat `<ul class="branch-list" role="list">` over `this.sortBranches(this.filterBranches(this.localBranchGroups.flatMap(g => g.branches)))`), `expandedGroups`/`collapseKey`/`toggleGroup`/`autoExpandGroup`/`renderPrefixIcon` and the `local-*`/`remote-*` auto-expand calls, `.group-header` + `.subgroup-header` CSS, `nested`/`stripPrefix` params of `renderBranchItem` (flat names only).
  - Keep: `hiddenBranches` filtering (apply inside `filterBranches` or the flat list map as today), stacks, cleanup badge flow, context menu.
  - Update `gn-branch-list.test.ts:369-390`: replace the two prefix-subgroup tests with flat-list assertions (rows exist without headers; header click no longer applicable).
  - Update `a11y-styles.test.ts:147-154`: probe `<gn-remote-list>` instead and assert its `.remote-row` rule carries `--gn-focus-ring-offset: -2px` (the new full-bleed focusable row); keep the message meaningful.

- [ ] **Step 4: Run to verify GREEN** — `npx.cmd web-test-runner "src/components/sidebar/__tests__/gn-branch-list-flat.test.ts" "src/components/__tests__/gn-branch-list.test.ts" "src/styles/__tests__/a11y-styles.test.ts"`; all pass.

- [ ] **Step 5: Full sidebar + branch suites** — `npx.cmd web-test-runner "src/components/sidebar/__tests__/*.test.ts" "src/components/__tests__/gn-branch-list*.test.ts"`; fix any remaining assertions that referenced removed groups (assertions move to flat/remote tests, never deleted silently).

- [ ] **Step 6: typecheck + eslint touched files** — `npm.cmd run typecheck`; `npx.cmd eslint` on the four touched files; 0 errors.

- [ ] **Step 7: Commit** — `refactor: flatten local branch list and move remote branches out of gn-branch-list`

---

### Task 4: Left panel titles Local / Remote

**Files:**
- Modify: `src/components/sidebar/gn-left-panel.ts` (:363 `Branches` → `Local`, :504 remove duplicate `tree-group-label` "Remote", :513 `Remotes` → `Remote`)
- Modify: any `gn-left-panel` test asserting the old titles (grep `>Branches<|>Remotes<|tree-group-label` in `src/components/sidebar/__tests__/`)

**Interfaces:**
- Consumes: Tasks 1-3 components.
- Produces: visible tree node titles `Local` and `Remote`; no duplicate label div.

- [ ] **Step 1: Write/adjust the failing test** — in the left-panel test (or create `gn-left-panel-titles.test.ts`): fixture the panel; expect a `.tree-node-header` whose `.title` textContent is `Local` and another `Remote`; expect no `.tree-group-label` with text `Remote`.

- [ ] **Step 2: Run to verify RED**, then **implement** the three edits, then **GREEN**.

- [ ] **Step 3: Run left-panel suites** — `npx.cmd web-test-runner "src/components/sidebar/__tests__/gn-left-panel*.test.ts"`; green.

- [ ] **Step 4: Commit** — `feat: rename sidebar sections to Local and Remote`

---

### Task 5: Full regression, build, install

**Files:** none (verification only) + ledger update

- [ ] **Step 1:** `npm.cmd test` (full frontend suite) — 0 failed.
- [ ] **Step 2:** `npm.cmd run typecheck` — 0 errors. `npx.cmd eslint` on all files touched across Tasks 1-4 — 0 errors.
- [ ] **Step 3:** `npm.cmd run tauri:build` — expect `Finished 2 bundles`.
- [ ] **Step 4:** NSIS silent install: confirm no `gitcraft` process running, then `Start-Process <setup.exe> -ArgumentList '/S' -Wait`; verify `%LOCALAPPDATA%\GitCraft\gitcraft.exe` timestamp updated.
- [ ] **Step 5:** Hand the acceptance checklist to the user: Local block flat + expanded; Remote block rows expanded by default with counts; left-click origin collapses/expands its flat branch list in place; checkout/delete from an embedded list work; no prefix sub-groups anywhere.