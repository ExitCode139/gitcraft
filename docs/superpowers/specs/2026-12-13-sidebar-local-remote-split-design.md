# Sidebar Local/Remote split design

Date: 2026-12-13
Status: proposed (pending approval)
Scope: left sidebar only. No Rust changes, no new Tauri commands.

## Problem

- Clicking the `origin` row in the bottom REMOTE section does nothing (left click has
  no handler since the component was created; only a right-click menu). Users expect
  it to reveal that remote's branches.
- Remote branches live in the BRANCHES section as an `origin` group with prefix
  subgroups ("branches", "feature/", ...), i.e. second-level nesting, and the local
  branches have prefix subgroups too. The left column reads as BRANCHES + REMOTES
  with nested directories inside both.

## Goal (user-approved direction)

1. Left sidebar = two blocks: **Local** and **Remote**.
2. Remote branches live under their remote row in the REMOTE block; left click on a
   remote row expands/collapses its branch list.
3. Both blocks **expanded by default** ("尽量都展开").
4. **No second-level grouping**: flat branch lists; prefix subgroups removed in both
   blocks.

## New information architecture

```
Local            (was: BRANCHES)
  [search box]            keeps filter + sort controls
  <flat list of local branches>   HEAD first, then sort order; no prefix headers
  [stacks overlay]        unchanged, only when stacks exist

Remote           (was: REMOTES)
  ▾ origin  https://github.com/microsoft/vscode.git   [count]
      [search box]        same filter code, flat list
      <flat list of that remote's branches>  alphabetical by shorthand
  ▾ upstream  ...                                    [count]
```

- Remote row: chevron + name + url + remote-branch count badge. Left click toggles
  expansion; right click keeps the existing menu (Fetch / Prune / Manage Remotes…).
- Expansion state defaults to EXPANDED for every remote, per repository path, for
  the session (same collapseKey pattern gn-branch-list already uses for groups).
  Collapsing unmounts the branch list (frees DOM on 6k-branch repos).

## Data flow (no extra scans)

- `gn-branch-list` (owner, Local block) remains the ONLY component calling
  `getBranches`; it already mirrors the full branch array (local + remote) into
  `repositoryStore` per repo path on every successful load.
- `gn-remote-list` subscribes to `repositoryStore`, reads `branches` for its
  `repositoryPath`, and passes them down as a property to each expanded remote's
  embedded list. Repo switch / refresh flows through the existing store writes and
  the existing `repository-refresh` window event (owner reloads → store → views).
- Mutating actions inside an embedded remote list (checkout / delete remote branch /
  track / merge / rebase / create-from / compare) keep their exact current behavior;
  after success they dispatch `repository-refresh` (owner reloads) plus the same
  `branches-changed` / `branch-checkout` events they dispatch today. The embedded
  list never fetches on its own.

## Component changes

### gn-branch-list
- REMOVE: `remoteGroups` state + rendering, `renderRemoteSubgroup`, remote group
  headers, remote prefix auto-expand keys. Remote branches no longer render here.
- FLATTEN local: replace prefix-grouped `localBranchGroups` rendering with one flat
  list (same comparator: HEAD first, then the active sort mode); keep hidden-branch
  filtering and search/sort controls.
- ADD view mode (props `remoteName: string | null`, `branches: Branch[] | null`):
  - when `remoteName` is set: no own `getBranches` fetch (use `branches` prop
    filtered to that remote, flat, alphabetical); render ONLY the search box + flat
    list (no stacks, no local section, no new-branch controls);
  - mutation handlers reload via `repository-refresh` dispatch instead of self-fetch;
  - everything else (ref lock, autostash toasts, context menu incl. Track this
    branch / Delete remote branch, PR gates) is unchanged — the embedded list IS a
    gn-branch-list, so full menu parity comes for free.
- Stacks overlay stays local-owner only.

### gn-remote-list
- Remote row gains: chevron, count badge, left-click toggle (default expanded,
  per-repo session state). Right-click menu unchanged.
- Expanded body renders one embedded `<gn-branch-list .repositoryPath .branches
  .remoteName>` per remote; unmounted when collapsed.
- Owns the single `repositoryStore` subscription for branch data; unsubscribe on
  disconnect.

### gn-left-panel
- Tree node titles: "Branches" → "Local", "Remotes" → "Remote"; drop the now
  duplicate `tree-group-label` "Remote" above the Remotes node.
- No other wiring changes (properties/events already flow).

## Kept as-is
- Search + sort in Local; hidden-branch toggles; cleanup badge flow; worktree /
  submodule / gitflow / tags tree nodes; repository-refresh semantics; network
  gating of fetch/prune; delete-time backend safety checks.

## Performance notes
- Zero new `getBranches` calls (store mirror is the single source).
- Embedded remote lists mount only while expanded; `content-visibility: auto` on
  rows already skips offscreen layout for 6k-row repos.
- Default-expanded remote lists cost the same DOM as today's auto-expanded origin
  group (no regression vs. current build).

## Risks / mitigations
- Store mirror timing: embedded list shows empty until the owner's first load
  completes — same window as today's branch list; acceptable.
- Existing tests asserting remote groups inside gn-branch-list must move to
  gn-remote-list tests (assertions preserved, not weakened).
- Multi-repo: subscription and expansion state keyed by repo path (collapseKey
  pattern), so tabs never share state.

## Test plan (TDD, red → green)
1. gn-remote-list: row shows chevron + count; default expanded; click collapses and
   unmounts; click again re-expands; embedded flat list renders that remote's
   branches only; no subgroup headers anywhere.
2. gn-branch-list (owner): local list flat (no prefix headers); no remote group
   headers rendered; search still filters; sort still applies.
3. gn-branch-list (view mode): renders only `branches` prop for `remoteName`;
   checkout from embedded list dispatches repository-refresh and updates via store,
   without calling getBranches a second time.
4. gn-left-panel: titles "Local" / "Remote".
5. Full regression: frontend suite + typecheck + eslint on touched files; then the
   usual build gate (`Finished 2 bundles`) and NSIS `/S` install for acceptance.