# Sidebar tree cleanup: single current-branch source + Tags as a center mode

Date: 2026-12-13
Status: approved in conversation (two design questions answered) — short design (small change)

## Intent

User acceptance of the Local/Remote sidebar split surfaced two hierarchy complaints:

1. Expanding **Local** shows a *second* `main` row: History's children always render a
   pinned current-branch row (`tree-branch-row`), and the branch list's first row is the
   same branch highlighted as active. Two mains on one screen read as a bug.
2. **Tags** expands inline in the narrow left column; the user wants the tag list in the
   center pane instead.

## Goals / non-goals

- Goals: one current-branch indicator in the left tree; Tags becomes a center-pane view
  like Stashes / Pull Requests; no lost capabilities (create-tag entry survives).
- Non-goals: touching the Local/Remote split machinery, center-pane layout, graph behavior.

## Change 1 — remove the pinned current-branch row

Delete the `tree-branch-row` block from History's children in `gn-left-panel.ts`
(currentBranch state + its two store-sync assignments become dead → remove too).
The current branch stays visible via: the Local list's active highlight, the tab bar, and
the commit box. No replacement added.

## Change 2 — Tags becomes a center mode (`tags`)

- `app-shell.ts`: add `'tags'` to `CENTER_MODES`; dispatcher mounts
  `<gn-tag-list>` in a `center-mode-pane` when `centerMode === 'tags'` (mirrors the
  stashes/pull-requests pattern), binding its `tags-changed` / `tag-checkout` to the
  window refresh channel pinned to the active repo (same as `handleCenterStashRefresh`),
  and `create-tag` to the existing create-tag dialog opener.
- `gn-left-panel.ts`: the Tags row stops being an expandable child. It becomes a
  mode-entry row (like Stashes/Pull Requests but staying in its History-child position):
  no chevron, no inline body, click → `mode-change('tags')`, active class when
  `centerMode === 'tags'`. Remove `tagCount` state, `handleTag*` handlers, the `+`
  section-action, and the `tags` expansion key usage.
- `gn-tag-list.ts`: add a create-tag controls button (dispatches the existing
  `create-tag` event) so creating the *first* tag doesn't require right-clicking an
  existing one — the tree's `+` was the only entry for that.

## Approaches considered

- Change 1: (a) delete pinned row — chosen; (b) hide pinned row while Local expanded —
  rejected, state coupling + flicker; (c) skip current branch in the list — rejected,
  a branch list missing its HEAD branch is wrong.
- Change 2: (a) center mode — chosen, reuses the stashes/PR dispatcher precedent;
  (b) extra narrow column in the center — rejected, cramped; (c) keep inline — rejected,
  that is the complaint.

## User's decisions (from conversation)

- Remove the pinned current-branch row.
- Tags list renders in the center pane (the area that shows commits/graph today).

## Builder's calls (minor, settled here)

- Tags row keeps its position under History (user complained about expansion, not place).
- No tag count badge on the mode entry (count source was the inline list's event).
- `create-tag` from the center list reuses the app-shell dialog; listener bound on the
  center pane container (the left-panel binding goes away with the tree `+`).