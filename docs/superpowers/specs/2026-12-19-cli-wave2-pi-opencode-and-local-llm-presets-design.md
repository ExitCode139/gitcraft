# CLI Wave 2 (Pi + OpenCode) & Local LLM Presets (Unsloth + Strata)

Date: 2026-12-19 · Status: implemented · Request: integrate the two coding CLIs
the user installed (pi.dev, opencode.ai) as CLI-proxy providers, and add
Unsloth + Strata as local OpenAI-compatible LLM providers (the LM Studio /
Ollama pattern).

## Machine state (verified 2026-12-19)

- **pi 1.10.0** installed at `%USERPROFILE%\.pi\agent\bin` (`pi.cmd` →
  `node pi-launcher.js`; Node present). That directory is the FIRST entry of
  the registry USER PATH — the dev shell's PATH was stale; a GitCraft launched
  from Explorer resolves `pi` through PATHEXT. `auth.json` + `models-store.json`
  exist (credentials configured).
- **OpenCode Desktop 2.6.4** (winget `Anomaly.OpenCode.Desktop`) bundles
  `opencode-cli.exe` at `%LOCALAPPDATA%\Programs\ai.opencode.desktop` — NOT on
  PATH. `run --help` verified against this exact binary.
- **Unsloth** installed (`%USERPROFILE%\.unsloth\studio\bin`, `unsloth.exe`);
  no server listening on 8888/8000 at probe time.
- **Codex CLI** also installed (`%LOCALAPPDATA%\Programs\OpenAI\Codex\bin`) —
  the previous wave's `codex_cli` provider is now field-testable too.
- **Strata**: installed (`%LOCALAPPDATA%\Programs\Strata`, `~\.strata`) but
  setup incomplete (`state.json: "complete": false`) and no server listening —
  the documented default port 8080 is the sensible default; HTTP path
  untestable here.

## Wave A — `pi_cli` + `opencode_cli`

### Invocation contracts

- **pi**: `pi --print --no-tools --no-mcp --no-extensions --no-session
  [--model <m>] <instruction>`, diff piped on stdin (documented: piped stdin is
  PREPENDED to the first prompt; print mode writes the final assistant text to
  stdout, errors to stderr, nonzero exit on error/abort). `--no-tools` disables
  built-in, extension, custom AND MCP tools in one flag — the read-only posture
  is flag-enforced, stricter than the earlier trio (which lean on approval
  defaults).
- **opencode**: `opencode run --standalone --archived [--model provider/model]
  <instruction>`, stdin appended after the message. Verified against the local
  v2.6.4 binary: there is NO `--permissions` flag on `run`, and the
  `OPENCODE_PERMISSION` env var is GONE (string absent from the binary), while
  `OPENCODE_CONFIG_CONTENT` IS present — inline JSON config merged after every
  file source (global/project/.opencode; managed config still outranks it).
  `--standalone` matters: it spawns a PRIVATE server from the CLI process, so
  the env GitCraft sets is guaranteed to reach it (a shared background service
  already running would not see our env).

### Security posture

- opencode child env gets
  `OPENCODE_CONFIG_CONTENT={"permissions":[deny …]}` covering shell/bash/edit/
  write/webfetch/websearch/task/external_directory/doom_loop/skill/lsp/
  question/todowrite, all `resource:"*" effect:"deny"`. `--auto` is NEVER
  passed, so anything still left as `ask` is auto-rejected (run continues,
  exit 0 — same as the earlier trio's deny-by-default).
- Residual, documented: MCP tool actions are named `<server>_<tool>` and cannot
  be enumerated portably, so a user's MCP servers (this machine has
  craft-anything + gitnexus configured globally) are NOT denied by the env
  block; their cold start is also a latency cost of `--standalone`. Neutral
  temp cwd (existing) keeps file tools pointed at scratch space.
