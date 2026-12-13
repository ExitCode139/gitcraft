# Sidebar tree cleanup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove the duplicated pinned current-branch row from the left tree and move the tag list out of the left column into a center-pane `tags` mode.

**Architecture:** `gn-left-panel` keeps navigation only (Tags becomes a mode-entry row dispatching `mode-change`); `app-shell` gains `'tags'` in `CENTER_MODES` and mounts `gn-tag-list` in a `center-mode-pane` mirroring the stashes/PR dispatcher; `gn-tag-list` gains a create-tag controls button so first-tag creation survives the tree `+` removal.

**Tech Stack:** Lit 3 / TypeScript / @open-wc/testing (web-test-runner + Chromium).

**Spec:** `docs/superpowers/specs/2026-12-13-sidebar-tree-cleanup-design.md`

## Global Constraints

- TDD red→green per task; full regression 0 failures; `npm.cmd run typecheck` 0 errors; eslint 0/0 on touched files; build gate `Finished 2 bundles`; NSIS `/S` install for acceptance.
- Commit identity `GitCraft Dev <dev@gitcraft.local>`, English conventional commits.
- Never rewrite non-ASCII files via shell (PowerShell mangles UTF-8); only `edit`/`write` tools. Windows: `npx.cmd`/`npm.cmd`.
- No new Tauri commands; no Rust changes.
- UI copy in English.

## Review Focus

- A stored `centerMode` of `'tags'` must load and clamp like the other modes → task 3 clamp test.
- Switching tabs while in `tags` mode must rebind the tag list to the active repo and add no `open_repository` invoke → task 3 round-trip test.
- `create-tag` raised inside the center pane must open the app-shell dialog pinned to the active repo (the left-panel binding does not cover the center) → task 3 dispatcher binding test.
- The stale `'tags'` key in per-repo `expandedSections` localStorage must not crash or resurrect an inline list → task 2 persistence retarget proves `tags` is no longer a toggled section.
- Collapsing History hides the Tags entry (it stays a History child by decision) → task 2 test.

---

### Task 1: Remove the pinned current-branch row

**Files:**
- Modify: `src/components/sidebar/gn-left-panel.ts` (tree-branch-row block ~:357-364; `currentBranch` state :241; assignments :284, :303)
- Test: `src/components/sidebar/__tests__/gn-left-panel.test.ts`

**Interfaces:**
- Produces: nothing consumed later; deletes `currentBranch` state entirely (grep shows no other reader).

- [ ] **Step 1: Write the failing tests (retarget)**

In `gn-left-panel.test.ts`:
- Replace `'shows the current branch row from the store'` with:

```ts
it('renders no pinned current-branch row (the Local list is the single source)', async () => {
  repositoryStore.getState().setCurrentBranch({
    name: 'main', shorthand: 'main', isHead: true, isRemote: false,
    upstream: null, targetOid: 'abc', isStale: false,
  });
  const el = await renderPanel();
  expect(
    el.shadowRoot!.querySelector('.tree-branch-row') === null,
    'no pinned current-branch row even when the store knows the branch'
  ).to.be.true;
});
```

- Delete `'hides the branch row when no branch is known'` (superseded; the row no longer exists in any state).

- [ ] **Step 2: Run to verify red**

Run: `npx.cmd web-test-runner "src/components/sidebar/__tests__/gn-left-panel.test.ts"`
Expected: FAIL — `.tree-branch-row` still exists.

- [ ] **Step 3: Implement**

In `gn-left-panel.ts`: delete the `${this.currentBranch ? html`<div class="tree-branch-row">…</div>` : nothing}` block inside History's `tree-children`; delete `@state() private currentBranch` and its two assignments in `connectedCallback`/store subscription. Remove the now-unused `Branch` type import only if no other reference remains.

- [ ] **Step 4: Run to verify green**

Same command. Expected: PASS (whole file).

- [ ] **Step 5: Commit**

```bash
git add src/components/sidebar/gn-left-panel.ts src/components/sidebar/__tests__/gn-left-panel.test.ts
git commit -m "refactor: drop the pinned current-branch row from the left tree"
```

---

### Task 2: Tags becomes a center-mode entry in the left panel

**Files:**
- Modify: `src/components/sidebar/gn-left-panel.ts` (tags `tree-child` block ~:382-416; `centerMode` type :240; `tagCount` :243; handlers :567-585, :628-636)
- Test: `src/components/sidebar/__tests__/gn-left-panel.test.ts`

