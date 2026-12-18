import { test, expect } from '@playwright/test';
import { setupOpenRepository } from '../fixtures/tauri-mock';
import type { MockCommit } from '../fixtures/tauri-mock';
import { startCommandCapture, startCommandCaptureWithMocks, findCommand, enterGraphMode } from '../fixtures/test-helpers';

/**
 * P2b slice 2: commit → commit reorder drag, end-to-end through the REAL
 * shell. A commit row in the tower list is dragged onto another row (upper /
 * lower half picks the insertion side); the list computes the backend's
 * `reorder_commits` arguments (exclusive base + oldest→newest replay order)
 * and executes the rewrite directly, toasting the outcome.
 *
 * The guard chain and the pure computation are pinned by unit tests
 * (commit-reorder.ts + ui-commit-list drop targets); this spec proves the
 * wiring: drag → compute → invoke → toast, and each refusal hint.
 */

function mkCommit(oid: string, summary: string, parentIds: string[]): MockCommit {
  const ts = Date.now() / 1000;
  return {
    oid,
    shortId: oid.slice(0, 7),
    message: summary,
    summary,
    body: null,
    author: { name: 'Test User', email: 'test@example.com', timestamp: ts },
    committer: { name: 'Test User', email: 'test@example.com', timestamp: ts },
    parentIds,
    timestamp: ts,
  };
}

/** Linear 4-chain: aaa (tip, HEAD) ← bbb ← ccc ← ddd (root), newest first. */
const linearCommits: MockCommit[] = [
  mkCommit('aaa1111', 'Tip change', ['bbb2222']),
  mkCommit('bbb2222', 'Second change', ['ccc3333']),
  mkCommit('ccc3333', 'Third change', ['ddd4444']),
  mkCommit('ddd4444', 'Root change', []),
];

const linearRefs = {
  aaa1111: [
    {
      name: 'refs/heads/main',
      shorthand: 'main',
      type: 'localBranch' as const,
      targetOid: 'aaa1111',
      isHead: true,
    },
  ],
};

/** Merge history: mmm (tip, HEAD, two parents) ← lll / rrr ← ddd (root). */
const mergeCommits: MockCommit[] = [
  mkCommit('mmm1111', 'Merge change', ['lll2222', 'rrr3333']),
  mkCommit('lll2222', 'Left change', ['ddd4444']),
  mkCommit('rrr3333', 'Right change', ['ddd4444']),
  mkCommit('ddd4444', 'Base change', []),
];

const mergeRefs = {
  mmm1111: [
    {
      name: 'refs/heads/main',
      shorthand: 'main',
      type: 'localBranch' as const,
      targetOid: 'mmm1111',
      isHead: true,
    },
  ],
};

async function rowByText(page: import('@playwright/test').Page, text: string) {
  return page.locator('ui-commit-list .commit-row').filter({ hasText: text });
}

