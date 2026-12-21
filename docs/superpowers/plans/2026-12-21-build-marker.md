# Build Marker Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every build identifies itself: base version + git sub-version + build time, visible in the window title and Settings > About, so any build or test can confirm the installed app is the right one.

**Architecture:** A generator script writes a gitignored `build-info.json` at npm `prebuild`/`predev` time; vite `define` injects it as a JSON string literal; a committed `src/ui/build-info.ts` module reads it (with a graceful fallback for contexts without define, e.g. web-test-runner) and exposes pure formatters; `src/index.ts` stamps the title; the Settings About row consumes the marker.

**Tech Stack:** Node ESM scripts (node:test contract tests), Lit (web-test-runner unit tests), Playwright e2e, vite 8 `define`.

**Spec:** `docs/superpowers/specs/2026-12-21-build-marker-design.md`

## Global Constraints

- Build order invariant: vite build BEFORE cargo release (Tauri embeds frontendDist).
- No committed source churn: `build-info.json` is gitignored; injection via vite `define`.
- i18n: new UI strings are literal English (no new `msg()` keys); the title marker is never localized.
- Windows: `npm.cmd` / `npx.cmd` only (PowerShell execution policy blocks npm.ps1).
- Release version bumps (`0.x.0`) stay manual; the sub-version tracks commits automatically.
- Installer artifact name unchanged; no Rust-side changes.

## Review Focus

- Fresh clone without a prior build (no `build-info.json`): tsc, dev server, and unit tests must all work — the module falls back to `0.0.0+0.g0000000`, title still renders. Pinned by the Task 2 fallback test and Task 3's vite config `existsSync` guard.
- Untracked files must NOT mark a build dirty (the repo permanently carries one uncommittable untracked spec). Pinned by the Task 1 dirty-filter contract test.
- Non-git checkout: the generator degrades to `+0.g0000000` instead of failing the build. Pinned by the Task 1 fallback branch.
- web-test-runner (esbuild) has no vite `define`: the bare `__GITCRAFT_BUILD__` reference must not throw. Pinned by the Task 2 fallback test (it runs in exactly that context).
- Dev vs installed distinction: dev windows carry ` (dev)`; the installed app never does (prebuild hook does not pass `--dev`). Pinned by the Task 2 title test + Task 5 install-time `MainWindowTitle` check.

---

### Task 1: Generator script + contract tests + hooks

**Files:**
- Create: `scripts/generate-build-info.mjs`
- Create: `scripts/build-info.test.mjs`
- Modify: `package.json` (scripts: add `predev`, `prebuild`; append `scripts/build-info.test.mjs` to `test:contract`)
- Modify: `.gitignore` (add `build-info.json`)

