# Local Tree Visual Unity Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the expanded Local branch list read as part of the left tree: tree-aligned indent, calm HEAD row, no orphan toolbar — its actions move to the Local header row.

**Architecture:** `gn-branch-list` gains an opt-in `treeEmbed` reflected property; when set, its owner-mode render drops the standalone controls row (filter bar renders only when active, sort menu anchors to the list body, cleanup candidates render as a tree-row action row) and scoped CSS aligns branch rows to the tree. `gn-left-panel` sets `treeEmbed` on the Local mount and adds Worktrees-style hover `.section-action` buttons (filter / sort / create) to the Local header; create reuses the bubbling `create-branch` → aside → dialog chain.

**Tech Stack:** Lit 3 / TypeScript / @open-wc/testing (web-test-runner + Chromium).

**Spec:** `docs/superpowers/specs/2026-12-13-local-tree-visual-unity-design.md`

## Global Constraints

- TDD red→green per task; full regression 0 failures; `npm.cmd run typecheck` 0 errors; eslint 0/0 on touched files; build gate `Finished 2 bundles`; NSIS `/S` install for acceptance.
- Commit identity `GitCraft Dev <dev@gitcraft.local>`, English conventional commits.
- Never rewrite non-ASCII files via shell (PowerShell mangles UTF-8); only `edit`/`write` tools. Windows: `npx.cmd`/`npm.cmd`.
- UI copy in English. No Rust changes, no new Tauri commands.
- Remote view-mode instances (`remoteName` set) and every non-treeEmbed mount keep today's rendering exactly.

## Review Focus

- A `remoteName` view-mode instance must NOT pick up tree-embed styling (its rows keep 10px indent, its filter bar stays always-on) → Task 1 pins padding + filter-bar presence on a view-mode mount.
- Owner mode WITHOUT treeEmbed (a11y test, worktree-list test mounts, any future mount) must keep the `.controls` toolbar row → Task 1 pins it.
- Header action clicks must not also toggle Local's expansion (the header itself toggles) → Task 2 pins expandedSections unchanged after clicking each action.
- Search/sort on a COLLAPSED Local must surface the list (expand first), not drive a hidden filter → Task 2 pins expansion + visible filter bar.
- Sort menu functionality is shared markup: extraction to `renderSortMenu()` must not break normal-mode sort (existing sort tests) → existing suite is the gate; Task 1 adds a treeEmbed-mode sort-menu-open test.

---

### Task 1: gn-branch-list tree-embedded presentation

**Files:**
- Modify: `src/components/sidebar/gn-branch-list.ts` (property near :644; `renderControls` :2811; `renderBody` :3048-3072; CSS :118-160, :458-544; `toggleFilter`/`toggleSortMenu` :1322-1330)
- Test: `src/components/__tests__/gn-branch-list.test.ts`

**Interfaces:**
- Produces: `@property({ type: Boolean, reflect: true }) treeEmbed = false` (host attribute `tree-embed`); public `toggleFilter(): void` and `toggleSortMenu(): void` (Task 2 calls them via a `@query` ref); private `renderSortMenu()` extracted from `renderControls` markup :2869-2896 verbatim, rendered by BOTH `renderControls` (normal mode, unchanged position) and tree-embed mode (anchored in a `position: relative` wrapper at the top of the body).

- [ ] **Step 1: Write the failing tests**

