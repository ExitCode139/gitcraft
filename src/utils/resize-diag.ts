/**
 * In-app instrumentation for divider-drag jank attribution.
 *
 * The synthetic Chromium repro (e2e/tests/perf/resize-drag.spec.ts) stays
 * smooth while the real app stutters, so the remaining suspects live in
 * environment differences (WebView2, the real 200k-commit repo, display
 * scaling, background git work). This module records, per drag gesture,
 * the cost of every stage of the per-frame pipeline:
 *
 *   input dispatch  -> event timestamp vs handler execution (input lag)
 *   apply           -> coalesced pointer position -> panel-width state
 *   Lit update      -> state assignment -> updateComplete (template render)
 *   forced layout   -> style recalc + reflow of the shell after the assign
 *   graph resize    -> ResizeObserver -> renderer.resize + renderGraph
 *   long tasks      -> any main-thread task >50ms with its attribution bucket
 *   frame pacing    -> rAF intervals (the symptom itself)
 *
 * Round 1 exonerated the app's own render pipeline (apply/update/graph all
 * <6ms) while frames still dropped with 100-330ms input stalls, so round 2
 * adds the longtask + forced-layout recorders: the definitive "who froze the
 * main thread" signal and the shell's layout cost.
 *
 * A gesture is bracketed by startResizeDiag()/finishResizeDiag(); every
 * recorder is a no-op outside a gesture, so the instrumentation is inert
 * (and free) whenever no divider is being dragged.
 */

export interface ResizeDiagRecord {
  kind: string;
  durationMs: number;
  moves: number;
  /** Handler execution latency relative to the event timestamp. */
  dispatchAvgMs: number;
  dispatchMaxMs: number;
  /** Pacing between consecutive mousemove handlers. */
  inputGapAvgMs: number;
  inputGapMaxMs: number;
  applies: number;
  applyAvgMs: number;
  applyMaxMs: number;
  updates: number;
  updateAvgMs: number;
  updateMaxMs: number;
  /** Forced style-recalc + reflow cost (offsetHeight read after assign). */
  layouts: number;
  layoutAvgMs: number;
  layoutMaxMs: number;
  graphResizes: number;
  graphAvgMs: number;
  graphMaxMs: number;
  /** Main-thread tasks >50ms observed during the gesture. */
  longTasks: number;
  longTaskTotalMs: number;
  longTaskMaxMs: number;
  /** Total ms per attribution bucket (script/style/layout/unknown/...). */
  longTaskByAttribution: Record<string, number>;
  /**
   * Named background work pipelines (refresh / graph chase / cleanup scan /
   * ...) that were RUNNING (or had just finished) during the gesture, with
   * their overlap in ms. Round-3: long tasks fired even on right/dock drags
   * with ~0.5ms layout, so the blocker is bursty background work overlapping
   * the gesture — this names it instead of guessing.
   */
  bgSpans: Array<{ name: string; overlapMs: number }>;
  frameIntervals: number[];
  frameP50Ms: number;
  frameP95Ms: number;
  frameMaxMs: number;
  /** Gaps above 1.5x the median pacing (same rule as the e2e perf suite). */
  droppedFrames: number;
}

interface ResizeDiagSession {
  kind: string;
  startMs: number;
  moves: number;
  dispatchTotalMs: number;
  dispatchMaxMs: number;
  lastHandlerTs: number | null;
  gapTotalMs: number;
  gapMaxMs: number;
  applies: number;
  applyTotalMs: number;
  applyMaxMs: number;
  updates: number;
  updateTotalMs: number;
  updateMaxMs: number;
  layouts: number;
  layoutTotalMs: number;
  layoutMaxMs: number;
  graphResizes: number;
  graphTotalMs: number;
  graphMaxMs: number;
  longTasks: number;
  longTaskTotalMs: number;
  longTaskMaxMs: number;
  longTaskByAttribution: Record<string, number>;
  lastFrameTs: number | null;
  frameIntervals: number[];
}

let active: ResizeDiagSession | null = null;

