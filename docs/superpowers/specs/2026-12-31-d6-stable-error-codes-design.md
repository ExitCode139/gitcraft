# Stable error codes for message-classified state (batch D / audit remediation, sub-item D6)

Date: 2026-12-31
Repo: gitcraft @ master (8073e86)
Mandate: audit batch plan — "D6 (stable error codes), surfaced by A-3"
(2026-12-25-audit-batch-abcd/progress.md:269). Audit report line:
"message-based state classification -> stable error codes".

## Intent and why

A-3 (batch A's IPC error redaction, 2222291 + dabaef6) is the seed. The
blanket `token <word>` redaction rule almost broke two UI components that
CLASSIFY their no-credential states by matching the backend's error MESSAGE
STRING ("GitHub token not configured") — ui-forks.ts:305 and
ui-account-repo-picker.ts:414 (audit cited :426; the line has since shifted).
The fix split the redaction rule so prose survives (git-command-format.ts:54-62,
its comment naming both components at :56-58), but the classify-by-prose
pattern itself remains — 13 production sites in total.

The recon's headline fact (ses_d332dc62affe76HnZ4wZv3b55v, every anchor
re-verified against the tree by the author before this spec): **the code
channel already exists end-to-end.** `GitCraftError` → `ErrorResponse { code,
message, details }` rides every `invoke`; `invokeCommand` never throws and
returns `CommandResult` carrying `error.code`; ~25 frontend sites already
switch on `result.error?.code`. D6 is not "build a code channel" — it is
"add the codes five states are missing, migrate 13 sites onto the existing
channel, and pin the mapping so phantom codes die."

## Goals

1. Three new `GitCraftError` variants covering the five state patterns:
   `CredentialNotConfigured` → `NO_CREDENTIAL`, `BranchNotMerged` →
   `BRANCH_NOT_MERGED`, `WorktreeDirty` → `WORKTREE_DIRTY`.
2. `CheckoutWithStashResult.staged_preserved: bool` — the success-payload
   sibling the struct was missing.
3. Migrate all 13 message-classification sites onto codes / the new field.
4. De-duplicate error.rs's two hand-copied code mappings (the Serialize impl
   and the From impl carry the same match twice — a 31-line drift landmine;
   three new variants would otherwise be written three times each).
5. A contract pin (D1d style): every code any frontend site switches on or
   constructs must exist in the backend mapping or the documented
   frontend-invented whitelist; the registry and error.rs must agree by
   set-equality in BOTH directions.
6. Re-point every test that pins a migrated site at the code shape.

## Non-goals

- libgit2 prose taxonomy. The suggestion service's ~10 prose rules over
  libgit2/git stderr stay; only its 3 code-shaped rules go code-first
  (R-D6-5). Mapping third-party prose is a project of its own order.
- Deleting `CommandError.details` (api.types.ts:17). Emitted `None`
  everywhere, consumed nowhere — kept as the channel's extension point,
  recorded known-dead (R-D6-3).
- Removing or weakening `redactSecrets`. Once classification is code-based
  redaction is purely a display concern; the digit-heuristic split rule
  (git-command-format.ts:54-62) stays, its comment stops citing the two
  components as a correctness dependency.
- Const-union typing for the ~25 pre-existing code-switch sites. Style
  stays bare string literals; the registry is the contract hub, not a
  rewrite mandate.

## Anti-goals

- No new channel, no wrapper around `CommandResult`. Extend what rides the
  wire today.
- `WorktreeDirty` classifies the REMOVE path only — not every
  `run_git_command` stderr (list/add share the helper).
- The copilot provider trait (`Result<_, String>`, github_copilot.rs:100/164)
  is NOT migrated: nothing classifies that message; changing the trait is
  scope creep (R-D6-7).