In `gn-branch-list.test.ts`, a new `describe('tree-embed mode')` (render helper mirrors the file's existing one but passes `.treeEmbed=${true}`):

```ts
it('tree-embed owner mode renders no .controls row', ...)      // querySelector('.controls') === null
it('owner mode without treeEmbed keeps the .controls row', ...) // control (regression pin)
it('view mode keeps its always-on filter bar and 10px indent', ...) // remoteName mount: .filter-bar exists; getComputedStyle(row).paddingLeft === '10px'
it('tree-embed branch rows indent to 24px', ...)               // getComputedStyle(row).paddingLeft === '24px'
it('tree-embed HEAD row uses a hover-level background, not the primary band', ...)
//   build two probe divs in the fixture light DOM (background: var(--color-bg-hover)
//   and var(--color-primary-bg)), then assert the .active row's computed
//   backgroundColor equals the hover probe's and differs from the primary probe's.
it('tree-embed filter bar is hidden until toggleFilter, then shows and hides', ...)
it('tree-embed toggleSortMenu shows the sort menu anchored in the body', ...)
it('tree-embed cleanup candidates render a .cleanup-row action row, not a toolbar', ...)
//   set (el as any).cleanupCandidateNames = new Set(['gone']); await el.updateComplete;
//   expect .cleanup-row exists (opens the cleanup dialog on click) and .controls === null
```

- [ ] **Step 2: Run to verify red**

Run: `npx.cmd web-test-runner "src/components/__tests__/gn-branch-list.test.ts"`
Expected: FAIL — treeEmbed unknown / rows still 10px / controls still rendered.

- [ ] **Step 3: Implement**

In `gn-branch-list.ts`:
- Add the reflected `treeEmbed` property; make `toggleFilter`/`toggleSortMenu` public.
- Extract the sort-menu markup into `renderSortMenu()`; `renderControls` renders it where it sits today (behavior-identical for normal mode).
- `renderBody` owner-mode branch: when `this.treeEmbed`, skip `renderControls()`; render `${this.showFilter ? this.renderFilterBar() : nothing}`, `${this.showSortMenu ? this.renderSortMenu() : nothing}` and the cleanup row (`.cleanup-row` button: trash icon + "Clean up" + badge, same handlers as today's cleanup-btn) inside a `position: relative` wrapper above the existing stacks + flat list; `renderStacks()` and the list rendering stay as-is.
- Scoped CSS (no effect without the attribute):
  - `:host([tree-embed]) .branch-item { padding-left: 24px; }`
  - `:host([tree-embed]) .branch-item.active { background: var(--color-bg-hover); }` (icon/text keep the existing primary color rule)
  - `.cleanup-row` styled like a `.branch-item` (24px indent, sm font, warning-tinted action color).

- [ ] **Step 4: Run to verify green**

Same command + `npm.cmd run typecheck` + eslint on the two files. Expected: PASS, 0 errors, 0/0.

- [ ] **Step 5: Commit**

```bash
git add src/components/sidebar/gn-branch-list.ts src/components/__tests__/gn-branch-list.test.ts
git commit -m "feat: tree-embedded presentation for gn-branch-list (owner mode)"
```

---

### Task 2: Local header hosts the list actions

**Files:**
- Modify: `src/components/sidebar/gn-left-panel.ts` (Local header :343-359; add `@query` for the list; import `GnBranchList` type)
- Test: `src/components/sidebar/__tests__/gn-left-panel.test.ts`

**Interfaces:**
- Consumes: Task 1's `treeEmbed` property, public `toggleFilter()`/`toggleSortMenu()`.
- Produces: Local header action buttons with titles `Filter branches`, `Sort branches`, `Create branch`; the `+` dispatches `new CustomEvent('create-branch', { bubbles: true, composed: true, detail: { startPoint: undefined } })` from the PANEL (the aside binding opens THE dialog).

- [ ] **Step 1: Write the failing tests**

In `gn-left-panel.test.ts` (Local is expanded by default? — the tree defaults History expanded with children collapsed; tests expand via `toggleSection('branches')` or clicking the Local header):

```ts
it('Local header carries filter/sort/create hover actions', ...)   // three .section-action buttons, titles as above
it('create action dispatches create-branch without toggling expansion', ...)
//   listener counts create-branch === 1; expandedSections.has('branches') unchanged by the click
it('filter action opens the embedded list filter bar and does not toggle expansion', ...)
//   expand branches first; click action; (el.shadowRoot.querySelector('gn-branch-list')).shadowRoot.querySelector('.filter-bar') exists; expanded state unchanged; second click hides it
it('sort action opens the embedded list sort menu', ...)           // .sort-menu exists in the list shadow
it('filter action on a collapsed Local expands it first', ...)     // click while collapsed → expandedSections.has('branches') true AND filter bar exists
```

- [ ] **Step 2: Run to verify red**

Run: `npx.cmd web-test-runner "src/components/sidebar/__tests__/gn-left-panel.test.ts"`
Expected: FAIL — no action buttons on the Local header.

- [ ] **Step 3: Implement**

In `gn-left-panel.ts`:
- Pass `.treeEmbed=${true}` on the Local `<gn-branch-list>` mount; add `@query('gn-branch-list') private branchList?: GnBranchList;` (type-only import).
- Local header: after the title, three `.section-action` buttons (12px svg icons: magnifier, sort lines, plus — reuse the svg markup from gn-branch-list's controls):
  - Filter → `e.stopPropagation()`; if Local collapsed, `toggleSection('branches')` first; then `this.branchList?.toggleFilter()`.
  - Sort → same expand-first, then `this.branchList?.toggleSortMenu()`.
  - Create → `e.stopPropagation()`; dispatch `create-branch` (detail `{ startPoint: undefined }`) — no expansion change.
- No CSS changes (`.section-action` pattern already exists).

- [ ] **Step 4: Run to verify green**

Same command + typecheck + eslint on the two files. Expected: PASS, 0 errors, 0/0.

- [ ] **Step 5: Commit**

```bash
git add src/components/sidebar/gn-left-panel.ts src/components/sidebar/__tests__/gn-left-panel.test.ts
git commit -m "feat: Local header hosts filter, sort and create actions"
```

---

### Task 3: Regression, build, install, acceptance

- [ ] **Step 1:** Full frontend suite: `npm.cmd test` → 0 failures.
- [ ] **Step 2:** `npm.cmd run typecheck` → 0 errors; eslint on all four touched files → 0/0.
- [ ] **Step 3:** `npm.cmd run tauri:build` → `Finished 2 bundles`.
- [ ] **Step 4:** NSIS `/S` silent install; installed exe byte-identical to build except the 3-byte bundle-type marker.
- [ ] **Step 5:** Acceptance checklist: expanded Local shows tree-aligned rows with no toolbar; HEAD row calm (light bg, primary text); Local header hover shows filter/sort/+; filter/sort/create all work; Remote rows unchanged; collapsed→search click expands and opens the filter.