// ── Background work spans (round-3) ────────────────────────────────────────
// Named pipelines that do heavy main-thread work OUTSIDE the drag pipeline
// (repo refresh, graph catch-up paging, cleanup-candidate scan, ...). They
// are tracked globally (not per-gesture) because the work typically STARTS
// before the drag and runs INTO it; finishResizeDiag reports the ones that
// overlap the gesture window.
interface BgSpan {
  name: string;
  startMs: number;
  endMs: number | null; // null = still running
}
let openBgSpans: BgSpan[] = [];
/** Recently finished spans, bounded so the log stays cheap. */
const RECENT_BG_SPAN_CAP = 200;
let recentBgSpans: BgSpan[] = [];

/** Mark the start of a named background pipeline. */
export function beginBgWork(name: string): void {
  openBgSpans.push({ name, startMs: performance.now(), endMs: null });
}

/** Mark the end of the most recent open span with this name. */
export function endBgWork(name: string, endMs: number = performance.now()): void {
  for (let i = openBgSpans.length - 1; i >= 0; i--) {
    if (openBgSpans[i].name === name) {
      const [span] = openBgSpans.splice(i, 1);
      span.endMs = endMs;
      recentBgSpans.push(span);
      if (recentBgSpans.length > RECENT_BG_SPAN_CAP) recentBgSpans.shift();
      return;
    }
  }
}

/** Record an explicit (already-finished) span, e.g. for tests or replays. */
export function beginBgWorkAt(name: string, startMs: number, endMs: number): void {
  recentBgSpans.push({ name, startMs, endMs });
  if (recentBgSpans.length > RECENT_BG_SPAN_CAP) recentBgSpans.shift();
}

/** Overlap (ms) of a span with [windowStart, windowEnd], or 0 if none. */
function bgOverlapMs(span: BgSpan, windowStart: number, windowEnd: number): number {
  const end = span.endMs ?? windowEnd; // still running: overlaps until "now"
  return Math.max(0, Math.min(end, windowEnd) - Math.max(span.startMs, windowStart));
}

export function isResizeDiagActive(): boolean {
  return active !== null;
}

/** Open a gesture session. Replaces any session still open. */
export function startResizeDiag(kind: string): void {
  active = {
    kind,
    startMs: performance.now(),
    moves: 0,
    dispatchTotalMs: 0,
    dispatchMaxMs: 0,
    lastHandlerTs: null,
    gapTotalMs: 0,
    gapMaxMs: 0,
    applies: 0,
    applyTotalMs: 0,
    applyMaxMs: 0,
    updates: 0,
    updateTotalMs: 0,
    updateMaxMs: 0,
    layouts: 0,
    layoutTotalMs: 0,
    layoutMaxMs: 0,
    graphResizes: 0,
    graphTotalMs: 0,
    graphMaxMs: 0,
    longTasks: 0,
    longTaskTotalMs: 0,
    longTaskMaxMs: 0,
    longTaskByAttribution: {},
    lastFrameTs: null,
    frameIntervals: [],
  };
}

/**
 * Record one mousemove of the gesture. `eventTs` is the event's timestamp
 * (input creation), `handlerTs` when the handler actually ran — the delta
 * is dispatch latency. Defaults to "now" for the handler side.
 */
export function recordResizeInput(
  eventTs: number,
  handlerTs: number = performance.now()
): void {
  const s = active;
  if (!s) return;
  s.moves += 1;
  const dispatch = Math.max(0, handlerTs - eventTs);
  s.dispatchTotalMs += dispatch;
  if (dispatch > s.dispatchMaxMs) s.dispatchMaxMs = dispatch;
  if (s.lastHandlerTs !== null) {
    const gap = handlerTs - s.lastHandlerTs;
    s.gapTotalMs += gap;
    if (gap > s.gapMaxMs) s.gapMaxMs = gap;
  }
  s.lastHandlerTs = handlerTs;
}

/** Time spent applying the coalesced pointer position to panel state. */
export function recordResizeApply(ms: number): void {
  const s = active;
  if (!s) return;
  s.applies += 1;
  s.applyTotalMs += ms;
  if (ms > s.applyMaxMs) s.applyMaxMs = ms;
}