**Interfaces:**
- Produces (consumed by Task 3's vite config and documented in the spec):
  - `extractVersion(pkg: unknown): string` — `.version` when a non-empty string, else `'0.0.0'`
  - `composeSubVersion(commitCount: number, sha: string): string` — `` `+${commitCount}.g${sha}` ``
  - `isDirtyStatus(porcelain: string): boolean` — true when any non-empty line does NOT start with `??`
  - `formatLocalIso(date: Date): string` — `YYYY-MM-DDTHH:mm:ss+08:00`-style local stamp
  - `createBuildInfoRecord({version, commitCount, sha, dirty, builtAt, dev}): BuildInfoRecord` — fixes the JSON shape (keys: `version, commitCount, sha, dirty, builtAt, dev`)
  - `generateBuildInfo({dev}: {dev?: boolean}): BuildInfoRecord` — runs git, writes repo-root `build-info.json`, returns the record; degrades to `commitCount 0 / sha '0000000' / dirty false` outside git. Main path runs only on direct invocation; `--dev` argv flag marks dev generation.

- [ ] **Step 1: Write the failing contract test** `scripts/build-info.test.mjs` (node:test + node:assert/strict, following `scripts/icon-safe-area.test.mjs` style). Cases: extractVersion (valid/missing/null), composeSubVersion (`+235.g8f3e2a1`, `+0.g0000000`), isDirtyStatus (empty→false, untracked-only→false, ` M `→true, staged `M `→true, mixed→true), formatLocalIso (regex `^2026-12-21T04:12:33[+-]\d{2}:\d{2}$` for `new Date(2026, 11, 21, 4, 12, 33)`), createBuildInfoRecord key set + values.

- [ ] **Step 2: Run to verify failure** — `npm.cmd test` → contract step fails with "Cannot find module './generate-build-info.mjs'".

- [ ] **Step 3: Implement `scripts/generate-build-info.mjs`** — exports above; `generateBuildInfo` reads package.json version, runs `git rev-list --count HEAD`, `git rev-parse --short HEAD`, `git status --porcelain` via `execFileSync` (cwd repo root, try/catch → degrade), stamps `formatLocalIso(new Date())`, writes `JSON.stringify(record, null, 2)` + newline to repo-root `build-info.json`, logs a one-line summary. Direct-invocation guard via `resolve(process.argv[1]) === fileURLToPath(import.meta.url)`.

- [ ] **Step 4: Run to verify pass** — `npm.cmd test` contract step green (full suite still green).

- [ ] **Step 5: Wire hooks + ignore** — package.json: `"predev": "node scripts/generate-build-info.mjs --dev"`, `"prebuild": "node scripts/generate-build-info.mjs"`, append `scripts/build-info.test.mjs` to `test:contract`. `.gitignore`: add `build-info.json` under Build outputs. Verify: `npm.cmd run build` regenerates `build-info.json` with the real count/sha (check `git status` stays clean apart from the ignored file).

- [ ] **Step 6: Commit** — `git add scripts/generate-build-info.mjs scripts/build-info.test.mjs package.json .gitignore` → `feat: add the build-info generator (sub-version + build time)`

### Task 2: build-info module + unit tests

**Files:**
- Create: `src/ui/build-info.ts`
- Create: `src/ui/__tests__/build-info.test.ts`

**Interfaces:**
- Consumes: the JSON shape from Task 1 (`version, commitCount, sha, dirty, builtAt, dev`).
- Produces (consumed by Tasks 3-4):
  - `interface BuildInfo { version: string; commitCount: number; sha: string; dirty: boolean; builtAt: string | null; dev: boolean }`
  - `BUILD_INFO_FALLBACK: BuildInfo` — `{ version: '0.0.0', commitCount: 0, sha: '0000000', dirty: false, builtAt: null, dev: false }`
  - `getBuildInfo(): BuildInfo` — parses the injected `__GITCRAFT_BUILD__` (module-scoped `declare const ... : string | undefined`, typeof-guarded), validates every field's type, returns fallback on absence/parse failure/shape mismatch
  - `composeMarker(info: BuildInfo): string` — `` `${version}+${commitCount}.g${sha}` `` + `.dirty` when dirty
  - `formatBuiltAt(iso: string | null, seconds?: boolean): string` — `YYYY-MM-DD HH:mm:ss` / `YYYY-MM-DD HH:mm` / `'unknown'` for null or unparseable; pure string reformat of the local ISO stamp (no timezone math)
  - `composeTitle(info: BuildInfo): string` — `GitCraft <marker>[ · YYYY-MM-DD HH:mm][ (dev)]` (time part omitted when builtAt is null)

- [ ] **Step 1: Write the failing unit test** `src/ui/__tests__/build-info.test.ts` (@open-wc/testing, @web/test-runner). Cases: fallback identity when nothing injected (`getBuildInfo()` equals `BUILD_INFO_FALLBACK` — true in this context by construction); composeMarker clean + dirty; formatBuiltAt seconds/minute/unknown/garbage; composeTitle full (with time), dev suffix, fallback (no time part).

- [ ] **Step 2: Run to verify failure** — `npx.cmd web-test-runner src/ui/__tests__/build-info.test.ts` → module not found.

- [ ] **Step 3: Implement `src/ui/build-info.ts`** per the interfaces above. The `declare const __GITCRAFT_BUILD__` is module-scoped; the typeof guard keeps web-test-runner (no define, undeclared identifier) safe; validation rejects partial/odd shapes with the fallback.

- [ ] **Step 4: Run to verify pass** — targeted web-test-runner green; `npm.cmd run typecheck` green.

- [ ] **Step 5: Commit** — `git add src/ui/build-info.ts src/ui/__tests__/build-info.test.ts` → `feat: add the build-info module with marker and title formatters`

### Task 3: vite define + title stamping + e2e

**Files:**
- Modify: `vite.config.ts`
- Modify: `src/index.ts`
- Create: `e2e/tests/build-marker.spec.ts`

**Interfaces:**
- Consumes: `build-info.json` (Task 1), `getBuildInfo`/`composeTitle` (Task 2).
- Produces: `define.__GITCRAFT_BUILD__` (a JSON-string code literal) in every vite dev/build; `document.title` + native window title carry `composeTitle(getBuildInfo())` from bootstrap.

- [ ] **Step 1: vite define** — read repo-root `build-info.json` when present (`existsSync` + `readFileSync`, utf8); `define: buildInfoJson ? { __GITCRAFT_BUILD__: JSON.stringify(buildInfoJson) } : {}`. Comment: the generator writes the file at prebuild/predev time; injection avoids committed source churn.

- [ ] **Step 2: Title stamping in `src/index.ts`** — after `applyUiTokens()`: `document.title = composeTitle(getBuildInfo())` synchronously; then, only when `(globalThis as Record<string, unknown>).__TAURI_INTERNALS__` is truthy (the codebase's Tauri-runtime marker used across `src/__tests__`), fire-and-forget `import('@tauri-apps/api/window').then(({getCurrentWindow}) => getCurrentWindow().setTitle(title))` with `.catch(() => {})` (the e2e mock warns on unmocked commands but does not fail).

- [ ] **Step 3: Write the e2e spec** `e2e/tests/build-marker.spec.ts` — goto `/`, wait for `ui-shell`, assert `toHaveTitle(/^GitCraft \d+\.\d+\.\d+\+\d+\.g[0-9a-f]+(\.dirty)?( · \d{4}-\d{2}-\d{2} \d{2}:\d{2})?( \(dev\))?$/)`.

- [ ] **Step 4: Restart the dev server** (kill port 1420, fresh `npm.cmd run dev` — predev regenerates the marker; a stale server would serve the old graph) and run the new spec → green.

- [ ] **Step 5: Commit** — `git add vite.config.ts src/index.ts e2e/tests/build-marker.spec.ts` → `feat: stamp the window title with the build marker`

### Task 4: Settings > About row

**Files:**
- Modify: `src/ui/dialogs/ui-settings-dialog.ts` (About section, ~line 2289-2323)
- Create: `src/ui/dialogs/__tests__/ui-settings-dialog-about.test.ts`

**Interfaces:**
- Consumes: `getBuildInfo`, `composeMarker`, `formatBuiltAt` (Task 2).
- Produces: the About version row renders `composeMarker(getBuildInfo())` (replacing the IPC `appVersion` display; the `appVersion` property and its `getAppVersion()` assignment stay untouched), plus a new literal-English line `Built: <formatBuiltAt(builtAt)>` (no new `msg()` key, per the i18n constraint). Update-status UI unchanged.

- [ ] **Step 1: Write the failing unit pin** — follow `ui-settings-dialog-reset.test.ts` (mockInvoke table incl. `get_app_version`, render the dialog, await updateComplete). Assert: `.version-number` text matches `/\+\d+\.g[0-9a-f]+/` (under web-test-runner the fallback marker `0.0.0+0.g0000000` renders — deterministic) and a `.build-time` row exists containing `Built:` and `unknown` (fallback builtAt is null).

- [ ] **Step 2: Run to verify failure** — targeted web-test-runner run fails (no marker/Built row yet).

- [ ] **Step 3: Implement the render change** — compute `const buildInfo = getBuildInfo()` in render; version row uses `composeMarker(buildInfo)`; add `<div class="version-text build-time">Built: ${formatBuiltAt(buildInfo.builtAt)}</div>` under the version text inside `.version-info`.

- [ ] **Step 4: Run to verify pass** — targeted web-test-runner green (new pin + existing settings-dialog suites unaffected).

- [ ] **Step 5: Commit** — `git add src/ui/dialogs/ui-settings-dialog.ts src/ui/dialogs/__tests__/ui-settings-dialog-about.test.ts` → `feat: show the build marker in Settings > About`

### Task 5: Release gate + build + install verification

- [ ] **Step 1: Full gates** — `npm.cmd test` (0 failed), `npm.cmd run typecheck` (0 errors), eslint on all touched files (0), targeted e2e (build-marker, settings-dialog-adjacent, welcome, toolbar), then FULL e2e sweep on a FRESH dev server (kill 1420 first — the lesson of round 18) expecting 1534/1534 (1533 + 1 new).
- [ ] **Step 2: Build chain in order** — `npm.cmd run build` (prebuild regenerates marker; grep `dist/assets` for the marker string) → `cargo build --release` in src-tauri (background, no timeout) → `npx.cmd tauri bundle`.
- [ ] **Step 3: Install + verify** — NSIS `/S` install; installed exe SHA256 must differ from `3A6C9A3C...513B1`; launch the installed exe, read `MainWindowTitle` via Get-Process → must show `GitCraft <version>+<count>.g<sha>` WITHOUT ` (dev)`; close it.
- [ ] **Step 4: Ledger + push** — ASCII ledger entry in `.superpowers/sdd/2026-12-18-p4-ai-streaming/progress.md`; push (pre-approved).