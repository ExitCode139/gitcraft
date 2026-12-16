import { test, expect } from '@playwright/test';
import { setupOpenRepository } from '../fixtures/tauri-mock';
import { enterGraphMode, injectCommandError, startCommandCapture, findCommand } from '../fixtures/test-helpers';

/**
 * E2E tests for the Tower toolbar's commit search.
 *
 * The tower search surface is ONE always-visible debounced input in
 * `ui-toolbar` (`.search-box input`, placeholder "Search commits…"). Typing
 * dispatches `search-commit`; the shell shapes it into a `searchFilter`
 * (`{ query, author: '', dateFrom: '', dateTo: '', filePath: '', branch: '' }`
 * — ui-shell's handleSearchCommit) that `ui-commit-list` filters its loaded
 * rows against client-side (summary / author substring match). Ctrl+F focuses
 * the input; emptying the input restores the full list; a query with no
 * matches renders the `.empty-note` "No commits match." state.
 *
 * The old gn-search-bar's toggle button, clear button, Escape-to-clear and
 * author/date/path filter drawer (with Apply / Clear Filters) do not exist in
 * the prototype — ui-shell's handleSearchCommit pins "The prototype's search
 * box is one input with no filter drawer, so the non-query fields ride along
 * empty". Tests that pinned those surfaces are retired with tombstones, as is
 * the backend search-param routing (get_commit_history search args, the
 * `search-change` filter contract, search_commits / search_index path
 * branching): tower search never re-fetches, it filters the loaded rows.
 */

test.describe('Search Bar', () => {
  test.beforeEach(async ({ page }) => {
    await setupOpenRepository(page);
  });

  test('search box is always visible — the toggle button is retired', async ({ page }) => {
    // The old gn-search-bar toggled a separate search bar open/closed; the
    // tower's search box is a permanent part of the toolbar (prototype 1:1).
    const searchInput = page.locator('ui-toolbar .search-box input');
    await expect(searchInput).toBeVisible();
    await expect(searchInput).toHaveAttribute('placeholder', 'Search commits…');
  });

  // "should focus search input when opened" — RETIRED with the tower rewrite.
  // There is no open action any more (the box is always visible); the focus
  // route that survives is Ctrl+F, pinned by "should open search with
  // Ctrl+F" in the Keyboard Shortcuts suite below.

  test('typing in the search box keeps the query (debounced search-commit)', async ({ page }) => {
    const searchInput = page.locator('ui-toolbar .search-box input');
    await searchInput.fill('fix bug');

    // The input keeps the typed value; the debounced `search-commit` event
    // (200ms) rides it up to the shell. The rendered filtering outcome is
    // pinned by the Search Query Filtering suite below.
    await expect(searchInput).toHaveValue('fix bug');
  });

  // "should clear search with Escape key" — RETIRED with the tower rewrite.
  // The tower search input has no Escape-to-clear handler; clearing means
  // emptying the input, pinned by "clearing search should restore full commit
  // list" below.
  // "should show clear button when query is entered" — RETIRED with the tower
  // rewrite: the prototype's search box has no clear button (one input, no
  // drawer, no affordances).
  // "should clear search when clicking clear button" — RETIRED for the same
  // reason; the clear-by-emptying contract is pinned above.
});

// ---------------------------------------------------------------------------
// Search Bar Filters — RETIRED with the tower rewrite.
// ---------------------------------------------------------------------------
//
// The old gn-search-bar had a filter drawer (author / date-range / file-path
// inputs with Apply and Clear Filters buttons, and an active-state class on
// the filter button). The prototype's toolbar has no filter drawer — ui-shell's
// handleSearchCommit pins it: "The prototype's search box is one input with no
// filter drawer, so the non-query fields ride along empty." All eight tests of
// this suite (toggle filter panel, author input, date range, file path, Apply,
// Clear Filters, close-on-Apply, clear-all, active state) drove that retired
// drawer and are retired with this migration. The query-only filtering that
// survives is pinned by the suites below.
// ---------------------------------------------------------------------------

