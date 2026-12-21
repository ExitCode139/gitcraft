# Build marker: sub-version + build time (design)

Date: 2026-12-21. Status: approved in conversation (user: "可以" to the
approach message of 2026-12-21).

## Intent

Every build must identify itself. Today the version is a static `0.1.0` in
package.json / tauri.conf.json / Cargo.toml, the installer name is always
`GitCraft_0.1.0_x64-setup.exe`, and the app shows no build identity anywhere.
The round-13 incident is the motivating case: cargo ran before vite, the
installed exe's SHA256 was byte-identical to the previous round's, and only
the hash gate caught it. The SHA256 gate stays as the workflow backstop; this
adds a human-readable marker so any build or test can answer "is the
installed app the right one?" at a glance.

## Goals

- Per-build marker = base version (from package.json) + auto sub-version
  (git commit count + short SHA, e.g. `0.1.0+235.g8f3e2a1`) + build time
  (local time at generation).
- `.dirty` suffix when tracked files are modified or staged at generation
  time. Untracked files are excluded on purpose: the repo permanently carries
  one uncommittable untracked spec, and it must not mark every build dirty.
- Display in two places:
  1. Window title at runtime: `GitCraft 0.1.0+235.g8f3e2a1 · 2026-12-21 04:12`
     (dev windows append ` (dev)`).
  2. Settings > About: the existing version row shows the full marker plus a
     `Built: YYYY-MM-DD HH:mm:ss` line.
- Works in all three contexts: vite dev (browser), e2e (mocked Tauri),
  installed app (native window title via the Tauri window API).
- Verifiable by tests: contract tests for the generator's pure functions,
  unit pins for the build-info module and the About row, one e2e title
  assertion; plus an install-time check (read the installed process's
  window title).

## Non-goals

- Installer artifact name stays `GitCraft_0.1.0_x64-setup.exe`. Embedding the
  marker in the Tauri version would perturb NSIS registry/uninstaller
  identity for little gain; the in-app marker covers identification.
- No automatic release-version bumps. `0.x.0` bumps stay manual across
  package.json / tauri.conf.json / Cargo.toml; the sub-version tracks commits
  automatically.
- No CI (local build workflow), no copy-to-clipboard interaction (display
  only), no Rust-side changes (no build.rs; Tauri's `get_version()` stays
  `0.1.0` — the marker is frontend-injected).

## Constraints

- Build-order invariant: vite build before cargo release (Tauri embeds
  frontendDist at compile time). Marker generation rides the vite step
  (npm `prebuild` / `predev` hooks), so the embedded bundle and the native
  window title both carry that build's marker.
- No committed source churn: the generated JSON is gitignored and injected via
  vite `define` (textual replacement, dev + build parity). web-test-runner
  (esbuild) has no define, so the consuming module must fall back gracefully.
- i18n contract: new UI strings are literal English; the title marker is
  technical text, never localized.
- Windows: `npm.cmd` only (PowerShell execution policy blocks npm.ps1).

## Approaches considered

Sub-version source:

1. Git commit count + short SHA (`+235.g8f3e2a1`) — CHOSEN. Automatic,
   stateless, deterministic per commit, and traceable: count+SHA identifies
   the exact code state. Rebuilding the same commit twice yields the same
   marker, which is correct (same source).
2. Incrementing build-counter file — rejected: persistent state that can be
   deleted or diverge; two builds of identical code would get different
   markers, muddying "is the installed code right?".
3. Pure timestamp (`+20261221.0412`) — rejected: identifies the build
   instance but not the code state.

Injection mechanism:

1. vite `define` reading a gitignored `build-info.json` — CHOSEN. No source
   churn, dev/build parity, graceful fallback where define is absent.
2. Generated committed TS module — rejected: the repo would carry a stale
   timestamp and every build would dirty the tree.
3. Generated gitignored TS module — rejected: tsc fails on a fresh clone
   before the first build generates it.

Title channel:

1. Runtime `setTitle` from the frontend (document.title for browser, Tauri
   window API for the installed app) — CHOSEN. Zero Rust changes.
2. build.rs / Rust-side title — rejected: duplicates the data path and adds
   Rust churn for no gain.
3. Patching tauri.conf.json at build time — rejected: dirties tracked files.

## The how (builder's calls, recorded)

- `scripts/generate-build-info.mjs`: reads the version from package.json;
  collects `git rev-list --count HEAD`, `git rev-parse --short HEAD`, and
  dirty state via `git status --porcelain` filtered to non-`??` lines;
  stamps local time; writes repo-root `build-info.json` (gitignored). Pure
  functions are exported for contract tests; the main path runs only on
  direct invocation. `--dev` flag marks dev-mode generation.
- npm hooks: `predev` → generator with `--dev`; `prebuild` → plain. Tauri's
  beforeDevCommand/beforeBuildCommand route through `npm run dev` /
  `npm run build`, so the hooks cover every entry.
- `src/ui/build-info.ts` (committed): ambient declaration of
  `__GITCRAFT_BUILD__`, `getBuildInfo()` (injected value, else fallback
  `{ version: '0.0.0', commitCount: 0, sha: '0000000', dirty: false,
  builtAt: null, dev: false }`), and pure `composeMarker()` /
  `composeTitle()` / `formatBuiltAt()`.
- `vite.config.ts`: define `__GITCRAFT_BUILD__` from build-info.json when
  present.
- `src/index.ts`: set `document.title` always; best-effort
  `getCurrentWindow().setTitle()` guarded by `window.__TAURI__` presence
  (the e2e mock warns on unmocked commands but does not fail).
- Settings > About (`ui-settings-dialog.ts`): the version row consumes
  `getBuildInfo()` instead of the IPC `appVersion` (works without Tauri),
  plus a `Built:` line; the update-status UI is untouched.

## Tests

- Contract: `scripts/build-info.test.mjs` (node --test, appended to the
  `test:contract` chain): version extraction, marker composition, dirty
  filter (untracked ignored), fallback shape.
- Unit: build-info module pins (composeMarker / composeTitle / formatBuiltAt
  + fallback when the global is absent); settings-dialog About-row pin.
- e2e: `document.title` matches
  `/^GitCraft \d+\.\d+\.\d+\+\d+\.g[0-9a-f]+(\.dirty)?( · [0-9-]+ [0-9:]+)?( \(dev\))?$/`.

## Verification (release gate)

Standard gates (unit, typecheck, eslint, targeted e2e, full sweep), then the
build chain in order (vite → cargo release → bundle → NSIS /S install),
installed-exe SHA256 must differ from the previous round, PLUS the new
install-time check: launch the installed exe and read `MainWindowTitle`
(Get-Process) to confirm the marker is live in the installed build. Ledger
entry, then push.