import { test, expect } from '@playwright/test';
import { setupOpenRepository } from '../fixtures/tauri-mock';
import { AppPage } from '../pages/app.page';
import { GraphPanelPage } from '../pages/panels.page';
import { startCommandCapture, startCommandCaptureWithMocks, findCommand, injectCommandError, injectCommandMock, waitForCommand, enterGraphMode } from '../fixtures/test-helpers';

/**
 * Helper to get a Playwright ElementHandle for the ui-commit-list element.
 * Uses Playwright's auto-piercing locator instead of manual shadowRoot traversal.
 */
async function getGraphCanvasHandle(page: import('@playwright/test').Page) {
  const graphCanvas = page.locator('ui-commit-list');
  await expect(graphCanvas).toBeAttached();
  return await graphCanvas.elementHandle();
}

/**
 * Helper to read the commit list's selected OID via page.evaluate().
 * (The canvas's `selectedNode` became the list's `selectedOid`; Tower's list
 * selects ONE commit — the canvas's multi-select gestures were retired.)
 */
async function getSelectedNodeOid(page: import('@playwright/test').Page): Promise<string | null> {
  const handle = await getGraphCanvasHandle(page);
  return page.evaluate(
    (el) => {
      const list = el as HTMLElement & { selectedOid?: string | null };
      return list?.selectedOid ?? null;
    },
    handle
  );
}

/**
 * Helper to read the total number of loaded commits in the list.
 * (The canvas's `sortedNodesByRow` became the list's `getLoadedCommits()`.)
 */
async function getSortedNodeCount(page: import('@playwright/test').Page): Promise<number> {
  const handle = await getGraphCanvasHandle(page);
  return page.evaluate(
    (el) => {
      const list = el as HTMLElement & { getLoadedCommits?: () => unknown[] };
      return list?.getLoadedCommits?.().length ?? 0;
    },
    handle
  );
}

/**
 * Helper to wait for the commit list to have a specific number of loaded commits.
 */
async function waitForNodeCount(page: import('@playwright/test').Page, count: number): Promise<void> {
  const handle = await getGraphCanvasHandle(page);
  await page.waitForFunction(
    ([el, expected]) => {
      const list = el as HTMLElement & { getLoadedCommits?: () => unknown[] };
      return (list?.getLoadedCommits?.().length ?? 0) === expected;
    },
    [handle, count] as const
  );
}

/**
 * Helper to wait for a specific commit to be selected in the list.
 */
async function waitForSelectedNode(page: import('@playwright/test').Page, oid: string): Promise<void> {
  const handle = await getGraphCanvasHandle(page);
  await page.waitForFunction(
    ([el, expectedOid]) => {
      const list = el as HTMLElement & { selectedOid?: string | null };
      return list?.selectedOid === expectedOid;
    },
    [handle, oid] as const
  );
}

/**
 * Helper to wait for any commit to be selected in the list.
 */
async function waitForAnySelectedNode(page: import('@playwright/test').Page): Promise<void> {
  const handle = await getGraphCanvasHandle(page);
  await page.waitForFunction(
    (el) => {
      const list = el as HTMLElement & { selectedOid?: string | null };
      return list?.selectedOid != null;
    },
    handle
  );
}

/**
 * Helper to wait for no commit to be selected in the list.
 */
async function waitForNoSelectedNode(page: import('@playwright/test').Page): Promise<void> {
  const handle = await getGraphCanvasHandle(page);
  await page.waitForFunction(
    (el) => {
      const list = el as HTMLElement & { selectedOid?: string | null };
      return list?.selectedOid == null;
    },
    handle
  );
}

/**
 * Helper to focus the list's scroll container (.view-body, the listbox) so
 * keyboard events reach the component's own handler. (The canvas's internal
 * <canvas role="img"> became the DOM list's .view-body.)
 */
async function focusGraphInternalCanvas(page: import('@playwright/test').Page): Promise<void> {
  const body = page.locator('ui-commit-list .view-body');
  await expect(body).toBeAttached();
  await body.focus();
}

/**
 * Helper to create commit mock data with sequential timestamps.
 */
function makeCommit(index: number, parentIds: string[] = []) {
  const now = Date.now() / 1000;
  return {
    oid: `commit${index}`,
    shortId: `commit${index}`.slice(0, 7),
    message: `Commit ${index}`,
    summary: `Commit ${index}`,
    body: null,
    author: { name: 'Test User', email: 'test@example.com', timestamp: now - index * 3600 },
    committer: { name: 'Test User', email: 'test@example.com', timestamp: now - index * 3600 },
    parentIds,
    timestamp: now - index * 3600,
  };
}

