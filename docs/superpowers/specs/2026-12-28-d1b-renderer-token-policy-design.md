# D1b: Renderer Token Policy — Design

- **Date:** 2026-12-28
- **Status:** pending approval (rev 2 — incorporates the builder check)
- **Source:** GitCraft audit, finding #3 (defense-in-depth: XSS radius = user-level code execution), batch D1 sub-item b (`.superpowers/sdd/2026-12-25-audit-batch-abcd/progress.md`)
- **Predecessor:** D1a (capability narrowing, closed 2026-12-28, `557f34b..92d6af0`)

## Intent and why

The audit's finding: the renderer process can retrieve **plaintext integration tokens** at
runtime — `get_keyring_token` (`src/services/credential.service.ts:74-75`, Rust side
`src-tauri/src/commands/credentials.rs:1280`) returns the full secret as
`Option<String>` — while the AI API key exposes only `has_api_key: bool`
(`src-tauri/src/services/ai/mod.rs:210`). Policy inconsistency: any escape degradation in
the frontend (one innerHTML sink, one eval) hands an attacker every stored git-host
credential — GitHub/GitLab/Bitbucket/Azure DevOps PATs, OAuth access tokens, and refresh
tokens — because the keyring keys are enumerable from the renderer's own account store.

The renderer-as-courier architecture makes this load-bearing rather than vestigial: the
renderer reads the token back, then passes it **as a command argument** to backend provider
commands (the token crosses IPC twice: backend → renderer → backend parameter). The
backend's own fallback resolution only knows the GitHub App installation token — it cannot
resolve per-account tokens, because account selection lives in the renderer.

**Goal:** the renderer never holds a plaintext token. The backend resolves tokens by
`account_id` at point of use; the IPC read command leaves the surface. This is the only
option (of three considered) that actually shrinks the XSS radius — it aligns the git-host
token policy with the AI-key policy instead of merely documenting the difference.

## Current state (recon facts, verified 2026-12-28, corrected by builder check)

### The read path

- Rust: `get_keyring_token(key) -> Result<Option<String>>` (`commands/credentials.rs:1280`),
  service `gitcraft-integrations`; platform internals: macOS `security` CLI,
  Windows Credential Manager (2560-byte chunking in `keyring_util`), Linux Secret Service.
- Frontend wrapper: `keyringGet` (`credential.service.ts:74`); a second wrapper
  `getKeyringToken` (`src/services/git/security-credentials.ts:593`) has **zero non-test
  callers** — dead code. The non-test invocation set of the command is exactly two sites:
  `credential.service.ts:75` and the dead wrapper.

### Five renderer consumption classes of the plaintext token

1. **Courier to backend commands** (~15 call-site clusters): `getFreshTokenForAccount` /
   `getFreshAccountToken` / `getAccountToken` / `getToken` results are passed as `token`
   arguments to backend commands. Sites: `git/shared.ts` (getCloneToken + ADO/GitLab/
   Bitbucket branches, resolveRepoToken), `git/providers.ts` (PR list/detail/create/update,
   `check*ConnectionWithToken`, `getRepoToken`), `git/remotes.ts`,
   `commands/remote/fetch_pull.rs` + `remote/push.rs` flows (fetch/pull/push and the
   window-focus background fetch, fed by `getRepoToken`/`remote.service`),
   `unified-profile.service.ts` (background account validation, every 5 minutes), the four
   provider dialogs (connection check, PR/runs/issues/releases lists, repo picker),
   `pull-request.service.ts`, `syncAdoGitCredentials` call, tag push, branch delete,
   submodule update, autofetch.
2. **OAuth refresh orchestration** (`credential.service.ts:462-532`): `getFreshAccountToken`
   reads the `${key}_oauth` bundle, computes expiry (5-minute window), calls backend
   `oauth_refresh_token` (HTTP lives in Rust, `commands/oauth.rs:606`), persists the
   rotated bundle with mid-refresh change detection (re-reads the bundle; discards the
   refresh if the stored refresh token changed while in flight), single-flight per
   account via an in-memory promise map. The only non-test caller of the TS `refreshToken`
   wrapper (`oauth.service.ts:530`) is `getFreshAccountToken` itself.
3. **Connection checks / profile validation**: `check*ConnectionWithToken(token)` —
   backend commands taking a token parameter.