/** Time from the rAF callback start until the Lit update completed. */
export function recordResizeUpdate(ms: number): void {
  const s = active;
  if (!s) return;
  s.updates += 1;
  s.updateTotalMs += ms;
  if (ms > s.updateMaxMs) s.updateMaxMs = ms;
}

/** Time spent in the graph's ResizeObserver handler (resize + redraw). */
export function recordResizeGraph(ms: number): void {
  const s = active;
  if (!s) return;
  s.graphResizes += 1;
  s.graphTotalMs += ms;
  if (ms > s.graphMaxMs) s.graphMaxMs = ms;
}

/**
 * Forced style-recalc + reflow cost of the shell, measured by reading
 * offsetHeight right after the width assignment. Lit's updateComplete only
 * covers template updates; the browser's layout pass happens after it and
 * can be the real blocker when panel contents are complex.
 */
export function recordResizeLayout(ms: number): void {
  const s = active;
  if (!s) return;
  s.layouts += 1;
  s.layoutTotalMs += ms;
  if (ms > s.layoutMaxMs) s.layoutMaxMs = ms;
}

/**
 * Extract the attribution bucket name from a PerformanceEventTiming entry.
 *
 * `attribution` is a TaskAttributionTiming OBJECT (or an array of them), not
 * a string — round-2 logs recorded "[object TaskAttributionTiming]" as the
 * bucket because the object was used directly as a key. Returns the first
 * non-empty `.name` ("script", "style", "layout", ...), or "unknown".
 */
export function longTaskAttributionName(entry: unknown): string {
  const attr = (entry as { attribution?: unknown } | null)?.attribution;
  const first = Array.isArray(attr) ? attr[0] : attr;
  const name = (first as { name?: unknown } | null)?.name;
  return typeof name === 'string' && name !== '' ? name : 'unknown';
}

/**
 * One main-thread long task (>50ms) observed during the gesture, with its
 * PerformanceEventTiming attribution bucket (script/style/layout/...).
 * This is the definitive "who froze the thread" signal: if frames drop but
 * every in-pipeline stage is fast, the longtask buckets say what ran instead.
 */
export function recordResizeLongTask(durationMs: number, attribution: string): void {
  const s = active;
  if (!s) return;
  const bucket = attribution || 'unknown';
  s.longTasks += 1;
  s.longTaskTotalMs += durationMs;
  if (durationMs > s.longTaskMaxMs) s.longTaskMaxMs = durationMs;
  s.longTaskByAttribution[bucket] = (s.longTaskByAttribution[bucket] ?? 0) + durationMs;
}

/** Feed a rAF timestamp; consecutive stamps become frame intervals. */
export function recordResizeFrame(ts: number): void {
  const s = active;
  if (!s) return;
  if (s.lastFrameTs !== null) s.frameIntervals.push(ts - s.lastFrameTs);
  s.lastFrameTs = ts;
}

/** Nearest-rank percentile, matching e2e/tests/perf/perf-helpers.ts. */
function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

