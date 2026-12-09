import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setupTauriMocks, defaultMockData } from '../../fixtures/tauri-mock';
import { buildPerfDataset } from './dataset';
import {
  getHeapBytes,
  percentile,
  runT1Phase,
  runT2Phase,
  summarizeFrameIntervals,
} from './perf-helpers';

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
 *
 * The T1/T2 orchestration lives in perf-helpers.ts, shared with
 * t2-attribution.spec.ts so both scenarios stay comparable.
 */

const COUNT = 50_000;
const SEED = 42;
const FIRST_SCREEN_LIMIT = 1000; // component default commitCount
const T2_TIMEOUT_MS = 240_000;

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
    const t1 = await runT1Phase(page, defaultMockData.repository, defaultMockData.branches);

    // ── T1 assertions (BEFORE the JSON write: a T1 failure must never
    // overwrite the committed baseline artifact with garbage numbers) ─────
    expect(t1.t1Ms).toBeGreaterThan(0);
    expect(t1.snapshot.totalLoadedCommits).toBe(FIRST_SCREEN_LIMIT);
    // The true total arrives on a background fetch that steady state does not
    // wait for; if it landed by snapshot time it must be the dataset total.
    expect(
      t1.snapshot.commitTotal === null || t1.snapshot.commitTotal === dataset.commitTotal
    ).toBe(true);
    expect(t1.snapshot.computeSamplesMs.length).toBeGreaterThanOrEqual(1);

    const cdp = await context.newCDPSession(page);
    const session = cdp as unknown as { send(m: string, p?: Record<string, unknown>): Promise<unknown> };
    await session.send('Performance.enable');
    await session.send('HeapProfiler.enable');
    // ── Heap sample #1 (T1 steady state) — forced GC first so the number is
    // retained heap, not retained + uncollected garbage (review MINOR).
    await session.send('HeapProfiler.collectGarbage');
    const heapT1 = await getHeapBytes(cdp);

    // ── Phase T2 ──────────────────────────────────────────────────────────
    const t2 = await runT2Phase(page, T2_TIMEOUT_MS);

    // ── Heap sample #2 (after T2) — same forced-GC contract ──────────────
    await session.send('HeapProfiler.collectGarbage');
    const heapT2 = await getHeapBytes(cdp);
    await cdp.detach().catch(() => {});

    // NOTE: computeSamplesMs is cumulative for the page session, so T2's
    // max/p95/sum include T1's initial layout sample (~1 of ~37).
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