4. **Existence checks**: `hasCredential` / `hasToken` / `hasAccountToken` currently do a
   **full plaintext read + length check**. Builder check: these have **no callers outside
   `credential.service.ts` itself** (only service-internal uses and unit tests) — the class
   is dead service surface, not a live consumer needing a replacement.
5. **Legacy token reads**: the legacy single-token chain lives entirely in the frontend —
   `getGitHubToken`/`getAdoToken`/`getGitLabToken` (`providers.ts:215/963/1328`) do
   default-account-then-`XCredentials.getToken()`; `getCloneToken` has its own legacy
   branches with deliberate gating (`shared.ts:771-801`: ADO legacy is org-agnostic and
   pointedly bypasses the default account; GitLab legacy is gitlab.com-host-gated so a
   self-hosted instance's token does not ride gitlab.com; Bitbucket legacy is **two keys**,
   `bitbucket_username` + `bitbucket_password`, assembled into `bbapp:user:pass`).
   `migrateLegacyToken` (the copy operation) has **zero callers** — dead surface.

### The courier surface (backend side)

**93 `token: Option<String>` command parameters across 13 files** (builder-check
correction — the first recon pass missed the `commands/remote/` subdirectory):
github.rs 31, azure_devops.rs 15, gitlab.rs 14, bitbucket.rs 12,
**remote/fetch_pull.rs 6, remote/push.rs 5**, tags.rs 3, lfs.rs 2, autofetch.rs 1,
branch.rs 1, repository.rs 1 (clone), submodule.rs 1 (plus a separate `token_remote`
parameter), mcp_client.rs 1 (`save_external_mcp_server` — a **write** path, not a courier).

Backend fallback resolution (`resolve_github_token_optional`, `commands/github.rs:261`):
caller token, else GitHub App installation token, else `None` (anonymous reads for public
repos). **No per-account resolution and no legacy-key resolution** — both live frontend-side
today. Provider precedence lives in `pick_token` (caller wins over App).

### Token flows that are NOT readbacks (write / input direction — stay)

- PAT entry in dialogs: user types token → `check*ConnectionWithToken(tokenToSave)`
  verifies → `store_keyring_token` saves. (gitlab dialog:1240, github dialog:1622.)
- OAuth connect: `oauth_exchange_code` returns the bundle to the renderer → verify →
  `storeAccountOAuthToken` saves (access token under the main key, bundle under
  `${key}_oauth`).
- `save_external_mcp_server` token parameter (MCP server config).
- GitHub App config: backend-internal keyring read already (`get_github_app_config`
  returns `{appId, installationId}`, no key).

### Client credentials for refresh

`refreshToken` (`oauth.service.ts:530`) supplies `clientId`/`clientSecret` from frontend
constant maps `OAUTH_CLIENT_IDS` / `OAUTH_CLIENT_SECRETS` (Bitbucket and GitHub use the
secret; GitLab/Entra are PKCE public clients). Builder-check correction: a
`get_oauth_client_id` command does **not** exist on the Rust side and has no frontend
invocation site — only three dialog-test mocks return `null` defensively. Client id flows
as a **parameter** to the flow-start commands, and the exchange falls back to the stored
flow's client_id (`oauth.rs:481-484`). The resolver therefore needs a **Rust port of the
constant maps** as its client-credential source.

### Account metadata

Accounts live in the renderer (zustand `unified-profile.store.ts`, `getAccountById`);
the backend persists assignments but the host→account lookup (`findGitLabAccountForHost`,
`findAdoAccountForOrg`, ...) is frontend logic. Under D1b the renderer keeps resolving
**which** account; the backend only reads **the token** for the given `account_id`.

## Goals

1. Remove `get_keyring_token` from the IPC surface (the Rust-internal function stays).
2. Backend resolves account tokens by `account_id` at point of use, including OAuth
   refresh orchestration (port from `credential.service.ts`) and the **legacy single-token
   chain** (absorbed into the resolver — see §1).
3. Migrate every renderer courier site to pass `account_id` instead of a read-back token.
4. Existence checks and `migrateLegacyToken` die with the read layer (no replacement
   commands — both are callerless service surface, builder-check verified).
5. Contract pin: `get_keyring_token` (and `oauth_refresh_token`, callerless after the port)
   leave `generate_handler!`; a test asserts no frontend invocation site remains
   (D1a-style, both directions).

## Non-goals

