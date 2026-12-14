# Tower Layout Adoption Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Adopt the approved Tower-replica interactions into GitCraft: an always-visible right detail pane, "Reveal in History" on branch/tag rows, sidebar ref selection that filters the center commit list (retiring the tags center mode), and a double-click commit-detail drill-down.

**Architecture:** Four sequential increments (G1→G4), one atomic commit each. `app-shell.ts` stays the orchestrator: it owns mode, selection, ref filter, and drill-down state, and binds component events. New behavior lives in components (`gn-detail-dock` empty mode, new `gn-commit-detail-view`); sidebar components gain menu items and host the tag list; the canvas gains a `refFilter` walk and a dblclick dispatch.

**Tech Stack:** Lit (custom elements, shadow DOM), TypeScript, web-test-runner + @open-wc/testing (Chromium), Tauri v2 (no Rust changes), backend via existing invoke commands.

**Spec:** `docs/superpowers/specs/2026-12-14-tower-layout-design.md`

## Global Constraints

- TDD red→green per task. Gates before each commit: full `npm.cmd test` 0 failures; `npm.cmd run typecheck` 0 errors; `npx.cmd eslint <touched files>` 0 errors; `npm.cmd run tauri:build` prints "Finished 2 bundles"; NSIS `/S` silent install exits 0 (`src-tauri\target\release\bundle\nsis\GitCraft_0.1.0_x64-setup.exe /S`; verify via exit code + payload hash if convenient).
- Commit identity `GitCraft Dev <dev@gitcraft.local>` (`git -c user.name="GitCraft Dev" -c user.email="dev@gitcraft.local"`); English conventional commits; exactly ONE commit per task.
- UI copy in English. Non-ASCII-containing files: only `edit`/`write` tools — never shell rewrites (PowerShell mangles UTF-8).
- Windows: `npx.cmd` / `npm.cmd`, no bash. Single test file: `npx.cmd web-test-runner "<path>"` (NOT raw vitest — "window is not defined").
- No Rust changes, no new Tauri commands. Reuse: `getCommitFiles`/`getCommitFileDiff` services, `revealCommitInGraph`, `handleCommitFileSelected`, the canvas reachability walk, `handleCenterListRefresh`, `createTagDialog`.
- Minimize churn in `src/app-shell.ts` (~6850 lines) and `src/components/graph/gn-graph-canvas.ts` (~4000 lines): new logic in components; shell wires events.
- Do not commit `src-tauri/target-sym/` (git-ignored; verify with `git status` before committing).
- Test-event dispatch rule (applies to every shell-level test): component events are heard at the `<aside>` bindings, so dispatch them on `el.shadowRoot.querySelector('gn-left-panel')` (or deeper, inside a child's shadow root) — dispatching on the shell element itself never reaches an ancestor listener.

## Review Focus

1. **Narrow center pane + always-visible dock** (G1): in working-copy mode the dock now competes with the file list for width; on a narrow window the center must not clip. Pinned by extending the width-budget test to working-copy mode (Task 1).
2. **Ref tip older than the loaded window** (G3): clicking such a branch yields an empty list; without explanation the user thinks the app broke. Pinned: info toast + empty layout (Task 3).
3. **Reveal races the filter-clear re-layout** (G3): `selectCommit` running against a still-filtered layout returns false and toasts a false "not loaded" miss. Pinned: double-`updateComplete` await + a reveal-while-filtered test (Task 3).
4. **Stored `centerMode: 'tags'` from an older install** (G3): mode validation must no-op — not crash, not strand. Pinned by a clamp test (Task 3).
5. **`gn-tag-list` inside the ~250px sidebar** (G3): row/context-menu overflow has no cheap unit pin. Pinned by a mandatory manual check during Task 3's NSIS acceptance (tag context menu fully visible; rows legible), with a fix path if clipped (mirror branch-list's viewport handling, cf. `gn-branch-list-context-menu-viewport.test.ts`).

---

### Task 1: Always-visible detail dock (G1)

**Files:**
- Modify: `src/app-shell.ts` (resize-handle gate ~6794; dock `style` ~6804; `.mode` binding ~6806; Tower-Focus comment block 6780-6793)
- Modify: `src/components/panels/gn-detail-dock.ts` (`mode` property line 303; `render()` line 724)
- Test: `src/__tests__/app-shell-center-mode.test.ts` (fixtures: `mountShell()` L56, `mockRepo()` L41; invert dock tests L408/L429/L442; add 3; extend width-budget test L456)
- Test: `src/components/panels/__tests__/gn-detail-dock.test.ts` (mock pattern: `mockInvoke` + `__TAURI_INTERNALS__` at top; add empty-mode tests)

**Interfaces:**
- Consumes: nothing (first increment).
- Produces: `GnDetailDock.mode` union becomes `'working' | 'commit' | 'empty'`. Shell `.mode` binding expression (Tasks 3-4 do not change it). Empty-state copy pinned: `Select a commit to see its details`.

