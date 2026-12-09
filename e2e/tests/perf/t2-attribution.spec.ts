import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { setupTauriMocks, defaultMockData } from '../../fixtures/tauri-mock';
import { buildPerfDataset } from './dataset';
import { runT1Phase, runT2Phase } from './perf-helpers';

/**
 * T2 hot-spot attribution (P1-S3b follow-up).
 *
 * The baseline showed layout is only ~1.4% of the T2 full-load wall time, so
 * this spec answers "where does the other 98.6% go?": it records a CDP trace
 * (devtools.timeline categories) across the whole T2 scroll phase and
 * aggregates complete (ph='X') events by name — count / total / max duration.
 *
 * Output: docs/perf/s3b-t2-attribution.json (override with
 * GITCRAFT_PERF_ATTRIBUTION_OUT). The trace events themselves are streamed and
 * aggregated incrementally, so memory stays bounded even on long T2 runs.
 */

const COUNT = 50_000;
const SEED = 42;
const T2_TIMEOUT_MS = 240_000;

const TRACE_CATEGORIES = [
  'devtools.timeline',
  'disabled-by-default-devtools.timeline',
  'disabled-by-default-devtools.timeline.frame',
].join(',');

interface TraceEvent {
  name?: string;
  ph?: string;
  dur?: number;
  ts?: number;
  cat?: string;
  // Blink trace events carry the payload under `args` (the CDP wrapper calls
  // it `arguments`); data is either an object ({functionName,url}/{type}) or
  // a bare string depending on the event source — handle both.
  args?: { data?: { functionName?: string; url?: string; type?: string } | string };
}

interface HotspotAgg {
  count: number;
  totalMs: number;
  maxMs: number;
}

test.describe('graph perf attribution (synthetic 50k repo)', () => {
  test('T2: attribute full-load wall time via CDP trace aggregation', async ({
    page,
    context,
  }) => {
    const dataset = buildPerfDataset({ count: COUNT, seed: SEED });
    await setupTauriMocks(page, {
      commits: dataset.commits,
      commitTotal: dataset.commitTotal,
      settings: { ...defaultMockData.settings, showAvatars: false },
    });
    await page.goto('/');
    await page.waitForLoadState('domcontentloaded');

    const t1 = await runT1Phase(page, defaultMockData.repository, defaultMockData.branches);
    expect(t1.t1Ms).toBeGreaterThan(0);

    const cdp = await context.newCDPSession(page);
    type Session = {
      send(method: string, params?: Record<string, unknown>): Promise<unknown>;
      on(event: string, handler: (params: never) => void): void;
    };
    const session = cdp as unknown as Session;

    // Aggregate complete events by name as trace chunks stream in — no full
    // trace retained in memory.
    const hotspots = new Map<string, HotspotAgg>();
    let eventCount = 0;
    let traceStartTs: number | null = null;
    let traceEndTs: number | null = null;
    // First raw sample of each opaque container event, to keep the
    // arguments-shape assumption debuggable from the output JSON.
    const debugSamples: Record<string, TraceEvent | undefined> = {};

    const dataCollectedHandler = (params: { value: TraceEvent[] }) => {
      for (const ev of params.value) {
        eventCount += 1;
        if (ev.ts !== undefined) {
          if (traceStartTs === null || ev.ts < traceStartTs) traceStartTs = ev.ts;
          if (traceEndTs === null || ev.ts > traceEndTs) traceEndTs = ev.ts;
        }
        if (ev.ph !== 'X' || typeof ev.dur !== 'number' || !ev.name) continue;
        // Break the two opaque container events down to their payload so the
        // hot list is actionable: FunctionCall → function, EventDispatch → type.
        let key = ev.name;
        const data = ev.args?.data;
        if (ev.name === 'FunctionCall') {
          if (!debugSamples.functionCall) debugSamples.functionCall = ev;
          const fn = typeof data === 'string' ? data : data?.functionName;
          const url = typeof data === 'string' ? undefined : data?.url;
          key = fn
            ? `FunctionCall ${fn}${url ? ` @${url.split('/').pop()}` : ''}`
            : 'FunctionCall <unnamed>';
        } else if (ev.name === 'EventDispatch') {
          if (!debugSamples.eventDispatch) debugSamples.eventDispatch = ev;
          const type = typeof data === 'string' ? data : data?.type;
          key = type ? `EventDispatch ${type}` : 'EventDispatch <unknown>';
        }
        const agg = hotspots.get(key) ?? { count: 0, totalMs: 0, maxMs: 0 };
        agg.count += 1;
        agg.totalMs += ev.dur / 1000;
        if (ev.dur / 1000 > agg.maxMs) agg.maxMs = ev.dur / 1000;
        hotspots.set(key, agg);
      }
    };
    session.on('Tracing.dataCollected', dataCollectedHandler as never);

    const tracingComplete = new Promise<void>((resolve) => {
      session.on('Tracing.tracingComplete', (() => resolve()) as never);
    });

    await session.send('Tracing.start', {
      categories: TRACE_CATEGORIES,
      transferMode: 'ReportEvents',
      options: 'sampling-frequency=10000',
    });

    // Run the SAME T2 orchestration as the baseline spec while tracing.
    const t2 = await runT2Phase(page, T2_TIMEOUT_MS);

    await session.send('Tracing.end');
    await tracingComplete;
    await cdp.detach().catch(() => {});

    const top = [...hotspots.entries()]
      .map(([name, agg]) => ({
        name,
        count: agg.count,
        totalMs: Math.round(agg.totalMs * 10) / 10,
        maxMs: Math.round(agg.maxMs * 100) / 100,
      }))
      .sort((a, b) => b.totalMs - a.totalMs)
      .slice(0, 40);

    const attribution = {
      capturedAt: new Date().toISOString(),
      dataset: { count: COUNT, seed: SEED },
      t1FirstScreenMs: Math.round(t1.t1Ms * 100) / 100,
      t2FullLoadMs: Math.round(t2.t2Ms * 100) / 100,
      t2Completed: t2.completed,
      trace: {
        categories: TRACE_CATEGORIES,
        eventCount,
        windowMs:
          traceStartTs !== null && traceEndTs !== null
            ? Math.round(((traceEndTs - traceStartTs) / 1000) * 10) / 10
            : 0,
      },
      topHotspots: top,
      debugSamples,
    };

    const outPath = path.resolve(
      process.cwd(),
      process.env.GITCRAFT_PERF_ATTRIBUTION_OUT ?? 'docs/perf/s3b-t2-attribution.json'
    );
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(attribution, null, 2));

    // eslint-disable-next-line no-console
    console.log(
      `PERF_ATTRIBUTION ${JSON.stringify({
        scenario: 't2-attribution',
        outPath,
        t2FullLoadMs: attribution.t2FullLoadMs,
        eventCount,
        top10: top.slice(0, 10),
      })}`
    );

    expect(t2.completed).toBe(true);
    expect(eventCount).toBeGreaterThan(0);
    expect(top.length).toBeGreaterThan(0);
  });
});