import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { setupTauriMocks, defaultMockData } from '../../fixtures/tauri-mock';
import { buildPerfDataset } from './dataset';
import { percentile, runT1Phase, summarizeFrameIntervals } from './perf-helpers';

/**
 * Panel-divider drag jank attribution (user report: dragging the left /
 * right / bottom resize handles around the graph area stutters).
 *
 * Simulates a real mouse drag on each divider (trusted CDP input events,
 * same path a user's drag takes) over the synthetic 50k repo while a CDP
 * trace records. Outputs frame-interval stats plus the trace's top
 * self-time hotspots so the per-frame work can be attributed.
 *
 * Output: docs/perf/resize-drag-attribution.json (override with
 * GITCRAFT_PERF_RESIZE_OUT).
 */

const COUNT = 50_000;
const SEED = 42;
/** Pointer moves per drag; paces like a brisk human drag (~8ms apart). */
const MOVES_PER_DRAG = 60;
const DRAG_SPAN_PX = 160;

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
  args?: { data?: { functionName?: string; url?: string; type?: string } | string };
}

interface XRecord {
  ts: number;
  end: number;
  tid: number;
  key: string;
  dur: number;
}

interface DragResult {
  handle: string;
  moves: number;
  frames: number;
  intervalStats: { droppedFrameRate: number; p95FrameMs: number };
  intervalP50Ms: number;
  intervalMaxMs: number;
  hotspots: Array<{ name: string; count: number; totalMs: number; maxMs: number }>;
  topSelf: Array<{ name: string; count: number; selfTotalMs: number; selfMaxMs: number }>;
}

