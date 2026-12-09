import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { setupTauriMocks, defaultMockData } from '../../fixtures/tauri-mock';
import { buildPerfDataset } from './dataset';
import { percentile, runT1Phase, runT2Phase } from './perf-helpers';

/**
 * T2 hot-spot attribution (P1-S3b follow-up).
 *
 * The baseline showed layout is only ~1.4% of the T2 full-load wall time, so
 * this spec answers "where does the other 98.6% go?": it records a CDP trace
 * (devtools.timeline categories) across the whole T2 scroll phase and
 * aggregates complete (ph='X') events by name - count / total / max duration.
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
  tid?: number;
  cat?: string;
  // Blink trace events carry the payload under `args` (the CDP wrapper calls
  // it `arguments`); data is either an object ({functionName,url}/{type}) or
  // a bare string depending on the event source - handle both.
  args?: { data?: { functionName?: string; url?: string; type?: string } | string };
}

interface HotspotAgg {
  count: number;
  totalMs: number;
  maxMs: number;
}

/** One complete (ph='X') trace event, kept for the self-time sweep. */
interface XRecord {
  ts: number;
  end: number;
  tid: number;
  key: string;
  dur: number;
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

    // Aggregate complete events by name as trace chunks stream in - no full
    // trace retained in memory.
    const hotspots = new Map<string, HotspotAgg>();
    // Complete events kept for the self-time sweep below (envelope totals
    // double-count nested work; self-time subtracts direct children).
    const xEvents: XRecord[] = [];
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
        // hot list is actionable: FunctionCall 鈫?function, EventDispatch 鈫?type.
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
        if (typeof ev.tid === 'number') {
          xEvents.push({ ts: ev.ts ?? 0, end: (ev.ts ?? 0) + ev.dur, tid: ev.tid, key, dur: ev.dur });
        }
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

    // 鈹€鈹€ Self-time sweep 鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€
    // Reconstruct nesting per thread with a scan line: sort complete events
    // by start (longer first on ties), keep an open-event stack per tid; an
    // event's self time is its duration minus the durations of its direct
    // children (each child adds to the parent on top of the stack).
    const selfAgg = new Map<string, { count: number; selfTotalMs: number; selfMaxMs: number }>();
    const addSelf = (key: string, selfMs: number): void => {
      const agg = selfAgg.get(key) ?? { count: 0, selfTotalMs: 0, selfMaxMs: 0 };
      agg.count += 1;
      agg.selfTotalMs += selfMs;
      if (selfMs > agg.selfMaxMs) agg.selfMaxMs = selfMs;
      selfAgg.set(key, agg);
    };
    xEvents.sort((a, b) => a.ts - b.ts || b.dur - a.dur);
    const stacks = new Map<number, Array<{ end: number; dur: number; childDur: number; key: string }>>();
    for (const e of xEvents) {
      const stack = stacks.get(e.tid) ?? [];
      stacks.set(e.tid, stack);
      while (stack.length > 0 && stack[stack.length - 1].end <= e.ts) {
        const finished = stack.pop();
        // dur/childDur are us; self time is reported in ms.
        if (finished) addSelf(finished.key, Math.max(0, finished.dur - finished.childDur) / 1000);
      }
      const parent = stack[stack.length - 1];
      if (parent) parent.childDur += e.dur;
      stack.push({ end: e.ts + e.dur, dur: e.dur, childDur: 0, key: e.key });
    }
    for (const stack of stacks.values()) {
      while (stack.length > 0) {
        const finished = stack.pop();
        if (finished) addSelf(finished.key, Math.max(0, finished.dur - finished.childDur) / 1000);
      }
    }
    const topSelf = [...selfAgg.entries()]
      .map(([name, agg]) => ({
        name,
        count: agg.count,
        selfTotalMs: Math.round(agg.selfTotalMs * 10) / 10,
        selfMaxMs: Math.round(agg.selfMaxMs * 100) / 100,
      }))
      .sort((a, b) => b.selfTotalMs - a.selfTotalMs)
      .slice(0, 40);

