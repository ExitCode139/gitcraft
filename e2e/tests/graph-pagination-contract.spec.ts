import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { setupOpenRepository, type MockCommit } from '../fixtures/tauri-mock';
import { GraphPanelPage } from '../pages/panels.page';

/**
 * Pagination contract for the Tauri mock (P1-S3b).
 *
 * The real backend paginates `get_commit_history` via { limit, skip } and
 * answers `get_commit_total` with the size of the all-branches walk (null when
 * unknown). The graph component relies on both: the first paint fetches
 * `limit = commitCount`, load-more fetches `skip = totalLoadedCommits`, and a
 * non-numeric total must leave `commitTotal`/`hasMoreCommits` untouched.
 * These tests pin that contract so the perf harness (50k-commit dataset) and
 * the default suite observe identical mock semantics.
 */

async function getGraphCanvasHandle(page: Page) {
  const graphCanvas = page.locator('gn-graph-canvas');
  await expect(graphCanvas).toBeAttached();
  return await graphCanvas.elementHandle();
}

async function waitForNodeCount(page: Page, count: number): Promise<void> {
  const handle = await getGraphCanvasHandle(page);
  await page.waitForFunction(
    ([el, expected]) => {
      const canvas = el as HTMLElement & { sortedNodesByRow?: unknown[] };
      return (canvas?.sortedNodesByRow?.length ?? 0) === expected;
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

  test('graph loads exactly commitCount rows when the backend paginates', async ({ page }) => {
    const graph = new GraphPanelPage(page);
    await setupOpenRepository(page, { commits: makeChainCommits(10) });
    await expect(graph.canvas).toBeVisible();
    // First paint already used limit=commitCount(1000) → all 10 rows.
    await waitForNodeCount(page, 10);

    // Re-load against the paginated backend with a smaller first page.
    const handle = await getGraphCanvasHandle(page);
    await page.evaluate((el) => {
      const canvas = el as HTMLElement & { commitCount: number; refresh(): void };
      canvas.commitCount = 3;
      canvas.refresh();
    }, handle);

    await waitForNodeCount(page, 3);
  });

  test('a null get_commit_total leaves commitTotal unset and never paginates spuriously', async ({
    page,
  }) => {
    const graph = new GraphPanelPage(page);
    await setupOpenRepository(page); // default data: 2 commits, no commitTotal
    await expect(graph.canvas).toBeVisible();
    await waitForNodeCount(page, 2);

    // Capture graph-notice events (pagination errors surface through these).
    await page.evaluate(() => {
      const w = window as unknown as { __NOTICES__: unknown[] };
      w.__NOTICES__ = [];
      document.querySelector('gn-graph-canvas')?.addEventListener('graph-notice', (e) => {
        w.__NOTICES__.push(e);
      });
    });

    const state = await page.evaluate((el) => {
      const canvas = el as HTMLElement & {
        totalLoadedCommits: number;
        commitTotal: number | null;
        hasMoreCommits: boolean;
      };
      return {
        totalLoadedCommits: canvas.totalLoadedCommits,
        commitTotal: canvas.commitTotal,
        hasMoreCommits: canvas.hasMoreCommits,
      };
    }, await getGraphCanvasHandle(page));

    expect(state.commitTotal).toBeNull();
    expect(state.totalLoadedCommits).toBeLessThanOrEqual(2);
    expect(state.hasMoreCommits).toBe(false);
    await page.waitForTimeout(300); // give a spurious load-more a chance to fire
    const notices = await page.evaluate(
      () => (window as unknown as { __NOTICES__: unknown[] }).__NOTICES__
    );
    expect(notices).toHaveLength(0);
  });
});