test.describe('Commit Graph', () => {
  let app: AppPage;
  let graph: GraphPanelPage;

  test.beforeEach(async ({ page }) => {
    app = new AppPage(page);
    graph = new GraphPanelPage(page);
    await setupOpenRepository(page);
    await enterGraphMode(page);
  });

  test('should display the commit list', async () => {
    await expect(graph.canvas).toBeVisible();
  });

  test('the commit list should be the main content area', async () => {
    await app.waitForReady();
    await expect(graph.canvas).toBeVisible();
    // The canvas's internal <canvas role="img"> became the list's listbox.
    const listBody = graph.canvas.locator('.view-body[role="listbox"]');
    await expect(listBody).toBeAttached();
  });
});

test.describe('Graph with Multiple Commits', () => {
  let graph: GraphPanelPage;

  // commit0 is the newest tip; commit2 is the root
  const commits = [
    makeCommit(0, ['commit1']),
    makeCommit(1, ['commit2']),
    makeCommit(2, []),
  ];

  test.beforeEach(async ({ page }) => {
    graph = new GraphPanelPage(page);
    await setupOpenRepository(page, { commits });
    await enterGraphMode(page);
    await expect(graph.canvas).toBeVisible();
    await waitForNodeCount(page, 3);
  });

  test('should render all commits in the graph', async ({ page }) => {
    const nodeCount = await getSortedNodeCount(page);
    expect(nodeCount).toBe(3);
  });

  test('should have loaded commit history from backend', async ({ page }) => {
    await startCommandCapture(page);

    const handle = await getGraphCanvasHandle(page);
    await page.evaluate(
      (el) => {
        const canvas = el as HTMLElement & { repositoryPath: string };
        if (canvas) {
          const path = canvas.repositoryPath;
          canvas.repositoryPath = '';
          canvas.repositoryPath = path;
        }
      },
      handle
    );
    await waitForCommand(page, 'get_commit_history');

    const commitHistoryCalls = await findCommand(page, 'get_commit_history');
    expect(commitHistoryCalls.length).toBeGreaterThan(0);
  });

  test('keyboard navigation down should select the first commit', async ({ page }) => {
    const initialOid = await getSelectedNodeOid(page);
    expect(initialOid).toBeNull();

    await graph.navigateDown();
    await waitForSelectedNode(page, 'commit0');

    const selectedOid = await getSelectedNodeOid(page);
    expect(selectedOid).not.toBeNull();
    expect(selectedOid).toBe('commit0');
  });

  test('keyboard navigation down then down should move selection forward', async ({ page }) => {
    await graph.navigateDown();
    await waitForSelectedNode(page, 'commit0');
    const firstOid = await getSelectedNodeOid(page);

    await graph.navigateDown();
    const handle = await getGraphCanvasHandle(page);
    await page.waitForFunction(
      ([el, prevOid]) => {
        const list = el as HTMLElement & { selectedOid?: string | null };
        const current = list?.selectedOid ?? null;
        return current != null && current !== prevOid;
      },
      [handle, firstOid] as const
    );
    const secondOid = await getSelectedNodeOid(page);

    expect(secondOid).not.toBeNull();
    expect(secondOid).not.toBe(firstOid);
  });

  test('keyboard navigation up should move selection backward', async ({ page }) => {
    await graph.navigateDown();
    await waitForAnySelectedNode(page);
    await graph.navigateDown();
    await waitForSelectedNode(page, 'commit1');
    const secondOid = await getSelectedNodeOid(page);

    await graph.navigateUp();
    const handle = await getGraphCanvasHandle(page);
    await page.waitForFunction(
      ([el, prevOid]) => {
        const list = el as HTMLElement & { selectedOid?: string | null };
        const current = list?.selectedOid ?? null;
        return current != null && current !== prevOid;
      },
      [handle, secondOid] as const
    );
    const afterUpOid = await getSelectedNodeOid(page);

    expect(afterUpOid).not.toBeNull();
    expect(afterUpOid).not.toBe(secondOid);
  });

  test('Home should navigate to the first commit', async ({ page }) => {
    await graph.navigateDown();
    await graph.navigateDown();
    await waitForAnySelectedNode(page);

    await graph.navigateToFirst();
    await waitForSelectedNode(page, 'commit0');

    const selectedOid = await getSelectedNodeOid(page);
    expect(selectedOid).toBe('commit0');
  });

  test('End should navigate to the last commit', async ({ page }) => {
    await graph.navigateToLast();
    await waitForSelectedNode(page, 'commit2');

    const selectedOid = await getSelectedNodeOid(page);
    expect(selectedOid).toBe('commit2');
  });

  test('selecting a commit should dispatch commit-selected event and update right panel', async ({ page }) => {
    await page.evaluate(() => {
      (window as unknown as { __COMMIT_SELECTED_EVENTS__: unknown[] }).__COMMIT_SELECTED_EVENTS__ = [];
      document.addEventListener('commit-selected', (e: Event) => {
        const detail = (e as CustomEvent).detail;
        (window as unknown as { __COMMIT_SELECTED_EVENTS__: unknown[] }).__COMMIT_SELECTED_EVENTS__.push(detail);
      });
    });

    await graph.navigateDown();
    await page.waitForFunction(() => {
      const events = (window as unknown as { __COMMIT_SELECTED_EVENTS__?: unknown[] }).__COMMIT_SELECTED_EVENTS__ || [];
      return events.length > 0;
    });

    const events = await page.evaluate(() => {
      return (window as unknown as { __COMMIT_SELECTED_EVENTS__: Array<{ commit: { oid: string; summary: string } | null }> }).__COMMIT_SELECTED_EVENTS__;
    });

    expect(events.length).toBeGreaterThan(0);
    const lastEvent = events[events.length - 1];
    expect(lastEvent.commit).not.toBeNull();
    expect(lastEvent.commit!.oid).toBe('commit0');

    // The old 'Details' tab is gone; commit details now live in the right
    // pane's collapsible commit header (expanded by default once a commit is
    // selected).
    const commitBar = page.locator('ui-right-pane .rp-commit-bar');
    await expect(commitBar).toBeVisible();

    const commitDetails = page.locator('ui-commit-details');
    await expect(commitDetails).toBeVisible();
    const commitMessage = commitDetails.locator('.commit-message');
    await expect(commitMessage).toContainText('Commit 0');
  });

  test('selecting different commits should update the commit details panel', async ({ page }) => {
    await graph.navigateDown();
    await waitForSelectedNode(page, 'commit0');

    const commitDetails = page.locator('ui-commit-details');
    await expect(commitDetails).toBeVisible();
    const commitMessage = commitDetails.locator('.commit-message');
    await expect(commitMessage).toContainText('Commit 0');

    await graph.navigateDown();
    await waitForSelectedNode(page, 'commit1');

    await expect(commitMessage).toContainText('Commit 1');
  });
});

