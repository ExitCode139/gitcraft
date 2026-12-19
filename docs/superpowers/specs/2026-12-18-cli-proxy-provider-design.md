# CLI Proxy AI Providers — Design (P4)

Date: 2026-12-18 · Status: approved via "继续做 CLI 代理" (DESIGN.md §5 spec, wave plan pre-agreed)

## Intent

Tower 16's signature feature, and GitCraft's differentiator (DESIGN.md §5/§7.7):
drive the coding CLIs the user already has logged in — `claude -p`,
`codex exec`, `gemini -p` — as AI providers. Zero API keys, zero extra cost,
no packaged model. The commit box, AI explain drawer and review flows then
work out-of-the-box for anyone with any of these CLIs installed.

Security posture is deliberately STRICTER than Tower (DESIGN.md §5):
read-only, no MCP, non-elevated, and Gemini never gets `--yolo`.

## Goals / Non-goals

- Goals: three new provider types (install-detected, login-reusing) usable
  everywhere `AiProvider` is used (commit message, explain, review, conflict
  suggestion); offline-mode gating identical to cloud providers; fully
  unit-testable WITHOUT the CLIs installed (this machine has none).
- Non-goals: Aider (not in the agreed trio); true token-level CLI streaming;
  per-CLI model picking (the CLI's own login default answers); repo-cwd
  execution (see "cwd" below).

## Approaches considered

1. **Three enum variants + `CliRunner` seam (chosen).** Each CLI is a first
   class `AiProviderType`; process spawning sits behind a small trait so tests
   inject a fake. Fits the existing provider architecture (trait + registry +
   Settings rendering are generic), keeps the security posture per-CLI and
   data-driven.
2. One generic `CliProxy` variant with a configurable command string — rejected:
   the command line becomes a user-editable process-spawn vector, the security
   posture (read-only flags, no --yolo) can no longer be guaranteed per CLI,
   and Settings/picker lose meaningful names.
3. Frontend-only spawn via a Tauri shell plugin — rejected: no shell plugin in
   this app, and provider logic belongs next to the other providers.

## Design (the how — my calls)

### Provider types

`AiProviderType` gains `ClaudeCli` / `CodexCli` / `GeminiCli` (serde wire
`claude_cli` / `codex_cli` / `gemini_cli`), appended to `all()` AFTER the
existing six so the availability scan still prefers configured API/local
providers and only falls back to a CLI when nothing else is reachable.

- Display names: "Claude Code CLI", "Codex CLI", "Gemini CLI" (naming matches
  `commands/agent_sessions.rs`).
- `requires_api_key` = false — the CLI's own login is the credential.
- `default_endpoint` = the vendor API URL (`api.anthropic.com`,
  `api.openai.com`, `generativelanguage.googleapis.com`). The CLI talks to the
  vendor cloud through that login, so offline mode and the remote allowlist
  must gate it exactly like a cloud provider. TS mirrors this in every
  exhaustive map (typecheck enforces) and joins `CLOUD_PROVIDERS` for Settings
  grouping + refusal wording; `ai-network-gate.test.ts` covers the three.

### Availability

`is_available` = the binary exists on `PATH` (pure-function lookup over the
`PATH`/`PATHEXT` env, no spawn, no network — fast enough to probe on every
`get_providers_info`). Login state is NOT probed: a logged-out CLI surfaces as
a generation error naming the CLI, which is honest and avoids fragile
version-specific "am I logged in" invocations. Settings' Test button works
unchanged (`test_provider` → `is_available` = install check).

### Invocation (verified against current CLI docs, Dec 2026)

Instruction as the LAST argument (single line, quote-free — see Windows below),
the staged diff written to the child's STDIN (no length or quoting limits;
`MAX_DIFF_BYTES` is 12 KB anyway):

- `claude -p --output-format text <instruction>` — piped stdin is the context
  (documented `cat file | claude -p "query"` pattern). Since v2.1.302 a `-p`
  run with no permission mode starts in Manual mode: anything needing approval
  is denied → read-only text generation by default.
