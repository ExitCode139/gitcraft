# Forks bulk-sync center mode (2026-12-19)

> User pain: many well-known projects are forked on the account, and keeping the
> forks up to date means opening each fork's web page and clicking "Sync fork"
> one by one. GitHub Desktop was studied for prior art (clone at `desktop/`,
> 4.0.2-beta1, commit 562197e57f): **Desktop has no fork sync at all** — its fork
> surface is fork creation (`POST /repos/{owner}/{name}/forks`), a
> contribution-target preference dialog, and an auto-added `upstream` remote used
> as a local branch start point. No `merge-upstream` call, no fork list, no bulk
> operations. So this feature is designed from scratch; the borrowable Desktop
> designs are recorded in DESIGN.md §13 as roadmap items, not built here.

## Goal

A **Forks** center mode (sidebar mode row, peer of Pull Requests / Branches
Review) that lists every fork owned by the authenticated GitHub account, shows
how far each fork's default branch is behind its parent, and syncs them — one at
a time or **all behind forks in one click** — without any local clone.

## Approach: server-side API sync (no clones)

The sync itself calls `POST /repos/{owner}/{repo}/merge-upstream` — the exact
endpoint behind the web "Sync fork" button and `gh repo sync`. Verified against
the official docs: body `{ branch }` (required); `200` →
`{ message, merge_type: "merge" | "fast-forward" | "none", base_branch }`;
`409` → merge conflict; `422` → other reasons. Fine-grained tokens need
Contents: write; classic tokens need the `repo` scope.

Why not the alternatives:

- **Git-based** (fetch upstream + merge + push): requires every fork cloned
  locally, conflicts need local resolution, and "many famous projects" are
  mostly not cloned. Heavier and strictly less capable here.
- **Driving the web UI**: brittle, and unnecessary — the API endpoint exists.

The decisive property: sync works for forks the user has **never cloned**, so
the feature is account-level, not repository-level. It does not depend on an
open repository (unlike every other center mode).

## Rust: three new commands (`src-tauri/src/commands/github.rs`)

Following the established pattern (`resolve_github_token` + `api_client()` +
the four standard headers + `#[command]` + lib.rs registration):

1. `list_github_forks(token)` — `GET /user/repos` with
   `type=owner`, filtered to `fork == true`; each entry carries the fork's
   `full_name`, `default_branch`, `html_url`, `pushed_at`, and the parent's
   `full_name` + `default_branch` (the nested `parent` object). One call walks
   up to 10 pages internally (the view wants the whole fork set in one load;
   most owned repositories are not forks); returns `{ forks, hasMore }`. The
   existing `list_github_repositories` is NOT reused: it does not filter forks
   and does not surface parent info.
2. `get_fork_sync_status(owner, repo, token)` — `GET
   /repos/{owner}/{repo}/compare/{parent_owner}:{parent_default}...{fork_default}`
   (cross-repo compare syntax; the fork's parent + default branch are resolved
   from the repo object). Returns `{ behind_by, ahead_by, status }` where status
   is GitHub's compare status (`identical` / `ahead` / `behind` / `diverged`).
3. `sync_fork_branch(owner, repo, branch, token)` — `POST .../merge-upstream`
   with `{ branch }`. `200` → `{ merge_type, message, base_branch }`; `409` →
   the existing `MergeConflict` variant (frontend error code `MERGE_CONFLICT`)
   so the UI can tell a conflict (offer "resolve on GitHub") from any other
   non-200 (mapped error carrying GitHub's body) without string-matching.

No network-gate work beyond using `invokeProviderCommand` on the TS side — the
gate routes every GitHub command to `api.github.com` by default
(`providerApiHost`), and its enumeration test enforces the wrapper.

## TS layer

- `providers.ts`: thin wrappers `listGithubForks`, `getForkSyncStatus`,
  `syncForkBranch` via `invokeProviderCommand` (token resolved TS-side by
  `getGitHubToken` — the existing multi-account keyring + OAuth refresh — and
  passed like `listPullRequests` does).
- New `fork.service.ts` (peer of `pull-request.service.ts`):
  - `listForks()` — one call.
  - `refreshStatuses(forks)` — per-fork status with bounded concurrency (4),
    progressive results so the list fills in.
  - `syncAll(forks, onProgress)` — sequential `syncForkBranch` over the forks
    that are behind/diverged; per-fork outcome (`synced` with merge_type /
    `up-to-date` / `conflict` / `error` with message); never aborts the run on
    one failure.
  - `syncOne(fork)` — the per-row button.
- Rate budget: ~2 calls per fork (status + sync) + 1-2 list calls; 50 forks ≈
  101 calls, far inside the 5000/hour limit. Sequential sync avoids write
  races; status concurrency is read-only.

## UI: `ui-forks` center component + wiring

New `src/ui/center/ui-forks.ts`, mounted as a center mode exactly like
pull-requests / branches-review (`CENTER_MODES += 'forks'`, conditional
`center-mode-pane` mount, sidebar mode row after Branches Review with a fork
icon). The mode is **account-level**: it needs no `repositoryPath` (the shell
mounts it without one, like the PR list does for repos without a GitHub remote —
verified during implementation; the PR mount is the template).

```
┌ Forks ────────────────────────────────────────┐
│ 12 of 30 forks behind        [Sync All] [↻]  │
├───────────────────────────────────────────────┤
│ my-tool        ← foo/bar      12 behind [Sync]│
│ another-fork   ← baz/qux       3 behind [Sync]│
│ stable-fork    up to date             —       │
│ edited-fork    diverged        [Resolve ↗]    │
└───────────────────────────────────────────────┘
```

- rows: fork name (+ link to the fork on GitHub), parent, behind/ahead count,
  status; a Sync button per row.
- **Sync All** targets only behind/diverged forks; a progress line runs the
  batch; the summary at the end: N synced, M up-to-date, K conflicts, E errors.
- conflict (409) / error (422 etc.): per-row state + "Resolve on GitHub" link
  (opens the fork's compare page); nothing is force-pushed, ever.
- not-connected state: when no GitHub token exists, a connect prompt (the same
  credential surface the PR list uses).

## Scope decisions (my calls, per the momentum ruling)

- **Default branch only** in v1 — matches the web UI's primary gesture;
  arbitrary-branch sync is a later extension if ever needed.
- **No force overwrite.** A diverged fork that conflicts is surfaced, not
  "fixed" (`gh repo sync --force` exists; GitCraft deliberately stops short).
- **No fork creation / contribution-target preference** in this wave — DESIGN.md
  §13 roadmap.
- Forks are listed for the **authenticated user's own forks** (`type=owner`);
  org forks are out of scope for v1.

## Tests

- Rust: parse/error-mapping unit tests for the three commands' response
  handling (409 vs 422 vs 200), following the existing github.rs test style.
- TS: `fork.service` tests (list/refresh/syncAll aggregation, concurrency,
  failure isolation); `ui-forks` component tests (render, Sync All progress,
  conflict state, not-connected state); sidebar mode-row test.
- e2e: `forks.spec.ts` with mock handlers for the three commands (row visible,
  statuses render, Sync All runs the batch, conflict row shows the resolve link).
- Gates as standing: unit 0 failed, typecheck 0, eslint 0, targeted + full e2e,
  three-step build in order (vite → cargo release → bundle), NSIS install,
  installed-exe SHA256 differs from `857BEAD9…`, push, ledger round.