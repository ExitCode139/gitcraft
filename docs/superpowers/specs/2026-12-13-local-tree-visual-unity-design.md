# Local expanded list joins the tree's visual language

Date: 2026-12-13
Status: approach A chosen in conversation — short design (small change)

## Intent

Expanding **Local** in the left tree currently swaps the compact tree
language for gn-branch-list's standalone look, which reads as a different
app for the middle of the tree:

1. A separate toolbar row (filter / sort / `+`, right-aligned) that no tree
   row has — the Worktrees `+` lives on its header row instead.
2. Branch rows indent 10px (tree children indent 24px) — the list hangs
   left of its own hierarchy.
3. The HEAD row wears a full-width primary background band plus a bold
   checkmark — much heavier than anything around it (the band is the mode
   row's language; mixed into a subtree it reads as a bug).

## Goals / non-goals

- Goals: expanded Local looks like "more tree rows" — same indent, calmer
  active row, no orphan toolbar; every toolbar capability still reachable.
- Non-goals: Remote list styling (its filter input already reads as a tree
  row and drew no complaint), other lists, center pane, behavior of
  checkout/drag/context menus.

## Change 1 — gn-branch-list gains a tree-embedded presentation

New property (builder names it, e.g. `treeEmbed`), set by gn-left-panel on
the Local mount only (not the remoteName view-mode instances):

- The standalone controls row disappears (`renderControls` renders nothing
  when tree-embedded).
- The filter input row renders only while the filter is active, styled like
  the Remote filter row (shared filter bar already exists).
- The sort menu anchors to the top-right of the list body instead of the
  deleted toolbar.
- Cleanup candidates (conditional "Clean up" button + badge) render as a
  tree-row-styled action row when candidates exist.
- Branch rows: `padding-left` aligns to the tree child indent (24px);
  row height stays 26px (thousands of rows keep density; the 2px delta
  against 28px tree rows is invisible next to the fixes below).
- HEAD row: the full-width primary band is replaced by a hover-level
  background with primary-colored icon + text; the checkmark stays but
  follows the text color.

## Change 2 — Local header row hosts the actions

gn-left-panel's Local header gains right-side hover actions in the existing
`.section-action` pattern (Worktrees `+`):

- search icon → opens the embedded list's filter bar;
- sort icon → opens the list's sort menu;
- `+` → dispatches `create-branch` (bubbles to the aside's existing
  `@create-branch` binding → THE create-branch dialog; no new wiring).

Search/sort need to drive the embedded list's internal state; a ref plus a
small public method (builder's call — `openFilter()` / `toggleSortMenu()`
style) is the smallest honest coupling.

## Approaches considered

- A (tree-ified list + header actions) — chosen; the expanded subtree reads
  as one visual language, matching the Worktrees header-action precedent.
- B (quiet the toolbar, keep the row) — rejected: the toolbar row never
  joins the tree family; the split remains, just softer.
- C (global shared row-style system) — rejected: touches every list
  (Remote/Worktrees/Submodules), far beyond this feedback.

## User's decision (from conversation)

Approach A.

## Builder's calls (settled here)

- Property name and the header-action → list-method coupling shape.
- Exact colors for the calmer HEAD row (hover-level bg + primary fg is the
  floor, not a mandate to invent new tokens).
- Whether the sort icon joins the header from day one or sort goes only
  through the anchor menu — parity with today's toolbar is the requirement;
  placement inside the list body is acceptable if the header stays clean.