    // -- Slow-dispatch anatomy ---------------------------------------------鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€
    // EventDispatch scroll shows ~4ms self time per event while the JS
    // listener costs ~36us - dump every same-thread event overlapping the
    // three slowest scroll dispatches to see what actually runs inside.
    const slowDispatches = xEvents
      .filter((e) => e.key === 'EventDispatch scroll')
      .sort((a, b) => b.dur - a.dur)
      .slice(0, 3)
      .map((d) => ({
        durMs: Math.round((d.dur / 1000) * 100) / 100,
        ts: d.ts,
        overlapping: xEvents
          .filter(
            (e) =>
              e !== d &&
              e.tid === d.tid &&
              e.ts < d.end &&
              e.end > d.ts &&
              e.key !== 'EventDispatch scroll'
          )
          .sort((a, b) => b.dur - a.dur)
          .slice(0, 12)
          .map((e) => ({
            name: e.key,
            durMs: Math.round((e.dur / 1000) * 100) / 100,
          })),
      }));

    // Distribution of scroll dispatch durations: fixed per-dispatch cost or
    // GC-correlated tail?
    const dispatchDurs = xEvents
      .filter((e) => e.key === 'EventDispatch scroll')
      .map((e) => e.dur / 1000)
      .sort((a, b) => a - b);
    const dispatchPercentiles = {
      count: dispatchDurs.length,
      p50: Math.round(percentile(dispatchDurs, 50) * 100) / 100,
      p90: Math.round(percentile(dispatchDurs, 90) * 100) / 100,
      p95: Math.round(percentile(dispatchDurs, 95) * 100) / 100,
      p99: Math.round(percentile(dispatchDurs, 99) * 100) / 100,
      max: Math.round((dispatchDurs[dispatchDurs.length - 1] ?? 0) * 100) / 100,
      totalMs: Math.round(dispatchDurs.reduce((a, b) => a + b, 0) * 10) / 10,
    };

    // FunctionCall keys nested inside scroll dispatch windows (proper nesting
    // via the per-tid stack during the self-time sweep would be exact, but a
    // window overlap check is enough to see what runs inside dispatches).
    const nestedInDispatch = new Map<string, { count: number; totalMs: number }>();
    for (const d of xEvents.filter((e) => e.key === 'EventDispatch scroll')) {
      for (const e of xEvents) {
        if (e === d || e.tid !== d.tid || !e.key.startsWith('FunctionCall')) continue;
        if (e.ts >= d.ts && e.end <= d.end) {
          const agg = nestedInDispatch.get(e.key) ?? { count: 0, totalMs: 0 };
          agg.count += 1;
          agg.totalMs += e.dur / 1000;
          nestedInDispatch.set(e.key, agg);
        }
      }
    }
    const nestedTop = [...nestedInDispatch.entries()]
      .map(([name, agg]) => ({ name, count: agg.count, totalMs: Math.round(agg.totalMs * 10) / 10 }))
      .sort((a, b) => b.totalMs - a.totalMs)
      .slice(0, 10);

    const selftime = {
      capturedAt: new Date().toISOString(),
      note: 'self-time = event duration minus direct children (scan-line nesting reconstruction per tid)',
      t2FullLoadMs: Math.round(t2.t2Ms * 100) / 100,
      topSelfHotspots: topSelf,
      scrollDispatchPercentiles: dispatchPercentiles,
      nestedInScrollDispatch: nestedTop,
      slowDispatchAnatomy: slowDispatches,
    };
    const selftimePath = path.resolve(
      process.cwd(),
      process.env.GITCRAFT_PERF_ATTRIBUTION_OUT
        ? process.env.GITCRAFT_PERF_ATTRIBUTION_OUT.replace(/\.json$/, '-selftime.json')
        : 'docs/perf/s3b-t2-selftime.json'
    );
    fs.writeFileSync(selftimePath, JSON.stringify(selftime, null, 2));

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
        selftimePath,
        t2FullLoadMs: attribution.t2FullLoadMs,
        eventCount,
        top10Self: topSelf.slice(0, 10),
      })}`
    );

    expect(t2.completed).toBe(true);
    expect(eventCount).toBeGreaterThan(0);
    expect(top.length).toBeGreaterThan(0);
  });
});
