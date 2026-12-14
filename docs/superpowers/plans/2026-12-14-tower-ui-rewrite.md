# Tower Replica UI Rewrite — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace GitCraft's entire UI layer with a 1:1 implementation of the approved Tower replica prototype (`docs/prototypes/2026-12-13-tower-replica.html`), reusing the existing backend, deleting old UI code as each replacement lands.

**Architecture:** New `src/ui/` tree (chrome/center/sidebar/right/dialogs/common) built from the prototype's CSS/DOM; a new `ui-shell` owns the window and takes over `app-shell.ts`'s wiring in the chrome task; content hosts are swapped one screen at a time; old components die in the same commit as their replacement. Rust/services/stores untouched except the one sanctioned native-menu removal.

**Tech Stack:** Lit 3 + TypeScript (web-test-runner, `@open-wc/testing`), Tauri 2 (IPC unchanged), `@lit/localize` (fr kept), Playwright e2e frozen until Task 12.

**Spec:** `docs/superpowers/specs/2026-12-14-tower-ui-rewrite-design.md`

## Global Constraints

- TDD red→green per task; gates before each commit: `npm.cmd test` 0 failures, `npm.cmd run typecheck` 0 errors (includes `e2e/tsconfig.json`), `npx.cmd eslint <touched>` 0 problems, `npm.cmd run tauri:build` "Finished 2 bundles", NSIS `/S` exit 0.
- Commit identity `GitCraft Dev <dev@gitcraft.local>`; English conventional commits; one atomic commit per task.
- UI copy English via `msg()`; keep `@lit/localize` + `fr`; maintain `fr.xlf` per task so `scripts/i18n-coverage.test.mjs` passes.
- Non-ASCII files: edit/write tools only. Windows: `npm.cmd`/`npx.cmd`, no bash.
- ONE sanctioned Rust edit (Task 2): delete the native menu (`src-tauri/src/menu.rs` + its registration). No other Rust changes, no new commands.
- Prototype CSS tokens are the only color source; no hardcoded colors in new components.
- Visual acceptance per task: side-by-side screenshot vs prototype section recorded in the task ledger.

## Review Focus

1. **Accelerators after native-menu removal** — shortcuts (commit, refresh, palette…) must still fire from the JS keyboard service; a reasonable person expects today's keys to keep working. Pinned in Task 2.
2. **Theme persistence + no flash** — stored theme applies before first paint; toggle persists across restart. Pinned in Task 1.
3. **Repo switch clears transient state** — drill-down, ref filter, selection cleared on switch (G-era pins transfer). Pinned in Tasks 4/8.
4. **Reveal-vs-filter race** — reveal after a filter clear must not toast a false miss (double-await pin transfers). Pinned in Task 4.
5. **Narrow window** — center min 340px, sidebar 250px fixed, right pane resizable with min width; no clipping at small windows. Pinned in Tasks 2/3/7.

---

### Task 1: Theme token system