**Interfaces:**
- Produces: `centerMode` property type gains `'tags'`; the Tags row keeps `data-node="tags"` so existing selectors work; clicking it dispatches `mode-change` with `detail: 'tags'` (same contract as Stashes/Pull Requests).

- [ ] **Step 1: Write the failing tests**

Replace `'keeps the create-tag action in the Tags child header and dispatches create-tag'` and `'updates the tag count badge on tag-count-changed'` with:

```ts
it('Tags is a center-mode entry: click dispatches mode-change tags, no inline list', async () => {
  const el = await renderPanel();
  let mode: unknown = null;
  el.addEventListener('mode-change', ((e: CustomEvent) => { mode = e.detail; }) as EventListener);
  nodeHeader(el, 'tags').click();
  await el.updateComplete;
  expect(mode).to.equal('tags');
  expect(
    el.shadowRoot!.querySelector('gn-tag-list') === null,
    'the left panel hosts no tag list'
  ).to.be.true;
  expect(
    nodeHeader(el, 'tags').querySelector('.section-action') === null,
    'no create-tag + on the tree row (the list owns it now)'
  ).to.be.true;
});

it('Tags row marks active from centerMode and hides with collapsed History', async () => {
  const el = await fixture<GnLeftPanel>(
    html`<gn-left-panel .centerMode=${'tags'}></gn-left-panel>`
  );
  await new Promise((r) => setTimeout(r, 50));
  await el.updateComplete;
  expect(
    nodeHeader(el, 'tags').classList.contains('active'),
    'active class when the center shows tags'
  ).to.be.true;

  nodeHeader(el, 'history').click();
  await el.updateComplete;
  expect(
    el.shadowRoot!.querySelector('[data-node=\'tags\']') === null,
    'Tags stays a History child'
  ).to.be.true;
});
```

Retarget the superseded assertions:
- `'forwards branch and tag events as repository-changed'`: drop `handleTagsChanged`/`handleTagCheckout` from the handler list; expect `fired === 2`.
- Expansion-persistence tests that toggle `'tags'` (~:421-488): swap the sample section `'tags'` → `'worktrees'` (replaceAll within that describe block only).
- Keep the `['branches', 'tags', 'remotes']` row-existence loop as is (the row still exists).

- [ ] **Step 2: Run to verify red**

Run: `npx.cmd web-test-runner "src/components/sidebar/__tests__/gn-left-panel.test.ts"`
Expected: FAIL — tags still renders chevron/body/gn-tag-list.

- [ ] **Step 3: Implement**

In `gn-left-panel.ts`:
- Extend the `centerMode` property type with `'tags'`.
- Replace the tags `tree-child` block with a mode-entry row inside History's `tree-children` (position preserved): `<button class="tree-mode ${this.centerMode === 'tags' ? 'active' : ''}" data-node="tags" title="Show tags in the center pane" @click=${() => this.handleModeChange('tags')}>` + tag icon + `<span class="title">Tags</span>`. Reuse the icon used by the graph/tag context menu if available; otherwise a simple tag svg.
- Add CSS `.tree-children .tree-mode { padding-left: 24px; }` so the entry aligns with the Local header indent.
- Delete: tags `tree-body` + `gn-tag-list`, `tagCount` state, `handleTagsChanged`, `handleTagCheckout`, `handleTagCountChanged`, `handleCreateTag`, the `tags` `expandedSections` read (`tagsExpanded`) and its `toggleSection` call.

- [ ] **Step 4: Run to verify green**

Same command. Expected: PASS (whole file).

- [ ] **Step 5: Commit**

```bash
git add src/components/sidebar/gn-left-panel.ts src/components/sidebar/__tests__/gn-left-panel.test.ts
git commit -m "refactor: left-panel Tags row becomes a center-mode entry"
```

---

### Task 3: app-shell mounts the tag list in a `tags` center mode

**Files:**
- Modify: `src/app-shell.ts` (`CENTER_MODES` :252; dispatcher ~:6683-6704; rename `handleCenterStashRefresh` :5051 → `handleCenterListRefresh`, generic body unchanged)
- Test: `src/__tests__/app-shell-center-mode.test.ts`

**Interfaces:**
- Consumes: `gn-tag-list` events `tags-changed` / `tag-checkout` (detail carries `repositoryPath`) and `create-tag` (detail `{ targetRef?: string }`).
- Produces: `CenterMode` includes `'tags'`; center pane `<div class="center-mode-pane"><gn-tag-list …></div>` bound like stashes.

- [ ] **Step 1: Write the failing tests**

