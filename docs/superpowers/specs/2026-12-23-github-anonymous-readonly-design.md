# Anonymous read-only GitHub views for public repositories

Date: 2026-12-23
Status: updated after builder check; awaiting user approval
Area: GitHub integration (sidebar PR panel + GitHub dialog, all four tabs)

## Intent and why

Every GitHub-hosted view in GitCraft — the sidebar pull-request panel and the
GitHub dialog's Pull requests / Issues / Actions / Releases tabs — is gated on
a connected account. With no stored token the UI settles into an
"unauthenticated" empty state ("Not connected to GitHub. Connect an account to
see this repository's pull requests.") and never issues a request. The Rust
layer reinforces this: the read commands resolve a token first and fail with
"GitHub token not configured" when none exists.

That gate is wrong for **public** repositories: the GitHub REST API serves
`pulls`, `issues`, `actions/runs` and `releases` to unauthenticated callers
(60 req/h per IP). A user opening a public repo sees a connect prompt even
though the data is anonymously readable — observed 2026-12-23 with a public
repo where `git pull` works fine (git protocol needs no auth) while the PR
panel demanded an account. The prompt is therefore honest about GitCraft's
credential model but misleading about what the data requires.

Goal: public repositories render the read-only lists on every GitHub surface
without an account; private (or absent) repositories keep the current gate,
with a truthful reason; write operations keep requiring a connection.

## Goals

- Public repo + no account: pull requests, issues, workflow runs and releases
  lists load anonymously and render normally on all surfaces (sidebar PR panel
  and all four GitHub dialog tabs), with a persistent read-only hint.
- The repository's visibility is determined without credentials and cached per
  repo for the session (one anonymous `GET /repos/{owner}/{repo}` per repo).
- Private / missing / rate-limited / unreachable states stay distinguishable
  and never show a misleading "connect" reason when the real cause is
  different, and never claim offline mode is on when it is off.
- Write-entry buttons in anonymous mode are disabled with an explanatory
  hint, never left to fail on submit.
- Existing connected flows (account, legacy token, GitHub App) unchanged.

## Non-goals

- Anonymous access for other providers (GitLab, Bitbucket, Azure DevOps).
- Any write capability anonymously (comments, merges, issue/release creation
  remain gated; the GitHub dialog's connection/account tabs are untouched).
- Changing the connection flows themselves (OAuth / PAT / App).
- Cross-session persistence of the visibility probe (session cache only).
- The welcome mascot / branding / icon surfaces (separate closed batch).

## Constraints

- All GitHub API calls live in `src-tauri/src/commands/github.rs` behind the
  network security gate; the new probe command must honour it (a gate refusal
  stays a gate refusal, never a silent "unreachable").
- `resolve_github_token` has 26 call sites, mostly write paths. Write paths
  must keep failing loudly when no credential exists; only the four read
  commands gain an anonymous branch.
- The GitHub App installation token is minted server-side; the frontend
  `getProviderToken` cannot see it. The anonymous branch in Rust must still
  prefer the App token when configured, so "UI thinks disconnected but an App
  exists" keeps authenticating instead of going anonymous.
- New user-facing strings must go through the lit-localize workflow
  (`localize:extract` + es/fr/zh targets + `localize:build`); zh keeps git
  terms per project convention.
- Tests currently pin the gated empty states (`src/ui/sidebar/__tests__/ui-pr-list.test.ts`
  and dialog tests expect "Not connected to GitHub"); those expectations are
  about the private/gated case and must keep passing, with new cases added for
  the public case.

## Approaches considered

- **A. Visibility probe + anonymous list read (chosen).** New Rust command
  `detect_github_repo_visibility(owner, repo)`; when the UI has no token it
  probes once, and only a `Public` verdict unlocks an anonymous fetch.
  Trades one extra command and one extra request for honest, cacheable facts
  and a clean 403 story (rate-limited is visible as its own state).
- **B. Direct anonymous attempt (rejected).** No probe; when unauthenticated
  just fetch the list: 200 → list, 404/403 → gate. Simpler, but conflates
  private with rate-limited, wastes a call on every private repo, and leaves
  no reusable visibility fact.
- **C. Scope (user ruling: all surfaces).** PR panel only was the default;
  the user extended it to Issues / Actions / Releases, and then — after the
  builder check flagged it — to the GitHub dialog's own Pull requests tab, so
  every surface for the four view kinds is consistent.

## Design

### Rust (`src-tauri/src/commands/github.rs`)

1. New command:

   ```rust
   #[derive(Serialize)]
   pub enum GitHubRepoVisibility { Public, PrivateOrMissing, RateLimited, Unreachable }

   #[command]
   pub async fn detect_github_repo_visibility(owner: String, repo: String)
       -> Result<GitHubRepoVisibility>
   ```

   Anonymous `GET {api}/repos/{owner}/{repo}` with the usual headers minus
   `Authorization`. Mapping: 2xx → `Public`; 404 → `PrivateOrMissing`
   (GitHub hides private repos from unauthenticated callers); 403 →
   `RateLimited`; transport error → `Unreachable`; any other status → `Err`
   (callers treat an error like today's gate). Security-gate refusals
   propagate unchanged.

2. New helper `resolve_github_token_optional(token) -> Result<Option<String>>`:
   caller token → `Some(User)`; else App installation token → `Some(App)`;
   else `None` (no error). The four read commands
   (`list_pull_requests`, `get_workflow_runs`, `list_issues`,
   `list_releases`) use it and omit the `Authorization` header when `None`.
   `resolve_github_token` stays as-is for every other caller.

### Frontend

- New small service (sits with `pull-request.service.ts` or a
  `github-visibility.service.ts`): `probeRepoVisibility(target)` →
  invokes the new command, caches per `owner/repo` in a session `Map`,
  returns the verdict; `Unreachable`/error verdicts are not cached (retry
  later).
- `ui-pr-list.ts`: when `getProviderToken` returns null, probe; `Public` →
  call `listOpenPullRequests(target, null)` and render the list with a banner;
  `PrivateOrMissing`/`RateLimited` → current `unauthenticated` empty state
  (unchanged wording); `Unreachable` → existing `error` state (NOT the offline
  notice — offline mode is off at that point, and the code comments guard
  against claiming otherwise; the offline notice stays reserved for offline
  mode being enabled).
- `ui-github-dialog.ts` — all four sections (Pull requests, Issues, Actions,
  Releases): same rule at their `if (!this.connectionStatus?.connected)
  return;` gates — probe, then anonymous fetch + banner on `Public`, otherwise
  unchanged.
- In anonymous mode the Issues / Releases "New Issue" / "New Release" buttons
  are **disabled** with a title/tooltip hint (new msg: "Connect an account to
  create."), instead of rendering submit-able forms that would fail with
  "GitHub token not configured".
- Banner string (new msg): `Anonymous read-only — connect an account to
  comment, merge, or act.` Rendered above the list; the existing
  "Connect to GitHub" affordance stays available in all anonymous views.
- Clicking a pull request in anonymous mode opens its `html_url` in the
  browser (the list item already carries it); the PR detail pane and its
  comment commands stay gated.

### Error matrix (no-token path)

| Probe verdict | UI result |
|---|---|
| Public | anonymous list + read-only banner + connect affordance |
| PrivateOrMissing | existing connect gate |
| RateLimited | existing connect gate (probe 403 already means the anon budget is spent) |
| Unreachable | existing `error` state (offline notice only when offline mode is on) |

## Decisions already made (builder may not reopen without cause)

- Dialog Pull requests tab included in the anonymous scope — user ruling
  2026-12-23 (builder check had flagged the inconsistency otherwise).
- New Issue / New Release buttons disabled + hint in anonymous mode — user
  ruling 2026-12-23.
- Probe transport errors map to the `error` state, not the offline notice —
  my call (the offline notice would falsely describe user settings); enum
  variant named `Unreachable`.
- Banner wording above; two new msg strings total (banner + create-button
  hint), kept minimal.
- Session-only cache; one probe per repo per session; errors uncached.
- App-configured repos never go anonymous (Rust prefers the App token).
- Write paths, connection flows, other providers untouched.
- 403 maps to the gate rather than a retry UX (rare, and the gate is honest
  enough; a retry button can be added later).

## Test plan

- Rust: status-mapping unit tests for the probe (200/404/403/transport) per
  the existing pure-helper test pattern in `github.rs` (there is no mock
  transport today; if one is introduced for the anonymous-branch tests, follow
  it); anonymous branch of the four read commands: assert no `Authorization`
  header is sent when nothing resolves, and that write-path helpers still
  error.
- UI: `ui-pr-list.test.ts` — keep every existing "Not connected" case (they
  model private/gated), add: public+probe → list rendered with banner;
  probe=private → gate; probe=unreachable → error state. Dialog tests mirror
  the PR cases on one tab (issues) plus the dialog's PR tab, and cover the
  disabled New Issue/New Release buttons in anonymous mode.
- i18n coverage contract must pass after `localize:extract` + targets.
- Fast gates: unit suite, typecheck, lint; build gate not required beyond
  existing contract runs (no release artifact claimed).

## Left to the builder

- Exact mock-transport wiring for the new Rust tests, following whatever
  `github.rs` already does today.
- Where the visibility service file lives (service next to
  `pull-request.service.ts` preferred; keep the cache co-located).
- Banner markup placement per panel (above list, single line, muted).
- Disabled-button hint markup (title attribute vs inline hint) per panel's
  existing button patterns.