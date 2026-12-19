# Commit-dock: resizable details split + file-row selection — Design

Date: 2026-12-19 · Status: approved via direct request ("上下两块不能拖动 / 文件列表点击后没有高亮")

## Intent

The far-right panel (`ui-right-pane`) stacks a commit-details header over a
file list + detail view. Two affordances are missing:

1. The header/details block (`.rp-commit-header`, capped at `max-height: 55%`)
   cannot be resized — only collapsed via its caret. Users with long commit
   bodies (or short ones) cannot give the block the space they want.
2. Clicking a file row opens its diff but leaves NO selection state on the
   row, so there is no way to see which file the open diff belongs to.

## Goals / non-goals

- Goals: a draggable split between the details header and the file/diff row;
  a persistent selection highlight on the row whose diff is open; both follow
  the app's existing divider/persistence idioms so they feel like the other
  splitters.
- Non-goals: resizing the file column horizontally (already exists,
  `dock-file-resize-start`); a selection that outlives its open diff; a
  keyboard-accessible splitter (the file-column handle is not keyboard-driven
  either — matching it keeps one idiom).

## Approaches considered

1. **Pane reports, shell drags (chosen).** The pane renders the handle and
   dispatches `dock-header-resize-start` / `dock-header-reset`; the shell owns
   the pointer machinery, clamps and persistence. Identical shape to the
   existing `.rp-col-handle` → `dock-file-resize-start` →
   `handleDockFileResizeStart` pair, so there is ONE drag implementation and
   ONE place panel geometry is persisted (`loadNumber`/`saveNumber`).
2. Pane-local drag state + self-persistence — rejected: duplicates the shell's
   RAF-coalesced drag, the `startDividerDrag()` graph-deferral signal and the
   persistence util in a second component; geometry would live in two places.
3. Replacing the collapsible header with a plain fixed-height region —
   rejected: collapse is a real affordance (the header eats 55% when open);
   resize and collapse compose (collapsed = minimum, drag = explicit).

## Design (the how — my calls)

### Resizable split

- `ui-right-pane` gains `.rp-row-handle` (4px, `cursor: row-resize`, accent on
  hover — mirroring `.rp-col-handle`) between `.rp-commit-header` and
  `.rp-split`, rendered only in commit mode with the header expanded.
  mousedown dispatches `dock-header-resize-start` with `{ clientY, headerHeight }`
  (the pane measures its own header — the shell cannot see into the shadow
  root, and the measured height is the correct start value for both auto and
  explicit modes). dblclick dispatches `dock-header-reset`.
- New pane property `commitHeaderHeight` (default 0 = auto). When > 0 the
  header gets inline `height: Xpx; max-height: none; flex-shrink: 1;
  min-height: 120px`; with 0 the class CSS is untouched, so the default
  (content-driven, ≤ 55%) behavior is byte-identical to today. The inline
  `flex-shrink: 1` + floor let a stored height yield gracefully when the
  window shrinks instead of overflowing the pane.
- Shell: new resizing type `'dockHeader'` started by
  `handleDockHeaderResizeStart` (same body as `handleDockFileResizeStart`,
  vertical). `applyPendingResize` branch:
  `detailDockHeaderHeight = clamp(120, headerResizeMax, start + deltaY)` —
  the handle sits at the header's BOTTOM edge, so dragging DOWN grows it.
  `headerResizeMax` is measured from the pane element at drag start
  (`paneHeight − 140`, leaving the file/diff row a workable floor); when the
  measurement is meaningless (jsdom, hidden dock) it falls back to a fixed
  520. Persisted on end as `gn-dock-header-height`; hydrated with
  `loadNumber('gn-dock-header-height', 0, 0, 2000)` — 0 means auto.
  `handleDockHeaderReset` writes 0 back (double-click = forget my size).
- Cursor coherence: every drag currently gets `.resizing-h` (col-resize),
  including the vertical output-panel drag. Split the class by axis:
  horizontal types keep `.resizing-h`, the output and dockHeader drags get a
  new `.resizing-v` (`cursor: row-resize`), removed together on end.

### File-row selection

- The pane already receives exactly the state that defines "the open diff":
  `view`, `diffFile` (working) and `diffCommitFile` (commit). A derived
  `selectedFilePath` getter reads them: `view === 'diff'` → commit mode
  `diffCommitFile.filePath` when its `commitOid` matches the listed commit,
  working mode `diffFile.path`; otherwise null. No new shell→pane plumbing,
  and the highlight can never disagree with the open diff by construction.
- Rows render `class="rp-file selected"` on match; CSS
  `.rp-file.selected { background: var(--accent-soft); }` placed after the
  `:hover` rule — the same idiom `ui-commit-details` uses for
  `.file-item.selected`. Closing the diff clears the highlight (the diff is
  the selection), which is the standard editor-tab behavior.

## Tests

- `ui-right-pane.test.ts`: highlight in commit mode (oid match + mismatch),
  working mode, and absence when `view !== 'diff'`; row handle renders only
  with an expanded commit header; mousedown carries clientY + headerHeight;
  dblclick dispatches the reset; `commitHeaderHeight` binds the inline style.
- `app-shell-panel-persistence.test.ts`: a vertical `dragVertical` driver
  pins the clamp (120 floor, measured/fallback ceiling), the
  `gn-dock-header-height` write, and the reset-to-auto write.
- `e2e/tests/diff.spec.ts`: with a commit selected and a file's diff open,
  dragging the row handle down grows `.rp-commit-header` by the drag amount;
  double-clicking returns it to the auto height.

## What changes

- `src/ui/right/ui-right-pane.ts` (handle, property, highlight getter/class/CSS)
- `src/ui/chrome/ui-shell.ts` (dockHeader drag type, clamp, persistence, reset,
  `.resizing-v` cursor class)
- The three test files above. No new commands, no config migration, no mock
  changes.