test.describe('Graph Commit Selection', () => {
  let graph: GraphPanelPage;

  const commits = [
    makeCommit(0, []),
    makeCommit(1, ['commit0']),
    makeCommit(2, ['commit1']),
  ];

  test.beforeEach(async ({ page }) => {
    graph = new GraphPanelPage(page);
    await setupOpenRepository(page, { commits });
    await enterGraphMode(page);
    await expect(graph.canvas).toBeVisible();
    await waitForNodeCount(page, 3);
  });

  test('selecting a commit via selectCommit API should update selection state', async ({ page }) => {
    const handle = await getGraphCanvasHandle(page);
    const result = await page.evaluate(
      (el) => {
        const canvas = el as HTMLElement & { selectCommit: (oid: string) => boolean };
        return canvas?.selectCommit('commit1') ?? false;
      },
      handle
    );

    expect(result).toBe(true);
    await waitForSelectedNode(page, 'commit1');

    const selectedOid = await getSelectedNodeOid(page);
    expect(selectedOid).toBe('commit1');
  });

  test('selected commit details should appear in the right panel', async ({ page }) => {
    const handle = await getGraphCanvasHandle(page);
    await page.evaluate(
      (el) => {
        const canvas = el as HTMLElement & { selectCommit: (oid: string) => boolean };
        canvas?.selectCommit('commit1');
      },
      handle
    );
    await waitForSelectedNode(page, 'commit1');

    const commitDetails = page.locator('ui-commit-details');
    await expect(commitDetails).toBeVisible();

    const commitOid = commitDetails.locator('.commit-oid');
    await expect(commitOid).toContainText('commit1'.slice(0, 7));

    const commitMessage = commitDetails.locator('.commit-message');
    await expect(commitMessage).toContainText('Commit 1');
  });

  test('a refresh that rewrites away the selected commit empties the commit details panel', async ({ page }) => {
    const handle = await getGraphCanvasHandle(page);
    await page.evaluate(
      (el) => {
        const canvas = el as HTMLElement & { selectCommit: (oid: string) => boolean };
        canvas?.selectCommit('commit1');
      },
      handle
    );
    await waitForSelectedNode(page, 'commit1');

    const commitDetails = page.locator('ui-commit-details');
    await expect(commitDetails.locator('.commit-message')).toContainText('Commit 1');

    // The history is rewritten (amend/rebase/squash): commit1 and commit2 are
    // gone, replaced by commit3 on top of commit0
    await injectCommandMock(page, {
      get_commit_history: [makeCommit(3, ['commit0']), makeCommit(0, [])],
      get_refs_by_commit: {
        commit3: [
          { name: 'refs/heads/main', shorthand: 'main', refType: 'localBranch', isHead: true },
        ],
      },
      get_commit_total: 2,
    });
    await page.evaluate(
      (el) => {
        const canvas = el as HTMLElement & { refresh: () => void };
        canvas?.refresh();
      },
      handle
    );
    await waitForNodeCount(page, 2);

    // The panel must not keep showing a commit that no longer exists. The
    // tower right pane drops the commit drill-down once the selection is
    // cleared (graph mode with nothing selected shows the 'Select a commit'
    // prompt — history mode keeps NO working-copy list), so the dead commit's
    // details are gone entirely — and the list's selection is cleared with it.
    await expect(commitDetails.locator('.commit-message')).toHaveCount(0);
    expect(await getSelectedNodeOid(page)).toBeNull();
  });

  // "a refresh that rewrites away the primary of a multi-selection shows a
  // surviving commit" — RETIRED with the tower rewrite. It drove the canvas's
  // multi-selection promotion: selectedNodes kept a survivor when the primary
  // was amended away. Tower's list selects ONE commit and has no selectedNodes
  // set, so there is nothing to promote — the single-selection equivalent (the
  // selected commit is rewritten away) is pinned above by "a refresh that
  // rewrites away the selected commit empties the commit details panel".

  test('a refresh that keeps the selected commit keeps the commit details panel', async ({ page }) => {
    const handle = await getGraphCanvasHandle(page);
    await page.evaluate(
      (el) => {
        const canvas = el as HTMLElement & { selectCommit: (oid: string) => boolean };
        canvas?.selectCommit('commit1');
      },
      handle
    );
    await waitForSelectedNode(page, 'commit1');

    // An ordinary refresh (pull, fetch, watcher refs-changed): a new commit
    // lands on top and every existing commit survives
    await injectCommandMock(page, {
      get_commit_history: [
        makeCommit(3, ['commit2']),
        makeCommit(2, ['commit1']),
        makeCommit(1, ['commit0']),
        makeCommit(0, []),
      ],
      get_refs_by_commit: {
        commit3: [
          { name: 'refs/heads/main', shorthand: 'main', refType: 'localBranch', isHead: true },
        ],
      },
      get_commit_total: 4,
    });
    await page.evaluate(
      (el) => {
        const canvas = el as HTMLElement & { refresh: () => void };
        canvas?.refresh();
      },
      handle
    );
    await waitForNodeCount(page, 4);

    const commitDetails = page.locator('ui-commit-details');
    await expect(commitDetails.locator('.commit-message')).toContainText('Commit 1');
    expect(await getSelectedNodeOid(page)).toBe('commit1');
  });

  test('Escape should deselect the current commit', async ({ page }) => {
    await graph.navigateDown();
    await waitForAnySelectedNode(page);
    const selectedBefore = await getSelectedNodeOid(page);
    expect(selectedBefore).not.toBeNull();

    // Focus the list's listbox (.view-body) so the Escape keydown event
    // reaches the component's own handler
    await focusGraphInternalCanvas(page);
    await page.keyboard.press('Escape');
    await waitForNoSelectedNode(page);

    const selectedAfter = await getSelectedNodeOid(page);
    expect(selectedAfter).toBeNull();
  });
});