- **Write paths**: `store_keyring_token` / `delete_keyring_token` stay as IPC (PAT entry,
  OAuth bundle persistence, MCP server token). A compromised renderer can still *overwrite*
  tokens (integrity) — same as today; only *exfiltration by read* is eliminated. Noted,
  not fixed.
- **Dead token parameters**: commands whose `token` parameter no renderer site fills after
  migration keep it (cleanup belongs to D1d, the IPC surface narrowing).
- **Backend account registry**: host→account resolution stays frontend; the backend needs
  no account list.
- **MCP server tokens** (write path) and the GitHub App config flow (already backend-internal).
- **Network gate semantics**: every existing guard (`guard_url` on refresh,
  `guard_remote_url`, allowlists) is preserved as-is, not redesigned.

## Anti-goals

- Weakening multi-account semantics (per-account tokens, legacy fallback, App
  installation precedence, anonymous public-repo reads all keep working).
- Breaking autofetch (background timer must keep authenticating after the token crosses).
- Touching `fs:scope`/capability surface (D1a closed) or the PTY/execution surface (D1c).

## Constraints

- Gates stay green: frontend build before cargo steps; `npm test` (contracts + web-test-
  runner ~6910), `typecheck`, `lint`, `cargo test --lib --tests` (3025 lib + 13 integration).
- ~30 frontend test files mock `get_keyring_token` via `invokeCommand` stubs; they change
  with the migration. `e2e/tests/stacked-prs.spec.ts:107` waits on the command name itself
  — it changes shape, not just values.
- Keyring platform internals (macOS `security` CLI, Windows chunking, Linux Secret
  Service) are reached through the existing Rust helpers — the resolver reuses them, no
  new storage layer.
- Windows host tooling: `npm.cmd`/`npx.cmd`; commit messages via `git commit -F`.
- Conventional commits, atomic, explicit `git add` paths; English commit messages.
- Ledger per plan; ledgers pure ASCII.

## Approaches considered

- **A. Full alignment (chosen)** — backend resolves by `account_id`; refresh orchestration
  ports to Rust; `get_keyring_token` leaves IPC. The only option that removes plaintext
  tokens from the renderer. Project-scale: ~92 courier parameters, ~15 call-site clusters,
  a refresh port, a legacy-resolution absorption, and large test-surface rework.
- **B. Partial alignment** — boolean existence command + refresh to backend, courier kept.
  The courier still needs plaintext, so the XSS radius barely shrinks; effectively A's
  first step without its payoff. Rejected (the existence command itself turned out to be
  callerless — builder check).
- **C. Document + pin** — record the policy difference (AI key backend-only vs git-host
  tokens renderer-consumed) and pin it. Zero radius change; honest only if the courier
  architecture is accepted as-is. Rejected (user picked A).

## Design

### 1. Rust account-token resolver