test.describe('Search Bar Keyboard Shortcuts', () => {
  test.beforeEach(async ({ page }) => {
    await setupOpenRepository(page);
  });

  test('should open search with Ctrl+F', async ({ page }) => {
    // Ctrl+F (keyboard.service 'search' binding) routes to the shell's
    // handleToggleSearch, which dispatches `focus-search` on the toolbar —
    // focusing the always-visible search input.
    await page.keyboard.press('Control+f');
    await expect(page.locator('ui-toolbar .search-box input')).toBeFocused();
  });

  // "should submit search with Enter key" — RETIRED with the tower rewrite.
  // There is no submit action: search is debounced on input (search-commit),
  // so Enter has nothing to submit. The value-preservation the old test
  // asserted is pinned by "typing in the search box keeps the query" above.
});

test.describe('Search Query Filtering', () => {
  test.beforeEach(async ({ page }) => {
    await setupOpenRepository(page, {
      commits: [
        {
          oid: 'aaa111',
          shortId: 'aaa111',
          message: 'fix: resolve login bug',
          summary: 'fix: resolve login bug',
          body: null,
          author: { name: 'User', email: 'user@test.com', timestamp: Date.now() / 1000 },
          committer: { name: 'User', email: 'user@test.com', timestamp: Date.now() / 1000 },
          parentIds: [],
          timestamp: Date.now() / 1000,
        },
        {
          oid: 'bbb222',
          shortId: 'bbb222',
          message: 'feat: add dashboard feature',
          summary: 'feat: add dashboard feature',
          body: null,
          author: { name: 'User', email: 'user@test.com', timestamp: Date.now() / 1000 - 3600 },
          committer: { name: 'User', email: 'user@test.com', timestamp: Date.now() / 1000 - 3600 },
          parentIds: ['aaa111'],
          timestamp: Date.now() / 1000 - 3600,
        },
        {
          oid: 'ccc333',
          shortId: 'ccc333',
          message: 'fix: patch security vulnerability',
          summary: 'fix: patch security vulnerability',
          body: null,
          author: { name: 'User', email: 'user@test.com', timestamp: Date.now() / 1000 - 7200 },
          committer: { name: 'User', email: 'user@test.com', timestamp: Date.now() / 1000 - 7200 },
          parentIds: ['bbb222'],
          timestamp: Date.now() / 1000 - 7200,
        },
      ],
    });
    await enterGraphMode(page);
    await expect(page.locator('ui-commit-list .commit-row')).toHaveCount(3);
  });

  test('search should filter the list to matching commits', async ({ page }) => {
    const searchInput = page.locator('ui-toolbar .search-box input');
    await searchInput.fill('fix');

    // Client-side filter on the loaded rows: the two "fix:" commits stay, the
    // "feat:" commit drops out. (The old canvas re-queried the backend with
    // search params; the tower list filters `visibleCommits` instead — no
    // refetch, so no get_commit_history call is pinned here.)
    await expect(page.locator('ui-commit-list .commit-row')).toHaveCount(2);
    await expect(searchInput).toHaveValue('fix');
  });

  test('clearing search should restore full commit list', async ({ page }) => {
    const searchInput = page.locator('ui-toolbar .search-box input');
    await searchInput.fill('fix');
    await expect(page.locator('ui-commit-list .commit-row')).toHaveCount(2);

    // Emptying the input resets the shell's searchFilter to null (the old
    // suite cleared via Escape — retired; emptying is the tower route).
    await searchInput.fill('');
    await expect(page.locator('ui-commit-list .commit-row')).toHaveCount(3);

    // The list is still visible and functional (full list restored).
    await expect(page.locator('ui-commit-list')).toBeVisible();
  });

  test('search with no matches should show empty state and keep search bar functional', async ({ page }) => {
    const searchInput = page.locator('ui-toolbar .search-box input');
    await searchInput.fill('zzzznonexistentquery12345');

    // Zero matching rows render the search-specific empty note (the list's
    // generic "No commits yet." is for an empty history).
    await expect(page.locator('ui-commit-list .commit-row')).toHaveCount(0);
    await expect(page.locator('ui-commit-list .empty-note')).toContainText('No commits match.');

    // The list and the search box survive the zero-match state.
    await expect(page.locator('ui-commit-list')).toBeVisible();
    await expect(page.locator('ui-toolbar')).toBeVisible();

    // A new query still works.
    await searchInput.fill('fix');
    await expect(page.locator('ui-commit-list .commit-row')).toHaveCount(2);
  });

  // "search should trigger get_commit_history command with search params" —
  // RETIRED with the tower rewrite. Tower search filters the loaded rows
  // client-side (searchFilter.query on visibleCommits); it never re-queries
  // get_commit_history with search params.
  // "applying author filter should include author in search params" — RETIRED
  // with the tower rewrite: the author filter lived in the retired filter
  // drawer (see the Search Bar Filters tombstone above). The author NAME
  // still matches the query client-side (visibleCommits matches summary OR
  // author.name), pinned implicitly by the query-filter tests above.
  // "a Path filter reaches git directly, bypassing the commit index" and "a
  // failed Path search is announced, not shown as zero matches" — RETIRED with
  // the tower rewrite: both drove the `search-change` filter-contract event
  // (the old toolbar's Apply route) and the canvas's search_commits /
  // search_index path branching. The tower shell binds only `search-commit`
  // (query-only); there is no search-change handler and no Path dimension.
});

