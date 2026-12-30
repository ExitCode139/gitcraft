# Execution-surface gating (batch D1 / audit defense-in-depth, sub-item D1c)

Date: 2026-12-29
Status: pending-approval (rev 1: builder check absorbed --
`.superpowers/sdd/2026-12-29-d1c-execution-surface-gating/builder-check.md`,
verdict ready-with-edits; every edit below is the absorbed result)
Batch: D, item D1 (capability narrowing), sub-item 3 of 4 (D1a-D1d).
Baseline: master b5fadcd (D1b shipped + advisory bump + CI ceiling).

## Intent and why

Audit medium finding #3: defense-in-depth exposure -- an XSS in the webview
has user-level code execution as its radius (541 IPC commands + fs scope
`$HOME/**` + PTY spawn + `cmd /C` + renderer-readable plaintext tokens).
D1a took the capability/conf layer; D1b took the tokens. D1c takes the three
execution surfaces the audit names:

1. **PTY spawn** -- `pty_spawn` (`commands/pty.rs:33-44` over
   `services/pty.rs::PtyRegistry::spawn` `:176-303`, portable-pty 0.9,
   home-grown, not the plugin). `PtySpawnOptions.command: Option<Vec<String>>`
   execs a CALLER-SUPPLIED program verbatim (`services/pty.rs:189-194`); with
   `None` it execs the default login shell (`:200`). A compromised webview
   already has an arbitrary-program primitive through this field.
2. **custom_actions** -- `run_custom_action` (`commands/custom_actions.rs:218-298`)
   runs a persisted action through `cmd /C` (Win) / `sh -c` (POSIX). Existing
   mitigations are real: the id must match a persisted action, `$REPO`/
   `$BRANCH` substitution is quoted/reject-listed, and an INFO audit log
   records the resolved command. The per-action `confirmBeforeRun` flag is
   honored at exactly one frontend call site (`palette-commands.ts:803-806`;
   `:807` is the sole `runCustomAction` caller -- builder check verified zero
   bypasses on all three surfaces).
3. **open_terminal** -- `commands/terminal.rs:10-75`: a FIXED command string
   per platform; the path flows only into `current_dir`/argv. No injection
   vector; the exposure is that any of five UI sites (directly or via the
   service) spawns an external terminal ungated.

Recon (`.superpowers/sdd/2026-12-29-d1c-execution-surface-gating/recon.md`)
settled the facts; the user approved approach **B** (narrowing + execution
gate, default off) with the dead-field cleanup on 2026-12-29.

The honest threat framing (spec-level, so a reviewer does not re-derive it):
a frontend confirm gate does NOT stop a webview attacker -- the attacker
invokes the command directly. The gate is the same class as the existing
`confirmNetworkOps` prompt: frontend-only, user-facing friction and awareness
for the misuse/misconfiguration story (a hostile repo's action file, a
tricked user, an over-broad future caller). The XSS-radius reduction that
actually holds is the NARROWING: the arbitrary-program primitive in
`pty_spawn` dies, the dead action fields stop advertising shell plumbing, and
the contract pins keep both dead.

## Goals