- `codex exec --sandbox read-only --skip-git-repo-check <instruction>` —
  prompt-plus-stdin (argument = instruction, piped stdin = context). The
  explicit `--sandbox read-only` matters: sources show the default can become
  workspace-write in a trusted project. `--skip-git-repo-check` because we run
  outside a repo (temp cwd). Untrusted dir ⇒ project config/MCP disabled by
  default (matches the no-MCP posture). stdout carries only the final message.
- `gemini -p --skip-trust <instruction>` — stdin is prepended before the `-p`
  text (documented). Headless runs deny anything that would ask for approval
  (write_file has a deny rule) → read-only. NO `--yolo` (DESIGN.md's
  "超越点"). `--skip-trust` avoids the headless untrusted-folder refusal (exit
  55) for the neutral cwd.

`CLI_COMMIT_INSTRUCTION` is a dedicated single-line, quote-free variant of
`COMMIT_MESSAGE_PROMPT` ("reply with the commit message only, no fences").
It must be quote-free and newline-free because on Windows the spawn goes
through `cmd /S /C` (npm installs are `.cmd` shims that CreateProcess cannot
run directly); `/S` + Rust's argument quoting makes spaces safe, but embedded
quotes or newlines would break cmd parsing. The diff rides stdin, so nothing
large or arbitrary ever touches the command line.

cwd = the system temp dir for all three: neutral (no repo files, no project
MCP/config picked up), deterministic, and identical to what Tower does not
give users control over. Non-Windows: direct `Command::new(resolved_path)`
with the same argv. 120 s timeout → kill → error naming the CLI.

### Output parsing

Lenient CLI parser (codebase convention is a per-provider parser): strip
surrounding code fences, first non-empty line = summary, remaining non-empty
lines = body, empty stdout = error. Exit code != 0 → error with a stderr
excerpt (codex/claude print auth failures there or as text; the parse then
finds no commit message and the error says so).

### Testability without the CLIs (this machine has none)

- `CliRunner` trait (`run(program, args, stdin) -> Result<String, String>`):
  real impl spawns (with the cmd /S /C Windows branch + timeout); tests inject
  a mock that returns canned stdout or errors. Provider-level tests cover
  success, CLI-not-found, non-zero exit, timeout mapping.
- Pure functions unit-tested directly: `find_executable_in_path` (both the
  Windows `;`+PATHEXT and POSIX `:` branches, via explicit separator/extension
  parameters), the instruction flattener, the output parser.
- Service-level: `generate_commit_message_with(diff, Some(ClaudeCli))` with a
  mock-runner provider inserted, pinning that the pin routes to the CLI.

### `generate_text` (explain/review/conflict flows)

Same mechanism: flattened system+user prompt as the instruction argument,
empty stdin. Prompts longer than 8 KB are rejected with a clear error (the
Windows cmd line limit is 8191 chars; staying under it everywhere keeps one
code path). v1 accepts this; per-CLI file handoff can come later.

## What changes

- Rust: `services/ai/mod.rs` (enum + helpers + `all()` + `init_providers` +
  pin tests), new `services/ai/providers/cli.rs`, `providers/mod.rs` export;
  existing pins updated (`all().len()` 6→9, wire round-trip +3).
- TS: `ai.service.ts` (union, `CLOUD_PROVIDERS`, `PROVIDER_DEFAULT_ENDPOINTS`,
  display-name switch), `ai-explain.service.ts` + `ai-review.service.ts`
  endpoint records, `ai-network-gate.test.ts` cloud list, `ai.service.test.ts`
  mirror assertions.
- e2e: `tauri-mock.ts` `get_ai_providers` returns nine (three new, all
  unavailable in tests) to mirror the real backend.
- No new commands, no config migration (serde adds variants cleanly).

## Field verification (deferred, documented)

No CLI is installed on the dev machine, so the invocation table ships
mock-tested; the first real run happens when a CLI is installed. Each CLI's
contract above was verified against its current published docs (Dec 2026);
the argv table is data-driven, so a contract drift is a one-line fix.