- [ ] **Step 1: Write the failing tests (shell-level AND dock component)**

In `src/__tests__/app-shell-center-mode.test.ts`:
- Invert `dock hidden but mounted in working-copy mode` (L408) → `dock visible in working-copy mode`: dock stays mounted; `getComputedStyle(dock).display` is NOT `'none'`.
- Same inversion for `dock hidden but mounted in stashes mode` (L429) and `... pull-requests mode` (L442).
- Keep unchanged: `dock visible in graph mode` (L415), `dock is a direct child of .main-content` (L390).
- Add `dock shows the empty-state prompt in working-copy mode with no selection`: dock's `.mode` property equals `'empty'` AND its shadowRoot text contains `Select a commit to see its details`.
- Add `dock keeps the working file list in graph mode with no selection`: switch to graph → `.mode === 'working'` (regression pin: the shipped Staged/Unstaged list stays).
- Add `dock shows commit content in working-copy mode when a commit is selected`: dispatch a synthetic `commit-selected` on the canvas element with detail `{ commit: <minimal Commit fixture {oid, summary, ...}>, commits: [], refs: [] }` (the binding is `@commit-selected` at app-shell.ts:6653; `handleCommitSelected` L4799 stores it), switch to working-copy → `.mode === 'commit'`.
- Extend the width-budget test (L456): add a working-copy-mode iteration (or one assertion) that the dock keeps its width floor in working-copy mode under horizontal pressure.

In `src/components/panels/__tests__/gn-detail-dock.test.ts` add:
- `renders the empty-state prompt in 'empty' mode` — `mode='empty'` → no `.dock-body`, placeholder text `Select a commit to see its details` present, and `invokeHistory` records NO `get_status` call (empty mode must not fetch).

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx.cmd web-test-runner "src/__tests__/app-shell-center-mode.test.ts" "src/components/panels/__tests__/gn-detail-dock.test.ts"`
Expected: the inverted/added tests FAIL (dock hidden in wc/stashes/PR modes; no `'empty'` mode).

- [ ] **Step 3: Implement the dock empty mode + un-gate the shell**

`gn-detail-dock.ts`:
- Line 303 → `@property() mode: 'working' | 'commit' | 'empty' = 'working';`
- `render()` (L724) — early return before the existing template:
  ```ts
  if (this.mode === 'empty') {
    return html`<div class="dock-placeholder">Select a commit to see its details</div>`;
  }
  ```
  (`.dock-placeholder` CSS already exists at L78. No header, no file column, no fetch: the working watcher (L487) and commit fetch (L501) are already keyed on `mode === 'working'` / `'commit'`.)

`app-shell.ts`:
- L6794 resize-handle gate → `${this.detailDockVisible ? html`...` : ''}` (drop `this.centerMode === 'graph' &&`).
- L6804 dock style → `style="width: ${this.detailDockWidth}px;${this.detailDockVisible ? '' : ' display: none;'}"`.
- L6806 mode binding → `.mode=${this.diffCommitFile || this.selectedCommit ? 'commit' : this.centerMode === 'graph' ? 'working' : 'empty'}`.
- Update the Tower-Focus comment block (L6780-6793): dock visible in every mode; `display:none` now exists solely as the `detailDockVisible` escape hatch.

- [ ] **Step 4: Run both test files to verify green**

Run: `npx.cmd web-test-runner "src/__tests__/app-shell-center-mode.test.ts" "src/components/panels/__tests__/gn-detail-dock.test.ts"`
Expected: PASS.

- [ ] **Step 5: Full gates + commit**

Run: `npm.cmd test` (0 failures); `npm.cmd run typecheck`; `npx.cmd eslint src/app-shell.ts src/components/panels/gn-detail-dock.ts src/__tests__/app-shell-center-mode.test.ts src/components/panels/__tests__/gn-detail-dock.test.ts`; `npm.cmd run tauri:build` → "Finished 2 bundles"; NSIS `/S` install → exit 0.
Commit (stage only the four touched files): `feat(ui): always-visible detail dock with empty state`

---

### Task 2: Reveal in History (G2)

**Files:**
- Modify: `src/components/sidebar/gn-branch-list.ts` (context-menu template ~L2684-2850; handler near `handleCompareBranch` ~L1879)
- Modify: `src/components/sidebar/gn-tag-list.ts` (context-menu template ~L1029-1090; handler near `handleCreateTagFromContext` L847)
- Modify: `src/app-shell.ts` (aside bindings ~L6532-6563; handler near `handleCenterTagSelected` L5068)
- Test: create `src/components/sidebar/__tests__/gn-branch-list-reveal-history.test.ts`
- Test: create `src/components/sidebar/__tests__/gn-tag-list-reveal-history.test.ts`
- Test: `src/__tests__/app-shell-center-mode.test.ts` (add 2 shell-level tests)

**Interfaces:**
- Consumes: `revealCommitInGraph(oid: string): void` (app-shell.ts:6359) — already toasts on miss (hidden-by-filter L6366; not-loaded L6368). Reuse as-is; NO new toast logic.
- Produces: event `reveal-in-history`, `CustomEvent<{ refType: 'branch' | 'tag'; refName: string; oid: string }>`, bubbles + composed. Shell handler `handleRevealInHistory` (arrow property). Menu item label pinned: `Reveal in History`.

- [ ] **Step 1: Write the failing component tests**

`gn-branch-list-reveal-history.test.ts` (copy the mount+mock pattern from `gn-tag-list-push-remote.test.ts`: seed `get_branches` via `mockInvoke`, dispatch `contextmenu` on a row, query `.context-menu-item`s):
- `context menu offers Reveal in History for a branch` — item with that exact text exists.
- `clicking Reveal in History dispatches reveal-in-history with the branch identity` — detail `{ refType: 'branch', refName: <name>, oid: <targetOid> }`; menu closes.
- `item is disabled for a branch without a target oid` — seed `targetOid: ''` → item has the `disabled` attribute.

`gn-tag-list-reveal-history.test.ts` (same pattern, seed `get_tags`):
- Same three tests, detail `{ refType: 'tag', refName: <tag.name>, oid: <tag.targetOid> }`.

- [ ] **Step 2: Run to verify red**

Run: `npx.cmd web-test-runner "src/components/sidebar/__tests__/gn-branch-list-reveal-history.test.ts" "src/components/sidebar/__tests__/gn-tag-list-reveal-history.test.ts"`
Expected: FAIL (no such menu item).

- [ ] **Step 3: Implement the menu items + handlers**

`gn-branch-list.ts` — immediately after the Checkout item (L2684-2690):
```html
<button class="context-menu-item" role="menuitem" ?disabled=${!this.contextMenu.branch?.targetOid} @click=${this.handleRevealInHistory}>
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>
  Reveal in History