/** Close the gesture session and return its record (null if none open). */
export function finishResizeDiag(): ResizeDiagRecord | null {
  const s = active;
  active = null;
  if (!s) return null;
  const sorted = [...s.frameIntervals].sort((a, b) => a - b);
  const median = percentile(sorted, 50);
  const droppedFrames = s.frameIntervals.filter((gap) => gap > median * 1.5).length;
  // Name every background pipeline that overlapped the gesture window
  // (open spans count as running until "now"; recent spans use their end).
  const nowMs = performance.now();
  const bgSpans = [...openBgSpans, ...recentBgSpans]
    .map((span) => ({ name: span.name, overlapMs: bgOverlapMs(span, s.startMs, nowMs) }))
    .filter((span) => span.overlapMs > 0)
    .sort((a, b) => b.overlapMs - a.overlapMs);
  return {
    kind: s.kind,
    durationMs: performance.now() - s.startMs,
    moves: s.moves,
    dispatchAvgMs: s.moves > 0 ? s.dispatchTotalMs / s.moves : 0,
    dispatchMaxMs: s.dispatchMaxMs,
    inputGapAvgMs: s.moves > 1 ? s.gapTotalMs / (s.moves - 1) : 0,
    inputGapMaxMs: s.gapMaxMs,
    applies: s.applies,
    applyAvgMs: s.applies > 0 ? s.applyTotalMs / s.applies : 0,
    applyMaxMs: s.applyMaxMs,
    updates: s.updates,
    updateAvgMs: s.updates > 0 ? s.updateTotalMs / s.updates : 0,
    updateMaxMs: s.updateMaxMs,
    layouts: s.layouts,
    layoutAvgMs: s.layouts > 0 ? s.layoutTotalMs / s.layouts : 0,
    layoutMaxMs: s.layoutMaxMs,
    graphResizes: s.graphResizes,
    graphAvgMs: s.graphResizes > 0 ? s.graphTotalMs / s.graphResizes : 0,
    graphMaxMs: s.graphMaxMs,
    longTasks: s.longTasks,
    longTaskTotalMs: s.longTaskTotalMs,
    longTaskMaxMs: s.longTaskMaxMs,
    longTaskByAttribution: { ...s.longTaskByAttribution },
    bgSpans,
    frameIntervals: s.frameIntervals,
    frameP50Ms: median,
    frameP95Ms: percentile(sorted, 95),
    frameMaxMs: sorted.length > 0 ? sorted[sorted.length - 1] : 0,
    droppedFrames,
  };
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

/** Render a finished record as one bounded log block plus a context line. */
export function formatResizeDiag(rec: ResizeDiagRecord, context: string): string {
  const dropRate =
    rec.frameIntervals.length > 0
      ? round2(rec.droppedFrames / rec.frameIntervals.length)
      : 0;
  return [
    `kind=${rec.kind} durationMs=${round2(rec.durationMs)} moves=${rec.moves}`,
    `inputGapAvgMs=${round2(rec.inputGapAvgMs)} inputGapMaxMs=${round2(rec.inputGapMaxMs)} dispatchAvgMs=${round2(rec.dispatchAvgMs)} dispatchMaxMs=${round2(rec.dispatchMaxMs)}`,
    `applies=${rec.applies} applyAvgMs=${round2(rec.applyAvgMs)} applyMaxMs=${round2(rec.applyMaxMs)}`,
    `updates=${rec.updates} updateAvgMs=${round2(rec.updateAvgMs)} updateMaxMs=${round2(rec.updateMaxMs)}`,
    `layouts=${rec.layouts} layoutAvgMs=${round2(rec.layoutAvgMs)} layoutMaxMs=${round2(rec.layoutMaxMs)}`,
    `graphResizes=${rec.graphResizes} graphAvgMs=${round2(rec.graphAvgMs)} graphMaxMs=${round2(rec.graphMaxMs)}`,
    `longTasks=${rec.longTasks} longTaskTotalMs=${round2(rec.longTaskTotalMs)} longTaskMaxMs=${round2(rec.longTaskMaxMs)} byAttribution=${formatAttribution(rec.longTaskByAttribution)}`,
    `bgSpans=${formatBgSpans(rec.bgSpans)}`,
    `frames=${rec.frameIntervals.length} p50=${round2(rec.frameP50Ms)} p95=${round2(rec.frameP95Ms)} max=${round2(rec.frameMaxMs)} dropped=${rec.droppedFrames} (rate ${dropRate})`,
    `ctx ${context}`,
    '',
  ].join('\n');
}

/** "script=200, layout=60" — attribution buckets sorted by total ms desc. */
function formatAttribution(byBucket: Record<string, number>): string {
  const entries = Object.entries(byBucket).sort((a, b) => b[1] - a[1]);
  if (entries.length === 0) return 'none';
  return entries.map(([bucket, ms]) => `${bucket}=${round2(ms)}`).join(', ');
}

/** "refresh@120.5, graph-chase@40" — overlapping bg pipelines by overlap ms. */
function formatBgSpans(spans: Array<{ name: string; overlapMs: number }>): string {
  if (spans.length === 0) return 'none';
  return spans.map((s) => `${s.name}@${round2(s.overlapMs)}`).join(', ');
}