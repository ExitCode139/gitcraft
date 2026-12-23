# Icon replacement — design (green contribution-grid commit tree)

Date: 2026-12-22 · Status: approved in conversation (variant G chosen) · Size: small

## Intent and why

The shipped icon master (`src-tauri/icons/icon-source.png`) is the gitnado
artwork (tornado on navy), imported as a placeholder when the project was
forked from gitnado v1.1.5 (MIT, © 2025 Ben Hegarty). `docs/DESIGN.md` already
rules that the gitnado icon must not remain the final brand. This change
replaces it with an original GitCraft master.

The chosen design is a **green contribution-graph commit tree**: a 7×7
heatmap board (GitHub contribution-graph cell style) with a commit tree drawn
on top — trunk plus one open side branch — whose nodes are rounded **squares**
snapped to cell centres, coloured on the contribution ramp from dark (old
commits) to bright (HEAD, with glow), plus scattered ramp-level highlight
cells so the board reads busy-alive rather than empty.

## Goals / non-goals

- Goals: original master; regenerate the whole derived icon set from it via
  the existing pipeline; retire the gitnado art from every shipped surface
  the pipeline controls (Windows/macOS/Linux/website/mascot).
- Non-goals: mobile (`icons/android`, `icons/ios`) — documented exception in
  `src-tauri/icons/README.md`, no mobile build ships, build does not touch
  them; no change to `scripts/build-icons.mjs` behaviour or to the contract
  tests; no version bump (manifests stay 0.1.0).

## Approaches considered

1. Blue concepts (woven commit cord / maker's mark / crafted current) —
   rejected by user: "不要蓝色" (no blue).
2. Heatmap-grid-only variants (ascending streak / branch-of-cells / merge-V)
   — superseded: user wanted a bit more structure ("稍微复杂一点点").
3. Free-standing commit tree (round nodes) — superseded: user wanted square
   elements and scattered highlights ("方块元素，不要圆的" + "点缀高亮块").
4. **Chosen: G — grid board + open-branch tree, square nodes, scattered
   highlights.** F (branch-and-merge topology) was the runner-up; user
   picked G for its cleaner composition.

## The how (decided in conversation)

- Art is authored as SVG and rasterised to the 1024×1024 master with Edge
  headless (`--default-background-color=00000000`, transparent corners); the
  repo has no SVG rasteriser (no sharp/resvg) and the image-generation
  provider credentials are unavailable.
- Palette is the GitHub contribution ramp on a dark green-tinted ground:
  cells `#0e4429 / #006d32 / #26a641 / #39d353`, empty cells `#1c241e`,
  ground `#131a15 → #0c100d`, node separation stroke `#0c100d`, HEAD glow
  radial `#39d353`.
- Node geometry: 92px rounded squares (rx 20) centred on 96px cells
  (pitch 120, origin 104), 12px dark stroke; edges: trunk 34px, branch 28px,
  round caps; trunk col 2 rows 6→0, branch arcs to tip node at (row 2, col 4).
- Scatter highlights (off-tree): (0,4) L1, (1,5) L2, (4,6) L1, (5,5) L1,
  (6,6) L2, (6,0) L1.
- The source SVG lives beside the scratch candidates until the rasterised
  master lands; the master PNG is the committed artefact (the pipeline
  consumes PNG, per `scripts/build-icons.mjs`).

## Consequences and follow-through

- Replace `icon-source.png`, run `npm run icons:build`, then
  `npm run test:contract` (rebuild-and-compare gate) must pass with the
  regenerated files committed.
- Stale prose: comments in `scripts/build-icons.mjs` and
  `src-tauri/icons/README.md` still describe the tornado art; update the
  wording, keep the code behaviour (border repaint, pop pass, Apple margin,
  sharpening all remain valid for any master).
- The pop pass (saturation/contrast) was tuned on the old art; if the
  regenerated small sizes look overcooked, retune the parameters at the top
  of `scripts/build-icons.mjs` (builder's call, visual check at 64/32px).
- Verification: contract + unit + typecheck + eslint fast gates; e2e only if
  any test touches icon/mascot assets (checked during execution; the mascot
  appears on the welcome screen); 3-step build + NSIS install + installed-exe
  SHA256 + window-title gate per repo convention before push.

## Commits

1. `docs: add icon replacement design spec` (this file)
2. `feat(brand): replace icon master with green commit-tree artwork`
   (master + regenerated set + stale-prose touch-ups)