- **Narrow (unconditional, no toggle):**
  - Delete `PtySpawnOptions.command` end-to-end: Rust struct
    (`services/pty.rs:67-69`), the explicit-program branch
    (`services/pty.rs:189-201` -- the `Some([program, args..])` arm and the
    `Some(_)` empty error arm collapse into the unconditional
    `CommandBuilder::new_default_prog()`; the program-name match at `:220-223`
    simplifies to `cmd.get_shell()` unconditionally), and the frontend
    plumbing (`terminal.service.ts:69-70,242`). Zero PRODUCTION callers pass
    it (panel `:252-255` cwd only, start-agent `:203-208` cwd+env, e2e never
    asserts it) -- but the removal has a real test blast radius the plan must
    carry (builder check, Missed facts 1-2):
    - **8 Rust tests in `services/pty.rs`** are built on the field via the
      `opts()` helper (`:417-425`): `runs_command_in_cwd_and_reports_exit`,
      `write_reaches_the_process`, `resize_is_visible_to_the_process`,
      `kill_terminates_and_reports_exit_once`, `env_reaches_the_process_
      without_shell_quoting`, `rejects_invalid_env_names` need a
      default-shell rework (shell-agnostic commands + `#[cfg(unix)]` gates
      where the assertion is POSIX-only -- strategy (a)+(b) mix, final shape
      in the plan; `rejects_invalid_env_names` fires before `openpty`, so it
      needs no rework beyond opts); `rejects_missing_cwd_and_empty_command`
      loses its empty-command half (`:528-531`), keeps the missing-cwd half;
      `missing_program_reports_an_error_not_a_hang` (`:534-547`) is
      branch-exclusive and dies; `payloads_serialize_camel_case`
      (`:599-622`) drops the `command.is_none()` assertion (`:620`).
    - `terminal-session.service.test.ts:116-120` ("passes an explicit command
      through") -- repurpose as the runtime pin that the payload carries NO
      `command` key.
    - `custom-actions.service.test.ts:33-35,95,107` (`makeAction()` builds the
      dead fields; one assertion reads `showInToolbar`).
    - `custom_actions.rs:596-597` (serialization test asserts the dead keys
      in the JSON output) alongside the fixtures at `:312,589`.
    No dead imports: `CommandBuilder` survives via `new_default_prog()`.
  - Delete the three dead `CustomAction` fields (`shortcut`,
    `show_in_toolbar`, `open_in_terminal`) from the Rust struct
    (`custom_actions.rs:19-21`), the TS interface
    (`ai-workspace.ts:232-242`), the palette writer
    (`palette-commands.ts:735-740`), and the Rust fixtures + serialization
    assertions above. No Rust or e2e reader exists (recon OQ3). Storage
    compatibility VERIFIED (builder check): no `deny_unknown_fields` anywhere
    in `src-tauri/src`, so old `custom_actions.json` files with the extra
    keys deserialize; the save path self-heals the disk.
  - Fix the stale "repository tab context menu" claims in BOTH
    `open-location.service.ts:1-15` and `palette-commands.ts:884-887` (the
    menu is gone; palette is the only importer of `openRepositoryIn*` --
    recon OQ2 settled), plus the two PTY doc comments that describe the
    explicit-program path: `services/pty.rs:3-5` header and `:83`
    `PtySessionInfo.program`, and `commands/pty.rs:31-32`.
- **Gate (toggle, default off, `confirmNetworkOps` shape):**
  - New settings field `executionGate` (default `false`), persisted in
    localStorage like its siblings. Mirror list (builder check, exhaustive):
    `settings.store.ts` four sites (interface field, setter signature,
    `defaultSettings`, setter impl -- persistence is automatic via the v8
    shallow-merge persist; a NEW key with a safe fresh default needs **no
    migration and no version bump**); `ui-settings-dialog.ts` four sites
    (`@state` copy :466-pattern, `loadSettings()` :752, `handleToggle` case
    :1208-1211, a `renderToggleRow` after the network row in the section at
    :1914-1946). NOT part of `SecuritySettings`/`SecurityState` and NOT
    event-synced -- `confirmNetworkOps` is never pushed either (the dialog's
    only `emitSecuritySettings` call is :628); the confirm prompt is
    frontend-only. Chokepoints read `settingsStore.getState().executionGate`
    at call time (the `shared.ts:433` pattern -- no subscription; this is
    also what keeps every existing default-off suite green).
  - New toggle "Confirm Command Execution" in Settings > Security, under
    "Confirm Network Operations".
  - Three frontend chokepoints, each covering every call site of its surface
    (completeness verified by grep, builder check -- zero bypasses):
    - `createTerminalSession` (`terminal.service.ts:193-282`) -- covers the
      panel auto-spawn, the "+" and empty-state buttons, the Ctrl+`/palette
      paths (the panel's `creating` guard collapses openNewTerminal +
      auto-spawn into exactly ONE prompt), and the start-agent dialog. The
      prompt runs at the TOP of the function, before `startTerminalEvents`
      and crucially before `sessions.push` (:229) -- a declined spawn must
      not leave a phantom tab or an undisposed xterm.
    - `gitService.openTerminal` wrapper (`ai-workspace.ts:15-19`) -- covers
      the palette (via open-location.service), the output panel, worktree
      dialog, and agent-sessions dialog in one edit.
    - The palette `run-custom-action` site (`palette-commands.ts:780-815`) --
      the only caller; prompt when `executionGate || action.confirmBeforeRun`
      (one dialog when both are on). **Reuse the existing template verbatim**
      (`palette-commands.ts:804`, already translated in all three xlf --
      `es.xlf:326`); re-wording it detaches three translations and trips
      `i18n-coverage` until retranslation.
  - Prompt helper: `confirmCommandExecution(message): Promise<boolean>` in
    `dialog.service.ts` next to `showConfirm` (:124-144) -- three callers
    exist day one, and dialog.service is the shared home for confirm
    primitives. Copy: title `msg('Command Execution')`; terminal `msg('Allow
    a new terminal to spawn?')`; external terminal `msg('Open this repository
    in an external terminal?')`; action = the existing template. Decline =
    silent (no invoke, no toast -- the declined-network-op precedent).
    Auto-spawn PROMPTS like every other trigger (parity beats an exception
    channel; cost is bounded -- `autoStarted` makes it at most one prompt per
    repository per panel mount).
  - i18n mechanics: new `msg()` strings -> `npm run localize:extract` writes
    all three xlf (es/fr/zh; ids are content hashes -- nothing to name) ->
    fill `<target>` -> `npm run localize:build` -> `i18n-coverage` green.
    New strings: toggle name, toggle description, the `Command Execution`
    title, and the two prompt messages.
- **Pins:** new contract test `scripts/execution-surface.test.mjs` (node
  --test, same harness as `capability-scope.test.mjs`) asserting: no
  `command` field on `PtySpawnOptions`, no `options.command` in
  terminal.service, no dead CustomAction fields in the Rust struct or the TS
  interface, and presence guards (pty_spawn/open_terminal/run_custom_action
  still registered; `executionGate` field exists in the store). Wired into
  `test:contract`.

## Non-goals

- **No Rust-side consent registry** (approach C, rejected): a session-scoped
  `ExecutionConsentRequired` error + grant IPC adds an error code and an
  IPC the attacker can call directly anyway; the network-gate precedent
  keeps the confirm frontend-only.
- **No SecurityState/security.rs change**: `executionGate` is not synced to
  the Rust mirror (same treatment as `confirmNetworkOps`). If a future item
  wants a Rust backstop for execution, that is its own cycle.
- **No gate on `pty_write`/`pty_resize`/`pty_kill`**: they act on existing
  sessions; no new process spawns (the change-feed feedback path types into
  a running session ungated, by design).
- **No gate on `open_file_manager` / `open_in_editor`**: same argv shape as
  open_terminal but neither spawns a shell; noted, not gated (the audit
  names open_terminal only).
- **No allowlist of action commands**: `run_custom_action`'s persisted-id
  match + audit log stay as they are.
- **No gate on the rest of the process-spawning class**: `commands/file.rs`
  `open_in_configured_editor`/`open_in_default_app` and the diff/merge tool
  launchers share open_terminal's argv/no-shell shape. The audit names
  open_terminal only; the rest is documented here so a future reader does
  not re-derive why they are ungated.
- **No gate-set churn to verify**: `open_terminal`/`run_custom_action` sit in
  network-gate-coverage's "no-network-gate" set and D1c adds no Rust command
  or network gate, so the partition is unchanged (builder check);
  security-lock derives from `security.rs` alone, also unchanged (approach
  C's Rust backstop would have touched it -- one more reason the non-goal
  above is load-bearing).
- D1d IPC surface, D6 error codes: separate sub-items.

## Constraints

- Atomic commits, English conventional-commit messages, explicit `git add`
  paths; commit-message files via `git commit -F`.
- Gates green at every boundary: `npm test` (contract + unit; baseline
  6886 + 98), `npm run typecheck`, `npm run lint`, `npm run build`,
  `cargo test --lib --tests` (baseline 3061 lib + 13 integration) with a
  frontend build before any cargo step.
- i18n: new user-visible strings go through `msg()` with xlf entries; the
  i18n-coverage contract test must stay green.
- Serde backward compatibility for `custom_actions.json` (unknown fields
  ignored -- verified, not assumed).
- e2e: warm vite dev server on :1420 for runs (cold transform = phantom
  `page.goto` timeouts, D1b R28).

## Approaches considered

- **A. Rust hardening only** -- delete the `command[]` pass-through + pins +
  document the three surfaces. Rejected as the full answer: shrinks the XSS
  radius but adds no gate; the audit finding names execution surfaces, and
  the user-visible "Confirm Command Execution" toggle is the parity answer
  with `confirmNetworkOps`. (A survives INSIDE B as the narrowing step.)
- **B. Narrowing + frontend execution gate (CHOSEN).** The narrowing dies
  the arbitrary-program primitive unconditionally; the toggle adds the
  confirm layer with three chokepoint edits and zero Rust changes.
- **C. B + Rust consent registry** -- `ExecutionConsentRequired` + grant IPC
  + session-scoped consent in Rust. Rejected: more machinery, one more
  error code (D6 territory), and the grant IPC is itself attacker-callable;
  the testability gain does not justify the surface.

## The how (builder calls)

- Part 1 (narrowing): `services/pty.rs` (struct + spawn path + its 8 tests +
  the two doc comments), `commands/pty.rs` (doc comment),
  `terminal.service.ts` (options type + invoke payload),
  `custom_actions.rs` (struct + fixtures + serialization assertions),
  `ai-workspace.ts` (interface), `palette-commands.ts` (writer + the stale
  :884-887 comment), `open-location.service.ts` (header), the three test
  files named above, new `scripts/execution-surface.test.mjs` +
  `package.json` test:contract entry.
- Part 2 (gate): `settings.store.ts` (four sites), `ui-settings-dialog.ts`
  (four sites + the two mirrored settings tests), i18n (extract -> targets
  -> build), `dialog.service.ts` (helper), `terminal.service.ts`
  (chokepoint, prompt before `sessions.push`), `ai-workspace.ts`
  (openTerminal chokepoint), `palette-commands.ts` (fold-in).
- e2e: extend `terminal-panel.spec.ts` (gate on: confirm appears, decline
  skips spawn -- seed via `window.__GITCRAFT_STORES__.settingsStore`
  `.setState({ executionGate: true })`, the in-repo precedent
  `mcp-external-servers.spec.ts:99-101`; decline via the
  `plugin:dialog|confirm`/`message` mock routing in `test-helpers.ts`) and a
  NEW `e2e/tests/custom-actions.spec.ts` (none exists -- the 2x2 matrix:
  gate off + plain = 0 dialogs, gate off + confirmBeforeRun = 1, gate on +
  plain = 1, gate on + both = 1). Optional: one gate-on open_terminal case
  in `command-palette.spec.ts`. Also pin the one-prompt property of the
  openNewTerminal + auto-spawn race.
- Commit shape: Part 1 and Part 2 are separate atomic commits; the spec
  commits first (docs commit), like D1b's d87820a.

## What's left to the builder

All four spec-level open questions are settled by the builder check
(recommendations, adopted): prompt wording + helper home (dialog.service.ts,
action template reused verbatim), auto-spawn prompts (parity, bounded by
`autoStarted`), e2e selection (terminal-panel extension + new
custom-actions.spec.ts matrix + optional command-palette case), xlf naming
(content hashes -- mechanical extract/translate/build). Remaining for the
plan: the PTY default-shell test-rework shapes per test (strategy (a)+(b)),
and verifying what `new_default_prog()` resolves to per platform before
writing `info.program` assertions.