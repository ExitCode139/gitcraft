# Tower Replica UI Rewrite — Design

Date: 2026-12-14
Status: draft, pending user approval
Prototype (binding visual + interaction reference): `docs/prototypes/2026-12-13-tower-replica.html` (committed d913748)
Predecessor: `docs/superpowers/specs/2026-12-14-tower-layout-design.md` (Tower layout adoption G1–G4 — interactions landed; this project supersedes the UI LAYER wholesale)

## Intent & why

After G1–G4 landed, the user compared the app against the prototype and judged the look
still far from it ("现在的界面和原型好像差很多"). Incremental skinning was explicitly
rejected ("别修修改改了"): the approved direction is to DELETE the current UI code and
rewrite it completely against the prototype. The prototype's "清爽" feel lives in its
visual system (light tokens, thin chrome bars, 30px rows, colored ref badges, density),
which the adoption spec had scoped out; the rewrite adopts it as the first-class target.

User-approved execution method (2026-12-14): **Approach A — greenfield UI layer over the
existing backend**. New component tree built 1:1 from the prototype; old components deleted
in the same commit as their replacement lands; Rust commands, services, and stores are
untouched (they are not UI).

## Goals

- The app's chrome, sidebar, center views, right pane, overlays, and dialogs match the
  prototype's visual system 1:1 (tokens, dimensions, row anatomy, badges, density).
- Interactions match the prototype AND the already-adopted G1–G4 behaviors (always-visible
  right dock + empty state; Reveal in History; sidebar ref filtering + tags retirement;
  double-click commit drill-down) — all re-implemented in the new UI, all pinned by tests.
- Light theme default; dark variant available via the prototype's own token block;
  persisted toggle.
- NO silent feature loss: every feature that exists today (54 dialogs, command palette,
  blame, file history, settings, MCP consent, dashboard, welcome) survives the rewrite.
  Screens the prototype does not show inherit the same design language.
- Old UI components and their tests are deleted as replacements land; no dead-code
  graveyard, no parallel old/new shipping after an increment cuts over.
- Backend unchanged: no Rust edits, no new Tauri commands unless a screen genuinely
  cannot source its data from existing commands (flagged per increment, user-decided).

## Non-goals / anti-goals

- No new features beyond the prototype + today's feature set.
- No backend changes (no new commands by default).
- Anti-goal: leaving old and new UI mounted side by side after cutover.
- Anti-goal: dropping features the prototype omits.
- Anti-goal: pixel-copying the prototype's static mock data paths (it is a mock; real
  data keeps flowing through services/stores).

## Constraints (standing project gates)

- TDD red→green per increment; full `npm test` 0 failures; `npm run typecheck` 0 errors;
  eslint 0 problems on touched files; `npm run tauri:build` "Finished 2 bundles"; NSIS
  `/S` silent install exit 0.
- Commit identity `GitCraft Dev <dev@gitcraft.local>`; English conventional commits;
  one atomic commit per increment.
- UI copy in English; files containing non-ASCII only via edit/write tools (PowerShell
  mangles UTF-8). Windows: `npm.cmd`/`npx.cmd`, no bash.
- Frontend-only with ONE sanctioned exception (user-approved 2026-12-14): the native
  Rust menu (`src-tauri/src/menu.rs`) is removed in the chrome increment, replaced by the
  HTML menubar. No other Rust edits.
- Localization stays: `@lit/localize` + the `fr` locale survive the rewrite; `fr.xlf` is
  maintained per increment so `scripts/i18n-coverage.test.mjs` keeps passing.

## Approaches considered

1. **Incremental skinning of the existing tree** — rejected by the user ("别修修改改了");
   it produced the drift they complained about.
2. **Parallel new frontend, one big cutover** — safer mid-state, but double maintenance,
   much slower value delivery, and the cutover commit is still huge. Rejected.
