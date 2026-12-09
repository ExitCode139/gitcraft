import { test, expect } from '@playwright/test';
import { setupTauriMocks, defaultMockData } from '../../fixtures/tauri-mock';
import { buildPerfDataset } from './dataset';

/**
 * T1 — first-screen steady state on the synthetic 50k-commit repo (P1-S3b).
 *
 * T1 is defined as: from the moment the repository store registers the repo
 * (the real "open" trigger) until the graph canvas reports a steady state —
 * at least one layout sample recorded, `isLoading` false, plus two extra
 * animation frames — measured with page-side performance.now().
 *
 * The raw numbers are logged as a `PERF_RESULT <json>` line; Task 4 collects
 * them into docs/perf/s3b-baseline.json.
 */

const COUNT = 50_000;
const SEED = 42;
const FIRST_SCREEN_LIMIT = 1000; // component default commitCount

interface PerfResult {
  t1Ms: number;
  snapshot: {
    lastComputeMs: number;
    computeSamplesMs: number[];
    totalLoadedCommits: number;
    commitTotal: number | null;
    fps: number;
    avgFrameMs: number;
  };
}

test.describe('graph perf (synthetic 50k repo)', () => {
  test('T1: first-screen steady state loads exactly the first page', async ({ page }) => {
    const dataset = buildPerfDataset({ count: COUNT, seed: SEED });

    // Dataset invariants (dataset.ts header) — diversity must not silently
    // regress, or the avatar/truncation cache measurements become meaningless.
    const authors = new Set(dataset.commits.map((c) => c.author.name));
    expect(authors.size).toBeGreaterThanOrEqual(900);
    expect(dataset.commits.some((c) => c.message.length > 200)).toBe(true);
    expect(dataset.commitTotal).toBe(dataset.commits.length);
    expect(dataset.commits.length).toBeGreaterThan(COUNT); // merges on top

    await setupTauriMocks(page, {
      commits: dataset.commits,
      commitTotal: dataset.commitTotal,
      // Avatars off: the harness must not touch the network face, or FPS
      // data is polluted by avatar fetch noise (design decision).
      settings: { ...defaultMockData.settings, showAvatars: false },
    });
    await page.goto('/');
    await page.waitForLoadState('domcontentloaded');

    // Single in-page evaluate: mark the open trigger, run the same store
    // registration initializeRepositoryStore() performs, then poll to steady
    // state. Everything timed happens inside the page — no RPC overhead in
    // the measurement.
    const result = await page.evaluate(
      async ({ repository, branches }) => {
        const w = window as unknown as Record<string, unknown>;

        // Wait (untimed) for the app to expose its stores.
        const waitFor = (fn: () => boolean, timeoutMs: number): Promise<void> => {
          return new Promise<void>((resolve, reject) => {
            const started = performance.now();
            const tick = () => {
              if (fn()) return resolve();
              if (performance.now() - started > timeoutMs) {
                return reject(new Error('T1 wait timed out'));
              }
              requestAnimationFrame(tick);
            };
            tick();
          });
        };

        await waitFor(
          () =>
            typeof w.__GITCRAFT_STORES__ !== 'undefined' &&
            (w.__GITCRAFT_STORES__ as { repositoryStore?: unknown }).repositoryStore !==
              undefined,
          30_000
        );

        const stores = w.__GITCRAFT_STORES__ as {
          repositoryStore: {
            getState: () => {
              addRepository: (repo: unknown) => void;
              setBranches: (b: unknown[]) => void;
              setCurrentBranch: (b: unknown) => void;
              openRepositories: unknown[];
            };
          };
        };
        const state = stores.repositoryStore.getState();

        const t1Start = performance.now();
        state.addRepository(repository);
        state.setBranches(branches);
        const currentBranch = (branches as Array<{ isHead?: boolean }>).find((b) => b.isHead);
        if (currentBranch) state.setCurrentBranch(currentBranch);

        // The canvas lives somewhere below a shadow root (gn-app-shell and
        // possibly nested Lit components) — search every shadow tree.
        const findInDeep = (root: ParentNode): Element | null => {
          const found = root.querySelector('gn-graph-canvas');
          if (found) return found;
          for (const el of Array.from(root.querySelectorAll('*'))) {
            if (el.shadowRoot) {
              const deep = findInDeep(el.shadowRoot);
              if (deep) return deep;
            }
          }
          return null;
        };
        const findCanvas = (): (HTMLElement & {
          isLoading: boolean;
          getGraphPerfSnapshot(): PerfResult['snapshot'];
        }) | null =>
          findInDeep(document) as ReturnType<typeof findCanvas> | null;

        await waitFor(() => findCanvas() !== null, 30_000);

        // Steady state: at least one layout sample, not loading…
        await waitFor(() => {
          const canvas = findCanvas();
          if (!canvas) return false;
          return canvas.getGraphPerfSnapshot().computeSamplesMs.length >= 1 && !canvas.isLoading;
        }, 120_000);
        // …plus two more frames so the first paint has actually landed.
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

        const canvas = findCanvas();
        if (!canvas) throw new Error('graph canvas vanished');
        return { t1Ms: performance.now() - t1Start, snapshot: canvas.getGraphPerfSnapshot() };
      },
      { repository: defaultMockData.repository, branches: defaultMockData.branches }
    );

    // eslint-disable-next-line no-console
    console.log(`PERF_RESULT ${JSON.stringify({ scenario: 'T1', count: COUNT, seed: SEED, ...result })}`);

    expect(result.t1Ms).toBeGreaterThan(0);
    expect(result.snapshot.totalLoadedCommits).toBe(FIRST_SCREEN_LIMIT);
    // The true total arrives on a background fetch that steady state does not
    // wait for; if it landed by snapshot time it must be the dataset total.
    expect(result.snapshot.commitTotal === null || result.snapshot.commitTotal === dataset.commitTotal).toBe(
      true
    );
    expect(result.snapshot.computeSamplesMs.length).toBeGreaterThanOrEqual(1);
  });
});