- No new named-code constants forced on existing sites (only `MERGE_CONFLICT_CODE`
  precedent today; the new sites may add one if it reads better — builder's call).

## Constraints

- Message bytes stay identical where a message is DISPLAYED: several
  migrated sites show the backend message on the non-matching/fallback
  branch (ui-forks.ts:308, worktree-removal.ts:102, the toast bodies,
  error-suggestion's unmatched toast). New variant Display strings must
  reproduce today's prose byte-for-byte; the e2e/unit pins that assert
  prose keep passing.
- `LC_ALL=C` in worktree.rs:45 stays (message still displayed + tests);
  its comment is re-tensed from "the FRONTEND parses this" to an internal
  stability contract (R-D6-1).
- Frontend build before cargo; cargo runs solo as the final gate; npm test
  baseline 6891/0/369 + contract suite; typecheck/lint/build 0.
- Gates green at every task boundary (batch convention).

## Inventory (verified — the 13 sites, 5 patterns, ~9 emitters)

### Group A — no-credential (2 sites)

| Site | Match today | Derives |
|---|---|---|
| src/ui/center/ui-forks.ts:305 | `/not configured/i` on `result.error?.message` (:301) | `notConnected = true` (:306) → Connect-GitHub affordance (:449-457) |
| src/ui/dialogs/ui-account-repo-picker.ts:414 | `/token not configured/i` (:409), third rung of a ladder: gate refusal (:410) → `AUTH_REQUIRED` (:412) → prose (:414) | `failWith('no-credential', '')` (:417) → `data-state="no-credential"` (:842-860) |

The forks regex is LOOSER (`/not configured/i` matches any "* not configured"
prose) — builder-check Q9 scoped the radius: the forks site only ever calls
`list_github_forks`, so the loose radius is EMPTY today (latent, dies with
the code check). The picker regex carries the LIVE divergence, in the other
direction: Bitbucket's emitter (bitbucket.rs:208-210 via
`get_auth_header_with_token` :191-212) spells "Bitbucket CREDENTIALS not
configured" — `/token not configured/i` misses it, so a credential-less
Bitbucket account lands on the 'api' rung (generic error + retry) instead
of 'no-credential' (Reconnect). R-D6-8 switches bitbucket as a fourth
emitter and closes the gap.

Emitters (all `OperationFailed`, inline literal):
- github.rs:273-275 `resolve_github_token_with_source` — "GitHub token not
  configured"; feeds ~13 commands (direct :678, :903; via `resolve_github_token`
  :215-217 from 11 more).
- gitlab.rs:18-25 `resolve_token` — "GitLab token not configured".
- azure_devops.rs:107-114 `resolve_ado_token` — "Azure DevOps token not configured".
- bitbucket.rs:208-210 (via `get_auth_header_with_token` :191-212) — "Bitbucket
  credentials not configured". Added by builder-check Q9 (R-D6-8).
- github_copilot.rs:100/164 — raw `&str` "GitHub token not configured. Create
  a token at github.com/settings/tokens" through a `Result<_, String>` trait,
  wrapped at commands/ai.rs:237-240. NOT classified by anyone (R-D6-7).

### Group B — auto-stash staged-status caveat (5 sites, SUCCESS payload)

Identical one-line ternary, duplicated 5x, no helper:
`data.message.includes('staged status was not preserved') ? 'warning' : 'info'`

- src/ui/chrome/ui-shell.ts:2842 (handleAutoStashToast :2822-2846)
- src/ui/sidebar/ui-branch-list.ts:1558 and :2915
- src/ui/sidebar/ui-tag-list.ts:680
- src/ui/dialogs/ui-reflog-dialog.ts:722

`CheckoutWithStashResult` (branch.rs:1017-1038, TS mirror
branches-tags.ts:268-276) already carries structured `stashed` /
`stash_applied` / `stash_conflict` / `stash_oid`, and the sibling branches
use them (ui-shell.ts:2827/2841/2843) — only the caveat is prose. Emitter:
inline `format!` at branch.rs:1504-1507 on the retry path (stash applied
cleanly after conflict, staged status not reinstated, stash dropped); Rust
test branch.rs:3536-3542 asserts the prose.

### Group C — not-fully-merged delete escalation (2 sites)

| Site | Reaction |
|---|---|
| src/ui/sidebar/ui-branch-list.ts:1847 | `/not fully merged/i` → force-delete confirm (:1848-1863) |
| src/ui/dialogs/ui-branch-cleanup-dialog.ts:1391 | same regex → `pending` + `unmergedRefusals` (:1392-1393) |

Emitters: branch.rs:238-240 (unborn HEAD) and :256-258 (detect_merge_kind
none), SAME literal "Branch is not fully merged. Use force to delete
anyway." — `OperationFailed`. The backend comment at :230-234 documents
that the frontend gates on this prose.

### Group D — dirty-worktree removal escalation (1 site)

src/utils/worktree-removal.ts:80 → `isDirtyWorktreeError` (:109-111,
`/contains modified or untracked files/i` on the message) → force-confirm
escalation (:81-96) for `remove_worktree`. Weakest link: the text is GIT
CLI's own stderr passed through verbatim — worktree.rs:35-62
`OperationFailed(stderr.trim())` at :56-60; `LC_ALL=C` at :45 pins English
because "the FRONTEND parses this stderr" (comment :38-44).

