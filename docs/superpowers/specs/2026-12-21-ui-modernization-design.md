# UI modernization — typography, icon system, and color/craft refresh

Date: 2026-12-21
Status: approved (user: "就按你的方案立项开发吧")
Direction approved in conversation: Linear's restraint + Primer's semantics,
implemented with open-licensed entities (Geist/Inter + JetBrains Mono, OFL;
Lucide icons, ISC). Google Material and Apple HIG rejected as primary
references (see Approaches).

## Intent and why

The current UI reads generic and imprecise: system-font stack (Segoe UI on
Windows, Consolas for mono), hundreds of hand-written inconsistent inline
SVGs, and two hardcoded theme skins (light leans Google blue, dark leans
VS Code) that disagree with each other. The user asked for a dedicated
project to make the whole surface modern and refined — icons, type, color,
craft — without changing layout structure or features.

## Goals

- One coherent visual language across both themes, derived from a single
  token structure (no more two hardcoded skins).
- A real typeface identity: embeddable OFL webfonts for UI and mono, with a
  deliberate scale, weights, line heights, and tabular figures where digits
  align (graph stats, badges, counts).
- One icon system replacing the scattered inline SVGs: a curated Lucide
  subset (ISC) in a shared module, on a consistent 24px grid and stroke.
- Craft pass: hairline borders, restrained elevation, refined radii/spacing,
  polished scrollbars/selection/focus, dark-first tuning.
- Every wave keeps all gates green (unit 6875+, e2e 1533+, typecheck, eslint)
  and passes a screenshot self-critique loop.

## Non-goals / anti-goals

- No layout restructuring: pane positions, sidebar structure, center modes,
  dialog layouts all stay.
- No new features; no copy/i18n rewrites beyond label casing noted below.
- No copying of Tower/Apple/Microsoft artwork (legal red lines in DESIGN.md).
- No runtime dependency growth beyond font packages; icons are vendored
  source (a TS module), not a component-library dependency.
- Test selectors (`data-testid`, class names that tests pin) are stable
  contracts; visual-only changes must not rename them.

## Approaches (considered, with the pick)

1. **Material (Google)** — rejected: colored surfaces + rounded card kit is
   the current generic feel; consumer-platform language, wrong for a dense
   pro tool.
2. **HIG (Apple)** — rejected: SF can't be embedded off Apple platforms;
   macOS-centric spacing assumes pointer/trackpad idioms this app doesn't own.
3. **Fluent (Microsoft)** — rejected: Windows-generic, exactly the default we
   want to move off.
4. **Pick: Primer semantics + Linear restraint, open entities.** Primer
   (MIT) supplies proven per-theme tuned neutrals/accents and git-native
   semantics; Linear/Raycast supply the restraint (hairlines, one accent,
   quiet chrome); the entities are open-licensed: Geist or Inter + JetBrains
   Mono (OFL, embeddable via npm fontsource packages), Lucide (ISC) for
   icons including a full git-branch/git-commit/git-pull-request/git-fork set.

## Design

### Color tokens (single structure, two tuned skins)

Light (Primer-tuned neutrals):

| Token | Value | Role |
|---|---|---|
| bg-primary | #ffffff | app surface |
| bg-secondary | #f6f8fa | sidebar/panels |
| bg-tertiary | #eef1f4 | insets, code chips |
| bg-hover | #f3f4f6 | row hover |
| bg-selected | #dbe9ff→ tuned: rgba(9,105,218,.12) | selection wash |
| border | #d1d9e0 | hairline |
| border-subtle | #e8ecf0 | quieter hairline |
| text-primary | #1f2328 | fgDefault |
| text-secondary | #59636e | fgMuted |
| text-tertiary | #818b98 | fgSubtle |
| accent | #0969da | single accent (light) |
| success/warn/danger | #1a7f37 / #9a6700 / #cf222e | status |

Dark (graphite, not blue-black; no acid accent):

| Token | Value | Role |
|---|---|---|
| bg-primary | #101214 | app surface |
| bg-secondary | #16181c | sidebar/panels |
| bg-tertiary | #1d2025 | insets |
| bg-hover | #22262c | row hover |
| bg-selected | rgba(68,147,248,.16) | selection wash |
| border | #2a2e35 | hairline |
| border-subtle | #22262c | quieter hairline |
| text-primary | #e6e9ee | |
| text-secondary | #b4bac4 | |
| text-tertiary | #7d8590 | |
| accent | #4493f8 | single accent (dark) |
| success/warn/danger | #3fb950 / #d29922 / #f85149 | status |

Both skins keep the SAME token names and component contract; components never
hardcode hex again (audit: replace stragglers found during waves). Graph
branch palettes stay multi-hue but re-tuned onto these neutrals (dark set
already muted; light set desaturated one step).