In `app-shell-center-mode.test.ts`:
- Add `'tags'` to the stored-mode clamp loop (:119).
- Mirror the stashes test:

```ts
it('tags mode mounts the tag host and hides the graph', async () => {
  // dispatch mode-change { detail: 'tags' } on the shell (mirror the stashes
  // test's setup), then assert:
  // - a gn-tag-list exists inside the center pane
  // - the graph container carries the hidden-graph class
});

it('tags mode round-trip adds no open_repository invoke', async () => {
  // switch to 'tags' then back to 'working-copy'; count open_repository
  // invokes before/after — expect no new one.
});
```

- Add a dispatcher-binding assertion inside the tags test: the center pane's `gn-tag-list` has `@create-tag` wired so a dispatched `create-tag` opens the create dialog (assert via the shell's `createTagDialog` open spy or the dialog element's open state, mirroring existing dialog tests).

- [ ] **Step 2: Run to verify red**

Run: `npx.cmd web-test-runner "src/__tests__/app-shell-center-mode.test.ts"`
Expected: FAIL — `'tags'` not a valid mode (clamped to working-copy, no host).

- [ ] **Step 3: Implement**

In `app-shell.ts`:
- `const CENTER_MODES = ['graph', 'working-copy', 'stashes', 'pull-requests', 'tags'] as const;`
- Rename `handleCenterStashRefresh` → `handleCenterListRefresh` (update stashes bindings).
- After the pull-requests block add:

```ts
${this.centerMode === 'tags'
  ? html`
      <div class="center-mode-pane">
        <gn-tag-list
          .repositoryPath=${this.activeRepository.repository.path}
          @tags-changed=${this.handleCenterListRefresh}
          @tag-checkout=${this.handleCenterListRefresh}
          @create-tag=${(e: CustomEvent<{ targetRef?: string }>) =>
            this.createTagDialog?.open(e.detail?.targetRef)}
        ></gn-tag-list>
      </div>
    `
  : ''}
```

- [ ] **Step 4: Run to verify green**

Same command. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/app-shell.ts src/__tests__/app-shell-center-mode.test.ts
git commit -m "feat: tags center mode mounts the tag list in the center pane"
```

---

### Task 4: gn-tag-list create-tag controls button

**Files:**
- Modify: `src/components/sidebar/gn-tag-list.ts` (controls bar ~:1125-1140; dispatch precedent :850-855)
- Test: `src/components/__tests__/gn-tag-list.test.ts`

**Interfaces:**
- Produces: a `.controls-btn[title='Create tag']` that dispatches `new CustomEvent('create-tag', { bubbles: true, composed: true })` with no targetRef (app-shell opens the dialog for the active repo).

- [ ] **Step 1: Write the failing test**

```ts
it('the controls bar has a create-tag button dispatching create-tag', async () => {
  const el = await renderTagList();
  let fired = 0;
  el.addEventListener('create-tag', () => { fired++; });
  const btn = Array.from(el.shadowRoot!.querySelectorAll('.controls-btn'))
    .find((b) => b.getAttribute('title') === 'Create tag') as HTMLElement;
  expect(btn, 'create button exists').to.exist;
  btn.click();
  expect(fired).to.equal(1);
});
```

- [ ] **Step 2: Run to verify red**

Run: `npx.cmd web-test-runner "src/components/__tests__/gn-tag-list.test.ts"`
Expected: FAIL — no Create tag button.

- [ ] **Step 3: Implement**

Add a plus-svg `.controls-btn` (before the Filter button), `title="Create tag"`, `@click` dispatching the same `create-tag` CustomEvent the context-menu path uses (:855).

- [ ] **Step 4: Run to verify green**

Same command. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/components/sidebar/gn-tag-list.ts src/components/__tests__/gn-tag-list.test.ts
git commit -m "feat: create-tag button in the tag list controls bar"
```

---

### Task 5: Regression, build, install, acceptance

- [ ] **Step 1:** Full frontend suite: `npm.cmd test` → 0 failures.
- [ ] **Step 2:** `npm.cmd run typecheck` → 0 errors; `npx.cmd eslint` on all touched files → 0/0.
- [ ] **Step 3:** `npm.cmd run tauri:build` → `Finished 2 bundles`.
- [ ] **Step 4:** NSIS `/S` silent install; verify installed exe byte-identical except the 3-byte bundle-type marker.
- [ ] **Step 5:** Deliver acceptance checklist: no duplicated `main` under History; Local expands cleanly; clicking Tags shows the tag list in the center pane (active highlight on the row); create-tag button opens the dialog; Stashes/PR modes unaffected.