### Group E — hybrid conflict checks (2 sites, the migration blueprint)

- src/ui/sidebar/ui-stash-list.ts:879-884 `isConflictError` (used :846/:854/
  :935/:943): `error.code === 'MERGE_CONFLICT'` preferred (:882), message
  `includes('conflict')` fallback (:883), comment :881 "Prefer the
  structured error code; keep the message match as a fallback."
- src/ui/dialogs/ui-cherry-pick-dialog.ts:338-341: `CHERRY_PICK_CONFLICT`
  code (:339) || message includes 'conflict' (:340).

Pinned by ui-stash-list-conflict.test.ts:137-156 ("opens the dialog off the
MERGE_CONFLICT error code even when the message lacks 'conflict'").

### Group F — the central suggestion classifier (1 impl, 8 call sites)

src/services/error-suggestion.service.ts:32-247 `getErrorSuggestion` —
~13 prose rules over the lowercased message, returning suggestion text +
action buttons; `showErrorWithSuggestion` (:252-263) wraps it. Call sites:
remote-operations.service.ts:417, git/remotes.ts:1198, ui-shell.ts:4102 +
:5786, ui-branch-list.ts:1573 + :2884, ui-tag-list.ts:693 + :897.

Three rules match CODE-SHAPED strings smuggled through prose:
- :51-52 `'already running for this repository'` || `'remote_operation_in_flight'`
- :208 `'timed out'` || `'operation_timeout'`
- :219 `'operation_cancelled'`

The backend variants exist (RemoteOperationInFlight error.rs:139-140 →
code REMOTE_OPERATION_IN_FLIGHT; OperationTimeout → OPERATION_TIMEOUT;
OperationCancelled → OPERATION_CANCELLED) — the rules should lead with the
code. The remaining ~10 rules match libgit2/git prose with no code anywhere
(non-fast-forward, auth, lock, upstream-missing, checkout-overwrite, rebase)
— documented survivors (R-D6-5).

### Near-misses and SURVIVORS (builder-check completeness sweep)

- output-log.service.ts:334 `message.includes(existing)` — dedupe.
- ~180 other `.message` hits across src/ui — display (`showToast`,
  `this.error = ...`) or test-side toast assertions.
- branch.rs:216-219 protected-branch refusal prose — no component classifies
  it (the cleanup dialog lists candidates from the rules file directly).
- SURVIVOR (builder-check; recon did not list it):
  ui-conflict-resolution-dialog.ts `abortFailedBecauseNoOperation` (:1049,
  9-way matcher :1172-1185) — git2 abort wording ("no merge to abort",
  "merge_head", "not in progress", "nothing to abort"...) feeding the
  abort-failed UX. No backend code exists for "no operation in progress";
  git2 prose propagates. Documented survivor (R-D6-10).
- SURVIVOR (builder-check): ui-diff-view.ts:1330 `clearIfFullyApplied`
  matches 'not found in diff' against `this.error` fed from the backend
  (diff.rs:339/:423 "File '{}' not found in diff. Staged: {}. Found {}
  files: [...]", pinned by staging.rs:1971). Backend-prose classifier for
  stale-error clearing; no code exists for the state. Documented survivor
  (R-D6-10).
- No `classifyError`-style global util exists. Helper-shaped classifiers:
  `isDirtyWorktreeError` (private, worktree-removal.ts:109),
  `isConflictError` (private, ui-stash-list.ts:879),
  `abortFailedBecauseNoOperation` (private, ui-conflict-resolution-dialog.ts),
  and the code-based trio `isNetworkGateRefusal` / `isOperationCancelled` /
  `surfaceBackendRefusal` (shared.ts:543-580).

## Channel facts (verified)

- `GitCraftError` — 31 variants, error.rs:8-141, thiserror Display.
  `pub type Result<T> = Result<T, GitCraftError>` (error.rs:246).
- `ErrorResponse { code, message, details }` (error.rs:143-149) +
  `From<GitCraftError>` code mapping (:151-195) + a SECOND hand-duplicated
  `impl serde::Serialize for GitCraftError` (:198-243) producing the
  identical shape — the same match arms twice. Commands returning
  `Result<T, GitCraftError>` cross invoke via the Serialize impl, so JS
  receives a rejection carrying `{code, message, details}`.
- Code-mapping quirk: `OperationTimeout` AND `OperationTimeoutAfterChange`
  both map to `"OPERATION_TIMEOUT"` (:231-232) — the contract pin must be
  set-based, not injective.
- `invokeCommand` (tauri-api.ts:19-105) never throws; returns
  `CommandResult<T>` (api.types.ts:8-18; `CommandError { code: string;
  message: string; details?: string }`). Error-instance rejection keeps
  `COMMAND_ERROR` (:66-69); object rejection takes `errObj.code ??
  'COMMAND_ERROR'` (:70-74); message redacted ONCE via `redactSecrets` (:84).
  `details` is dropped at the boundary and never consumed (grep: zero hits
  for `error?.details` in src/).
- Event channel: `RemoteOperationResult.error_code: Option<String>`
  (models/remote.rs:33, camelCase), filled by `late_failure()`
  (commands/remote.rs:278-281) via `ErrorResponse::from(error).code`.
  Consumed at git/remotes.ts:1109/1142-1144/1164 — the precedent for a code
  riding a formerly-prose channel.
- MERGE_CONFLICT is BACKEND-origin: variant error.rs:54-55; 409 mapping at
  github.rs:1130-1131; named constant fork.service.ts:30-31. The wire-shape
  mock seed: remote.service.test.ts:385-391.
- Frontend-invented codes riding the same field: `COMMAND_ERROR`
  (tauri-api.ts:66/74), `BLOCKED` / `CANCELLED` (shared.ts:590-599
  `blockedResult`; also ai.service.ts:239, update.service.ts:72-83,
  git/repository.ts:299).
- PHANTOM codes: branch.service.test.ts:287 `CANNOT_DELETE_CURRENT` and :296
  `BRANCH_NOT_MERGED` — zero hits in src-tauri. `delete_branch` (branch.rs:194)
  has NO explicit current-branch refusal: `test_delete_current_branch_fails`
  (branch.rs:1943-1950) fails through git2's `branch.delete()` prose, `?`-
  propagated → `Git` variant → `GIT_ERROR`. BRANCH_NOT_MERGED becomes real
  with the new variant; CANNOT_DELETE_CURRENT's disposition is Q4 below.

## The design

### Part 1 — Rust: variants, dedup, emitters, struct field

1. **error.rs de-dup first** (before variants, so each new code is written
   once): extract the code match into one private fn (e.g.
   `fn error_code(&self) -> &'static str`); `From<GitCraftError> for
   ErrorResponse` and `impl Serialize for GitCraftError` both call it.
   Serialize impl becomes `ErrorResponse::from`-shaped construction over the
   shared fn — the 31-arm duplicate at :204-236 disappears.
2. **Three variants** (builder-check settled the shapes):
   - `CredentialNotConfigured { provider: String }` → `NO_CREDENTIAL`,
     thiserror `#[error("{provider} token not configured")]` —
     PROVIDER-CARRYING (Q1): a unit variant's Display reproduces only one
     of the four prose strings; zero Rust tests pin the prose (builder
     grep: every "not configured" hit is an emitter or a comment), and the
     classified paths never display the message (forks :308 / picker :419
     rungs only show it when NOTHING matches). The only byte change on the
     wire is Bitbucket's "credentials"→"token" — no pin, no display path.
     FOUR emitters switch: github.rs:273-275 ("GitHub"), gitlab.rs:18-25
     ("GitLab"), azure_devops.rs:107-114 ("Azure DevOps"), bitbucket.rs:208-210
     ("Bitbucket", R-D6-8). Copilot stays OperationFailed (R-D6-7).
   - `BranchNotMerged` → `BRANCH_NOT_MERGED` (the name the phantom mock at
     branch.service.test.ts:296 already guessed). Unit variant; Display
     reproduces "Branch is not fully merged. Use force to delete anyway."
     Two emitters switch: branch.rs:238-240, :256-258.
   - `WorktreeDirty` → `WORKTREE_DIRTY`. Carries git's stderr, Display
     transparent (`{0}`) so the toast body stays git's prose. Classification
     (Q3): inside `remove_worktree`'s closure at worktree.rs:245 — replace
     the `?` with a match mapping `OperationFailed(stderr)` whose text hits
     git's dirty-removal refusal (`/contains modified or untracked files/i`,
     the pattern the frontend drops) to `WorktreeDirty(stderr)`; everything
     else passes through. The helper is shared by 6 commands (list :68, add
     :203, remove :245, prune :265, lock :293, unlock :307) — classification
     stays in the command, the helper is untouched. The force retry
     (worktree-removal.ts:95) never sees the code on the second attempt
     (git succeeds).
3. **`CheckoutWithStashResult.staged_preserved: bool`** (serde camelCase →
   `stagedPreserved`). Builder-check Q2 enumerated ALL 10 construction
   sites (9 production + 1 serialization test at branch.rs:3254): `false`
   lands at EXACTLY ONE — the retry-clean path branch.rs:1498 (the retry
   drops `reinstantiate_index` at :1451-1454, which is precisely why the
   caveat exists); the other 9 set `true` (the first pass DOES reinstate
   via :1381). The retry path KEEPS the caveat prose (the message is the
   toast body). TS mirror branches-tags.ts:268-276 gains the field.

### Part 2 — Frontend migration (13 sites)

- ui-forks.ts:305 → `result.error?.code === 'NO_CREDENTIAL'` (regex out;
  the loose-divergence note dies with it).
- ui-account-repo-picker.ts:414 → a code rung added to the existing ladder
  (gate → AUTH_REQUIRED → NO_CREDENTIAL → api fallback).
- 5 toast sites → `data.stagedPreserved ? 'warning' : 'info'` (the 5x
  duplicated ternary collapses; no helper needed — the field IS the helper).
- ui-branch-list.ts:1847, ui-branch-cleanup-dialog.ts:1391 →
  `code === 'BRANCH_NOT_MERGED'`.
- worktree-removal.ts:109-111 → `isDirtyWorktreeError` reads the code
  (signature message → error object; Q8: ripple).
- ui-stash-list.ts:879-884, ui-cherry-pick-dialog.ts:338-341 → code-first +
  prose fallback STAYS (R-D6-2: the fallback is load-bearing — git2
  stash-apply conflicts arrive as OperationFailed prose today). Comment
  re-tense: the fallback is now legacy-path, not the norm.
- error-suggestion.service.ts → FOUR code-first rules (Q5 settled): extend
  `ErrorContext` (error-suggestion.service.ts:15-26) with `code?: string` —
  7 of the 8 call sites already pass a context object; remotes.ts:1198 maps
  the event channel's `errorCode` into it. `showErrorWithSuggestion`'s
  signature untouched. Code check leads, prose includes remain as fallback,
  for: REMOTE_OPERATION_IN_FLIGHT (:51-52), OPERATION_TIMEOUT (:208),
  OPERATION_CANCELLED (:219), and BRANCH_NOT_MERGED (:131-146 — builder
  flagged the overlap; R-D6-9 makes it code-first like the other three;
  the prose survives byte-identically, so the fallback still catches any
  path that does not go through delete_branch). The other ~9 libgit2-prose
  rules untouched.

### Part 3 — the pin (registry + contract test, D1d style)

- **Registry** `src/services/error-codes.ts`: every code the app knows —
  backend-mapped (mirrors error.rs) and frontend-invented (`COMMAND_ERROR`,
  `BLOCKED`, `CANCELLED`, each with its emitter documented in a comment).
- **Contract** `scripts/error-code-contract.mjs` + `.test.mjs`, wired into
  the `test:contract` harness (Q7: package.json:16 is an EXPLICIT 12-file
  list under `node --test` — append the new file there; nothing
  auto-discovers):
  - Extract backend codes from error.rs's single mapping (post-dedup there
    is exactly one).
  - Extract frontend code literals from src/ non-test files — Q6's full
    population, THREE regexes, SCREAMING_CASE-only captures to dodge
    locale/prose false positives:
    1. comparison on `.code` / `.errorCode` (quote-agnostic):
       `\.code\s*!?==\s*['"]([A-Z_]+)['"]` plus
       `errorCode\s*!?==\s*['"]([A-Z_]+)['"]` (the event channel spells
       it `errorCode` with DOUBLE quotes — remotes.ts:1143-1144/:1164).
    2. local-variable form: `\bcode\s*!?==\s*['"]([A-Z_]+)['"]` —
       remote-operations.service.ts:392-394 binds
       `const code = result.error?.code` and a `\.code` regex MISSES it.
    3. construction + indirection: `\bcode:\s*['"]([A-Z_]+)['"]` (22 sites)
       and `\bconst\s+\w*CODE\w*\s*=\s*['"]([A-Z_]+)['"]` (the only such
       const in non-test src is MERGE_CONFLICT_CODE, fork.service.ts:31,
       compared at :157).
    Known constraint (documented): a comparison against a const NOT named
    `*CODE*` escapes regex 3; the extractor flags unresolved
    `=== \w+_CODE\b` references instead of silently missing them.
    Verified zero-hit forms (absent in non-test src): `.code !==`,
    `.code?.`, `code.includes(...)`, template-literal `code:`, `switch (code)`.
    The extractor is dumb, ambiguity-throwing, and itself tested (D1d
    lessons; ipc-contract.test.mjs is the template).
  - Assert: scanned literals ⊆ registry; registry-backend-set ==
    error.rs-set (BOTH directions — re-widening either side goes red);
    frontend-invented set exactly the whitelist — SIX codes, not three
    (builder Q6: the scan population also contains REMOTE_LIST_FAILED
    (remotes.ts:395/:1359), CREDENTIAL_ERROR (providers.ts x8),
    CLIPBOARD_ERROR (ai-workspace.ts:438); with three whitelisted the pin
    REDS ON DAY ONE). BLOCKED is DUAL-ORIGIN — error.rs:185 maps
    `NetworkBlocked` → "BLOCKED" AND 9 frontend sites construct it (shared
    :597, ai.service :239, ai-explain :121, ai-review :137, mcp.service
    :248/:264, update.service :77) — the registry marks it dual and the
    set-equality logic tolerates the overlap. Frontend-side constructions
    of BACKEND codes (OPERATION_CANCELLED repository.ts:86, REMOTE_NOT_FOUND
    remotes.ts:1027) need no whitelist entry — they are in the backend set.