3. **Greenfield UI over existing backend (CHOSEN)** — one codebase; old components die as
   their replacements land; backend reuse avoids rewriting git logic.

## User rulings (builder check, 2026-12-14)

1. **Menubar**: HTML menubar per the prototype; the native Rust menu is deleted in the
   same increment (the one sanctioned Rust edit). Menu CONTENTS port the app's real
   ~40-item structure (bisect, worktrees, submodules, LFS, hooks, config…) in Tower
   styling — not the prototype's mock items. Accelerators re-homed to the JS keyboard
   service; `scripts/menu-contract.test.mjs` and `src/services/app-menu.service.ts` are
   replaced by the new HTML-menu wiring + tests.
2. **e2e**: frozen during the rewrite (not part of per-increment gates, as today);
   page-object selectors are maintained whenever a component is deleted so
   `e2e/tsconfig.json` typecheck stays green; ONE full e2e verification pass runs at the
   end of the rewrite.
3. **Prototype-only interactions**: implement to the backend's ceiling — Back/Forward nav
   stack, dense-rows toggle, and combined multi-ref history IF the existing history
   command accepts multiple refs (verified in that increment); pin branches and
   "Undo Anything" are SKIPPED (they need new backend).
4. **Localization**: keep `@lit/localize` + `fr`; per-increment `fr.xlf` maintenance.
5. **Repo tabs**: collapse into the prototype's `repo-chip` dropdown; open/switch/close
   live inside the dropdown (no feature loss, 1:1 chrome).
6. **List display settings**: ALL survive. Density maps to the prototype's `body.dense`;
   author/date columns as the prototype; avatars and ref icons become opt-in columns
   controlled by the existing settings (default per current settings values).

## Design

### Visual system

- Port the prototype's token blocks verbatim (`:root` light + `[data-theme="dark"]`) into
  a global stylesheet; every new component consumes tokens only — no hardcoded colors,
  no new one-off palettes.
- Chrome geometry from the prototype: menubar 30px, toolbar 44px, statusbar 25px,
  sidebar 250px, right pane ~400px (resizable, persisted), center min 340px.
- Row anatomy from the prototype: commit rows 30px (dense 25px), working-copy file rows
  26px, sidebar rows 27px, uppercase micro-labels, sticky group headers.
- Ref badges (head/branch/remote/tag color chips), status badges (M/A/D/U), pills
  (open/merged/draft), avatar + oid-chip in the right pane head — per prototype CSS.

### Screen mapping (current inventory → rewrite target)

| Current (src/) | Rewrite target |
|---|---|
| `components/toolbar/gn-toolbar.ts`, `gn-search-bar.ts` + native Rust menu | prototype `#menubar` (HTML menus, real ~40-item structure) + `#toolbar` (repo-chip dropdown hosting open/switch/close, search box, icon buttons) |
| `components/sidebar/gn-left-panel.ts` | prototype `#sidebar` rows/sec-labels/badges/hover-actions/bottom filter — keeping the CURRENT feature set (tree expand/collapse, ref filter chip host, reveal wiring, settings entry) |
| `components/sidebar/gn-file-tree.ts`, `gn-branch-list.ts`, `gn-tag-list.ts`, `gn-stash-list.ts`, `gn-pull-request-list.ts` | prototype `.side-row` / `.list-row` anatomy inside the sidebar tree; behavior unchanged (context menus, ref filter, tag hosting) |
| `components/sidebar/gn-commit-panel.ts` (composer) | prototype `#wc-composer` (summary input, desc, gen/commit buttons, disabled state) |
| `components/graph/gn-graph-canvas.ts` (list rendering + hit-test + scroll) | prototype center list (`.cl-head`, `.commit-row`, `.ref-badge`, author/date columns, optional graph dots) — port the layout/hit-test/scroll logic into the new component; keep keep-alive behavior |
| `components/graph/gn-commit-detail-view.ts` | prototype drill-down view (header + file list + stats) — same pins as G4 |
| `components/panels/gn-working-copy-view.ts` | prototype `#wc` view (sticky group labels, `.wc-file` rows, `.st-badge`, hover file-actions) |
| `components/panels/gn-detail-dock.ts`, `gn-diff-view.ts`, `gn-blame-view.ts`, `gn-file-history.ts`, `gn-commit-details.ts`, `gn-image-diff.ts` | prototype `#right` pane (rp-head avatar/oid-chip, rp-sections, rp-file rows with stats, diff-block colors) |
| `components/dialogs/*` (54 files) | prototype modal/toast/ctx-menu language (`.modal`, `.overlay`, `#ctx-menu`, `.toast`); functionality unchanged; shared modal/toast primitives in `common` |
| `components/welcome/*`, `dashboard/*`, `mcp/*` | same design language; structure unchanged |
| `components/common/*` (toast, toggle, progress) | prototype `#toasts` / overlay primitives |
| `app-shell.ts` (7,787 lines) | new shell built incrementally: each increment moves one host area (chrome → sidebar → center → right → overlays) into the new shell; old shell code deleted with it; final state: no legacy hosts remain |