</button>
```
Handler (follow the `handleCompareBranch` shape — read `this.contextMenu.branch`, close the menu, dispatch):
```ts
private handleRevealInHistory = (): void => {
  const branch = this.contextMenu.branch;
  this.contextMenu = { ...this.contextMenu, visible: false };
  if (!branch?.targetOid) return;
  this.dispatchEvent(new CustomEvent('reveal-in-history', {
    detail: { refType: 'branch', refName: branch.name, oid: branch.targetOid },
    bubbles: true,
    composed: true,
  }));
};
```
`gn-tag-list.ts` — same item immediately after its Checkout item (L1070); handler mirrors `handleCreateTagFromContext` (L847) using `this.contextMenu.tag`, detail `{ refType: 'tag', refName: tag.name, oid: tag.targetOid }`, disabled guard `!tag?.targetOid`. (Icon may differ slightly from branch-list's — not pinned.)

- [ ] **Step 4: Run component tests to verify green.**

- [ ] **Step 5: Write the failing shell-level tests**

In `app-shell-center-mode.test.ts` (dispatch on `el.shadowRoot.querySelector('gn-left-panel')` — see Global Constraints dispatch rule):
- `reveal-in-history switches to graph and reveals the commit` — mount shell (lands on working-copy), dispatch with `{ refType: 'branch', refName: 'main', oid: <an oid present in the fixture's loaded commits> }`, await settle → `.center-panel` no longer has `center-hidden-graph`; no toast containing `not loaded`.
- `reveal-in-history toasts when the oid is not loaded` — oid `'deadbeefdeadbeef'` → info toast text contains `not loaded` (existing copy, app-shell.ts:6368).

- [ ] **Step 6: Run to verify red, then implement the shell wiring**

`app-shell.ts`:
- Aside (near `@branch-selected` L6532): add `@reveal-in-history=${this.handleRevealInHistory}`.
- Handler (arrow property, near `handleCenterTagSelected` L5068):
  ```ts
  private handleRevealInHistory = (e: CustomEvent<{ refType: 'branch' | 'tag'; refName: string; oid: string }>): void => {
    this.handleModeChange(new CustomEvent('mode-change', { detail: 'graph' }));
    this.revealCommitInGraph(e.detail.oid);
  };
  ```
  Mode switch FIRST — revealing inside a `display:none` canvas lands nowhere (same reason as `handleCenterTagSelected` L5064-5066). Task 3 amends this handler to clear an active ref filter (Task 3 Step 8) — the Task-2 tests must stay green after that amendment.

- [ ] **Step 7: Run shell tests to verify green.**

- [ ] **Step 8: Full gates + commit**

Gates as Task 1 Step 5 (eslint on: the 3 touched src files + 3 test files).
Commit: `feat(sidebar): add Reveal in History to branch and tag context menus`

---

### Task 3: Sidebar ref filtering + tags mode retirement (G3)

**Files:**
- Modify: `src/components/graph/gn-graph-canvas.ts` (new `refFilter` property near `searchFilter` L630; `updated()` hook next to L1150; `getVisibleCommits()` L2004-2044)
- Modify: `src/app-shell.ts` (`CENTER_MODES` L253; new `activeRefFilter` state + `applyRefFilter`; rewrite `handleBranchSelected` L5097; DELETE `handleCenterTagSelected` L5068-5074; amend `handleRevealInHistory`; delete tag-pane template L6704-6717; aside bindings; chip in `.graph-area` L6649; repo-switch block L2163-2177; `.graph-area` CSS L582)
- Modify: `src/components/sidebar/gn-left-panel.ts` (`centerMode` union L227-229; History header click L336-339; Tags mode button L400-412 → expandable tree-child; import `gn-tag-list`; `tagsExpanded` near L308)
- Test: `src/components/graph/__tests__/gn-graph-canvas.test.ts` (add `describe('refFilter')`)
- Test: `src/components/sidebar/__tests__/gn-left-panel.test.ts` (update the tags tests at L104, L174, L253, L270)
- Test: `src/__tests__/app-shell-center-mode.test.ts` (update L119, L256, L292, L327; add filter tests)

**Interfaces:**
- Consumes: Task 2's `handleRevealInHistory` (amended here); canvas public `hasLoadedCommit(oid): boolean` + `selectCommit(oid): boolean`; `ScrollStateManager.setScroll(scrollTop: number)` (virtual-scroll.ts:269); `handleCenterListRefresh` (app-shell.ts:5052); `createTagDialog`; `Branch.isRemote: boolean` + `Branch.targetOid: string` (git.types.ts:77-89); `Tag.targetOid: string` (git.types.ts:120-126).
- Produces:
  - Canvas: `@property({ attribute: false }) refFilter: { refType: 'localBranch' | 'remoteBranch' | 'tag'; name: string; oid: string } | null = null`.
  - Shell: `@state() private activeRefFilter` (same shape); `private applyRefFilter(filter): void`; `private handleSidebarTagSelected` (arrow).
  - Left panel: event `clear-ref-filter` (`CustomEvent`, bubbles + composed, no detail) from the History header click.
  - Chip pinned: `.ref-filter-chip` with text `History: ${name}` and a clear button `aria-label="Clear ref filter"`.
  - Toast copy pinned: `` `'${name}' is older than the loaded history` `` (info, 4000 ms).
  - `CENTER_MODES = ['graph', 'working-copy', 'stashes', 'pull-requests']`.

- [ ] **Step 1: Write the failing canvas tests** (`describe('refFilter')` in `gn-graph-canvas.test.ts`, reusing the existing `renderCanvas` fixture pattern)

Fixture: mainline `c1←c2←c3←c4` (c4 = HEAD tip) plus a side branch `s1←s2` forking at c2 (s2 = tip). Reachable from s2: {s2, s1, c2, c1}; excluded: {c3, c4}.
- `filters the layout to commits reachable from the filter tip` — set `el.refFilter = { refType: 'localBranch', name: 'feature', oid: <s2 oid> }`; await settle (2× `updateComplete` if needed for re-layout) → `sortedNodesByRow` oids exactly {s2, s1, c2, c1}.
- `empty layout when the tip is not loaded` — refFilter oid `'ffffffffffffffff'` → `sortedNodesByRow` length 0.
- `restores the full list when the filter is cleared` — set, then `refFilter = null` → all 4 oids.
- `refFilter takes precedence over hiddenBranches` — hide the branches carrying c3/c4 (existing hidden-branches fixture pattern) AND set refFilter to s2 → layout still {s2, s1, c2, c1}.
- (Existing hidden-branches tests pin "unchanged when no refFilter" — they must stay green untouched.)

- [ ] **Step 2: Run to verify red** — `npx.cmd web-test-runner "src/components/graph/__tests__/gn-graph-canvas.test.ts"`

- [ ] **Step 3: Implement the canvas filtering**

Property (next to `searchFilter` L630):
```ts
/** Sidebar ref filter (G3): when set, the list shows only commits reachable
 *  from this ref's tip. The shell owns the value; clearing sets null. */
@property({ attribute: false })
refFilter: { refType: 'localBranch' | 'remoteBranch' | 'tag'; name: string; oid: string } | null = null;
```
`updated()` hook (next to the searchFilter branch, L1150):
```ts
if (changedProperties.has('refFilter') && !changedProperties.has('repositoryPath')) {
  this.processLayout();
  // A filtered list starts at the ref tip; never leave the user mid-list.
  if (this.scrollEl) this.scrollEl.scrollTop = 0;
  this.scrollState?.setScroll(0);
}
```
`getVisibleCommits()` (L2004) — prepend BEFORE the `hiddenBranches.size === 0` fast path:
```ts
if (this.refFilter) {
  const byOid = new Map(this.commits.map((c) => [c.oid, c]));
  if (!byOid.has(this.refFilter.oid)) return []; // tip outside the loaded window
  const visible = new Set<string>();
  const stack = [this.refFilter.oid];
  while (stack.length > 0) {
    const oid = stack.pop()!;
    if (visible.has(oid)) continue;
    const commit = byOid.get(oid);
    if (!commit) continue; // truncated at the window boundary (accepted, silent)
    visible.add(oid);
    for (const pid of commit.parentIds) stack.push(pid);
  }
  return this.commits.filter((c) => visible.has(c.oid));
}
```

- [ ] **Step 4: Run canvas tests to verify green** (whole file — hidden-branches + selection suites included).

- [ ] **Step 5: Update the left-panel tests (write failing versions)**

In `gn-left-panel.test.ts` (helper `nodeHeader(el, id)` exists; mock answers `get_tags` at L44):
- Update L104 `renders the mode entries in pinned order (Tags now a mode entry)` → no `data-mode="tags"` button exists; `[data-node='tags']` is a `tree-node-header` inside the History children.
- Update L174 `history is expanded by default ... Branches/Tags/Remotes` → keep the `[data-node='tags']` existence assertion; adjust the selector if it matched a mode button.
- Replace L253 `Tags is a center-mode entry ...` → `Tags node expands to reveal the tag list`: click `nodeHeader(el, 'tags')` → `el.shadowRoot.querySelector('gn-tag-list')` exists inside a non-`.collapsed` `.tree-body`; click again → body has `collapsed`; NO `mode-change` event is dispatched by the Tags header.
- Replace L270 `Tags row marks active from centerMode ...` → `History header click dispatches clear-ref-filter`: click the History header → a `clear-ref-filter` event (bubbles, composed) is dispatched.
- Add `Tags section is collapsed by default` (`DEFAULT_SECTIONS` stays `['history']`, L248).

- [ ] **Step 6: Run to verify red, then implement the left panel**

`gn-left-panel.ts`:
- L227-229: comment "five modes incl. tags" → "four modes"; union → `'graph' | 'working-copy' | 'stashes' | 'pull-requests'`.
- Add `import './gn-tag-list.ts';` (element registration; same directory).
- Near L308: `const tagsExpanded = this.expandedSections.has('tags');`
- History header click (L336-339) gains a third statement:
  ```ts
  this.dispatchEvent(new CustomEvent('clear-ref-filter', { bubbles: true, composed: true }));
  ```
- Replace the Tags mode button (L400-412, including its comment) with a tree-child mirroring Local (L348-398):
  ```html
  <div class="tree-child">
    <header class="tree-node-header" data-node="tags" @click=${() => this.toggleSection('tags')}>
      ${this.renderChevron(tagsExpanded)}
      ${renderModeIcon('tag')}
      <span class="title">Tags</span>
    </header>
    <div class="tree-body ${tagsExpanded ? '' : 'collapsed'}">
      <gn-tag-list .repositoryPath=${this.repositoryPath}></gn-tag-list>
    </div>
  </div>
  ```
  No `.section-action` buttons on the Tags header (create-tag lives in the tag list's own context menu + the shell dialog; the old test at L265 already expected no section-action). `repositoryPath` may be null — bind exactly like `gn-branch-list` does at L393.

- [ ] **Step 7: Update the shell tests (write failing versions)**

In `app-shell-center-mode.test.ts`:
- L119 stored-mode loop: drop `'tags'` from `['graph', 'stashes', 'pull-requests', 'tags']`.
- Replace L256 `tags mode mounts the tag host, hides the graph, and routes create-tag` → `mode-change 'tags' is a no-op`: dispatch `mode-change` detail `'tags'` → centerMode unchanged (fixture lands working-copy; still working-copy after), no crash, and NO `open_repository` invoke added; `.center-panel` contains no `gn-tag-list` (the sidebar hosts its own copy now).
- Replace L292 `tags round-trip adds no open_repository invoke` → delete (moot; the no-op test above carries the invoke assertion).
- Replace L327 `tag-selected in the tags pane switches to graph and reveals the commit` → `tag-selected from the sidebar filters history`: dispatch `tag-selected` on the left-panel host with `{ tag: { name: 'v1.0', targetOid: <loaded oid>, message: null, tagger: null, isAnnotated: false } }` → chip `.ref-filter-chip` shows `History: v1.0`; `.center-panel` loses `center-hidden-graph`; canvas `.refFilter` deep-equals `{ refType: 'tag', name: 'v1.0', oid: <oid> }`; dock `.mode === 'working'` (selection cleared, graph mode).
- Add `branch-selected filters instead of scrolling`: dispatch `branch-selected` `{ branch: { name: 'feature', isRemote: false, targetOid: <loaded oid>, ...minimal Branch } }` → chip `History: feature`; canvas refFilter refType `'localBranch'`; a second dispatch with `isRemote: true` → `'remoteBranch'`.
- Add `chip clear button restores the full list`: with the filter active, click the button `aria-label="Clear ref filter"` → chip gone; canvas refFilter null; `sortedNodesByRow` back to all loaded commits.
- Add `History node click clears the filter`: filter active → click `[data-node='history']` inside the left panel's shadow → chip gone.
- Add `ref filter persists across mode switches`: filter active via `branch-selected` → dispatch `mode-change` `'working-copy'` → dispatch `mode-change` `'graph'` → chip still shows the ref name; canvas `.refFilter` unchanged (persistence by analogy with `selectedCommit`; only repo switch clears it).
- Add `branch with an unloaded tip toasts and shows an empty list`: `branch-selected` with `targetOid: 'deadbeefdeadbeef'` → toast contains `older than the loaded history`; canvas `sortedNodesByRow` length 0; chip still shown (user can clear).
- Add `reveal-in-history clears an active filter` (Task-2 integration): filter active; dispatch `reveal-in-history` for another loaded branch tip → chip gone AND no `not loaded` toast (the double-await amendment works).
- Add `repo switch clears the filter` ONLY if the file already has a two-repo switch fixture pattern (check `mockRepo` usage); otherwise skip the test — the clear rides inside the already-tested repo-switch block (Step 8).

- [ ] **Step 8: Run to verify red, then implement the shell**

`app-shell.ts`:
- L253: `const CENTER_MODES = ['graph', 'working-copy', 'stashes', 'pull-requests'] as const;` + update the doc comment (four modes; a stored/announced 'tags' is rejected by `CENTER_MODE_SET`).
- State (near `detailDockVisible` ~L1005): `@state() private activeRefFilter: { refType: 'localBranch' | 'remoteBranch' | 'tag'; name: string; oid: string } | null = null;`
- New method near `handleBranchSelected`:
  ```ts
  private applyRefFilter(filter: { refType: 'localBranch' | 'remoteBranch' | 'tag'; name: string; oid: string } | null): void {
    this.activeRefFilter = filter;
    if (!filter) return;
    this.selectedCommit = null;
    this.selectedCommitRefs = [];
    this.selectedCommits = [];
    if (!this.graphCanvas?.hasLoadedCommit(filter.oid)) {
      showToast(`'${filter.name}' is older than the loaded history`, 'info', 4000);
    }
    this.handleModeChange(new CustomEvent('mode-change', { detail: 'graph' }));
  }
  ```
- Rewrite `handleBranchSelected` (L5097):
  ```ts
  private handleBranchSelected(e: CustomEvent<{ branch: Branch }>): void {
    const branch = e.detail.branch;
    if (!branch.targetOid) return;
    this.applyRefFilter({
      refType: branch.isRemote ? 'remoteBranch' : 'localBranch',
      name: branch.name,
      oid: branch.targetOid,
    });
  }
  ```
- DELETE `handleCenterTagSelected` (L5068-5074); add in its place:
  ```ts
  private handleSidebarTagSelected = (e: CustomEvent<{ tag: Tag }>): void => {
    const tag = e.detail.tag;
    if (!tag.targetOid) return;
    this.applyRefFilter({ refType: 'tag', name: tag.name, oid: tag.targetOid });
  };
  ```
- Amend `handleRevealInHistory` (Task 2) — filter-clear must land BEFORE the select, and the canvas re-layout must complete first (Review Focus #3):
  ```ts
  private handleRevealInHistory = async (e: CustomEvent<{ refType: 'branch' | 'tag'; refName: string; oid: string }>): Promise<void> => {
    this.activeRefFilter = null;
    this.handleModeChange(new CustomEvent('mode-change', { detail: 'graph' }));
    // Let the shell push refFilter=null into the canvas AND the canvas
    // re-layout before selecting, or selectCommit runs against the stale
    // filtered layout and toasts a false "not loaded" miss.
    await this.updateComplete;
    await this.graphCanvas?.updateComplete;
    this.revealCommitInGraph(e.detail.oid);
  };
  ```
- Repo-switch block (L2163-2177): add `this.activeRefFilter = null;` next to `this.selectedCommit = null;` (L2171).
- Delete the tag-pane template block (L6704-6717).
- Aside bindings (near L6562) — add (create-tag/tags-changed/tag-checkout mirror the deleted pane bindings L6709-6713):
  ```
  @tag-selected=${this.handleSidebarTagSelected}
  @create-tag=${(e: CustomEvent<{ targetRef?: string }>) => this.createTagDialog?.open(e.detail?.targetRef)}
  @tags-changed=${this.handleCenterListRefresh}
  @tag-checkout=${this.handleCenterListRefresh}
  @clear-ref-filter=${() => this.applyRefFilter(null)}
  ```
  (`handleCenterListRefresh` keeps its name; its 'center-pane' source label is now slightly stale — note it in a one-line comment.)
- Canvas element (L6650-6660): add `.refFilter=${this.activeRefFilter}`.
- Chip in `.graph-area` (L6649):
  ```ts
  <div class="graph-area">
    ${this.activeRefFilter
      ? html`
          <div class="ref-filter-chip" role="status">
            <span>History: ${this.activeRefFilter.name}</span>
            <button class="ref-filter-chip-clear" title="Clear filter" aria-label="Clear ref filter" @click=${() => this.applyRefFilter(null)}>×</button>
          </div>
        `
      : ''}
    <gn-graph-canvas ...></gn-graph-canvas>
  </div>
  ```
- CSS (near `.graph-area` L582): `.graph-area` gains `display: flex; flex-direction: column;`; add `.graph-area > gn-graph-canvas { flex: 1; min-height: 0; }` and `.ref-filter-chip` (compact pill row: 12px font, small padding/gap, clear button borderless; use existing `var(--color-*)` tokens). Task 4's detail view shares this flex column.

- [ ] **Step 9: Run the three touched test files to verify green**, then the full suite.

- [ ] **Step 10: Manual check (Review Focus #5)** — during this task's NSIS acceptance: expand Tags in the sidebar, open a tag's context menu; the menu must be fully visible (not clipped by `tree-body`/sidebar overflow) and rows legible at sidebar width. If clipped: mirror branch-list's viewport handling (cf. `gn-branch-list-context-menu-viewport.test.ts`).

- [ ] **Step 11: Full gates + commit**

Gates as Task 1 Step 5 (eslint on: canvas, app-shell, left-panel + the 3 test files).
Commit: `feat(history): filter the commit list by sidebar ref selection; retire tags mode`

---

### Task 4: Double-click commit detail (G4)

**Files:**
- Create: `src/components/graph/gn-commit-detail-view.ts`
- Create: `src/components/graph/__tests__/gn-commit-detail-view.test.ts`
- Modify: `src/components/graph/gn-graph-canvas.ts` (dblclick listener: connect ~L1250, cleanup ~L1274, handler near `handleClick` L2517)
- Modify: `src/app-shell.ts` (`openCommitOid` state; canvas bindings; `.graph-area` template; `handleModeChange` clear; repo-switch clear; import)
- Test: `src/components/graph/__tests__/gn-graph-canvas.test.ts` (add dblclick tests)
- Test: `src/__tests__/app-shell-center-mode.test.ts` (add drill-down tests)

**Interfaces:**
- Consumes: `getCommitFiles(repoPath: string, commitOid: string): Promise<CommandResult<CommitFileEntry[]>>` (services/git/diff-blame.ts:70); `CommitFileEntry { path, oldPath, status, additions, deletions }` (git.types.ts:361); shell `handleCommitFileSelected` (app-shell.ts:4956 — sets `diffCommitFile`, opens the dock diff); Task 3's `.graph-area` flex column.
- Produces:
  - Canvas event `commit-open`, `CustomEvent<{ oid: string }>` (bubbles + composed).
  - Component `gn-commit-detail-view`: properties `repositoryPath: string`, `commitOid: string | null`, `commit: Commit | null`; dispatches `back-to-history` (no detail) and `commit-file-selected` `{ commitOid, filePath }`.
  - Shell: `@state() private openCommitOid: string | null = null`; `handleCommitOpen`, `handleBackToHistory`.
  - Naming note: the spec called this `gn-commit-detail`; the plan renames it `gn-commit-detail-view` to avoid confusion with the existing `gn-commit-details` (dock header) and to match the `gn-diff-view`/`gn-blame-view` convention.

- [ ] **Step 1: Write the failing canvas dblclick tests** (in `gn-graph-canvas.test.ts`)
- `dblclick on a row dispatches commit-open with the row's oid` — dispatch a real `dblclick` MouseEvent at a row's y-coordinate (existing hit-test fixture pattern; `hitTest` L3115 is row-fallback-only post-surgery) → event detail `{ oid: <row oid> }`.
- `dblclick on empty canvas dispatches nothing`.
- `single click still dispatches commit-selected` — regression pin (the two clicks preceding a dblclick select the row; intended, matches the prototype).

- [ ] **Step 2: Run to verify red.**

- [ ] **Step 3: Implement the canvas dblclick**
```ts
// connectedCallback (~L1250, next to the click listener):
this.canvasEl.addEventListener('dblclick', this.handleDblClick);
// cleanup() (~L1274):
this.canvasEl?.removeEventListener('dblclick', this.handleDblClick);
// handler (near handleClick L2517):
private handleDblClick = (e: MouseEvent): void => {
  const result = this.hitTest(e);
  if (result.type !== 'node') return;
  this.dispatchEvent(new CustomEvent('commit-open', {
    detail: { oid: result.node.oid },
    bubbles: true,
    composed: true,
  }));
};
```

- [ ] **Step 4: Run to verify green.**

- [ ] **Step 5: Write the failing component tests** (`gn-commit-detail-view.test.ts` — mock pattern from `gn-detail-dock.test.ts`: `mockInvoke` answering `get_commit_files`; import the component AFTER installing the mock)
- `lists files with add/delete stats` — seed `{ path: 'a.ts', status: 'modified', additions: 3, deletions: 1, oldPath: null }` and `{ path: 'b.ts', status: 'added', additions: 10, deletions: 0, oldPath: null }` → rows show the paths, `+3`/`−1`, `+10`.
- `file click dispatches commit-file-selected` — detail `{ commitOid, filePath: 'a.ts' }`.
- `back button dispatches back-to-history` — button text `← Back to history`.
- `refetches when commitOid changes` — `invokeHistory` records `get_commit_files` twice (two oids).
- `header shows subject, author, date and short oid` — seed a `commit` prop → header contains `commit.summary` and the short oid (`commit.shortId || commit.oid.slice(0, 7)`).
- `header falls back to the truncated oid when commit is null` — no crash; truncated `commitOid` shown.
- `empty state for a commit with no files` — placeholder, no crash.

- [ ] **Step 6: Run to verify red.**

- [ ] **Step 7: Implement `gn-commit-detail-view.ts`**
- Lit component `@customElement('gn-commit-detail-view')` in `src/components/graph/`; `sharedStyles` import like siblings.
- Fetch lifecycle mirrors the dock's commit-list fetch (guard pattern at dock L501: refetch when `repositoryPath` or `commitOid` changes; skip empty oid).
- Render: header (back button + summary + author name + date + short oid — mirror the dock commit bar L700-701) + file list rows: status label, path (for `oldPath` renames show `oldPath → path`), stats `+N` / `−N` in the existing add/delete colors; row `@click` dispatches `commit-file-selected` `{ commitOid: this.commitOid, filePath: entry.path }`.
- Styles: follow `gn-detail-dock` `.dock-entry` sizing (12px, compact rows).
- Guardrail: NEVER dispatch window events (dock rule L14-21 applies) — composed custom events only.

- [ ] **Step 8: Run to verify green.**

- [ ] **Step 9: Write the failing shell drill-down tests** (`app-shell-center-mode.test.ts`)
- `commit-open mounts the detail view and hides (not unmounts) the canvas` — dispatch `commit-open` on the canvas element with a fixture oid → `gn-commit-detail-view` exists inside `.graph-area`; canvas still in DOM with `display: none`.
- `back-to-history returns to the list` — click the detail view's back button → detail gone; canvas visible.
- `mode switch clears the drill-down` — open detail → dispatch `mode-change` `'working-copy'` → detail gone, canvas visible.
- `History header click clears the drill-down` — open detail → click `[data-node='history']` in the left panel shadow → detail gone (mode-change 'graph' flows through `handleModeChange`'s clear).
- `file click routes the diff to the dock` — open detail, click a file row → dock `.mode === 'commit'` and `.view === 'diff'` (`handleCommitFileSelected` reuse).
- `repo switch clears the drill-down` — only if a repo-switch fixture pattern exists (same caveat as Task 3 Step 7); otherwise the code pin in Step 10 carries it.

- [ ] **Step 10: Run to verify red, then implement the shell wiring**

`app-shell.ts`:
- Import `./components/graph/gn-commit-detail-view.ts` (near the gn-graph-canvas import).
- `@state() private openCommitOid: string | null = null;` (next to `activeRefFilter`).
- Handlers:
  ```ts
  private handleCommitOpen = (e: CustomEvent<{ oid: string }>): void => { this.openCommitOid = e.detail.oid; };
  private handleBackToHistory = (): void => { this.openCommitOid = null; };
  ```
- `handleModeChange` (L5036): after `this.centerMode = mode as CenterMode;` add `this.openCommitOid = null;` (any VALID mode switch leaves the drill-down — covers reveal, branch-click, and History-header paths; invalid modes return earlier and must not clear).
- Repo-switch block (~L2171): add `this.openCommitOid = null;`.
- Canvas element (L6650): add `@commit-open=${this.handleCommitOpen}` and `style=${this.openCommitOid ? 'display: none;' : ''}`.
- After the canvas inside `.graph-area`:
  ```ts
  ${this.openCommitOid
    ? html`
        <gn-commit-detail-view
          .repositoryPath=${this.activeRepository.repository.path}
          .commitOid=${this.openCommitOid}
          .commit=${this.selectedCommit}
          @back-to-history=${this.handleBackToHistory}
          @commit-file-selected=${this.handleCommitFileSelected}
        ></gn-commit-detail-view>
      `
    : ''}
  ```
- CSS: `.graph-area > gn-commit-detail-view { flex: 1; min-height: 0; }`.

- [ ] **Step 11: Run the touched test files to verify green.**

- [ ] **Step 12: Full gates + commit**

Gates as Task 1 Step 5 (eslint on: gn-commit-detail-view.ts + test, canvas, app-shell + the 2 test files).
Commit: `feat(history): double-click a commit to open its file detail view`

---

## After Task 4

Whole-branch review (requesting-code-review skill), then report to the user. Explicitly OUT of scope (spec): multi-ref combined history (Ctrl+click), `startOid` re-fetch for deep branches, per-view dock wiring for stashes/PR/working-copy, `commits.store` dead `graphLayout` state.