test.describe('Diff Overlay', () => {
  let graph: GraphPanelPage;

  test.beforeEach(async ({ page }) => {
    graph = new GraphPanelPage(page);
    await setupOpenRepository(page);
    await enterGraphMode(page);
    await expect(graph.canvas).toBeVisible();
  });

  test('diff overlay should not be visible by default', async () => {
    await expect(graph.diffOverlay).not.toBeVisible();
  });

  test('isDiffVisible should return false when no diff is shown', async () => {
    const isVisible = await graph.isDiffVisible();
    expect(isVisible).toBe(false);
  });
});

test.describe('Blame Overlay', () => {
  let graph: GraphPanelPage;

  test.beforeEach(async ({ page }) => {
    graph = new GraphPanelPage(page);
    await setupOpenRepository(page);
    await enterGraphMode(page);
    await expect(graph.canvas).toBeVisible();
  });

  test('blame overlay should not be visible by default', async () => {
    await expect(graph.blameOverlay).not.toBeVisible();
  });

  test('isBlameVisible should return false when no blame is shown', async () => {
    const isVisible = await graph.isBlameVisible();
    expect(isVisible).toBe(false);
  });
});

test.describe('Graph Scrolling', () => {
  let graph: GraphPanelPage;

  // Create 50 commits in a linear chain; commit0 is the newest tip and
  // commit49 the root, matching the descending fixture timestamps
  const commits = Array.from({ length: 50 }, (_, i) =>
    makeCommit(i, i < 49 ? [`commit${i + 1}`] : [])
  );

  test.beforeEach(async ({ page }) => {
    graph = new GraphPanelPage(page);
    await setupOpenRepository(page, { commits });
    await enterGraphMode(page);
    await expect(graph.canvas).toBeVisible();
    await waitForNodeCount(page, 50);
  });

  test('should render all 50 commits in the graph layout', async ({ page }) => {
    const nodeCount = await getSortedNodeCount(page);
    expect(nodeCount).toBe(50);
  });

  test('should handle large commit history without errors', async () => {
    await expect(graph.canvas).toBeVisible();
    const errorPanel = graph.canvas.locator('.error-panel');
    await expect(errorPanel).not.toBeVisible();
  });

  test('should navigate through many commits with arrow keys', async ({ page }) => {
    for (let i = 0; i < 10; i++) {
      await graph.navigateDown();
    }
    await waitForSelectedNode(page, 'commit9');

    const selectedOid = await getSelectedNodeOid(page);
    expect(selectedOid).not.toBeNull();
    expect(selectedOid).toBe('commit9');
  });

  test('End should navigate to the last of 50 commits', async ({ page }) => {
    await graph.navigateToLast();
    await waitForSelectedNode(page, 'commit49');

    const selectedOid = await getSelectedNodeOid(page);
    expect(selectedOid).toBe('commit49');
  });

  test('Home after End should return to the first commit', async ({ page }) => {
    await graph.navigateToLast();
    await waitForSelectedNode(page, 'commit49');

    await graph.navigateToFirst();
    await waitForSelectedNode(page, 'commit0');

    const selectedOid = await getSelectedNodeOid(page);
    expect(selectedOid).toBe('commit0');
  });
});