New internal function (location: `commands/credentials.rs` or a
`services/account_token.rs` — builder's call):

```rust
async fn resolve_account_token(
    integration_type: &str,
    account_id: Option<&str>,
    instance_url: Option<&str>,   // GitLab/Entra refresh needs it; see §2 note
    remote_hint: Option<&str>,    // legacy host gating; see below
) -> Result<Option<String>>
```

Semantics (mirroring `credential.service.ts` + the frontend legacy chains exactly — the
port is a fidelity job):

- **account_id present:** key `{integration_type}_token_{account_id}`; companion bundle
  `{key}_oauth` holding `{accessToken, refreshToken?, expiresAt?}` JSON.
  - No bundle → return the plain stored token (PAT semantics); absent → `None`.
  - Bundle with no `expiresAt` → treated as valid (matches `isOAuthTokenExpiring`).
  - Bundle expiring within 5 minutes **and** having a refresh token → refresh, then persist
    the rotated bundle (`accessToken`, rotated-or-previous `refreshToken`, recomputed
    `expiresAt`).
  - Mid-refresh change detection: re-read the bundle after the refresh round trip; if its
    `refreshToken` differs from the one used, discard the refresh result and fall back to
    the freshly-read stored token (a PAT save or delete raced the refresh).
  - Refresh failure → log + fall back to the stored access token (never hard-fail a git
    operation because a refresh failed).
- **account_id absent — legacy chain** (absorbed from the frontend, per builder Q1):
  per-type legacy keys (`github_token`, `gitlab_token`, `azure_devops_token`,
  `bitbucket_username` + `bitbucket_password`). The per-host gating the frontend applies
  today is replicated in Rust using `remote_hint`: GitLab legacy only for gitlab.com
  hosts; ADO legacy org-agnostic (deliberately bypassing any default account); Bitbucket
  pair assembled into `bbapp:<user>:<pass>` (the `APP_PASSWORD_PREFIX` constant already
  exists Rust-side in `commands/bitbucket.rs`). A command with no host context (e.g. a PR
  list for a known provider) passes `remote_hint: None` and takes the type's default
  legacy key, matching `getGitHubToken`-style default-account-then-legacy ordering with
  the account tried first.
- **Error semantics** (builder Q4, my call): the resolver distinguishes `Err` (keychain
  could not be read) from `Ok(None)` (no credential). Migrated commands **propagate
  `Err`** as a command error — a locked/refusing keychain surfaces legibly (the repo's
  established philosophy, `interpret_keychain_read` and the `keyringGet` throw exist for
  exactly this) instead of silently degrading to anonymous. `Ok(None)` proceeds down the
  fallback chain (App / legacy / anonymous) as today. **Documented exception: autofetch** —
  a tick that hits `Err` logs and skips the tick (the timer survives; anti-goal).
- **Client credentials:** Rust port of `OAUTH_CLIENT_IDS` / `OAUTH_CLIENT_SECRETS`
  (frontend constants remain the source for flow initiation; the maps are duplicated, not
  moved — flow start still takes client_id as a parameter). Anti-drift: a contract test
  asserts the two maps agree entry-for-entry (both directions, D1a-style).
- **Single-flight:** concurrent resolutions for the same account share one refresh
  (per-account async mutex or equivalent; today's renderer uses an in-flight promise map).
- Instance URL: passed by callers that have it (account config; autofetch already stores
  it); absent → provider default (gitlab.com / Entra tenant from org), matching today's
  `instanceUrl || undefined` call shape.

### 2. Command migration rule

**Every `token: Option<String>` parameter that a renderer courier site fills from a
keyring readback becomes `account_id: Option<String>`** (submodule's `token_remote` →
`account_id_remote`; provider implied by the command's own file/module). GitLab and
Azure DevOps commands additionally gain an optional `instance_url: Option<String>`
parameter beside `account_id` (builder Q3, my call — explicit parameter over a bundle
format migration; the account config carries the URL and autofetch already stores it;
~29 commands in gitlab.rs + azure_devops.rs; commands with no instance context omit it
and the resolver uses the provider default).

Resolution order inside a migrated command:

1. `account_id` present → resolver account mode.
2. else → resolver legacy mode (with `remote_hint` where the command has a URL/path),
   then the command's existing fallback chain, unchanged (GitHub App installation token,
   `pick_token` caller-over-App precedence, anonymous).

Commands whose `token` parameter is filled from a **write/input flow** (dialog
`tokenToSave` verification, MCP server save) keep their token parameter. The per-command
triage of all 93 parameters is plan-phase work; the doc's rule is the decision.

`autofetch`: `AutoFetchState` stores `account_id` (+ instance URL where needed) instead
of a token; each tick resolves through the resolver (Err → skip tick, per §1).

`clone_repository` / `lfs_*` / `push_tag` / `delete_remote_tag` / `delete_remote_branch` /
`update_submodules` / `remote/fetch_pull.rs` / `remote/push.rs` flows: renderer still
resolves host→account (frontend logic) and passes `account_id`; backend resolves at use
time.

`syncAdoGitCredentials` (builder Q5, my call): becomes backend command
`sync_ado_git_credentials(organization, account_id)` — resolves (bundle-aware, so the
sync writes the **post-refresh** token) then performs the git-credential writes
internally; the frontend's `${org}::${token}` dedup moves backend-side (dedup on the
resolved token value). The frontend function (providers.ts:32) and both call sites
(shared.ts:996, unified-profile.service.ts:776) go away.

### 3. New backend commands

- `sync_ado_git_credentials(organization, account_id)` — per §2.

(Builder Q7 killed the two originally planned additions: `has_keyring_entry` — the
existence checks have no callers outside the service, so they die with the read layer
instead of being replaced; `migrate_legacy_token` — `migrateLegacyToken` has zero callers,
dead surface. A never-invoked command would be flagged by the contract test's own
uncalled-report on day one, in a project whose point is surface narrowing.)

### 4. Renderer deletions and remainders

Deleted (read layer): `keyringGet` and everything reading through it — `getCredential`,
`AccountCredentials.getToken/hasToken`, `getAccountToken`, `getFreshAccountToken`,
`getFreshTokenForAccount`, `getAccountOAuthToken`, `isOAuthTokenExpiring`,
`migrateLegacyToken`, `inFlightTokenRefreshes`, `hasCredential`/`hasAccountToken` (callerless);
the dead `getKeyringToken` wrapper (`security-credentials.ts:593`); the TS `refreshToken`
wrapper (`oauth.service.ts:530`, callerless after the port — builder-check minor);
`syncAdoGitCredentials` (providers.ts:32); the `OAuthTokenData` type if unreferenced.

Remain (write layer + metadata): `keyringStore`, `keyringDelete`, `storeCredential`
family, `storeAccountToken`, `storeAccountOAuthToken` (post-exchange persistence),
`formatBitbucketAppPasswordCredential`, key construction (`getAccountCredentialKey`),
account store/metadata, dialog input flows, `OAUTH_CLIENT_IDS`/`SECRETS` (flow initiation).

Connection checks: background validation (`unified-profile.service.ts`) and dialog
account checks pass `account_id`; the input-direction verification
(`check*ConnectionWithToken(tokenToSave)`) keeps the token parameter — same command,
optional `account_id` added (builder's call: one command with both parameters vs. split).

### 5. IPC command fate table

| Command | Fate |
|---|---|
| `get_keyring_token` | **Removed from `generate_handler!`** (Rust-internal `pub fn` stays; the contract test's "backend commands nothing calls" report no longer lists it) |
| `store_keyring_token` | Kept (write path) |
| `delete_keyring_token` | Kept |
| `oauth_refresh_token` | **Removed from IPC** — the only non-test caller of TS `refreshToken` is `getFreshAccountToken` (builder-check verified); the Rust-internal refresh stays for the resolver |
| `get_oauth_client_id` | No change — **phantom**: no Rust command, no frontend caller; only defensive test mocks. (Doc rev 1 claimed it existed; corrected.) |
| `sync_ado_git_credentials` | New |
| ~92 provider/transport commands | Migrated parameter (`token` → `account_id`, + `instance_url` on gitlab/ado) per the rule |

### 6. Contract pin

D1a-style, both directions:

- A static check that no non-test site in `src/` invokes `get_keyring_token` (and
  `oauth_refresh_token`) — the `ipc-contract.test.mjs` extraction helpers
  (`extractInvocations`, `parseHandlerList`, `compareContracts`) are the natural home, or a
  dedicated contract test following `capability-scope.test.mjs`.
- Both names absent from the Rust `generate_handler!` list (the ipc-contract test already
  parses it).
- A PRESENT-direction guard: the resolver's Rust unit tests pin behavior (§7), so the
  absence pin cannot pass vacuously by deleting the feature. Plus the client-credential
  map agreement test (§1).

### 7. Test strategy

- **Rust unit tests** for the resolver: PAT fallback; bundle valid/not-expiring; expiring
  + refresh; rotated-bundle persistence; mid-refresh change detection (discard path);
  refresh failure fallback; single-flight; absent key; legacy chain per type incl.
  Bitbucket pair assembly and host gating; Err-vs-None propagation. Port the semantics of
  `credential.service.refresh.test.ts` (~230 lines) to Rust.
- **Frontend mock suites** (~30 files mocking `get_keyring_token`): update to the new
  command shapes (account_id flows).
- **ipc-contract**: handler-list + invocation-set assertions per §6.
- **network-gate-coverage.test.ts**: command list update (line 245 lists the keyring
  trio).
- **e2e**: the tauri-mock fixtures that answer `get_keyring_token` update to the new
  shapes (`stacked-prs.spec.ts:107` waits on the command name); workspace/OAuth e2e
  re-run targeted.

### 8. Migration order (risk-ranked, commit split is the plan's call)

1. **Resolver + Rust tests** (additive; nothing wired yet) — the fidelity core, reviewed
   against `credential.service.ts` and the frontend legacy chains line by line.
2. **Backend commands**: `sync_ado_git_credentials`; then provider/transport command
   migration. Staged option: `account_id` added alongside `token` (token takes precedence)
   during migration, renderer sites moved file-by-file, token parameters removed in a
   cleanup pass — or a hard switch per file. Plan decides.
3. **Renderer call sites**: courier clusters → `account_id`; refresh orchestration
   deleted; legacy chains deleted (absorbed); dead wrapper + `refreshToken` +
   `syncAdoGitCredentials` deleted.
4. **IPC removal + pin**: `get_keyring_token` and `oauth_refresh_token` leave
   `generate_handler!`; contract tests land.
5. **Full verification**: build → cargo check → npm test → typecheck → lint → cargo test
   → targeted e2e → user smoke (connect an account, PR list loads, background validation
   flips status, clone with account auth, legacy-only user still authenticates, OAuth
   refresh after expiry if observable).

## Risks

- **Refresh port fidelity** — the TS orchestration has subtle semantics (change
  detection, rotation, single-flight, fallback). Mitigation: line-by-line port review +
  semantics tests first (§8 step 1).
- **Legacy-chain absorption fidelity** — the frontend gating (ADO org-agnostic bypass,
  GitLab gitlab.com gate, Bitbucket pair assembly) is deliberate; a Rust replica that
  misses a gate mis-authenticates legacy users. Mitigation: per-gate unit tests mirroring
  `shared.ts:771-801` comments.
- **Multi-account resolution regressions** — the fallback chains (App precedence, legacy,
  anonymous) must survive the parameter switch. Mitigation: resolution-order rule §2 is
  explicit; existing provider tests cover the chains.
- **Error-semantics change** — commands now propagate keychain read errors instead of
  degrading (§1, Q4). Deliberate, but user-visible for locked-keychain setups. Mitigation:
  autofetch exception documented; smoke covers a locked-keychain path if testable.
- **autofetch state** — a stored account_id must resolve identically per tick; a resolver
  failure mid-tick must not kill the timer.
- **Test-surface churn** — ~30 mock files; mechanical but broad. Mitigation: migration
  order keeps each commit green (staged parameter option).
- **Client-credential drift** — the Rust map copy vs the frontend maps. Mitigation:
  contract test asserting agreement (§1).

## Left to the builder

- Per-command triage of the 93 `token` parameters (courier vs. input-flow vs. dead).
- Resolver location and single-flight mechanism (per-account `tokio::sync::Mutex` map vs.
  alternative).
- Commit split (staged `account_id`-alongside-`token` vs. hard switch per file).
- `check*Connection*` command shape (one command with optional `account_id` vs. split).
- Exact contract-test home (extend `ipc-contract.test.mjs` vs. dedicated file).
- OIDC account parity: `getFreshTokenForAccount` returns null for OIDC accounts today —
  the resolver must match (no git-host token for OIDC).

## Settled at design time (builder-check rulings, rev 2)

- **Legacy resolution** (Q1): absorbed into the resolver — `account_id: Option`, absent →
  legacy chain with Rust-side host gating and Bitbucket pair assembly. (My call; forced
  by the architecture.)
- **Inventory** (Q2): 93 parameters across 13 files; `remote/fetch_pull.rs` +
  `remote/push.rs` in scope. (Repo fact.)
- **instance_url** (Q3): explicit optional parameter beside `account_id` on gitlab/ado
  commands — not a bundle format migration. (My call; avoids ~29-command format churn.)
- **Resolver errors** (Q4): `Err` propagates as a command error (legible keychain
  failure); `Ok(None)` proceeds down the chain; autofetch skips the tick on `Err`. (My
  call; user-visible — flagged for approval.)
- **syncAdoGitCredentials** (Q5): backend `sync_ado_git_credentials(organization,
  account_id)`, resolve-then-sync with the post-refresh token, dedup backend-side. (My
  call.)
- **get_oauth_client_id** (Q6): phantom; client credentials = Rust port of the frontend
  constant maps + agreement contract test. (Repo fact + my anti-drift call.)
- **has_keyring_entry / migrate_legacy_token** (Q7): both dropped — existence checks and
  `migrateLegacyToken` are callerless; they die with the read layer. (Repo fact + my
  call.)

## Verification

Gates per §8 step 5. Behavioral smoke: connect → PR sidebar loads → background validation
reaches "connected" → clone authenticates via the picked account → legacy-only user
authenticates → (if a refresh-expiring account is available) the token refreshes
transparently. Contract: `get_keyring_token` and `oauth_refresh_token` absent from both
the frontend invocation set and the handler list; resolver unit tests green on every
platform's code paths that CI compiles; client-credential maps agree.