- pi needs no env: the flags above are the whole posture.
- Both keep the existing invariants: neutral temp cwd, `NO_BROWSER=1`,
  quote-free one-line instruction, diff via stdin, `cmd /S /C` spawn on
  Windows. The model string now rides the command line too → it goes through
  `flatten_cli_argument` (same cmd-safe rules) and is skipped when empty or
  `"default"` (the convention `default_model()` uses for "the CLI's own
  default answers").
- Live probes (2026-12-19, minimal prompts): **opencode PASSED** — the run
  reached the user's local model and the agent reported "I don't have a bash
  or shell tool available… my tools are read/search-only", i.e. the
  `OPENCODE_CONFIG_CONTENT` deny block took effect (the default policy allows
  shell/edit, so their absence is the deny working). **pi**: installed and the
  flag set parses, but not logged in ("No models available. Use /login") —
  generation surfaces that as a runner error until the user runs
  `pi auth login`. **codex** (bonus, previous wave): installed, not logged in.
  The posture stays pinned by unit tests on the recorded argv+env.

### Binary resolution

- pi: PATH name `pi` (registry USER PATH covers the install dir).
- opencode: PATH names `opencode`, then `opencode-cli`, then — Windows only —
  the documented desktop-bundle fallback
  `%LOCALAPPDATA%\Programs\ai.opencode.desktop\opencode-cli.exe` (pure
  function, unit-tested; PATH always wins, so a future standalone CLI install
  supersedes it).

### Gating (the honest part)

Pi and OpenCode are MULTI-provider: their model's host lives in the CLI's own
config, which GitCraft cannot observe. Doctrine says unknown destinations fail
closed, and the empty endpoint is NOT an option (`guard_endpoint("")` is Ok —
it means "embedded local model" — which would fail OPEN). So:

- Both join `CLOUD_PROVIDERS` (TS) — gated like cloud API providers.
- Rust `default_endpoint()` returns the reserved, unresolvable
  `https://ai-cli-proxy.invalid` → offline mode and the remote allowlist both
  refuse while a policy is active.
- Escape hatch (existing mechanism, no new gate code): set the provider's
  `endpoint` in `ai_config.json` — loopback → judged local (offline mode keeps
  working for a fully-local CLI); a real host → judged/allowlistable normally.
- Consequence, accepted: the privacy badge reads "cloud" for these even when
  pointed at a local model (under-reporting locality is the safe direction),
  and offline-mode users running a local model through the CLI must use the
  endpoint override. Documented in code comments + the Settings copy.

## Wave B — `unsloth` + `strata`

Both route through the existing `OpenAiCompatibleProvider` (Bearer-key support
already built for OpenAI):

- **Unsloth**: default endpoint `http://localhost:8888` (docs: typically
  8000/8888; every doc example uses 8888; overridable via `ai_config.json`).
  `requires_api_key() = true` — every request needs `Authorization: Bearer
  sk-unsloth-…`; the provider's existing key gate then reports it unavailable
  until a key is stored, which is honest. Server-side tools are opt-in per
  request (`enable_tools`); GitCraft sends no tools → inert.
- **Strata**: default endpoint `http://127.0.0.1:8080/v1` (its documented
  default local server). `requires_api_key() = false` (key optional; a stored
  key is still sent as Bearer).
- Both join the LOCAL set (endpoint-judged loopback → offline mode keeps them
  working), join `auto_detect_providers`, and get `default_model() = "default"`
  (single-loaded-model servers; the real UX is the Settings model list —
  `/v1/models` returns the loaded model id, user picks it).

## Tests

- Rust: serde wire table +4 (`all().len()` guard enforces coverage); cli.rs —
  pi flag set, opencode argv+env (deny-all JSON, `--standalone --archived`),
  model passthrough + flatten + `"default"` skip, resolver name iteration,
  desktop-fallback pure function, `CliRunner` seam now carries env; provider
  registration for unsloth/strata; auto-detect list; requires_api_key pins.
- TS: display names, requiresApiKey, wire array, CLOUD/LOCAL sets, endpoint
  mirrors in ai.service / ai-review.service / ai-explain.service, network-gate
  coverage.
- e2e: mock provider listing +4 rows; no behavior change to existing suites.
- Settings copy: offline-mode message + auto-detect hint name the new local
  providers.

## Rollout

Design doc commit → CLI wave 2 commit → LLM presets commit → gates (unit,
typecheck, eslint, targeted + full e2e) → three-step build → NSIS install →
SHA256 → push. Field verification notes land in the ledger.