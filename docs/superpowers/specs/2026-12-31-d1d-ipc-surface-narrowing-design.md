# IPC command-surface narrowing (batch D1 / audit defense-in-depth, sub-item D1d)

Date: 2026-12-31
Status: APPROVED in conversation (user: "按你建议的来", 2026-12-31) — approach
  A (remove 12 + sweep 3 + pin promotion) as laid out below; the builder-check
  residue settled by the author per the handoff message (count pin dropped,
  parameter pin = 3 survivors, reached-list fix, e2e residue all cleaned).
Batch: D, item D1 (capability narrowing), sub-item 4 of 4 (D1a-D1d).
Baseline: master 412b470 (D1c shipped; CI green 4/4).

## Intent and why

Audit medium finding #3 (defense-in-depth exposure): an XSS in the webview has
user-level code execution as its radius -- **541 IPC commands** + fs scope
`$HOME/**` + PTY spawn + `cmd /C` + renderer-readable plaintext tokens. D1a
stripped the capability grants, D1b killed the token *read* path, D1c gated the
execution surfaces. D1d is the last lever of the four: **shrink the registered
command set to the set the frontend demonstrably uses**, with a dedicated
regression plan (the two-direction contract pin) so the surface cannot silently
re-widen. The audit asks for no specific mechanism; the D1a/D1b precedent
(remove + pin) is the shape.

D1b left a concrete handoff (d1b spec:139-140): commands whose `token`
parameter no renderer site fills after the migration keep it -- "cleanup
belongs to D1d, the IPC surface narrowing". The D1b triage named 14 such
commands (the NEVER list, d1b plan:53).

### Count restatement

The audit's "541" was its count of command-attributed fns at e9b19c5
(findings.md:33: "541 个 #[command], invoke_handler ~552 条"). Ground truth at
the baseline: **552 registered** (single `generate_handler!`, lib.rs:404-1007,
all unique) / **554 defined** (544 `#[command]` + 10 `#[tauri::command]`; the
2 unregistered fns `get_keyring_token` + `oauth_refresh_token` are D1b's
in-process retentions). The handler list never contained exactly 541 entries at
any commit. The spec speaks in registered/defined, not 541.

### The runtime-dead discovery (recon + session deep-dive)

The contract test's dead set (registered, never invoked by name from the
frontend) is **1**: `check_bitbucket_connection`. But the contract test counts
*source references* -- a command "referenced" only by a wrapper nobody calls is
still referenced. Per-command deep-dive of the 14 D1b-NEVER commands found all
14 are **runtime-dead**:

- **11 provider commands** -- `get_check_runs`, `get_commit_status`,
  `get_pull_request_reviews`, `get_issue`, `get_issue_comments`,
  `add_issue_comment`, `update_issue_state`, `get_release_by_tag`,
  `get_latest_release`, `delete_release`, `get_ado_work_items`: their TS
  wrappers in `src/services/git/providers.ts` have **zero call sites anywhere**
  in `src/**\*.{ts,tsx}` (definitions only; `git-service-modules.test.ts`
  enumerates the remotes/providers export names as a shape assertion). The
  GitHub dialog's issues/releases tabs call the LIVE `listIssues`/
  `listReleases` commands, not the dead single-fetch wrappers.
- **3 transport commands** -- `fetch_all_remotes`, `push_to_multiple_remotes`,
  `lfs_fetch`: their TS wrappers in `src/services/git/remotes.ts` are called
  **only by tests** (network-gate-coverage, network-gate, remote.service,
  lfs.service). The UI's LFS dialog calls the live `lfsPull`, not `lfsFetch`.
  No production code path reaches the three commands.
- The `get_issue` hits in `src-tauri/src/services/ai/mcp_client.rs:735-766`
  are fixture strings (a printf'd `tools/list` JSON for an MCP server
  fixture), not command dispatch.
- `check_bitbucket_connection` (the bare variant): registered at lib.rs:726,
  fn at commands/bitbucket.rs:220; the only Rust caller
  (security.rs:2930) calls the `_with_token` variant. The bare name appears in
  the frontend only inside test mocks.

## Goals

1. Remove 12 never-reachable registrations: the 11 provider dead chains and
   `check_bitbucket_connection` (registration + Rust fn + TS wrapper + test
   residue). 552 -> 540 registered.
2. Sweep the dead `token` parameter off the 3 surviving transport commands
   (`fetch_all_remotes`, `push_to_multiple_remotes`, `lfs_fetch`): Rust
   signatures + TS command types. The D1b handoff, closed.