### Interaction parity

The prototype is the interaction reference; G1–G4 pins transfer as tests of the new UI:
dock visible in every mode with empty-state prompt; branch/tag click filters the list and
clears selection; reveal clears the filter and scrolls; dblclick drill-down with back/mode/
repo-switch clearing; stored-mode validation clamps retired modes; context-menu viewport
clamping. Single-click selection → dock unchanged.

Prototype-only interactions, to the backend's ceiling (user ruling 3): toolbar
Back/Forward nav stack; dense-rows toggle (maps to `body.dense`); Ctrl+click combined
multi-ref history ONLY if the existing history command accepts multiple refs (checked in
that increment). Pin branches and "Undo Anything" are out (new backend required).

### Deletion & cutover discipline

- One increment = one host area: new component(s) + wiring + **deletion of the replaced
  components and their obsolete tests in the same commit**.
- The shell shrinks incrementally; no big-bang shell swap.
- A replaced component must never remain mounted "just in case".

### Testing

- Per increment: TDD red→green on the new component (web-test-runner, Tauri invoke mocks
  in the existing test style); shell-level wiring tests for events crossing hosts.
- Obsolete old-UI tests are deleted with their component; their behavior pins are PORTED
  into the new component's tests (coverage transferred, recorded in commit messages —
  same discipline as the G-increments).
- Playwright e2e: frozen during the rewrite (gates stay `npm test`-based); page-object
  selectors updated whenever a component is deleted so typecheck stays green; one full
  e2e pass at the end.
- Visual acceptance at each NSIS install: side-by-side screenshot of the rewritten screen
  vs the prototype section, checked manually and recorded in the increment's ledger.

### Theming

- Default light. Persisted toggle (`gitcraft-theme` key, localStorage); dark applies
  `[data-theme="dark"]` on the root; both token sets are the prototype's, verbatim.

### Risks & mitigations

- Mid-rewrite inconsistency → per-increment gates + same-commit deletion keep the shipped
  app coherent; screenshots at acceptance.
- 54 dialogs restyle blast radius → shared modal/toast primitives; dialogs ported in
  batches by family; feature tests ported per batch.
- Canvas logic porting regressions → port hit-test/scroll/layout behind the new row
  anatomy with the existing canvas tests' pins transferred.
- Test coverage gap during transition → transfer pins in the same commit, never after.

## Left to the builder

- Increment order and naming (chrome/tokens first so every screen immediately reads
  Tower, then center list, working copy, right pane, sidebar, dialogs, welcome/dashboard).
- New directory layout (candidates: `src/ui/` tree vs replacing groups in place).
- Exact dialog batching order; exact port list per deleted test file.
- Whether the graph-dot column stays hidden-by-default (prototype: `body.graph-on`).