test.describe('Empty Repository Graph', () => {
  let graph: GraphPanelPage;

  test.beforeEach(async ({ page }) => {
    graph = new GraphPanelPage(page);
    await setupOpenRepository(page, {
      commits: [],
      branches: [],
    });
    await enterGraphMode(page);
  });

  test('should render the canvas area even with no commits', async () => {
    await expect(graph.canvas).toBeVisible();
  });

  test('should have zero sorted nodes when there are no commits', async ({ page }) => {
    await waitForNodeCount(page, 0);
    const nodeCount = await getSortedNodeCount(page);
    expect(nodeCount).toBe(0);
  });

  test('keyboard navigation should not crash on empty graph', async ({ page }) => {
    await graph.canvas.focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Home');
    await page.keyboard.press('End');

    await expect(graph.canvas).toBeVisible();

    const selectedOid = await getSelectedNodeOid(page);
    expect(selectedOid).toBeNull();
  });

  test('Escape should not crash on empty graph', async ({ page }) => {
    // In an empty graph, pressing Escape should not crash
    await focusGraphInternalCanvas(page);
    await page.keyboard.press('Escape');

    // The canvas should still be visible and functional
    await expect(graph.canvas).toBeVisible();

    const selectedOid = await getSelectedNodeOid(page);
    expect(selectedOid).toBeNull();
  });
});

test.describe('Graph - UI Outcome Verification', () => {
  let graph: GraphPanelPage;

  // commit0 is the newest tip; commit2 is the root
  const commits = [
    makeCommit(0, ['commit1']),
    makeCommit(1, ['commit2']),
    makeCommit(2, []),
  ];

  test.beforeEach(async ({ page }) => {
    graph = new GraphPanelPage(page);
    await setupOpenRepository(page, { commits });
    await enterGraphMode(page);
    await expect(graph.canvas).toBeVisible();
    await waitForNodeCount(page, 3);
  });

  test('clicking a commit via selectCommit API updates the details panel with that commit info', async ({ page }) => {
    // Use the component's public selectCommit API to simulate a mouse click selection
    const handle = await getGraphCanvasHandle(page);
    await page.evaluate(
      (el) => {
        const canvas = el as HTMLElement & { selectCommit: (oid: string) => boolean };
        canvas?.selectCommit('commit2');
      },
      handle
    );
    await waitForSelectedNode(page, 'commit2');

    // Verify the details panel shows the selected commit's information
    const commitDetails = page.locator('ui-commit-details');
    await expect(commitDetails).toBeVisible();
    await expect(commitDetails.locator('.commit-message')).toContainText('Commit 2');
    await expect(commitDetails.locator('.commit-oid')).toContainText('commit2'.slice(0, 7));
  });

  test('deselecting a commit clears the details panel or shows empty state', async ({ page }) => {
    // Select a commit first
    const handle = await getGraphCanvasHandle(page);
    await page.evaluate(
      (el) => {
        const canvas = el as HTMLElement & { selectCommit: (oid: string) => boolean };
        canvas?.selectCommit('commit1');
      },
      handle
    );
    await waitForSelectedNode(page, 'commit1');

    // Verify the commit details panel is showing
    const commitDetails = page.locator('ui-commit-details');
    await expect(commitDetails).toBeVisible();
    await expect(commitDetails.locator('.commit-message')).toContainText('Commit 1');

    // Deselect by pressing Escape on the internal canvas
    await focusGraphInternalCanvas(page);
    await page.keyboard.press('Escape');
    await waitForNoSelectedNode(page);

    // After deselection the details panel should either be hidden
    // or no longer display the previous commit's info
    const detailsStillVisible = await commitDetails.count() > 0 && await commitDetails.isVisible();
    if (detailsStillVisible) {
      // The commit-specific content should be cleared
      const oidEl = commitDetails.locator('.commit-oid');
      const oidText = await oidEl.count() > 0 ? await oidEl.textContent() : '';
      const hasCommit1Oid = oidText?.includes('commit1'.slice(0, 7)) ?? false;
      expect(hasCommit1Oid).toBe(false);
    }

    // Confirm no commit is selected
    const selectedOid = await getSelectedNodeOid(page);
    expect(selectedOid).toBeNull();
  });

  test('mouse-based selection via selectCommit marks the commit as selected in graph state', async ({ page }) => {
    // Initially no commit should be selected
    const initialOid = await getSelectedNodeOid(page);
    expect(initialOid).toBeNull();

    // Simulate mouse click by calling selectCommit (canvas-based graph cannot be directly clicked by Playwright)
    const handle = await getGraphCanvasHandle(page);
    const result = await page.evaluate(
      (el) => {
        const list = el as HTMLElement & { selectCommit: (oid: string) => boolean; selectedOid?: string | null };
        const success = list?.selectCommit('commit0') ?? false;
        return { success, selectedOid: list?.selectedOid ?? null };
      },
      handle
    );

    expect(result.success).toBe(true);
    expect(result.selectedOid).toBe('commit0');

    // Wait for the selection state to propagate
    await waitForSelectedNode(page, 'commit0');

    // Verify via the helper that the selection is tracked in the component state
    const selectedOid = await getSelectedNodeOid(page);
    expect(selectedOid).toBe('commit0');
  });
});