3. Promote the contract pin: `backendOnly` goes from informational to a
   FAILING two-direction gate, plus absence pins for the removals and the
   parameter sweep, so neither the surface nor the parameters can re-widen
   silently.
4. Keep every gate green: `npm test` (6892/369 + contracts), typecheck, lint,
   build, `cargo test --lib --tests`, targeted e2e.

## Non-goals

- **No runtime chokepoint gate** (approach C, rejected): a name allowlist in
  `invokeCommand` is bypassable by a compromised renderer -- `invoke` is the
  only ES import, but `window.__TAURI_INTERNALS__.invoke` is always there (the
  e2e `tauri-mock.ts` fixture rides exactly that path), and `withGlobalTauri`
  being off (D1a) does not remove it. Against the audit's XSS threat model it
  is theater; the contract pin does the same job at build time, where it
  cannot be bypassed.
- **No Tauri ACL per-command permissions** (approach D, rejected): the only
  genuinely backend-enforced boundary, but 540 `allow-<cmd>` entries + a
  capability edit per added command is heavy churn the audit does not ask
  for; multi-window capability scoping is its own project. Documented so
  nobody re-chases it (D1a's shell-scope precedent).
- **No removal of the 3 transport commands** (approach B, user chose A):
  their wrappers carry the network-gate logic the coverage tests pin
  (per-remote gating, the `undefined`-vs-empty targets idiom); removing them
  means deleting test-pinned gate behavior for a surface reduction of 3.
- No `account_id` migration for the 3 (they drop `token` and nothing else;
  `push_to_multiple_remotes` keeps its `account_id`).
- No deletion of shared result types (`IssueSummary`, `ReleaseSummary` stay:
  ui-github-dialog.ts imports them for its live list tabs).
- No restructure of the 540 live commands (the ~6.9k ui-shell split, the PR
  dialogs' parallel IPC -- the audit's medium-term structural list, separate
  efforts).

## Anti-goals

- Not a re-enumeration project: the live 540 stay as they are; only the
  12 removals + 3 parameter sweeps change.
- No behavior change anywhere except the token parameter disappearing from
  three signatures (always `None` on the wire today -- verified per command
  below; `None` is the existing behavior, not a new one).
- Not a per-command security review: the risky-26 inventory (pty, open_*
  family, custom actions, credential writes) is D1b/D1c territory and stays.
- The pin must not become a second maintenance registry: `backendOnly`'s
  exception list starts EMPTY; a legitimate future backend-only command is
  added to the list with a reason IN THE SAME COMMIT that adds it.

## Constraints

- Atomic commits, English conventional-commit messages, explicit `git add`
  paths; messages via `git commit -F`.
- Gates green at every task boundary: `npm.cmd test`, `npm.cmd run
  test:contract`, `typecheck`, `lint`, `build` (frontend before any cargo
  step), `cargo test --lib --tests` solo.
- TS grammar lesson (R-D1C-4): `await f()!` asserts the promise; tests write
  `(await f())!`.
- The contract extractor counts `invokeProviderCommand` as a caller
  (ipc-contract.mjs INVOKE_IDENTIFIERS) -- the removals delete both the
  wrapper and its registration together, so neither half drifts.
- i18n/commit-message conventions as before; SDD ledger pure ASCII.

## Approaches

- **A (chosen) -- remove 12 + sweep 3 + pin promotion.** The 11 provider
  chains are dead under any reading (zero callers, not even tests);
  `check_bitbucket_connection` is the contract test's own dead set. The 3
  transport commands keep their registration + wrappers (gate-tested) and
  lose the dead `token` parameter. User picked A over B on 2026-12-31.
- **B -- maximal removal (rejected by user choice).** A + remove the 3
  transport commands, wrappers, and their test legs: 552 -> 537. Rejected:
  deletes test-pinned gate behavior; the multi-push/fetch-all gestures are
  described as real product behavior in code comments and may be wired
  later; re-add cost exceeds the 3-command reduction.
- **C -- A + runtime gate (rejected).** Bypassable via
  `__TAURI_INTERNALS__`; see Non-goals.
- **D -- Tauri ACL (rejected).** Churn + scope; see Non-goals.

## The design

### Part 1 -- removals (12 commands)

**The 11 provider chains.** For each: drop the `generate_handler!` entry
(lib.rs), delete the Rust command fn (10 in commands/github.rs -- the
check-runs/commit-status/PR-reviews/issues/release families -- plus
commands/azure_devops.rs x1, get_ado_work_items), delete the TS wrapper in
providers.ts, and remove the name from the `NETWORK_COMMANDS` set in
network-gate-coverage.test.ts (all 11 are listed there, :146-157).

- `get_ado_work_items` (commands/azure_devops.rs:1110): the ONLY removal with
  an in-Rust caller -- `query_ado_work_items` (the live WIQL command) calls
  it at :1337 with `Some(token)`. Treatment: extract the command body into
  an internal `pub(crate) async fn fetch_ado_work_items(organization, project,
  ids, token: Option<String>) -> Result<Vec<AdoWorkItem>>` that does the
  `resolve_ado_token` + HTTP work (ONLY `resolve_ado_token` -- the WIQL
  caller's token is already resolved by the caller's own
  `resolve_command_token`; the IPC-layer account resolution goes with the
  command); the WIQL caller passes its already-resolved token. The
  `#[command]` fn, its `token`/`account_id` params, and its
  `resolve_command_token` call all go with it. TS: drop the `getAdoWorkItems`
  wrapper; the `AdoWorkItem` type stays (exported, WIQL path still returns
  it; azure-devops.service.test.ts defines its own local interface).
- The other 10: no Rust callers (verified by whole-tree reference scan), no
  test callers. Pure delete: registration + fn + TS wrapper. Their result
  types -- TS `CheckRun`/`PullRequestReview`/`IssueComment` (zero refs
  outside providers.ts) AND the Rust structs github.rs:131/186/2189 -- are
  deleted with the wrappers/fns (the Rust structs would be dead-code
  warnings otherwise; no deny gate, but a clean build). `IssueSummary` and
  `ReleaseSummary` STAY (ui-github-dialog.ts:21,24 imports them for the live
  list tabs).
- Test-mock residue for the bare names: `src/ui/dialogs/__tests__/
  ui-bitbucket-dialog.test.ts` (:182, :1228, :1266, :1307) and
  `src/services/__tests__/output-log.service.test.ts` (:136, :285) mock
  `check_bitbucket_connection`; `network-gate-coverage.test.ts:160-161` lists
  it and the `_with_token` variant. Clean them up in the same commit (mocks
  of a removed command are inert but stale).

**`check_bitbucket_connection` (the 12th).** Load path CONFIRMED by the
builder check: ui-bitbucket-dialog.ts calls
`checkBitbucketConnectionWithToken` at all 5 sites (:649, :678, :730,
:1094, :1312) -- the bare name has no production caller. Drop the
registration (lib.rs:726) + the bare fn (bitbucket.rs:218-~340). The
`_with_token` variant stays (security.rs:2930 in-Rust caller + the live
dialog path). Frontend residue, all inert keys/injections, cleaned in the
same commit (the spec's own "inert but stale" philosophy, builder-check Q4):
`e2e/fixtures/tauri-mock.ts:871` case label; `e2e/tests/bitbucket-dialog.spec.ts`
:145 (`injectCommandError`) + :336 (mock response key) + the test name at
:100 (accuracy: the connect flow uses `_with_token`);
`e2e/tests/provider-issue-creation.spec.ts:78` (mock response key);
`e2e/tests/profiles-integrations-flows.spec.ts:2534` (dispatch branch). The
4 specs re-run in the e2e gate.

**Registration count after Part 1: 540.** Frontend-referenced after Part 1:
540 (the 11 names leave the frontend half with their wrappers).

### Part 2 -- the 3 transport parameter sweeps

- `fetch_all_remotes` (commands/remote/fetch_pull.rs:888): drop `token:
  Option<String>`; `token_for_task` becomes `None` (the value the wire always
  carried -- the TS wrapper's `token?` is never filled: the only callers pass
  `{ path, prune, tags }` or nothing). `fetch_single_remote` keeps its
  `token: Option<String>` param (internal transfer fn, D1b triage:944) and
  receives `None`. TS: `FetchAllRemotesCommand` (api.types.ts:269) drops
  `token?: string`.
- `push_to_multiple_remotes` (commands/remote/push.rs:785): drop `token:
  Option<String>`; `resolve_push_token(token.clone(), ...)` becomes
  `resolve_push_token(None, ...)` (per-remote resolution via `account_id` +
  remote URL is unchanged; `token` was always `None` on the wire). Keep
  `account_id`. Keep `#[allow(clippy::too_many_arguments)]` (8 params still
  exceed the threshold of 7). TS: `PushToMultipleRemotesCommand`
  (api.types.ts:241) drops `token?: string`.
- `lfs_fetch` (lfs.rs:937): drop `token: Option<String>`;
  `run_lfs_command_with_token(repo_path, &args, None)`. Rust unit-test
  callers lfs.rs:1716, :1827 lose their third argument. TS call site
  (remotes.ts:987) passes `{ path, refs }`; no `LfsFetchCommand`-style type
  exists (builder-verified) -- no TS type change for this one.
- The 3 wrappers keep their names/signatures (approach A): the gate logic and
  the coverage-test legs are untouched.

### Part 3 -- the pin (ipc-contract.test.mjs + ipc-contract.mjs)

1. **`backendOnly` promoted to gated** (replaces the informational test at
   ipc-contract.test.mjs:295-308): `backendOnly` must equal a new
   `JUSTIFIED_BACKEND_ONLY` export in ipc-contract.mjs -- an explicit
   exception list with a per-entry reason comment. Starts EMPTY (after
   Part 1 the dead set is exactly empty: 540 == 540). A future backend-only
   command fails the test until it is added to the list with a reason -- the
   D1a two-direction lesson, command level.
2. **Absence pin for the 12 removals** (D1b style, :233-250): each removed
   name must be in neither half -- `!frontend.commands.has(name)` and
   `!backend.includes(name)`. Paired with presence guards (the anti-vacuous
   idiom from D1c's execution-surface pin).
   **No hard count pin** (builder-check Q1, settled): a `== 540` assertion
   cries wolf on every legitimate feature addition (the anti-goal's "second
   maintenance registry"), and `>= 540` only guards shrinkage, which is safe
   by nature. Every re-widening path already has a gate: a backend-only
   addition trips the `backendOnly` == JUSTIFIED gate (empty list: same-commit
   entry with a reason); an orphan invoke or a removal that leaves a caller
   trips `missingInBackend`; the existing >200-per-half anti-noop guards cover
   vacuity. The counts (552 -> 540) live in this spec and the ledger, not in
   an assertion.
3. **Parameter pin -- the 3 SURVIVORS only** (builder-check Q2, settled):
   `fetch_all_remotes`, `push_to_multiple_remotes`, `lfs_fetch`. The other 11
   of the 14 are gone under their names after Part 1 (the absence pin owns
   them), and `fetch_ado_work_items` legitimately keeps a token parameter as
   an internal fn -- it is not a command, not a scan anchor. Per name: the
   name must be present in the parsed handler list (not-found is the absence
   pin's error, not this pin's) and the fn's signature in
   `src-tauri/src/commands/**` must carry no `token: Option<String>`; an
   unparseable signature fails loudly (the parseHandlerList precedent).
   Implementation: extend scripts/ipc-contract.mjs with a targeted
   per-command signature extractor. TS side: `FetchAllRemotesCommand` /
   `PushToMultipleRemotesCommand` must not declare `token`.

### Test-surface updates (checklist)

- `network-gate-coverage.test.ts`: NETWORK_COMMANDS loses the 11 +
  `check_bitbucket_connection` (:146-161); the 3 transport names stay.
  Partition invariant (gated union local partitions everything the sweep
  reaches) holds: the sweep no longer reaches the removed names (their
  wrappers are gone or unchanged).
- `network-gate-coverage.test.ts` reached-list (builder-check Q3 -- the one
  forced-red leg): the "the same sweep does reach those commands" test
  (:1196+) asserts the sweep reaches `'get_commit_status'` (:1229, comment
  :1226-1228). Removing the wrapper makes that assertion red. Drop
  `'get_commit_status'` from the :1216-1247 list and rewrite the stale
  comment; anti-vacuity is still carried by `check_gitlab_connection` /
  `check_ado_connection` / `check_bitbucket_connection_with_token`
  (:1233-1235) and `reached.size > 10` (:1212) is unaffected.
- `git-service-modules.test.ts`: unchanged -- keyExports lists none of the
  11 (builder-verified); the barrel is `export *` so the symmetry test and
  the >=427 export floor absorb the provider-wrapper deletions.
- e2e: `tauri-mock.ts:871` case label + the 3 specs listed in Part 1's
  `check_bitbucket_connection` paragraph; `bitbucket-dialog.spec.ts`
  otherwise untouched (its connect test uses `_with_token`).
- Unit mocks: ui-bitbucket-dialog.test.ts x4, output-log.service.test.ts x2
  (bare-name mocks -- remove as inert-but-stale residue).
- Contract: `test:contract` list unchanged (ipc-contract already wired,
  package.json:16).
- No other scanner embeds a command inventory (builder-verified):
  `security-lock.mjs` derives its set from source; `execution-surface.test.mjs`
  / `capability-scope.test.mjs` pin unrelated files/permissions.

### What's left to the builder

- Exact line ranges for every deletion (the spec gives anchors, not ranges).
- The parameter-pin extractor's exact regex + failure modes beyond the
  settled semantics (Part 3.3: 3 survivors, handler-list presence +
  no-token-signature, fail-loud on unparseable).
- e2e selection for the smoke (candidates: the 4 touched specs + lfs/remote
  specs -- the 3 swept commands' wrappers are unchanged, so e2e risk is low;
  the removals touch no production path).

## Builder check (2026-12-31, ses_d34b204aaffeocIMnBn6bSj6ZJ)

Verdict: every checkable claim held against the tree. Contract ground truth
re-derived at baseline: 552 registered / 551 frontend / backendOnly =
[check_bitbucket_connection] / missingInBackend = [] / 2 dynamic sites both
allowlisted. All 12 registrations + fns present; the only in-tree Rust
references are azure_devops.rs:1337 and security.rs:2930. The 11 wrappers
have zero callers by command name AND by wrapper function name
(`generateBranchFromIssue` does not call `getIssue`). The 3 sweeps: no test
passes `token`; no `LfsFetchCommand` type exists; the coverage test's
`sweptCallables()` is Object.entries-driven (adapts automatically). The
delegated load-path fact resolved: the dialog calls `_with_token` at all 5
sites -- the 12th removal stands.

Four questions, all settled by the author (none user-only):

- Q1 count pin -> NO hard count pin; the two set-equality gates + absence
  pin + >200 anti-noop guards are the complete story (Part 3.2).
- Q2 parameter pin -> the 3 survivors only; not-found defers to the absence
  pin (Part 3.3).
- Q3 reached-list `get_commit_status` -> forced-red leg found; drop from the
  list + rewrite the comment (checklist).
- Q4 e2e residue -> clean all 3 specs + the fixture label in the same
  commit; the 4 specs re-run (Part 1).

Minor notes folded in: anchor paths (`commands/remote/**`), Rust orphan
structs deleted with the fns, the clippy allow stays on
`push_to_multiple_remotes`, `fetch_ado_work_items` keeps only
`resolve_ado_token`.

## Verification facts (recon + session, 2026-12-31)

- Registration: single `generate_handler!`, lib.rs:404-1007; 552 unique
  entries; 83 command modules.
- Frontend: single raw `invoke` (tauri-api.ts:53 inside `invokeCommand`
  :19-105); `invokeProviderCommand` (shared.ts:461-475) forwards after the
  network gate; 573 literal call sites / 31 files / 551 unique names;
  DYNAMIC_ALLOWLIST covers the 2 dynamic forwarders (ipc-contract.mjs:47-59).
- Contract test: 16 tests green at baseline; `backendOnly` computed at
  ipc-contract.mjs:295-308 (informational); D1b absence pin :233-250;
  anti-no-op guards >200 per half :194-204.
- Dead set at baseline: `check_bitbucket_connection` (1).
- The 14 NEVER commands (d1b plan:53): all zero production call sites
  (11 wrappers: zero callers anywhere; 3 transport wrappers: test-only
  callers). `get_ado_work_items` in-Rust caller: azure_devops.rs:1337
  (query_ado_work_items WIQL path). `lfs_fetch` Rust test callers:
  lfs.rs:1716, :1827.
- `check_bitbucket_connection` bare fn: bitbucket.rs:220; security.rs:2930
  calls `_with_token`; e2e mock case tauri-mock.ts:871; unit mocks:
  ui-bitbucket-dialog.test.ts:182/:1228/:1266/:1307,
  output-log.service.test.ts:136/:285, network-gate-coverage.test.ts:160.
- TS types: `FetchAllRemotesCommand` (api.types.ts:269, `token?`),
  `PushToMultipleRemotesCommand` (:241, `token?`); `IssueSummary`/
  `ReleaseSummary` imported by ui-github-dialog.ts:21,24 (live list tabs use
  `listIssues`/`listReleases`).
- Audit report: `.planning/2026-12-22-gitcraft-audit/AUDIT-REPORT.md:27`
  (medium finding #3) + findings.md:33 (the 541 measurement) -- outside the
  repo.