test.describe('commit reorder drag (P2b slice 2)', () => {
  test('dragging the tip below the third commit reorders with the computed base and order', async ({ page }) => {
    await setupOpenRepository(page, { commits: linearCommits, refsByCommit: linearRefs });
    await enterGraphMode(page);

    const source = await rowByText(page, 'Tip change');
    const target = await rowByText(page, 'Third change');
    await expect(source).toBeVisible();
    await expect(target).toBeVisible();

    await startCommandCapture(page);

    // Lower half of the target row = insert BELOW it.
    const box = (await target.boundingBox())!;
    await source.dragTo(target, { targetPosition: { x: Math.floor(box.width / 2), y: box.height - 3 } });

    const calls = await findCommand(page, 'reorder_commits');
    expect(calls, 'the reorder ran exactly once').toHaveLength(1);
    const args = calls[0].args as { path?: string; baseCommit?: string; commitOrder?: string[] };
    // Dragging aaa below ccc replays [aaa, ccc, bbb] on top of ddd (the
    // exclusive parent of the oldest affected commit, ccc).
    expect(args.baseCommit, 'the exclusive base').toBe('ddd4444');
    expect(args.commitOrder, 'the oldest→newest replay order').toEqual([
      'aaa1111',
      'ccc3333',
      'bbb2222',
    ]);

    await expect(page.locator('.toast')).toContainText('Reordered 3 commits');
  });

  test('a range containing a merge commit is refused with the rebase hint', async ({ page }) => {
    await setupOpenRepository(page, { commits: mergeCommits, refsByCommit: mergeRefs });
    await enterGraphMode(page);

    // Dragging rrr above lll sweeps the merge commit mmm into the replayed
    // segment (the first diff is above mmm's position) — Q2 ruling: forbidden.
    const source = await rowByText(page, 'Right change');
    const target = await rowByText(page, 'Left change');
    await expect(source).toBeVisible();
    await expect(target).toBeVisible();

    await startCommandCapture(page);

    const box = (await target.boundingBox())!;
    await source.dragTo(target, { targetPosition: { x: Math.floor(box.width / 2), y: 3 } });

    await expect(page.locator('.toast')).toContainText('interactive rebase');
    expect(await findCommand(page, 'reorder_commits'), 'no command ran').toHaveLength(0);
  });

  test('an active search filter refuses with the clear-filter hint', async ({ page }) => {
    await setupOpenRepository(page, { commits: linearCommits, refsByCommit: linearRefs });
    await enterGraphMode(page);

    // The shell owns the filter; assign it the way the toolbar's search box
    // does (private at compile time, plain reactive property at runtime).
    await page.evaluate(() => {
      const shell = document.querySelector('ui-shell') as HTMLElement & {
        searchFilter?: unknown;
      };
      shell.searchFilter = {
        query: 'change',
        author: '',
        dateFrom: '',
        dateTo: '',
        filePath: '',
        branch: '',
      };
    });

    const source = await rowByText(page, 'Tip change');
    const target = await rowByText(page, 'Third change');
    await expect(source).toBeVisible();
    await expect(target).toBeVisible();

    await startCommandCapture(page);

    const box = (await target.boundingBox())!;
    await source.dragTo(target, { targetPosition: { x: Math.floor(box.width / 2), y: box.height - 3 } });

    await expect(page.locator('.toast')).toContainText('clear the filter first');
    expect(await findCommand(page, 'reorder_commits'), 'no command ran').toHaveLength(0);
  });

  test('a partially-loaded history refuses with the keep-scrolling hint', async ({ page }) => {
    // commitTotal beyond the loaded page → hasMore → the list is not the
    // whole reorderable history yet.
    await setupOpenRepository(page, {
      commits: linearCommits,
      refsByCommit: linearRefs,
      commitTotal: 50,
    });
    await enterGraphMode(page);

    const source = await rowByText(page, 'Tip change');
    const target = await rowByText(page, 'Third change');
    await expect(source).toBeVisible();
    await expect(target).toBeVisible();

    await startCommandCapture(page);

    const box = (await target.boundingBox())!;
    await source.dragTo(target, { targetPosition: { x: Math.floor(box.width / 2), y: box.height - 3 } });

    await expect(page.locator('.toast')).toContainText('keep scrolling');
    expect(await findCommand(page, 'reorder_commits'), 'no command ran').toHaveLength(0);
  });

  test('a conflicted reorder toasts the conflict and refetches', async ({ page }) => {
    await setupOpenRepository(page, { commits: linearCommits, refsByCommit: linearRefs });
    await enterGraphMode(page);

    // The backend's conflict return: the invoke succeeds, the inner
    // ReorderResult reports hasConflicts (HEAD restored, ref unmoved). The
    // combined helper records AND mocks in one wrapper — stacking
    // injectCommandMock on startCommandCapture would record the command twice.
    await startCommandCaptureWithMocks(page, {
      reorder_commits: {
        success: false,
        newTip: 'aaa1111',
        reorderedCount: 0,
        hasConflicts: true,
      },
    });

    const source = await rowByText(page, 'Tip change');
    const target = await rowByText(page, 'Third change');
    await expect(source).toBeVisible();
    await expect(target).toBeVisible();

    const box = (await target.boundingBox())!;
    await source.dragTo(target, { targetPosition: { x: Math.floor(box.width / 2), y: box.height - 3 } });

    const calls = await findCommand(page, 'reorder_commits');
    expect(calls, 'the reorder ran').toHaveLength(1);
    await expect(page.locator('.toast.error')).toContainText('conflict');
  });
});