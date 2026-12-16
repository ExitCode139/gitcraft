import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { setupOpenRepository, type MockCommit } from '../fixtures/tauri-mock';
import { enterGraphMode } from '../fixtures/test-helpers';
import { GraphPanelPage } from '../pages/panels.page';

/**
 * Pagination contract for the Tauri mock (P1-S3b).
 *
 * The real backend paginates `get_commit_history` via { limit, skip } and
 * answers `get_commit_total` with the size of the all-branches walk (null when
 * unknown). The commit list relies on both: the first paint fetches
 * `limit = INITIAL_LIMIT`, load-more fetches `skip = loaded count`, and a
 * non-numeric total must leave `commitTotal`/`hasMore` untouched.
 * These tests pin that contract so the mock and the component agree on
 * pagination semantics.
 */

async function getGraphCanvasHandle(page: Page) {
  const graphCanvas = page.locator('ui-commit-list');
  await expect(graphCanvas).toBeAttached();
  return await graphCanvas.elementHandle();
}

async function waitForNodeCount(page: Page, count: number): Promise<void> {
  const handle = await getGraphCanvasHandle(page);
  await page.waitForFunction(
    ([el, expected]) => {
      const list = el as HTMLElement & { getLoadedCommits?: () => unknown[] };
      return (list?.getLoadedCommits?.().length ?? 0) === expected;
    },
    [handle, count] as const
  );
}

/** A simple linear chain of `count` commits, newest first. */
function makeChainCommits(count: number): MockCommit[] {
  const now = Date.now() / 1000;
  const commits: MockCommit[] = [];
  for (let i = 0; i < count; i++) {
    commits.push({
      oid: `commit${i}`,
      shortId: `commit${i}`.slice(0, 7),
      message: `Commit ${i}`,
      summary: `Commit ${i}`,
      body: null,
      author: { name: 'Test User', email: 'test@example.com', timestamp: now - i * 3600 },
      committer: { name: 'Test User', email: 'test@example.com', timestamp: now - i * 3600 },
      parentIds: i + 1 < count ? [`commit${i + 1}`] : [],
      timestamp: now - i * 3600,
    });
  }
  return commits;
}

test.describe('commit pagination contract', () => {
  test('get_commit_history honors limit and skip', async ({ page }) => {
    await setupOpenRepository(page, { commits: makeChainCommits(10) });

    const result = await page.evaluate(() => {
      const internals = (window as unknown as {
        __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
      }).__TAURI_INTERNALS__;
      return internals.invoke('get_commit_history', { path: '/repo', limit: 2, skip: 1 });
    });

    expect((result as MockCommit[]).map((c) => c.oid)).toEqual(['commit1', 'commit2']);
  });

  test('get_commit_history returns the full list when limit/skip are absent', async ({ page }) => {
    await setupOpenRepository(page, { commits: makeChainCommits(10) });

    const result = await page.evaluate(() => {
      const internals = (window as unknown as {
        __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
      }).__TAURI_INTERNALS__;
      return internals.invoke('get_commit_history', { path: '/repo' });
    });

    expect((result as MockCommit[]).map((c) => c.oid)).toHaveLength(10);
  });

  test('the list loads exactly the backend-capped first page', async ({ page }) => {
    const graph = new GraphPanelPage(page);
    await setupOpenRepository(page, { commits: makeChainCommits(10) });
    await enterGraphMode(page);
    await expect(graph.canvas).toBeVisible();
    // First paint asked for limit=INITIAL_LIMIT(1000) → all 10 rows.
    await waitForNodeCount(page, 10);

    // Simulate a backend that caps each response at 3 rows (the tower list
    // has no commitCount knob — the page size is the backend's to decide),
    // then reload against it.
    await page.evaluate(() => {
      const internals = (window as unknown as {
        __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
      }).__TAURI_INTERNALS__;
      const originalInvoke = internals.invoke;
      internals.invoke = async (command: string, args?: unknown) => {
        if (command === 'get_commit_history') {
          const a = (args ?? {}) as { limit?: number; skip?: number };
          const limit = Math.min(a.limit ?? 3, 3);
          return originalInvoke(command, { ...(args ?? {}), limit, skip: a.skip ?? 0 });
        }
        return originalInvoke(command, args);
      };
    });
    const handle = await getGraphCanvasHandle(page);
    await page.evaluate((el) => {
      (el as HTMLElement & { refresh(): void }).refresh();
    }, handle);

    await waitForNodeCount(page, 3);
  });

  test('a null get_commit_total leaves commitTotal unset and never paginates spuriously', async ({
    page,
  }) => {
    const graph = new GraphPanelPage(page);
    await setupOpenRepository(page); // default data: 2 commits, no commitTotal
    await enterGraphMode(page);
    await expect(graph.canvas).toBeVisible();
    await waitForNodeCount(page, 2);

    // Capture graph-notice events (pagination errors surface through these).
    // ui-commit-list lives inside ui-shell's shadowRoot, so a document-level
    // querySelector cannot see it — attach to the resolved element instead.
    const noticeHandle = await getGraphCanvasHandle(page);
    await page.evaluate((el) => {
      const w = window as unknown as { __NOTICES__: unknown[] };
      w.__NOTICES__ = [];
      el.addEventListener('graph-notice', (e) => {
        w.__NOTICES__.push(e);
      });
    }, noticeHandle);

    const state = await page.evaluate((el) => {
      const list = el as HTMLElement & {
        getLoadedCommits?: () => unknown[];
        commitTotal: number | null;
        hasMore: boolean;
      };
      return {
        loadedCount: list.getLoadedCommits?.().length ?? 0,
        commitTotal: list.commitTotal,
        hasMore: list.hasMore,
      };
    }, await getGraphCanvasHandle(page));

    expect(state.commitTotal).toBeNull();
    expect(state.loadedCount).toBeLessThanOrEqual(2);
    expect(state.hasMore).toBe(false);
    await page.waitForTimeout(300); // give a spurious load-more a chance to fire
    const notices = await page.evaluate(
      () => (window as unknown as { __NOTICES__: unknown[] }).__NOTICES__
    );
    expect(notices).toHaveLength(0);
  });
});