test.describe('Search Bar - Error Scenarios', () => {
  test.beforeEach(async ({ page }) => {
    await setupOpenRepository(page, {
      commits: [
        {
          oid: 'aaa111',
          shortId: 'aaa111',
          message: 'fix: resolve login bug',
          summary: 'fix: resolve login bug',
          body: null,
          author: { name: 'User', email: 'user@test.com', timestamp: Date.now() / 1000 },
          committer: { name: 'User', email: 'user@test.com', timestamp: Date.now() / 1000 },
          parentIds: [],
          timestamp: Date.now() / 1000,
        },
      ],
    });
  });

  test('get_commit_history failure should show error feedback and preserve search bar state', async ({ page }) => {
    await enterGraphMode(page);
    await expect(page.locator('ui-commit-list .commit-row')).toHaveCount(1);

    // Record invocations so the Retry click below can prove it re-triggers the
    // history load. The capture wrapper is transparent: it pushes each command
    // onto __INVOKED_COMMANDS__ and delegates to the original invoke.
    await startCommandCapture(page);

    // Make the next history read fail, then refresh the list the same way
    // app-shell's handleRefresh does (commitList.refresh()).
    await injectCommandError(page, 'get_commit_history', 'Search failed');
    const handle = await page.locator('ui-commit-list').elementHandle();
    await page.evaluate((el) => {
      (el as HTMLElement & { refresh(): void }).refresh();
    }, handle);

    // The list surfaces the failure in its error panel (the old canvas's
    // .info-panel is retired); the toolbar and search box survive it.
    await expect(
      page.locator('ui-commit-list .error-panel[role="alert"]')
    ).toBeVisible({ timeout: 5000 });
    await expect(page.locator('ui-toolbar')).toBeVisible();

    // The error panel's Retry is a real control, not decoration: a real click
    // must re-trigger the history load. The injected error is still in place,
    // so the observable is the new get_commit_history invocation, not the UI —
    // this is the click-through that a page.evaluate(refresh()) never exercised.
    const retry = page.locator('ui-commit-list .error-panel button', { hasText: 'Retry' });
    await expect(retry).toBeVisible();
    const callsBefore = (await findCommand(page, 'get_commit_history')).length;
    expect(callsBefore, 'the failed refresh invoked get_commit_history').toBeGreaterThan(0);
    await retry.click();
    await expect
      .poll(async () => (await findCommand(page, 'get_commit_history')).length, { timeout: 5000 })
      .toBeGreaterThan(callsBefore);

    // The search input is still interactable — the user can retry a new query.
    const searchInput = page.locator('ui-toolbar .search-box input');
    await searchInput.fill('new query');
    await expect(searchInput).toHaveValue('new query');
  });

  // "invalid filter values should be handled gracefully without crash" —
  // RETIRED with the tower rewrite: it drove the retired filter drawer
  // (author input + Apply). The tower's query-only input has no filter
  // values to invalidate.
});

// ---------------------------------------------------------------------------
// Search Bar - UI Outcome Verification — RETIRED with the tower rewrite
// (consolidated). Its two rendered-outcome tests ("search filters graph to
// show only matching commits", "search for non-existent term shows empty graph
// state") pinned the same client-side filtering contract as the adapted
// "Search Query Filtering" suite above — same row-count assertions, richer
// fixture — and are consolidated there to avoid duplicate coverage. Its
// "applying author filter updates the graph" test drove the retired filter
// drawer (see the Search Bar Filters tombstone).
// ---------------------------------------------------------------------------
