import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setupTauriMocks, defaultMockData } from '../../fixtures/tauri-mock';
import { buildPerfDataset } from './dataset';

/**
 * S3b baseline profiling harness (P1-S3b).
 *
 * One scenario, two phases, on the synthetic 50k-commit repo:
 *  - T1: from repository registration (the real "open" trigger) until the
 *    graph canvas reports steady state — at least one layout sample, isLoading
 *    false, plus two extra animation frames. Timed inside the page.
 *  - T2: programmatic scroll (viewport × 3 per step) driving load-more until
 *    totalLoadedCommits === commitTotal (240s cap; on timeout the partial
 *    metrics are still written and the test fails). Frame pacing during the
 *    scroll phase is sampled with a self-scheduling rAF loop.
 * Heap is sampled via CDP Performance.getMetrics at T1 steady state and after
 * T2. Everything lands in docs/perf/s3b-baseline.json (override the path with
 * GITCRAFT_PERF_OUT for the post-optimization comparison run).
 */

const COUNT = 50_000;
const SEED = 42;
const FIRST_SCREEN_LIMIT = 1000; // component default commitCount
const T2_TIMEOUT_MS = 240_000;

interface SnapshotShape {
  lastComputeMs: number;
  computeSamplesMs: number[];
  totalLoadedCommits: number;
  commitTotal: number | null;
  fps: number;
  avgFrameMs: number;
  minimap: { redraws: number; avgMs: number };
}