### Typography

- **UI face**: Geist Sans (fallback Inter, then system stack). Variable font,
  OFL, embedded via npm (`@fontsource-variable/geist` if published, else
  `@fontsource-variable/inter`) — self-hosted, no network at runtime.
- **Mono face**: JetBrains Mono (OFL, variable), for OIDs, diffs, paths,
  commit hashes, terminal-ish surfaces. NOT for decorative labels.
- Scale (px / line-height / weight):
  - 11 / 1.45 / 500 — micro labels (section labels become sentence case,
    muted, medium — replaces the ALL-CAPS treatment, a generated-UI tell)
  - 12 / 1.45 / 400-500 — secondary UI, badges, list meta
  - 13 / 1.5 / 400-500 — body UI default (sidebar rows, dialogs)
  - 14 / 1.55 / 400 — content body
  - 16 / 1.4 / 600 — pane titles
  - 20 / 1.3 / 600 — dialog titles (only place >16)
- Weights: 400/500/600 only; 700 removed from UI.
- Letter-spacing: -0.006em at ≥16px; default elsewhere (no spaced caps).
- `font-variant-numeric: tabular-nums` on graph stats, badges, counts,
  diff +/- columns.
- Mono size steps align to UI steps (11/12/13) so columns line up.

### Icon system

- New module `src/ui/icons.ts`: curated Lucide subset as inline SVG string
  builders (`iconGitBranch(size)` etc.), 24 viewBox, `stroke="currentColor"`,
  stroke-width 1.75, `aria-hidden`. ISC attribution in a header comment plus
  `src/ui/ICONS-LICENSE.txt`.
- Size scale from the type scale: 12/14/16/20.
- Migration order (most visible first): sidebar ICON map, top menu/toolbar,
  center-mode headers, dialog headers/close buttons, empty-state glyphs.
  Component-internal incidental glyphs follow in the same wave where cheap;
  anything not migrated in W2 is listed as debt, not silently left.
- One stroke width app-wide (1.75) replaces the 1.5/2/2.5 mix.

### Craft rules

- Borders: 1px hairline using border/border-subtle; no 2px borders except
  focus rings.
- Elevation: shadow-sm ONLY for popovers/dialogs/menus; panes are flat with
  hairline separators.
- Radii: 6 (controls), 8 (cards/rows with borders), 12 (dialogs); inputs 6.
- Scrollbars: 10px, rounded thumb, quieter track, hover only on the thumb.
- Selection: `::selection` per theme (accent wash, not system blue).
- Focus: existing 2px accent ring kept; offset 2px; full-bleed rows -2px.
- Motion: 120ms ease-out on hover/active color changes; no entrance
  animations; reduced-motion rules unchanged.
- Section labels: sentence case, 11px, medium, text-tertiary (drops caps).

## Waves (each: gates + screenshot critique)

1. **W1 Typography**: embed fonts, new scale/weights/tabular-nums, label
   casing, mono alignment. Tokens + shared-styles + fonts.css.
2. **W2 Icons**: icons.ts module + license; migrate sidebar/toolbar/menu/
   headers/empty states; single stroke width.
3. **W3 Color & craft**: token rewrite per tables above; both themes re-tuned
   from one structure; scrollbar/selection/elevation/radii pass; hex-straggler
   audit.

## QA loop (per wave)

- `npm.cmd test`, `npm.cmd run typecheck`, eslint on touched files.
- Playwright screenshot pass: open a repo with mocks, capture graph /
  working copy / forks / a dialog in BOTH themes (light + dark), save under
  `.superpowers/sdd/.../ui-shots/`; read the PNGs back and critique against
  the tells list (cream, acid accent, caps eyebrows, mono-for-labels, '→'
  appendages, card-kit); fix what reads generic; repeat until quiet.
- e2e sweep before push (selectors are testid-stable; icon swaps must not
  touch them).

## Release

- One build+install+push at project end (frontend-only waves; cargo release
  re-embeds frontendDist each time, so a single final build is cheapest).
- Ledger round appended; DESIGN.md gets a UI-system section pointer.

## Self-critique pass (reviewed against the brief)

- Cream/terracotta: absent — surfaces are white/graphite.
- Near-black + acid accent: dark base is graphite with a restrained blue;
  success/warn/danger are tuned, not neon.
- All-caps eyebrows: removed (section labels go sentence case).
- Mono-for-small-labels: mono restricted to code-like content.
- '→' appendages and spaced em-dash label kits: audited out during W2 copy
  touches.
- Card-kit: the app is pane/list-driven; no card treatment introduced.
- Distinctiveness source: the git graph + ref-label palette and the dense
  IDE rhythm ARE the product's character; the refresh sharpens them instead
  of importing a consumer skin.