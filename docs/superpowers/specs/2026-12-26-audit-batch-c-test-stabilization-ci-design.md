# Batch C — Test Stabilization + CI Design

Audit: the user-attached GitCraft audit (baseline `e9b19c5`), Batch C item.
Predecessor: `2026-12-22-audit-remediation-design.md` (its section D created the
minimal CI; this batch extends what the current audit says is still missing).
Batch ledger: `.superpowers/sdd/2026-12-25-audit-batch-abcd/progress.md`.

User rulings (2026-12-26, "都按你推荐的"): WS1 = local lock instance (A);
WS2 = migrate output-parsing test spawns to `create_command` (A); WS3 =
compile-check jobs in PR CI + full `tauri:build` bundle job on master only.

## Intent

Three stabilization gaps, all observed this cycle:

1. **The security lock-handoff tests flake under full-suite load.** During
   Batch B, full `cargo test --lib` runs failed intermittently on rotating
   members of `services::security::tests` (`a_test_repo_pins_the_default...`,
   `a_reader_holds_off_a_writer_until_it_drops`,
   `a_reader_share_dropped_under_a_writer...`). Root cause located: the writer
   path in `test_support::with` (`services/security.rs:1065`) waits on
   `state.readers == 0` — the GLOBAL reader count — while every `TestRepo`
   test holds a reader share for its entire lifetime (`test_utils.rs:88`).
   Under a fully parallel suite, a 10-second window with zero live readers is
   rare, so the liveness waits time out. The rotating failure members are the
   signature of load contention, not a specific broken test; both members pass
   standalone, and the flake reproduces in module-filtered runs that load no
   Batch B code. This blocks a trustworthy green gate.
2. **Test code spawns git without the locale pin.** Production git spawns go
   through `create_command` (`utils/command.rs:585`, pins `LC_ALL=C`,
   `GIT_TERMINAL_PROMPT=0`, and under `cfg(test)` isolates git config), and a
   Rust contract enforces that for production sites. The contract deliberately
   excludes `mod tests` — so test-module `Command::new("git")` sites are
   unconstrained. The suite is green on the user's zh-CN machine today, so
   this is a LATENT risk (CI runners, other localized machines), not an active
   break.
3. **CI covers only the static JS side.** `.github/workflows/ci.yml` (from the
   12-22 remediation) runs contracts, typecheck, lint, npm audit. Missing:
   JS unit suite, Rust tests, cargo-audit, build — so the heavy quality
   numbers (3000+ Rust tests, 6900 JS tests) remain ledger-self-attested with
   no enforcement point.

## Goals

- Lock-handoff tests deterministic under full-suite load: they exercise the
  real state machine on an isolated instance, with liveness still verified
  end-to-end (not downgraded to white-box counts).
- Production behavior byte-identical: the global lock instance keeps its exact
  semantics; the gate and all existing lock tests pass unchanged.
- Test spawns that PARSE git's English output run with `LC_ALL=C` via the
  existing factory; status-only spawns stay untouched.
- CI enforces: existing quality job + JS unit + Rust tests + cargo-audit
  (honoring `src-tauri/.cargo/audit.toml`) + compile check; master additionally
  produces a `tauri:build` bundle.
- Order within the batch: WS1 -> WS2 -> WS3. CI lands on green tests; landing
  CI first would gate on flaky tests and go red intermittently.

## Non-goals

- No timeout tuning as the flake fix (batch-ledger rule: fix the isolation,
  not the timeouts). The 300ms "writer must be blocked" assertions stay — they
  are load-robust (blocked is blocked under any contention).
- Extending the bare-site scan contract to test modules (WS2 option B):
  considered, DEFERRED by user ruling — revisit only if the WS2 inventory
  shows drift risk. Recorded here so the deferral is deliberate.
- E2E (playwright) in CI: heavy, separate effort.
- Windows CI for the JS suite: web-test-runner on a windows runner is unproven
  in this repo; ubuntu is the JS platform.
- `credentials.rs:2822` (`detect_credential_manager`) spawns `git
  credential-manager --version` raw in production. Pre-existing, parsed output
  is a version string (locale-insensitive), and the bare-site contract is green
  with it — out of Batch C scope; noted for the record.