/** Page-side view of <gn-graph-canvas> (private fields stay private). */
interface CanvasHandle extends HTMLElement {
  isLoading: boolean;
  getGraphPerfSnapshot(): SnapshotShape;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

function summarizeFrameIntervals(intervals: number[]): {
  droppedFrameRate: number;
  p95FrameMs: number;
} {
  if (intervals.length === 0) return { droppedFrameRate: 0, p95FrameMs: 0 };
  const sorted = [...intervals].sort((a, b) => a - b);
  const median = percentile(sorted, 50);
  // A frame counts as dropped when its gap exceeds 1.5× the median pacing —
  // robust against both idle stalls and single slow frames.
  const dropped = intervals.filter((gap) => gap > median * 1.5).length;
  return {
    droppedFrameRate: Math.round((dropped / intervals.length) * 1000) / 1000,
    p95FrameMs: Math.round(percentile(sorted, 95) * 100) / 100,
  };
}

test.describe('graph perf (synthetic 50k repo)', () => {
  test('baseline: T1 first screen then T2 full load, metrics to JSON', async ({
    page,
    context,
  }) => {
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

    // ── Phase T1 ──────────────────────────────────────────────────────────
    const t1 = await page.evaluate(
      async ({ repository, branches }) => {
        const w = window as unknown as Record<string, unknown>;
        const waitFor = (fn: () => boolean, timeoutMs: number): Promise<void> =>
          new Promise<void>((resolve, reject) => {
            const started = performance.now();
            const tick = () => {
              if (fn()) return resolve();
              if (performance.now() - started > timeoutMs) {
                return reject(new Error('wait timed out'));
              }
              requestAnimationFrame(tick);
            };
            tick();
          });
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
        // Share with the T2 evaluate (same page, sequential phases).
        w.__perfFindInDeep = findInDeep;

        await waitFor(
          () =>
            typeof w.__GITCRAFT_STORES__ !== 'undefined' &&
            (w.__GITCRAFT_STORES__ as { repositoryStore?: unknown }).repositoryStore !==
              undefined,
          30_000
        );
        const state = (w.__GITCRAFT_STORES__ as {
          repositoryStore: {
            getState: () => {
              addRepository: (repo: unknown) => void;
              setBranches: (b: unknown[]) => void;
              setCurrentBranch: (b: unknown) => void;
            };
          };
        }).repositoryStore.getState();

        const t1Start = performance.now();
        state.addRepository(repository);
        state.setBranches(branches);
        const currentBranch = (branches as Array<{ isHead?: boolean }>).find((b) => b.isHead);
        if (currentBranch) state.setCurrentBranch(currentBranch);

        await waitFor(() => findInDeep(document) !== null, 30_000);

        // Steady state: at least one layout sample, not loading…
        await waitFor(() => {
          const canvas = findInDeep(document) as CanvasHandle | null;
          if (!canvas) return false;
          return (
            canvas.getGraphPerfSnapshot().computeSamplesMs.length >= 1 && !canvas.isLoading
          );
        }, 120_000);
        // …plus two more frames so the first paint has actually landed.
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

        const canvas = findInDeep(document) as CanvasHandle;
        return {
          t1Ms: performance.now() - t1Start,
          snapshot: canvas.getGraphPerfSnapshot(),
        };
      },
      { repository: defaultMockData.repository, branches: defaultMockData.branches }
    );

    // ── Heap sample #1 (T1 steady state) via CDP ─────────────────────────
    const cdp = await context.newCDPSession(page);
    await cdp.send('Performance.enable');
    const heapT1 = await getHeapBytes(cdp);

    // ── Phase T2 ──────────────────────────────────────────────────────────
    const t2 = await page.evaluate(
      async ({ timeoutMs }) => {
        const w = window as unknown as Record<string, unknown>;
        const findInDeep = w.__perfFindInDeep as ((root: ParentNode) => Element | null) | undefined;
        if (!findInDeep) throw new Error('T1 phase did not run (no shared finder)');
        const canvas = findInDeep(document) as CanvasHandle | null;
        if (!canvas) throw new Error('graph canvas not found');
        const scroller = canvas.shadowRoot?.querySelector('.scroll-container');
        if (!scroller) throw new Error('graph scroller not found');

        // Self-scheduling rAF recorder: measures how fast the page can
        // actually paint while load-more batches stream in.
        const frames: number[] = [];
        let recording = true;
        const tick = (t: number): void => {
          if (!recording) return;
          frames.push(t);
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);

        const step = Math.max(200, scroller.clientHeight * 3);
        const t2Start = performance.now();
        let completed = false;
        while (performance.now() - t2Start < timeoutMs) {
          const snap = canvas.getGraphPerfSnapshot();
          if (snap.commitTotal !== null && snap.totalLoadedCommits >= snap.commitTotal) {
            completed = true;
            break;
          }
          scroller.scrollTop += step;
          await new Promise((r) => setTimeout(r, 8));
        }
        // Let the trailing frames of the last batch land.
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        recording = false;

        const intervals: number[] = [];
        for (let i = 1; i < frames.length; i++) intervals.push(frames[i] - frames[i - 1]);
        return {
          t2Ms: performance.now() - t2Start,
          completed,
          intervals,
          frameCount: frames.length,
          snapshot: canvas.getGraphPerfSnapshot(),
        };
      },
      { timeoutMs: T2_TIMEOUT_MS }
    );

    // ── Heap sample #2 (after T2) ────────────────────────────────────────
    const heapT2 = await getHeapBytes(cdp);
    await cdp.detach().catch(() => {});

    const samples = t2.snapshot.computeSamplesMs;
    const sortedSamples = [...samples].sort((a, b) => a - b);
    const scroll = summarizeFrameIntervals(t2.intervals);

    const metrics = {
      capturedAt: new Date().toISOString(),
      machine: {
        hostname: os.hostname(),
        platform: `${os.platform()} ${os.release()}`,
        cpuModel: os.cpus()[0]?.model ?? 'unknown',
        cpuCount: os.cpus().length,
        totalMemGiB: Math.round((os.totalmem() / 1024 ** 3) * 10) / 10,
      },
      dataset: { count: COUNT, seed: SEED },
      t1FirstScreenMs: Math.round(t1.t1Ms * 100) / 100,
      t1ComputeMs: Math.round(t1.snapshot.lastComputeMs * 100) / 100,
      t2FullLoadMs: Math.round(t2.t2Ms * 100) / 100,
      t2ComputeSamples: {
        max: Math.round((sortedSamples[sortedSamples.length - 1] ?? 0) * 100) / 100,
        p95: Math.round(percentile(sortedSamples, 95) * 100) / 100,
        sum: Math.round(samples.reduce((a, b) => a + b, 0) * 100) / 100,
        count: samples.length,
      },
      scroll: {
        ...scroll,
        frameSamples: t2.frameCount,
      },
      minimap: {
        redraws: t2.snapshot.minimap.redraws,
        avgMs: Math.round(t2.snapshot.minimap.avgMs * 100) / 100,
      },
      heap: {
        t1SteadyBytes: heapT1,
        afterT2Bytes: heapT2,
      },
    };

    // Write BEFORE asserting so a T2 timeout still leaves partial metrics.
    const outPath = path.resolve(
      process.cwd(),
      process.env.GITCRAFT_PERF_OUT ?? 'docs/perf/s3b-baseline.json'
    );
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(metrics, null, 2));

    // eslint-disable-next-line no-console
    console.log(`PERF_RESULT ${JSON.stringify({ scenario: 'baseline', outPath, ...metrics })}`);

    // ── T1 assertions ────────────────────────────────────────────────────
    expect(t1.t1Ms).toBeGreaterThan(0);
    expect(t1.snapshot.totalLoadedCommits).toBe(FIRST_SCREEN_LIMIT);
    // The true total arrives on a background fetch that steady state does not
    // wait for; if it landed by snapshot time it must be the dataset total.
    expect(
      t1.snapshot.commitTotal === null || t1.snapshot.commitTotal === dataset.commitTotal
    ).toBe(true);
    expect(t1.snapshot.computeSamplesMs.length).toBeGreaterThanOrEqual(1);

    // ── T2 assertions ────────────────────────────────────────────────────
    if (!t2.completed) {
      throw new Error(
        `T2 did not finish within ${T2_TIMEOUT_MS}ms — partial metrics written to ${outPath} ` +
          `(loaded ${t2.snapshot.totalLoadedCommits}/${t2.snapshot.commitTotal ?? '?'})`
      );
    }
    expect(t2.snapshot.totalLoadedCommits).toBe(t2.snapshot.commitTotal);
    expect(samples.length).toBeGreaterThanOrEqual(2);
    expect(heapT1).toBeGreaterThan(0);
    expect(heapT2).toBeGreaterThan(0);
  });
});

async function getHeapBytes(cdp: object): Promise<number> {
  // Loosen the CDP typing: we only need Performance.getMetrics.
  const session = cdp as unknown as {
    send(method: string): Promise<unknown>;
  };
  const result = (await session.send('Performance.getMetrics')) as {
    metrics: Array<{ name: string; value: number }>;
  };
  const metric = result.metrics.find((m) => m.name === 'JSHeapUsedSize');
  return Math.round(metric?.value ?? 0);
}