test.describe('Graph Error Handling', () => {
  let graph: GraphPanelPage;

  test.beforeEach(async ({ page }) => {
    graph = new GraphPanelPage(page);
    await setupOpenRepository(page);
    await enterGraphMode(page);
    await expect(graph.canvas).toBeVisible();
  });

  test('should handle get_commit_history failure gracefully', async ({ page }) => {
    // Inject an error so the next call to get_commit_history will fail
    await injectCommandError(page, 'get_commit_history', 'Failed to read commit history: corrupt object');

    // Switch the graph to a NEVER-loaded repo so the failing load runs in
    // the foreground. (Re-setting the same path would serve the per-repo
    // graph cache and retry in the background, which deliberately does not
    // surface an error state over the still-valid cached graph.)
    const handle = await getGraphCanvasHandle(page);
    await page.evaluate(
      (el) => {
        const canvas = el as HTMLElement & { repositoryPath: string };
        canvas.repositoryPath = '/tmp/never-loaded-repo';
      },
      handle
    );

    await expect(graph.canvas).toBeVisible();

    // The list should show an empty/error state - either zero rows or an error panel
    const nodeCount = await getSortedNodeCount(page);

    // Either the list shows zero rows (graceful empty state),
    // an error panel with error information, or a toast notification
    const hasEmptyState = nodeCount === 0;

    if (!hasEmptyState) {
      await expect(
        page.locator('.error-panel, .toast.error, .toast, .error, .error-banner').first()
      ).toBeVisible({ timeout: 5000 });
    }
  });

  // "keeps showing the cached graph when a background refetch fails" — RETIRED
  // with the tower rewrite. It pinned the canvas's per-repo graph cache: a
  // re-set repositoryPath served the cache and revalidated in the background,
  // so a failing revalidation kept the cached rows with no error banner. The
  // Tower list re-reads (no cache by design): a failed load surfaces the error
  // panel with a Retry button, pinned by "should handle get_commit_history
  // failure gracefully" above.
});

// ---------------------------------------------------------------------------
// Branch Visibility Filtering — RETIRED with the tower rewrite. It drove the
// canvas's branches overlay (hide/show branches to filter rows); the tower
// commit list has no lane overlay. Ref-filter narrowing survives, reached
// through the sidebar's branch/tag lists (graph-pagination-contract.spec.ts
// and the sidebar suites cover it).
// ---------------------------------------------------------------------------
/**
 * A refresh (commit, pull, merge, or the file watcher's refs-changed) reloads
 * the list from page 1. A viewport that had been paginated deep must not be
 * left staring at rows that are no longer loaded: the tower list goes home
 * (scroll resets to the top) on a fresh load.
 */