- Rust unit pins: the three new variants' serialized codes; emitter pins
  (token resolvers x3, delete_branch x2, worktree remove dirty path);
  `staged_preserved` assertions (branch.rs:3536-3542 extended; new
  construction-site assertions).

### Part 4 — Test-surface updates (checklist)

- ui-forks.test.ts:147-163 — message-only mock (`new Error(...)`) → code
  shape `{ code: 'NO_CREDENTIAL', message: ... }`.
- ui-account-repo-picker.test.ts:488-530 AND :883-898 — THREE
  OPERATION_FAILED-shaped rejections → NO_CREDENTIAL code. Builder-check
  gap #1: the :883-898 "locks Reconnect and Retry when the account has no
  credential" test is LOAD-BEARING — without retargeting it fails
  post-migration because the prose rung it keys off disappears.
- ui-branch-list.test.ts:1058-1073; ui-branch-cleanup-dialog.test.ts:993/
  1071/1121/1222/1278/1325 (six) — → BRANCH_NOT_MERGED.
- worktree-removal.test.ts:15/63/186-212 — DIRTY stderr constant stays as
  the MESSAGE; the rejection gains `code: 'WORKTREE_DIRTY'`.
- ui-worktree-dialog-force.test.ts:12/:55-61 — the dialog-side DIRTY mock
  (builder-check gap #2) gains `code: 'WORKTREE_DIRTY'` or the dialog's
  force-escalation test fails. Q8: isDirtyWorktreeError's entire ripple is
  ONE call site (worktree-removal.ts:80) + these TWO mocks; flow callers
  (ui-worktree-dialog.ts:658, ui-worktree-list.ts:176) consume
  RemoveWorktreeOutcome and are unaffected; the :214-224 unrelated-failure
  test keeps working (code mismatch → no force retry).
- error-suggestion.service.test.ts — code-first cases for the 4 rules;
  prose-fallback cases stay (the prose-smuggled cases at :91/:114/:121).
- app-shell-pull-stash-copy.integration.test.ts:667-682 — handleAutoStashToast
  off `stagedPreserved` (the hand-built data object at :672-675 gains
  `stagedPreserved: false`; caveat-prose assertion may stay on the message).
- branch.service.test.ts:285-301 — phantoms: BRANCH_NOT_MERGED (:296)
  becomes real (mock stays, now honest); CANNOT_DELETE_CURRENT (:287) is
  RETARGETED (Q4, settled by vendored libgit2 source — branch.c:203-210:
  `git_branch_delete` refuses the current HEAD with "cannot delete branch
  '%s' as it is the current HEAD of the repository.", GIT_ERROR_REFERENCE →
  git2 Reference class → `Git` variant) at the honest wire shape
  `{ code: 'GIT_ERROR', message: "Git error: cannot delete branch 'main' as
  it is the current HEAD of the repository." }`. The phantom dies; the
  pass-through pin keeps its intent.
- Rust: branch.rs:3254 serialization test asserts `stagedPreserved`; the
  :3536-3542 caveat test keeps its prose assertion + gains the field.
- e2e: forks.spec.ts:91-99 and clone-from-account.spec.ts:915-931 —
  `injectCommandError` gains the code parameter (helper already supports
  it, test-helpers.ts:119-149); prose-only injections become code+message.
- git-command-format.ts:54-62 comment — re-tense (redaction is display;
  the two components are no longer the correctness rationale).

## Questions for the builder-check

- **Q1** CredentialNotConfigured payload: provider-carrying (Display
  "{provider} token not configured" byte-identical) vs unit variant? Verify
  the three emitters' current prose bytes and every test asserting them.
- **Q2** Enumerate EVERY `CheckoutWithStashResult { ... }` construction site
  in Rust (count + file:line) for the staged_preserved fill.
- **Q3** The remove_worktree command path: where run_git_command is called
  for removal, which commands share the helper (list/add/prune/...), and
  the exact classification point for WORKTREE_DIRTY.
- **Q4** CANNOT_DELETE_CURRENT: run `test_delete_current_branch_fails` (or
  read git2's error) to establish what delete_branch ACTUALLY emits for the
  current branch (expected: Git variant / GIT_ERROR + git2 prose). Then
  decide: retarget the branch.service.test.ts mock at the honest wire shape,
  or leave the mock and document it as a pass-through pin only.
- **Q5** error-suggestion signature: inspect all 8 call sites — how many
  hold `result.error?.code` in hand? Minimal change shape for code-first.
- **Q6** Extractor forms: enumerate every shape in which a code literal is
  compared or constructed across src/ non-test (including the `errorCode`
  event-channel comparisons at remotes.ts:1142-1144 with DOUBLE quotes, and
  const-assigned literals like MERGE_CONFLICT_CODE) — the regexes must
  cover the real population or the contract under-pins.
- **Q7** The test:contract harness: package.json script wiring, how
  ipc-contract.test.mjs is invoked, where the new suite registers.
- **Q8** isDirtyWorktreeError signature ripple (message?: string → error
  object): call sites, tests, typecheck surface.
- **Q9** Divergence blast radius (for the record): any OTHER backend
  emitters of "* not configured" prose that the forks' loose
  `/not configured/i` would have matched (grep the Rust tree for "not
  configured").

## Builder-check verdict (2026-12-31, ses_d309ddd9affedXNZ0dWXxYyFoq)

Method: full spec read + anchor-by-anchor verification + two completeness
sweeps of non-test src/ + static reading of the vendored libgit2 source.
Verdict: **every cited anchor holds** (five cosmetic off-by-ones, zero
wrong lines); the dual 31-arm mappings are line-by-line identical (the
dedup is a true refactor); the phantom-code claim is exact; Q4 is settled
by libgit2 source. Four substantive corrections, all folded above:

1. Two unlisted SURVIVOR classifiers (R-D6-10) — near-miss section.
2. Two missed Part-4 test files (picker :883-898, ui-worktree-dialog-force)
   — checklist.
3. Whitelist under-scoped: the scan population reds a three-code pin on day
   one; six codes, BLOCKED dual-origin (R-D6-11) — Part 3.
4. The picker/Bitbucket false-negative is LIVE and the three-emitter switch
   does not fix it (R-D6-8) — fourth emitter.

Question answers (evidence in the session; conclusions folded into the
design above):

| Q | Answer |
|---|---|
| Q1 | Provider-carrying `{ provider }`; zero Rust-test prose pins; classified paths never display the message |
| Q2 | 10 construction sites (9 prod + 1 test); `false` only at branch.rs:1498 |
| Q3 | Classify in remove_worktree's closure at worktree.rs:245; helper shared by 6 commands, untouched |
| Q4 | RETARGET the mock: libgit2 branch.c:203-210 → GIT_ERROR + "cannot delete branch ... current HEAD" prose |
| Q5 | `ErrorContext.code?: string`; all 8 call sites hold the code (remotes.ts:1198 maps errorCode) |
| Q6 | Three regexes + SCREAMING_CASE guard; whitelist six; BLOCKED dual-origin; const-indirection constraint documented |
| Q7 | package.json:16 explicit 12-file list — append error-code-contract.test.mjs |
| Q8 | Ripple = 1 call site + 2 test mocks; flow callers unaffected |
| Q9 | 7 emitters of the prose family; forks radius empty today; picker/Bitbucket gap live → R-D6-8 |

## Rulings (author-settled; builder-check folded)

- R-D6-1: worktree classification lives in the BACKEND; the prose contract
  with the frontend retires; `LC_ALL=C` demotes to an internal stability
  contract (message still displayed, still pinned by tests).
- R-D6-2: Group E hybrid sites keep the prose fallback — load-bearing for
  git2 stash-apply conflicts that arrive as OperationFailed prose.
- R-D6-3: `details` stays on the wire shape (known-dead extension point);
  deleting it buys zero behavior.
- R-D6-4: error.rs de-dup is IN D6 scope — three new variants written into
  a hand-copied match three times is exactly the drift the pin exists to end.
- R-D6-5: suggestion service prose rules (the ~9 libgit2 ones) are
  documented survivors, not debt.
- R-D6-6: BRANCH_NOT_MERGED phantom promotes to a real variant;
  CANNOT_DELETE_CURRENT retargeted at the honest GIT_ERROR wire shape (Q4).
- R-D6-7: copilot's token message stays OperationFailed — no classifier,
  trait change is scope creep.
- R-D6-8 (builder-check Q9): bitbucket.rs:208-210 switches as a FOURTH
  emitter — the picker's live false-negative ("credentials" prose vs
  `/token not configured/i`) closes instead of being documented; the only
  wire byte change is "credentials"→"token" (no pin, no display path).
- R-D6-9 (builder-check Group F note): the suggestion service's
  'not fully merged' rule (:131-146) goes code-first (BRANCH_NOT_MERGED
  leads, prose fallback) — FOUR code-first rules total.
- R-D6-10 (builder-check sweep): `abortFailedBecauseNoOperation`
  (ui-conflict-resolution-dialog.ts:1049/:1172-1185) and the diff-view
  stale-error clear (ui-diff-view.ts:1330 ← diff.rs:339/:423) are
  documented message-classifier SURVIVORS — no backend code exists for
  their states; cited in the registry comments.
- R-D6-11 (builder-check Q6): frontend-invented whitelist is SIX codes
  (COMMAND_ERROR, BLOCKED, CANCELLED, REMOTE_LIST_FAILED, CREDENTIAL_ERROR,
  CLIPBOARD_ERROR); BLOCKED dual-origin (backend NetworkBlocked + 9
  frontend constructions); the three-code whitelist would red the pin on
  day one.
- R-D6-12 (harness): explicit model on subagent dispatch is a sanctioned
  recovery when the default resolution reports "not ready" (two consecutive
  dispatch failures; the models tool's active status does not imply a ready
  endpoint; the session's own model is the empirical choice).

## Verification facts

Author-verified anchors (2026-12-31, session, against tree @ 8073e86):
error.rs:143-243 (ErrorResponse + BOTH mappings, OperationTimeout shared
code); branch.rs:1013-1038 (struct), :225-268 (both unmerged emitters +
unborn-HEAD comment), :194-225 (delete_branch entry, no current-branch
refusal), :1488-1517 (retry path + caveat format!), :1936-1950 (current-
branch test fails via git2); ui-forks.ts:295-312; ui-account-repo-picker.ts:400-421
(ladder); worktree.rs:28-67 (run_git_command + LC_ALL comment); github.rs:255-279;
gitlab.rs:1-30; azure_devops.rs:100-119; github_copilot.rs:100/164 (grep);
worktree-removal.ts:70-112; error-suggestion.service.ts:40-84/200-249;
shared.ts:540-601; branch.service.test.ts:275-304 (phantom mocks);
ui-shell.ts:2820-2847 + grep: exactly 5 staged-status sites; branch-rules
protection prose (near-miss). Recon: ses_d332dc62affe76HnZ4wZv3b55v.
Builder-check (ses_d309ddd9affedXNZ0dWXxYyFoq): every cited anchor verified
against the tree -- five cosmetic off-by-ones, zero wrong lines; dual 31-arm
mappings line-by-line identical; Q4 settled by vendored libgit2 source
(branch.c:203-210). Four substantive corrections folded in (see Builder-check
verdict section). Full report lives in the session.
Cosmetic anchor corrections applied inline: worktree.rs fn is :35-62;
test-helpers.ts :119-149; worktree-removal decline test ends :212;
~25 code-switch sites is really ~30 expressions / 17 files; ~9 emitters is
7 in-scope.