**Files:**
- Create: `src/ui/styles/ui-theme.ts` — exports `uiTokensCss` (Lit `css` template containing the prototype's `:root`/`[data-theme="dark"]` blocks verbatim) and `themeService` (`isDark`, `toggle()`, `apply()`; persisted key `gitcraft-theme`).
- Modify: `src/main.ts` (or entry) — inject `uiTokensCss` globally.
- Test: `src/ui/styles/__tests__/ui-theme.test.ts`

**Interfaces:**
- Produces: `uiTokensCss`, `themeService.isDark: boolean`, `themeService.toggle(): void`, event `theme-changed` (detail `{ dark: boolean }`) on `themeService`.

- [ ] **Step 1: Write failing test** — `renders light tokens by default and applies stored dark theme before first paint`; `toggle() persists to localStorage and fires theme-changed`.
- [ ] **Step 2: Run, verify RED.** Run: `npx.cmd web-test-runner "src/ui/styles/__tests__/ui-theme.test.ts"`.
- [ ] **Step 3: Implement** `ui-theme.ts` + entry injection.
- [ ] **Step 4: Run, verify GREEN** (same command).
- [ ] **Step 5: Commit** `feat(ui): tower theme tokens with persisted light/dark toggle`.

### Task 2: New shell + HTML menubar (native menu removed)

**Files:**
- Create: `src/ui/chrome/ui-shell.ts` — `ui-shell` element: owns repo-store subscription, `centerMode`, `refFilter`, `openCommitOid`, theme host; renders `<ui-menubar>` + a content area that embeds the EXISTING components (old sidebar/center/panes) as placeholders so the app stays usable.
- Create: `src/ui/chrome/ui-menubar.ts` — prototype `#menubar` anatomy; menus port the app's REAL action set (from `src/services/app-menu.service.ts` item list) in Tower styling; dispatches the same action ids the old `app-menu-action` contract used.
- Modify: `src/main.ts` — mount `ui-shell` instead of `AppShell`.
- Delete: `src-tauri/src/menu.rs` + registration (the ONE sanctioned Rust edit); `src/services/app-menu.service.ts`; `scripts/menu-contract.test.mjs`; `src/app-shell.ts` wiring ported into `ui-shell` (ports: repository tabs→dropdown state, mode changes, ref filter state, drill-down state, keyboard/accelerator wiring, watcher refresh).
- Test: `src/ui/chrome/__tests__/ui-menubar.test.ts`, `src/ui/chrome/__tests__/ui-shell.test.ts`

**Interfaces:**
- Consumes: Task 1 theme service; existing `repositoryStore`, `keyboardService`.
- Produces: `ui-shell` props/events contract later tasks bind to: `@repository-change`, `@mode-change`, `@ref-filter`, `@commit-open`; methods `openRepository(path)`, `closeRepository(path)`.

- [ ] **Step 1: Write failing tests** — menubar renders File/Edit/View/Repository/Branch/Commit/Help with real items; clicking an item dispatches its action id; accelerator Ctrl+Enter still triggers the commit action (keyboard service path); `ui-shell` boots with a repo open and embeds old content hosts; stored centerMode `'tags'` clamps to graph.
- [ ] **Step 2: Run, verify RED.**
- [ ] **Step 3: Implement** shell + menubar + wiring port + Rust menu removal.
- [ ] **Step 4: Run, verify GREEN** + full `npm.cmd test` (menu-contract gone; ported pins green).
- [ ] **Step 5: Gate** typecheck/eslint/build/NSIS; screenshot vs prototype chrome.
- [ ] **Step 6: Commit** `feat(ui): tower chrome shell with HTML menubar; remove native menu`.

### Task 3: Toolbar (repo-chip dropdown) + statusbar

**Files:**
- Create: `src/ui/chrome/ui-toolbar.ts` (prototype `#toolbar`: back/forward disabled-for-now placeholders wired to nav stack in Task 4, repo-chip dropdown with open/switch/close, search box, icon buttons), `src/ui/chrome/ui-statusbar.ts` (branch, path, dirty counts, 25px).
- Modify: `src/ui/chrome/ui-shell.ts` host them.
- Delete: old `src/components/toolbar/gn-toolbar.ts`, `gn-search-bar.ts` + their tests (pins ported).
- Test: `src/ui/chrome/__tests__/ui-toolbar.test.ts`, `src/ui/chrome/__tests__/ui-statusbar.test.ts`

**Interfaces:**
- Produces: `ui-toolbar` events `@open-repo`, `@switch-repo {path}`, `@close-repo {path}`, `@search-commit {text}`; `ui-statusbar` props `repositoryPath`, `headRef`, `dirtyCount`.

- [ ] **Steps 1–5** as per pattern: RED (dropdown lists open repos, switch fires event, close removes tab state; statusbar shows branch+path) → GREEN → gate → commit `feat(ui): tower toolbar with repo-chip dropdown and statusbar`.

### Task 4: Center commit list + nav stack

**Files:**
- Create: `src/ui/center/ui-commit-list.ts` — prototype `.cl-head`/`.commit-row`/`.ref-badge`/author/date columns; port layout/hit-test/scroll from `gn-graph-canvas.ts` (keep-alive); dense toggle (`body.dense`); graph-dot column hidden by default; Back/Forward nav stack (prototype toolbar actions); Ctrl+click combined history ONLY if `get_commit_history` accepts multiple refs (verify; else omit + ledger note).
- Modify: `ui-shell.ts` center host.
- Delete: `src/components/graph/gn-graph-canvas.ts` list-rendering host parts kept alive until Task 5? NO — canvas deleted here ONLY IF drill-down already has a host; drill-down lands in Task 5, so canvas deletion happens there. This task keeps canvas unmounted-hidden? Decision: replace the canvas host with `ui-commit-list` NOW and move drill-down state wiring here; Task 5 builds the detail view. (Canvas file deleted in Task 5 together with its tests; its pins transfer.)
- Test: `src/ui/center/__tests__/ui-commit-list.test.ts`

**Interfaces:**
- Consumes: shell state (`refFilter`, `selectedCommitOid`, `openCommitOid`); services `get_commit_history`, `searchCommits`.
- Produces: events `@commit-selected {oid}`, `@commit-open {oid}`, `@nav {delta}`; props `repositoryPath`, `refFilter`, `selectedOid`, `dense`.

- [ ] **Steps 1–6**: RED (rows render subject+badges+author+date; selected row accent border; refFilter narrows list; clear restores; reveal-after-clear no false toast [Review Focus 4]; repo switch clears [Focus 3]; nav stack back/forward; dense toggles row height) → GREEN → port canvas pins (hidden-branches unchanged when no filter) → gate → screenshot vs prototype → commit `feat(ui): tower commit list with badges, dense mode and nav stack`.

### Task 5: Commit drill-down view

**Files:**
- Create: `src/ui/center/ui-commit-detail.ts` (port `gn-commit-detail-view.ts` anatomy to prototype styling: header subject/author/date/oid-chip + file rows with +/- stats).
- Delete: `src/components/graph/gn-commit-detail-view.ts` + tests (pins transfer); delete `gn-graph-canvas.ts` + its tests (pins transferred in Task 4).
- Test: `src/ui/center/__tests__/ui-commit-detail.test.ts`

- [ ] **Steps 1–5**: RED (dblclick opens; files+stats render; file click routes diff to right pane; back/mode-switch/repo-switch clear) → GREEN → gate → commit `feat(ui): tower commit drill-down view`.

### Task 6: Working copy view

**Files:**
- Create: `src/ui/center/ui-working-copy.ts` (prototype `#wc-composer` + sticky `.wc-group-label` + `.wc-file` rows + `.st-badge` M/A/D/U + hover file-actions).
- Delete: `src/components/sidebar/gn-commit-panel.ts`, `src/components/panels/gn-working-copy-view.ts` + tests (pins transfer).
- Test: `src/ui/center/__tests__/ui-working-copy.test.ts`

- [ ] **Steps 1–5**: RED (composer summary/desc/commit disabled state; groups STAGED/CHANGES/UNTRACKED sticky; status badges; stage/unstage hover actions; refresh wiring) → GREEN → gate → commit `feat(ui): tower working copy view`.

### Task 7: Right pane

**Files:**
- Create: `src/ui/right/ui-right-pane.ts` (prototype `#right`: rp-head avatar+oid-chip, rp-sections, rp-file rows, diff-block; hosts commit details/diff/blame/file-history/image; empty-state prompt; resizable with min width).
- Delete: `src/components/panels/gn-detail-dock.ts` + diff/blame/file-history/image views ONLY IF restyled replacements exist — decision: port the diff/blame/image renderers into `src/ui/right/` modules in this task; delete old five panel files here.
- Test: `src/ui/right/__tests__/ui-right-pane.test.ts`

**Interfaces:**
- Consumes: shell `diffFile`/`selectedCommit`/`openCommitOid`; services `get_commit_file_diff`, blame, file-history.
- Produces: `@dock-view {view}` for mode wiring; props `mode` union incl. `'empty'` (G1 binding transfers).

- [ ] **Steps 1–6**: RED (visible every mode; empty prompt in non-graph with nothing selected; graph no-selection keeps working list; file click shows diff; narrow window min width [Focus 5]) → GREEN → gate → screenshot vs prototype right pane → commit `feat(ui): tower right pane with details, diff, blame, file history`.

### Task 8: Sidebar

**Files:**
- Create: `src/ui/sidebar/ui-sidebar.ts` (prototype `#sidebar` 250px: side-rows, sec-labels, badges, hover actions, bottom filter; hosts branch/tag/stash/PR lists restyled as `.side-row`/`.list-row`).
- Create: `src/ui/sidebar/ui-branch-list.ts`, `ui-tag-list.ts`, `ui-stash-list.ts`, `ui-pr-list.ts` (row anatomy + context menus with viewport clamping).
- Delete: `src/components/sidebar/*` (14 files) + tests (pins transfer, incl. ref-filter chip host + reveal).
- Test: `src/ui/sidebar/__tests__/ui-sidebar.test.ts` (+ per-list tests)

- [ ] **Steps 1–6**: RED (tree expand/collapse; branch click filters+clears selection; tag click filters; reveal clears filter; context menus clamp; repo filter box) → GREEN → gate → commit `feat(ui): tower sidebar with ref filtering and tag hosting`.

### Task 9: Dialogs family A (git dialogs) + shared primitives

**Files:**
- Create: `src/ui/common/ui-modal.ts`, `ui-toast.ts`, `ui-context-menu.ts` (prototype modal/overlay/toast/ctx language).
- Create restyled: commit-branch, create-tag, stash, merge, rebase, describe, checkpoints, scan-repos dialogs (batch A = git operations).
- Delete old counterparts + tests (pins transfer).
- Test: `src/ui/dialogs/__tests__/ui-dialogs-a.test.ts`

- [ ] **Steps 1–5**: RED (modal opens/closes/focus; each dialog renders + submits via existing services) → GREEN → gate → commit `feat(ui): restyle git dialogs on tower modal primitives`.

### Task 10: Dialogs family B (hosting, settings, MCP)

**Files:**
- Create restyled: github/gitlab/gitea/bitbucket/azure-devops/oidc/profile-manager/workspace-manager/settings/mcp-consent dialogs.
- Delete old counterparts + tests.
- Test: `src/ui/dialogs/__tests__/ui-dialogs-b.test.ts`

- [ ] **Steps 1–5** as pattern; commit `feat(ui): restyle hosting/settings dialogs on tower primitives`.

### Task 11: Welcome / dashboard / common restyle + old tree emptied

**Files:**
- Create restyled: `ui-welcome`, dashboard cards/profile, common toggle/progress; mcp widgets.
- Delete: ALL remaining `src/components/` files; `src/components/` removed; port remaining pins.
- Test: `src/ui/__tests__/ui-welcome.test.ts` + residual suite green.

- [ ] **Steps 1–5**: RED (welcome renders repo list + drop overlay in tower language) → GREEN → `npm.cmd test` full → gate → commit `feat(ui): restyle welcome/dashboard; remove legacy component tree`.

### Task 12: e2e pass + visual acceptance

**Files:**
- Modify: `e2e/tests/*` page objects/selectors updated for new components (frozen-run rule ends here).
- Run: full `npm.cmd run test:e2e`; fix breakage in TDD pass per fix.
- Screenshot matrix: every screen vs prototype section, recorded in ledger.
- Test: e2e green.

- [ ] **Steps 1–4**: update selectors → run e2e → fix REDs → full gate (npm test/typecheck/eslint/build/NSIS) → commit `test(ui): migrate e2e to tower UI; full acceptance pass`.

---

## Self-review notes

- Spec coverage: goals→Tasks 1–11; rulings 1–6→Tasks 2,3,4,8,9-10 + Global Constraints; non-goals→no task adds backend; anti-goals→deletion steps.
- Review Focus 1–5 pinned in Tasks 2,1,4/8,4,2/3/7.
- Type consistency: shell contract named once (Task 2 Interfaces) and reused; list events named once (Task 4).
- Proportion: tasks carry names/assertions, not bodies; prototype CSS is the source, not re-listed.