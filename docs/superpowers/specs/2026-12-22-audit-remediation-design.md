# GitCraft Audit Remediation — Design

Date: 2026-12-22
Status: approved (2026-12-22)
Scope: the concrete findings of the 2026-12-22 project audit (`.planning/2026-12-22-gitcraft-audit/AUDIT-REPORT.md`) — the process gap (zero CI), four medium-severity hardening gaps, dependency hygiene, and the one i18n completeness gap (the Bitbucket dialog missed by v0.4.0). The audit's medium-term structural refactors are explicitly out of scope.

## Intent & why

The audit found no standalone high-severity vulnerability and rates the security posture above typical Tauri apps, but it surfaced one process gap (no CI — every quality number is ledger-self-attested with no enforcement point), several medium-severity hardening gaps, and — found by the audit and re-verified here — a real i18n completeness gap: `ui-bitbucket-dialog.ts` (2,187 lines) ships with zero `msg()` calls and hardcoded English strings, so v0.4.0's "full coverage" is not actually full. The 84/84 coverage contract did not catch it because it validates locale completeness, not "was this file ever migrated". The user wants the concrete findings fixed in audit-priority order ("按审计优先级全部修" → "先就这范围做吧"), one atomic commit per fix.

## Goals

- Close the audit's medium-severity findings and the process gap (minimal CI).
- Complete i18n coverage (Bitbucket dialog) and plug the coverage-contract blind spot that let the gap slip through.
- Every fix: atomic commit, follows existing patterns, passes the project's test gates (unit / contract / tsc / eslint / e2e).

## Non-goals

- The audit's medium-term structural refactors, excluded by the user: splitting the ~6.9k-line `ui-shell` god component, de-duplicating the 4 PR dialogs' parallel IPC, moving MCP tokens into the keyring, extending `branchNameProblem` to global ref validation. Separate efforts.
- No new features beyond remediation.

## Constraints

- Atomic commits with explicit paths; English conventional-commit messages.
- Do NOT commit the two pre-existing untracked docs (`docs/ARCHITECTURE.md`, `docs/superpowers/specs/2026-12-15-followup-cleanup-design.md`).
- Rust changes keep the load-bearing build order (vite before cargo — Tauri embeds `frontendDist` at compile time).
- Preserve existing gates; the full e2e sweep + 3-step build + NSIS install + SHA256 remain the pre-push bar for any pushed batch.

## Approach (per fix, in commit order)

### A. Dependency hygiene (npm audit) — lands before CI so the gate has something green to gate

- Bump `overrides` `ws@^7.0.0` → `^7.5.14` (the advisory requires ≥7.5.14); `npm audit fix` for cross-spawn (critical) and other auto-fixable dev-chain vulns.
- Decision: touch only auto-fixable dev-chain deps. The audit confirmed all 21 findings are dev-only (not in runtime artifacts).
- Acceptance: `npm audit --audit-level=high` shows no high/critical.

### B. git config dangerous-key blacklist

- `src-tauri/src/commands/config.rs` `set_git_config` / `set_alias`: reject dangerous keys before invoking `git config`.
- Blacklist (the audit's list + the obvious shell-exec vectors): `core.pager`, `core.editor`, `core.fsmonitor`, `core.sshCommand`, `core.gitProxy`, `core.askpass`, `gpg.program`, `credential.helper` and `credential.<*>.helper`, and any `alias.*` whose value starts with `!`.
- Decision: exact key match + alias-value `!` prefix check; a hit returns a clear error (never silent).
- Tests: Rust unit tests (each dangerous key rejected, safe keys allowed).

### C. External-link protocol whitelist + capability scope

- `src/utils/external-link.ts`: parse the URL, allow only `http:`/`https:`; reject everything else (log, no `window.open` fallback).
- `src-tauri/capabilities/default.json`: scope `shell:allow-open` to `https://**` + `http://**`.
- Decision: include `http` for local-dev parity; production links are https.
- Tests: unit (http/https pass; `ms-msdt:` / `file:` / etc. rejected); update affected e2e.

### D. Minimal CI (GitHub Actions)

- New `.github/workflows/ci.yml`: on push/PR to master run `test:contract`, `tsc --noEmit`, eslint (`--max-warnings=0`), `npm audit --audit-level=high` (gate).
- Decision: the audit's "minimal" set — no unit/e2e in CI for now (the contract already pins the key protections; the unit suite is heavy). The npm-audit gate is green after A.
- Assumes GitHub Actions is available on the repo (it is hosted on GitHub).

### E. zip exemption re-check + cargo-audit + cleanup + version alignment

- zip: the lock actually resolves zip=9.0.0 (<9.0.5) and candle-core is absent from the lock. Decision: keep the 8 RUSTSEC exemptions (`extract()` is unreachable; updater bundles are signature-verified) but **correct the stale `audit.toml` comment** to the real provenance (zip 9.0.0 via tauri-plugin-updater).
- cargo-audit: not installed. Decision: add it to the pre-release checklist (docs) + a runnable script; do not force a local install.
- `test-results/`: 19 stale failure dirs from 2026-12-19 (all died on `page.goto: invalid URL`, a bad dev-server, not a product regression). Decision: delete.
- Version numbers: the three 0.1.0 manifests are by design (the build marker uses the commit count). Decision: do NOT bump manifests; **update the README** to explain the tagging scheme + the current tag (v0.4.0), removing the misleading "v0.3.0" claim.
- playwright trio mismatch (override 1.64.1 / @playwright/test 1.65.1 / core 1.65.2). Decision: align to 1.65.2; verify e2e.

### F. Bitbucket dialog i18n + contract blind spot

- `src/ui/dialogs/ui-bitbucket-dialog.ts`: migrate every user-facing string to `msg()` following the established pattern; re-extract XLIFF, translate the new units (es/fr/zh), rebuild bundles.
- Contract blind spot: `scripts/i18n-coverage.mjs` checks locale completeness but not "file with user-facing strings but zero `msg()`". Decision: add a detection that flags `src/ui/**` files containing html-template text with no `msg` import, using a conservative heuristic + an exceptions list to avoid false positives; the exact mechanism is refined in the plan.
- Tests: Bitbucket dialog unit tests updated; a test for the blind-spot check.

## Commit plan

Six atomic commits (A→F) + one commit for this design doc. A (deps) precedes D (CI) so the audit gate is green from the start; B/C are independent security guardrails; E is independent cleanup; F (the largest) lands last.

## Left to the plan (writing-plans)

- Exact blacklist key table + matching implementation.
- The blind-spot detection heuristic (false-positive-safe) + exceptions list.
- CI workflow details (node version, caching, triggers).
- Per-commit file lists + tests.