/** Drain the pending trace chunks into the aggregators. */
function drainTrace(
  events: TraceEvent[],
  hotspots: Map<string, { count: number; totalMs: number; maxMs: number }>,
  xEvents: XRecord[]
): void {
  for (const ev of events) {
    if (ev.ph !== 'X' || typeof ev.dur !== 'number' || !ev.name) continue;
    let key = ev.name;
    const data = ev.args?.data;
    if (ev.name === 'FunctionCall') {
      const fn = typeof data === 'string' ? data : data?.functionName;
      const url = typeof data === 'string' ? undefined : data?.url;
      key = fn
        ? `FunctionCall ${fn}${url ? ` @${url.split('/').pop()}` : ''}`
        : 'FunctionCall <unnamed>';
    } else if (ev.name === 'EventDispatch') {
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
  events.length = 0;
}

/** Self-time sweep (scan-line nesting per tid), same method as t2-attribution. */
function selfTimeSweep(
  xEvents: XRecord[]
): Array<{ name: string; count: number; selfTotalMs: number; selfMaxMs: number }> {
  const selfAgg = new Map<string, { count: number; selfTotalMs: number; selfMaxMs: number }>();
  const addSelf = (key: string, selfMs: number): void => {
    const agg = selfAgg.get(key) ?? { count: 0, selfTotalMs: 0, selfMaxMs: 0 };
    agg.count += 1;
    agg.selfTotalMs += selfMs;
    if (selfMs > agg.selfMaxMs) agg.selfMaxMs = selfMs;
    selfAgg.set(key, agg);
  };
  const sorted = [...xEvents].sort((a, b) => a.ts - b.ts || b.dur - a.dur);
  const stacks = new Map<number, Array<{ end: number; dur: number; childDur: number; key: string }>>();
  for (const e of sorted) {
    const stack = stacks.get(e.tid) ?? [];
    stacks.set(e.tid, stack);
    while (stack.length > 0 && stack[stack.length - 1].end <= e.ts) {
      const finished = stack.pop();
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
  return [...selfAgg.entries()]
    .map(([name, agg]) => ({
      name,
      count: agg.count,
      selfTotalMs: Math.round(agg.selfTotalMs * 10) / 10,
      selfMaxMs: Math.round(agg.selfMaxMs * 100) / 100,
    }))
    .sort((a, b) => b.selfTotalMs - a.selfTotalMs)
    .slice(0, 30);
}

test.describe('divider drag jank (synthetic 50k repo)', () => {
  test('attribute per-frame work while dragging the graph-area dividers', async ({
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

    // Which dividers exist? Left handle needs the sidebar visible (default
    // true); the right one is always there; the vertical ones depend on the
    // dock / output panel state. Drag whichever are present.
    const handles = await page.evaluate(() => {
      const shell = document.querySelector('gn-app-shell');
      const root = shell?.shadowRoot;
      if (!root) return [];
      return Array.from(root.querySelectorAll('.resize-handle-h, .resize-handle-v')).map(
        (el, i) => {
          const r = el.getBoundingClientRect();
          return {
            index: i,
            cls: el.className.split(' ').filter((c) => c.startsWith('resize-handle')).join(''),
            x: r.x + r.width / 2,
            y: r.y + r.height / 2,
            width: r.width,
            height: r.height,
          };
        }
      );
    });
    expect(handles.length).toBeGreaterThan(0);

    const cdp = await context.newCDPSession(page);
    type Session = {
      send(method: string, params?: Record<string, unknown>): Promise<unknown>;
      on(event: string, handler: (params: never) => void): void;
    };
    const session = cdp as unknown as Session;

    const results: DragResult[] = [];

    for (const handle of handles) {
      // Trace collection state, fresh per drag.
      const rawEvents: TraceEvent[] = [];
      const hotspots = new Map<string, { count: number; totalMs: number; maxMs: number }>();
      const xEvents: XRecord[] = [];
      const onChunk = (params: { value: TraceEvent[] }) =>
        drainTrace(params.value, hotspots, xEvents);
      session.on('Tracing.dataCollected', onChunk as never);
      const tracingComplete = new Promise<void>((resolve) => {
        session.on('Tracing.tracingComplete', (() => resolve()) as never);
      });

      // Frame recorder lives in the page; the drag itself is driven with
      // real input events so the whole pipeline (input → JS → paint) runs.
      await page.evaluate(() => {
        const w = window as unknown as Record<string, unknown>;
        w.__dragFrames = [] as number[];
        let recording = true;
        w.__dragStop = () => {
          recording = false;
        };
        const tick = (t: number): void => {
          if (!recording) return;
          (w.__dragFrames as number[]).push(t);
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });

      const isHorizontal = handle.cls.includes('h');
      await session.send('Tracing.start', {
        categories: TRACE_CATEGORIES,
        transferMode: 'ReportEvents',
        options: 'sampling-frequency=10000',
      });

      await page.mouse.move(handle.x, handle.y);
      await page.mouse.down();
      for (let i = 0; i <= MOVES_PER_DRAG; i++) {
        // Out and back so clamps at either end don't stall the whole drag.
        const phase = (i / MOVES_PER_DRAG) * Math.PI * 2;
        const offset = Math.round((Math.sin(phase) * DRAG_SPAN_PX) / 2);
        if (isHorizontal) {
          await page.mouse.move(handle.x + offset, handle.y);
        } else {
          await page.mouse.move(handle.x, handle.y + offset);
        }
        await new Promise((r) => setTimeout(r, 8));
      }
      await page.mouse.up();
      // Let trailing frames land before stopping the recorder.
      await new Promise((r) => setTimeout(r, 100));

      await session.send('Tracing.end');
      await tracingComplete;
      drainTrace(rawEvents, hotspots, xEvents);

      const frames = (await page.evaluate(() => {
        const w = window as unknown as Record<string, unknown>;
        (w.__dragStop as () => void)();
        return w.__dragFrames as number[];
      })) as number[];

      const intervals: number[] = [];
      for (let i = 1; i < frames.length; i++) intervals.push(frames[i] - frames[i - 1]);
      const sorted = [...intervals].sort((a, b) => a - b);
      const stats = summarizeFrameIntervals(intervals);

      results.push({
        handle: `${handle.cls} @(${Math.round(handle.x)},${Math.round(handle.y)})`,
        moves: MOVES_PER_DRAG + 1,
        frames: frames.length,
        intervalStats: stats,
        intervalP50Ms: Math.round(percentile(sorted, 50) * 100) / 100,
        intervalMaxMs: Math.round((sorted[sorted.length - 1] ?? 0) * 100) / 100,
        hotspots: [...hotspots.entries()]
          .map(([name, agg]) => ({
            name,
            count: agg.count,
            totalMs: Math.round(agg.totalMs * 10) / 10,
            maxMs: Math.round(agg.maxMs * 100) / 100,
          }))
          .sort((a, b) => b.totalMs - a.totalMs)
          .slice(0, 25),
        topSelf: selfTimeSweep(xEvents),
      });
    }

    await cdp.detach().catch(() => {});

    const report = {
      capturedAt: new Date().toISOString(),
      dataset: { count: COUNT, seed: SEED },
      t1FirstScreenMs: Math.round(t1.t1Ms * 100) / 100,
      movesPerDrag: MOVES_PER_DRAG + 1,
      drags: results,
    };
    const outPath = path.resolve(
      process.cwd(),
      process.env.GITCRAFT_PERF_RESIZE_OUT ?? 'docs/perf/resize-drag-attribution.json'
    );
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2));

    // eslint-disable-next-line no-console
    console.log(
      `PERF_RESIZE ${JSON.stringify({
        outPath,
        drags: results.map((r) => ({
          handle: r.handle,
          droppedFrameRate: r.intervalStats.droppedFrameRate,
          p95FrameMs: r.intervalStats.p95FrameMs,
          maxGapMs: r.intervalMaxMs,
          top3Self: r.topSelf.slice(0, 3),
        })),
      })}`
    );

    expect(results.length).toBeGreaterThan(0);
  });
});