test.describe('Graph refresh while scrolled deep', () => {
  const TOTAL = 500;
  const PAGE_SIZE = 100;

  /**
   * Serve `get_commit_history` in real pages (injectCommandMock can only
   * return a static value, and this needs to honour skip/limit) with a
   * server-side page cap, like a backend that caps responses at pageSize.
   */
  async function installPaginatedHistoryMock(
    page: import('@playwright/test').Page,
    opts: { total: number; pageSize: number }
  ): Promise<void> {
    await page.evaluate(({ total, pageSize }) => {
      const internals = (window as unknown as {
        __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
      }).__TAURI_INTERNALS__;
      const originalInvoke = internals.invoke;

      internals.invoke = async (command: string, args?: unknown) => {
        if (command === 'get_commit_history') {
          const a = args as { skip?: number; limit?: number } | undefined;
          const skip = a?.skip ?? 0;
          const limit = a?.limit ?? pageSize;
          // Cap each response at pageSize — a backend page limit. Without
          // this the list's first page (limit 1000) would swallow the whole
          // history and the catch-up chain would never run.
          const count = Math.max(0, Math.min(limit, pageSize, total - skip));
          const now = Date.now() / 1000;
          const commits = [];
          for (let i = skip; i < skip + count; i++) {
            commits.push({
              oid: `commit${i}`,
              shortId: `commit${i}`.slice(0, 7),
              message: `Commit ${i}`,
              summary: `Commit ${i}`,
              body: null,
              author: { name: 'Test User', email: 'test@example.com', timestamp: now - i * 3600 },
              committer: { name: 'Test User', email: 'test@example.com', timestamp: now - i * 3600 },
              parentIds: i + 1 < total ? [`commit${i + 1}`] : [],
              timestamp: now - i * 3600,
            });
          }
          return commits;
        }
        if (command === 'get_commit_total') {
          return total;
        }
        return originalInvoke(command, args);
      };
    }, opts);
  }

  test('repaints the list at the top after a refresh while paginated deep', async ({ page }) => {
    const graph = new GraphPanelPage(page);
    await setupOpenRepository(page);
    await enterGraphMode(page);
    await expect(graph.canvas).toBeVisible();

    await installPaginatedHistoryMock(page, { total: TOTAL, pageSize: PAGE_SIZE });

    // Reload against the paginated history: page 1 only (the mock caps each
    // response at PAGE_SIZE, so the list cannot swallow the whole history)
    const handle = await getGraphCanvasHandle(page);
    await page.evaluate((el) => {
      (el as HTMLElement & { refresh(): void }).refresh();
    }, handle);
    await waitForNodeCount(page, PAGE_SIZE);

    // Paginate deep: each near-bottom scroll appends one page until the
    // whole history is loaded (the tower list windowing has no pre-spanned
    // scrollbar, so the catch-up chain advances one page per scroll round).
    for (let round = 0; round < 10; round++) {
      const loaded = await getSortedNodeCount(page);
      if (loaded >= TOTAL) break;
      await page.locator('ui-commit-list .view-body').evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      await expect
        .poll(async () => await getSortedNodeCount(page), { timeout: 3000 })
        .toBeGreaterThan(loaded);
    }
    await waitForNodeCount(page, TOTAL);

    // A commit/pull/watcher refresh — exactly what app-shell's handleRefresh does
    await startCommandCapture(page);
    await page.evaluate((el) => {
      (el as HTMLElement & { refresh(): void }).refresh();
    }, handle);

    // The viewport must show rows again at the top, not a blank pane: a deep
    // viewport must not be left staring at rows that are no longer loaded.
    await expect(page.locator('ui-commit-list .commit-row').first()).toBeVisible({ timeout: 5000 });
    await expect
      .poll(
        async () =>
          page.locator('ui-commit-list .view-body').evaluate((el) => el.scrollTop),
        { timeout: 5000 }
      )
      .toBe(0);

    // The reload actually hit the backend (page 1 again) and painted no error
    const historyCalls = await findCommand(page, 'get_commit_history');
    expect(historyCalls.length).toBeGreaterThan(0);
    await expect(page.locator('ui-commit-list .error-panel')).toHaveCount(0);
  });
});

test.describe('Graph Empty Repository', () => {
  let graph: GraphPanelPage;

  test.beforeEach(async ({ page }) => {
    graph = new GraphPanelPage(page);
    // A freshly initialised repository: the walk returns no commits
    await setupOpenRepository(page, { commits: [] });
    await enterGraphMode(page);
    await expect(graph.canvas).toBeVisible();
  });

  test('shows the empty state instead of a blank list', async ({ page }) => {
    const emptyState = page.locator('ui-commit-list .empty-note');
    await expect(emptyState).toBeVisible();
    await expect(emptyState).toContainText('No commits yet');
  });

  test('shows the empty note rather than a permanent loading label', async ({ page }) => {
    // The empty note replaces the loading spinner once the walk settles
    await expect(page.locator('ui-commit-list .empty-note')).toBeVisible();
    await expect(page.locator('ui-commit-list .spinner')).toHaveCount(0);
  });

  test('does not show the error panel for an empty repository', async ({ page }) => {
    await expect(page.locator('ui-commit-list .empty-note')).toBeVisible();
    await expect(page.locator('ui-commit-list .error-panel')).toHaveCount(0);
  });

  test('replaces the empty state once a commit exists', async ({ page }) => {
    await expect(page.locator('ui-commit-list .empty-note')).toBeVisible();

    await injectCommandMock(page, { get_commit_history: [makeCommit(0)] });
    const handle = await getGraphCanvasHandle(page);
    await page.evaluate((el) => {
      (el as HTMLElement & { refresh(): void }).refresh();
    }, handle);

    await waitForNodeCount(page, 1);
    await expect(page.locator('ui-commit-list .empty-note')).toHaveCount(0);
  });
});

