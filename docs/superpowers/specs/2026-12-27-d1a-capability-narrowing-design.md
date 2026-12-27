# Capability narrowing (batch D1 / audit defense-in-depth, sub-item D1a)

Date: 2026-12-27
Status: pending-approval
Batch: D, item D1 (capability narrowing), sub-item 1 of 4 (D1a-d).
Baseline: master 2fda776 (D5 shipped).

## Intent and why

Audit medium finding #3: defense-in-depth exposure -- an XSS in the webview
has user-level code execution as its radius (541 IPC commands + fs scope
`$HOME/**` + PTY spawn + `cmd /C` + renderer-readable plaintext tokens).
The user approved splitting D1 into four independent sub-items, each with
its own brainstorm -> spec -> plan -> implement -> push cycle, in this
order: **D1a** capability/conf narrowing -> **D1b** renderer token policy
-> **D1c** execution-surface gating (PTY / custom_actions / open_terminal)
-> **D1d** IPC command-surface narrowing (dedicated regression plan).

D1a is the capability-file + tauri.conf hygiene layer: strip every grant
the webview demonstrably does not use, so a compromised webview touches
less. Every removal below was verified zero-reference across src + e2e +
scripts. D1a also closes the capability-scope remainder of audit medium
finding #2: Tauri v2's shell scope is command-based (verified against the
repo's generated `src-tauri/gen/schemas/acl-manifests.json`: a ShellScopeEntry
is `cmd`/`name`/`args`/`sidecar` -- there is no URL field), so a URL protocol
allowlist CANNOT be expressed as a capability. That control already lives at
the correct layers: the frontend protocol whitelist (`68ead05`,
external-link.ts) and the server-side OAuth authorize-URL validation (batch
B, `c136706`). `shell:allow-open` stays as-is; the conclusion is documented
so nobody re-chases it.

## Goals

- Remove the five fs permissions the webview never calls:
  `fs:allow-exists`, `fs:allow-mkdir`, `fs:allow-remove`, `fs:allow-rename`,
  `fs:allow-copy-file`. The only fs consumer in the entire repo is
  `ui-workspace-manager-dialog.ts` (`readTextFile`/`writeTextFile` for
  workspace import/export).
- Remove `deep-link:allow-register` (no frontend caller; `deep-link:default`
  grants only `allow-get-current`, so this is a real standalone grant, not a
  redundant echo). Also remove the redundant `deep-link:allow-get-current`
  entry (`default` already grants it; zero functional change) -- controller
  call, hygiene.
- Disable `withGlobalTauri` in `tauri.conf.json` (zero `__TAURI__` references
  in src/e2e; the frontend uses ES module imports of `@tauri-apps/*`).
- Pin the narrowed state with a contract test so it cannot silently regress.
- Document in the capability description: (a) the shell-scope fact above;
  (b) `fs:scope $HOME/**` is required because workspace export/import lets
  the user pick any path via the native dialog.

## Non-goals

- **No `fs:scope` narrowing** (approach B, rejected): workspace export lets
  the user choose any path (Documents, Desktop, another drive); narrowing to
  app dirs would break that real feature.
- No `core:default` composition change (window-API usage inventory is a
  larger surface; not pulled into D1).
- No shell permission replacement or `shell:deny-open` (the permission is
  used by external-link.ts and oauth.service.ts).
- Dialog (all five) and notification permissions are used -- untouched.
- D1b token policy, D1c execution gating, D1d IPC surface: separate sub-items.

## Constraints

- Atomic commits, English conventional-commit messages, explicit `git add`
  paths.
- Gates stay green: `cargo test --lib --tests`, `npm test` (contracts +
  unit), `npm run typecheck`, `npm run lint`; plus a frontend build before
  any cargo step (Tauri embeds `frontendDist` at compile time).
- Tauri v2 facts verified against the repo's generated schemas
  (`gen/schemas/acl-manifests.json`): shell scope is command-based;
  `fs:scope` is a valid scope identifier; `deep-link:default` =
  `allow-get-current`; `test:contract` is an explicit file list in
  `package.json`.

## Approaches considered

- **A. Dead-permission removal + `withGlobalTauri` off + contract pin +
  documentation (CHOSEN).** Low risk: every removal verified zero-reference;
  the contract pin plus the workspace e2e guard the result.
- B. A + narrow `fs:scope` to app dirs -- REJECTED: breaks workspace
  export/import to user-chosen paths.
- C. Documentation only -- REJECTED: forgoes the actual narrowing; D1a would
  have no point.

## The how (builder calls)

- `src-tauri/capabilities/default.json`: drop the five fs permission strings
  and the two deep-link entries (`allow-register`, redundant
  `allow-get-current`); extend the description note with the shell-scope
  fact and the fs:scope rationale.
- `src-tauri/tauri.conf.json`: set `"withGlobalTauri": false` (explicit, so
  the audited state is self-documenting; JSON takes no comments).
- New contract test `scripts/capability-scope.test.mjs` (node --test, same
  harness as `no-bare-reqwest-clients.test.mjs`): parse the capability file
  and tauri.conf; assert the five fs permissions and `allow-register` are
  ABSENT and `withGlobalTauri` is not `true`; assert `fs:allow-read-text-file`,
  `fs:allow-write-text-file`, `shell:allow-open`, `core:default` are PRESENT
  (guards against over-narrowing). Add the file to the `test:contract` list.
- Verification: frontend build, then cargo build/check (proves
  `withGlobalTauri` off compiles), full gates, and targeted e2e (workspace-
  manager + oauth). Correction (plan Step 6.7): e2e runs in plain Chromium
  against the vite dev server with tauri-mock fixtures -- it guards app
  logic but cannot exercise real Tauri-runtime capability enforcement;
  runtime verification is a user smoke (`npm run tauri:dev`: app start +
  workspace export/import round-trip), governed by the fallback ruling
  below.
- Fallback ruling (pre-authorized): if turning `withGlobalTauri` off breaks
  anything the e2e/gates do not cover (e.g. an internal Tauri dependency),
  keep it `true`, record the fallback in the ledger and report, and point
  the contract assertion at the retained state instead. Controller rules if
  it happens.

## What's left to the builder

- Exact contract-test rules and the workspace-manager e2e spec selection.
- The fallback ruling if `withGlobalTauri` verification fails.
- Commit shape: this spec commits separately; the implementation (capability
  + conf + contract test) is one atomic security commit.