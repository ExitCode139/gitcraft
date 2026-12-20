# GitHub sidebar section — account-level features get their own block

Date: 2026-12-19
Status: approved (user directive: Forks must not sit in Workspace; create a
top-level section beside Workspace, named GitHub, as the home for account-level
GitHub features)

## Intent and why

The Forks bulk-sync view is account-level: it lists the forks the connected
GitHub account owns and syncs them through the GitHub API. It has nothing to do
with the repository open in the center pane. Sitting in the sidebar's Workspace
block (Working Copy / History / Stashes / Pull Requests / Branches Review /
Forks) it reads as "operates on this repo", which is exactly the misunderstanding
the user hit. The fix is an information-architecture one: a top-level sidebar
section, level with Workspace, named **GitHub**, that holds account-level
features and is the container future ones land in.

## Goals

- A `GitHub` section in the sidebar, same level as Workspace/BRANCHES/TAGS/
  REMOTES/WORKTREES, placed directly after the Workspace block.
- The Forks row moves into it; the Workspace block returns to its five rows.
- The not-connected Forks state offers a direct **Connect GitHub…** button
  instead of only prose telling the user to go find the integrations manager.
- The section is the documented home for future account-level GitHub features
  (the contract future waves build against).

## Non-goals

- No new account-level features in this wave (Forks only).
- Pull Requests stays in Workspace: it is repository-level (the list is scoped
  to the open repository's remote).
- No collapsing/Hide behavior for the GitHub section (Workspace's Hide stays
  Workspace-only); the section is one row today.
- No changes to the center-mode wiring: `forks` remains a center mode, the
  shell's `CENTER_MODES`/mount blocks are untouched apart from one event binding.

## Design

### Sidebar (`ui-sidebar.ts`)

- Remove the Forks button from the Workspace mode block.
- After the Workspace block's closing `</div>`-equivalent boundary and before
  the `Branches` label, render:

  ```html
  <div class="sec-label">GitHub</div>
  <button class="side-row ..." data-view="forks"
          title="See which of your GitHub forks are behind their parents and sync them"
          @click=${() => this.handleModeChange('forks')}>
    ${ICON.fork}
    <span class="side-title">Forks</span>
  </button>
  ```

- `SidebarMode` union, `handleModeChange`, and the active-state class stay as
  they are — the row is still a center-mode switch.

### Not-connected affordance (`ui-forks.ts` + `ui-shell.ts`)

- The not-connected state gains a **Connect GitHub…** button that dispatches
  the existing composed contract `open-provider-connection` with
  `detail: { provider: 'github' }` (same shape `ui-pr-list` uses).
- The shell binds `@open-provider-connection=${this.handleOpenProviderConnection}`
  on the forks center-mode-pane wrapper (the handler already exists and opens
  the GitHub integration dialog standalone).
- Prose keeps a one-line explanation; the button is the primary affordance.

### Tests

- `ui-sidebar.test.ts`: the Workspace order pin returns to the five rows; a new
  pin asserts the `GitHub` label block contains the forks row and sits after the
  Workspace block.
- `ui-sidebar-forks.test.ts`: the row pin changes from "after Branches Review"
  to "inside the GitHub section".
- `ui-forks.test.ts`: not-connected renders the Connect GitHub button and
  clicking it dispatches `open-provider-connection` with provider github.
- `e2e/tests/forks.spec.ts`: the row selector (`data-view="forks"`) is
  unchanged; add a case injecting a "not configured" listing failure and
  asserting the Connect GitHub button appears.

## How it gets made (calls)

- Section label text is the literal `GitHub` (CSS uppercases it like the other
  labels); no i18n work (new literal English, per the wave contract).
- The section is always rendered regardless of connection state: discoverability
  beats hiding, and the view itself carries the not-connected state.
- One atomic commit for the move + affordance; the design doc commits first.

## Out of scope / future

- Future account-level GitHub features (e.g. cross-repo PR inbox, releases,
  notifications) get rows in this section.
- The `worktrees` idea raised alongside this request is a separate conversation.