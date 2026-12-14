# Graph lane removal — implementation plan

Date: 2026-12-14 · Status: approved (user ruling 2026-12-13: "直接删了的好")
Scope: remove the demoted lane-graph ("图谱") rendering from the History view,
keeping the still-visible Tower-style commit list fully functional.

## Background

Commit `2167eba` hid the graph-lane column (`showGraphLanes=false` from the app
shell) but retained the rendering "reversible, only demoted". The lane code is
NOT pure dead weight: the visible commit list depends on four internals of the
lane engine:

1. row ORDER — `topologicalOrder()` (children above parents, timestamp tie-break)
2. selection/hover stripe + merge-badge color — `colorIndex` via `branch-colors`
3. scrollbar span — `totalRows`
4. load-more pagination — `appendLanes()`

Also: SVG export ignored `showGraphLanes` and still drew lanes (the one leak
into the shipped app); the minimap is already invisible in-app but its toolbar
button lives; the spatial index is never consulted (row fallback covers all
clicks); `src/graph/index.ts` is a dead barrel.

## User-approved defaults

1. SVG export: DELETE the feature (PNG export stays, mirrors the renderer).
2. Minimap + toolbar "Map" button: DELETE entirely.
3. Selection-row color stripe: KEEP (branch-colors stays).
4. `commits.store` dead `graphLayout` state: OUT of scope (separate pass).

## File verdicts

Delete outright:
- `src/graph/index.ts` (dead barrel)
- `src/graph/graph-column.ts` (+ rewire text anchoring to PADDING)
- `src/graph/spatial-index.ts` (+ drop build/hit-test calls; row fallback)
- `src/graph/graph-layout.service.ts` (inline the ordering entry point)

Strip, keep:
- `src/graph/lane-assignment.ts` → ordering engine only (drop lane occupancy,
  childLanes/parentLanes, edge lane fields, validateLayout); file/type names
  stay to limit churn; header comment records the ruling
- `src/graph/canvas-renderer.ts` → drop renderEdges/renderNodes/GRAPH header/
  column fades/lane helpers/setHead+FocusColorIndex/getNodeRadius/hidden-column
  math; keep ref labels, columns, stripe, badges, caches, density
- `src/graph/virtual-scroll.ts` → drop scrollLeft/graphColumnWidth fields, edge
  culling, content width, scrollToNode lane offset, VisibleRange lane fields
- `src/components/graph/gn-graph-canvas.ts` → drop showGraphLanes, minimap
  (render/dots/state/persistence/perf counters), SVG export + its menu/toolbar
  entries, lane scroll (scrollGraphColumnByLanes, ArrowLeft/Right, hscroll DOM,
  hover lane focus), spatial index, graph-column resize handle, HEAD color wiring
- `src/app-shell.ts` → drop `.showGraphLanes=${false}` binding + comment

Keep untouched:
- `src/graph/graph-density.ts`, `src/graph/graph-cache.ts`,
  `src/graph/background-history-loader.ts`, `src/graph/branch-colors.ts`

## Test surgery

Delete: `graph/__tests__/graph-column.test.ts`,
`components/graph/__tests__/gn-graph-canvas-graph-column.test.ts`,
`components/graph/__tests__/gn-graph-canvas-hover-focus.test.ts`

Rewrite (keep list-behavior cases, drop lane cases):
`graph/__tests__/lane-assignment.test.ts` (ordering/rows/totalRows/append/
colorIndex), `graph/__tests__/canvas-renderer.test.ts`,
`graph/__tests__/virtual-scroll.test.ts`,
`components/graph/__tests__/gn-graph-canvas.test.ts`,
`__tests__/app-shell-center-mode.test.ts`,
`components/graph/__tests__/gn-graph-canvas-resize-perf.test.ts`

Minor: `gn-graph-canvas-density.test.ts`, `gn-graph-canvas-perf-snapshot.test.ts`,
`e2e/tests/perf/graph.spec.ts` (minimap redraw counter gone)

## Verification gates (per repo convention)

- TDD: absence pins written first (red), strips make them green; ordering pins
  stay green throughout (proves no regression)
- `npm.cmd test` full suite: 0 failures
- `npm.cmd run typecheck`: 0 errors
- eslint 0/0 on touched files
- `npm.cmd run tauri:build`: `Finished 2 bundles`
- NSIS `/S` silent reinstall acceptance

## Commits

English conventional commits, identity `GitCraft Dev <dev@gitcraft.local>`;
one cohesive commit per phase below.