- Batch D items (PKCE migration, capability narrowing, etc.).

## Constraints

- The `security-lock` JS contract must stay green: tests that reach the gate
  need the policy lock; the new local-instance handoff tests call no gate
  function, so they need none — but the contract's scanner must not start
  flagging them.
- `PolicyLock` refactor: production entry points (`no_policy`, `offline`,
  `allowlist`, `with`) delegate to the global instance; the existing 60+ lock
  tests are the regression net for unchanged semantics.
- `create_command` is `pub` and already carries the `cfg(test)` git-config
  isolation; tests migrate to it rather than hand-rolling `.env("LC_ALL","C")`
  (reuse ladder rung 1). Its Windows `/dev/null` config values are pre-existing
  behavior already exercised by the green suite — not revisited here.
- cargo-audit is not a bundled dependency: CI installs it (`cargo install
  --locked cargo-audit`); the existing `scripts/cargo-audit-check.mjs` is the
  runner (exits non-zero on unignored findings). Local `npm test` must NOT gain
  a hard dependency on it (the user's machine has no cargo-audit).
- `tauri:build` on a windows runner needs no extra system packages (MSVC toolchain
  is preinstalled); the Linux webkit2gtk dependency chain is avoided entirely
  by running Rust jobs on windows.

## Approaches (decided in conversation)

### WS1 — lock-test isolation

- **A. Local lock instance (CHOSEN).** Parameterize the test_support lock into
  a `PolicyLock` struct: `{ state: Mutex<LockState>, changed: Condvar,
  settings: per-instance store, id }`, with per-instance thread-local slots
  (reader/writer weak refs keyed by instance). The global instance keeps the
  current `global()` settings backing; `no_policy`/`offline`/`allowlist`/`with`
  delegate to it unchanged. Handoff tests build a LOCAL instance, so only their
  own readers/writers exist and handoff is deterministic; `TestRepo` gains an
  additive constructor variant taking a guard from a chosen instance. ~200
  lines; the existing lock tests prove the shared mechanism; production
  semantics untouched.
- B. White-box rewrite (liveness waits -> count/flag assertions via test-only
  accessors). Small and safe, but drops end-to-end liveness coverage — a missed
  notify would become invisible. Rejected: weakens the safety net.
- C. Serialize the handoff tests + retry the liveness waits. Cheapest, but it
  is timeout tuning in disguise (forbidden by the ledger rule) and retries
  mask a true deadlock for 3x its duration. Rejected.

### WS2 — fixed test locale

- **A. Migrate output-parsing test spawns to `create_command` (CHOSEN).**
  Inventory step first: enumerate every `Command::new("git")` inside test
  modules / `*_tests.rs`, classify parse-output vs status-only; migrate the
  parsing ones to the factory (locale + config isolation come free). Status-only
  spawns (e.g. `rev-parse --verify` exit codes) stay.
- B. Extend the scan contract to test modules (every test spawn must pin the
  locale). Permanent guard, more scanner shapes and false-positive surface.
  Deferred by user ruling; recorded above.

#### WS2 inventory outcome (execution, 2026-12-26)

The inventory found **zero output-parsing spawns in test code** — the
migration set is empty, so option A ships as a documented no-op:

| Site | Command | Classification |
|---|---|---|
| commands/bisect.rs:1213 | worktree add --detach | status-only (stderr only in the failure message) |
| commands/gpg.rs:1063 | commit -S | status-only |
| commands/repository.rs:1309 | rev-parse --verify (stdout null) | status-only |
| commands/repository.rs:1327 | hash-object --stdin (stdout null) | status-only (pipe fixture) |
| commands/repository.rs:1455 | rev-parse HEAD (stdout null) | status-only |
| commands/repository.rs:2219 | submodule add | status-only |
| commands/repository.rs:2235 | commit | status-only |
| commands/tags.rs:1151 | config write | output unused |
| commands/worktree.rs:325 | worktree add -b | status-only |
| commands/remote/remote_tests.rs:2951, 2969, 3031 | rev-parse / hash-object fixture | status-only |
| utils/command.rs:2283, 2317, 2333, 2362 | (scanner's own tests) | env inspection, no spawn |
| src-tauri/tests/* | — | no git spawns |
| test_utils.rs | — | git2 (locale-immune); "sh" fixture only |

Why the risk is latent, not active: production git spawns are pinned by
`create_command` (`LC_ALL=C` + `GIT_TERMINAL_PROMPT=0` + cfg(test) config
isolation) and contract-enforced; `TestRepo` builds with git2, never a spawn;
the JS suite runs in Chromium (en-US default). The residual risk — a future
test spawn that parses git's English output — is covered only by the deferred
option-B contract extension; the deferral now rests on this evidence rather
than on cost alone.

### WS3 — CI additions

- **Jobs (CHOSEN shape):**
  - `quality` (ubuntu, existing): contracts, typecheck, lint, npm audit.
  - `js-unit` (ubuntu, new): `npx web-test-runner` with the playwright chromium
    launcher the suite already uses (install step: `npx playwright install
    chromium --with-deps` or the runner image's chromium; detail settled in the
    plan).
  - `rust` (windows, new): `cargo test --lib --tests` + `node scripts/cargo-audit-check.mjs`
    (after `cargo install --locked cargo-audit`) + `cargo check`. Windows chosen
    because Tauri compiles on Linux only with libwebkit2gtk-4.1 and friends
    (apt ~3 min + maintenance), while the windows runner needs no extra packages
    and is the platform the suite is proven on. Builder-check call (mine, marked):
    `--tests` is included deliberately — `src-tauri/tests/` carries 13
    integration tests the `--lib` gate never ran in CI (cherry_pick_timestamp:
    6, csp_policy: 4 — "the only automated guard" for the Tauri CSP,
    windows_manifest: 3 — pins the build.rs manifest mechanism). They are green
    on Windows in under a second and windows-runner-compatible (builder-verified);
    excluding them would leave the CSP guard with zero enforcement point, which
    is the gap this batch exists to close. The LOCAL gate stays `--lib` (fast
    iteration); CI is the enforcement layer.
  - `bundle` (windows, master-push only): `npm run tauri:build` — full package,
    ~10-15 min; PRs get the compile check only.
- Caching: rust build cache (Swatinem/rust-cache or actions/cache on target) so
  the rust job is not a full rebuild every push.

## What the builder settles (plan phase)

- `PolicyLock` struct shape: thread-local slot keying (per-instance
  `HashMap<InstanceId, Slot>` vs a small fixed array), and whether `ReaderShare`/
  `WriterHold` carry an `Arc<PolicyLock>`.
- `TestRepo` guard-variant API (name, whether the guard replaces or supplements
  the built-in `no_policy()`).
- WS2 inventory output: the exact parse-vs-status classification per site.
- CI details: chromium launcher wiring, rust cache action choice, cargo-audit
  install step, concurrency groups.
- Commit split: one atomic commit per workstream step, conventional messages,
  spec + ledger updates alongside (batch convention).

## Acceptance

- Full `cargo test --lib` runs clean three times consecutively with zero
  failures (the lock-handoff tests are deterministic by construction, not by
  luck). `cargo test --lib --tests` also green (the CI command, run locally
  once before the batch closes).
- Builder-check scope confirmation (recorded): the WS1 migration set is exactly
  the three named handoff tests — the builder verified they are precisely the
  bounded-`readers == 0` wait class; every other lock-guard acquisition in the
  crate is unbounded (can wait, cannot fail), and
  `readers_share_the_lock_with_each_other` waits on `writer == false` with a
  margin that has never flaked. The 3-consecutive-clean-runs acceptance is the
  safety net if that read is wrong.
- `npm test` green (contracts incl. security-lock + the new local-instance
  tests not flagging it).
- typecheck / lint: 0.
- CI workflow files parse and the windows job's steps match the local gate
  commands plus the `--tests` integration step (the workflow is exercised by
  the next push to master).
- Push per batch; no tag.