test.describe('Graph Load Error Retry', () => {
  let graph: GraphPanelPage;

  const commits = [makeCommit(0, ['commit1']), makeCommit(1, [])];

  /** Make the next commit walk fail and force a reload */
  async function failNextLoad(page: import('@playwright/test').Page, message: string) {
    await injectCommandError(page, 'get_commit_history', message);
    const handle = await getGraphCanvasHandle(page);
    await page.evaluate((el) => {
      (el as HTMLElement & { refresh(): void }).refresh();
    }, handle);
  }

  test.beforeEach(async ({ page }) => {
    graph = new GraphPanelPage(page);
    await setupOpenRepository(page, { commits });
    await enterGraphMode(page);
    await expect(graph.canvas).toBeVisible();
    await waitForNodeCount(page, 2);
  });

  test('shows a Retry button when the commit walk fails', async ({ page }) => {
    await failNextLoad(page, 'unable to read the object database');

    const errorPanel = page.locator('ui-commit-list .error-panel');
    await expect(errorPanel).toBeVisible();
    await expect(errorPanel).toContainText('unable to read the object database');
    await expect(errorPanel.getByRole('button', { name: 'Retry' })).toBeVisible();
    await expect(errorPanel.getByRole('button', { name: 'Retry' })).toBeEnabled();

    // The previously loaded rows are still rendered; the failure is announced
    // by the error panel's role="alert"
    await expect(page.locator('ui-commit-list .commit-row')).toHaveCount(2);
    await expect(errorPanel).toHaveAttribute('role', 'alert');
  });

  test('Retry reloads the graph and clears the error on success', async ({ page }) => {
    await failNextLoad(page, 'unable to read the object database');
    const errorPanel = page.locator('ui-commit-list .error-panel');
    await expect(errorPanel).toBeVisible();

    // The repository becomes readable again
    await startCommandCaptureWithMocks(page, { get_commit_history: commits });

    await errorPanel.getByRole('button', { name: 'Retry' }).click();

    await expect(errorPanel).toHaveCount(0);
    await waitForNodeCount(page, 2);
    const retryCalls = await findCommand(page, 'get_commit_history');
    expect(retryCalls.length).toBeGreaterThan(0);
  });

  test('Retry keeps the error panel when the reload fails again', async ({ page }) => {
    await failNextLoad(page, 'unable to read the object database');
    const errorPanel = page.locator('ui-commit-list .error-panel');
    await expect(errorPanel).toBeVisible();

    await injectCommandError(page, 'get_commit_history', 'still unreadable');
    await errorPanel.getByRole('button', { name: 'Retry' }).click();

    await expect(errorPanel).toContainText('still unreadable');
    await expect(errorPanel.getByRole('button', { name: 'Retry' })).toBeEnabled();
  });

  test('Retry on a repository that is now empty shows the empty state', async ({ page }) => {
    await failNextLoad(page, 'unable to read the object database');
    const errorPanel = page.locator('ui-commit-list .error-panel');
    await expect(errorPanel).toBeVisible();

    await injectCommandMock(page, { get_commit_history: [] });
    await errorPanel.getByRole('button', { name: 'Retry' }).click();

    await expect(errorPanel).toHaveCount(0);
    await expect(page.locator('ui-commit-list .empty-note')).toBeVisible();
  });
});

// ---------------------------------------------------------------------------
// Graph multi-selection actions — RETIRED with the tower rewrite. Tower's
// list selects ONE commit (no ctrl-click multi-selection), so the batch
// cherry-pick/compare/export-from-selection gestures are gone; the dialogs
// themselves keep their own suites.
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// Graph with more lanes than fit — RETIRED with the tower rewrite. The canvas
// lane column (its own scrollbar, sideways wheel, arrow-key lane panning,
// drag-resize) is gone; the tower list is a flat windowed DOM list.
// ---------------------------------------------------------------------------

/**
 * Task 12 review follow-up: every graph test above enters graph mode through
 * the enterGraphMode() helper, which dispatches the mode-change event on
 * ui-sidebar directly. This one test closes the loop through the REAL gesture
 * a user makes — clicking the sidebar's History row (ui-sidebar
 * .side-row[data-view="history"] → handleHistoryClick → the same
 * mode-change event).
 */
test.describe('Sidebar History row', () => {
  test('enters graph mode through a real click', async ({ page }) => {
    await setupOpenRepository(page);

    // Default mode is working-copy: the commit list is mounted but hidden.
    await expect(page.locator('.center-panel')).toHaveClass(/center-hidden-graph/);

    await page.locator('ui-sidebar .side-row[data-view="history"]').click();

    await expect(page.locator('.center-panel')).not.toHaveClass(/center-hidden-graph/);
    await expect(page.locator('ui-commit-list')).toBeVisible();
  });
});
