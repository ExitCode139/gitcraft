import { expect } from '@open-wc/testing';
import {
  finishResizeDiag,
  formatResizeDiag,
  isResizeDiagActive,
  recordResizeApply,
  recordResizeFrame,
  recordResizeGraph,
  recordResizeInput,
  recordResizeLayout,
  recordResizeLongTask,
  recordResizeUpdate,
  startResizeDiag,
  longTaskAttributionName,
  beginBgWork,
  endBgWork,
  beginBgWorkAt,
} from '../resize-diag';

/**
 * In-app instrumentation for divider-drag jank attribution (user report:
 * dragging the graph-area dividers stutters in the real app while the
 * synthetic Chromium repro stays smooth). These tests pin the aggregation
 * contract the diagnostics rely on: explicit timestamps in, deterministic
 * stats out, no-ops when no gesture is active.
 *
 * Sample data is chosen so every average is a binary-exact float (0.375,
 * 13, 3.5, 2), keeping the equality assertions stable.
 */
describe('resize-diag', () => {
  afterEach(() => {
    // Guarantee a clean slate even if a test forgot to finish its session.
    finishResizeDiag();
  });

  it('returns null from finish when no session is active', () => {
    expect(finishResizeDiag()).to.equal(null);
    expect(isResizeDiagActive()).to.equal(false);
  });

  it('treats every recorder as a no-op without a session', () => {
    let threw = false;
    try {
      recordResizeInput(100, 101);
      recordResizeApply(1);
      recordResizeUpdate(1);
      recordResizeGraph(1);
      recordResizeFrame(1);
    } catch {
      threw = true;
    }
    expect(threw).to.equal(false);
    expect(finishResizeDiag()).to.equal(null);
  });

  it('aggregates a full drag session deterministically', () => {
    startResizeDiag('left');
    expect(isResizeDiagActive()).to.equal(true);

    // Three input events: dispatch latencies 1/2/3ms (avg 2, max 3),
    // handler gaps 12/14ms (avg 13, max 14).
    recordResizeInput(100, 101);
    recordResizeInput(111, 113);
    recordResizeInput(124, 127);

    recordResizeApply(0.5);
    recordResizeApply(0.25); // avg 0.375, max 0.5
    recordResizeUpdate(2);
    recordResizeUpdate(3);
    recordResizeUpdate(4);
    recordResizeUpdate(5); // avg 3.5, max 5
    recordResizeGraph(4);
    recordResizeGraph(6); // avg 5, max 6

    // Five frame stamps 16ms apart -> four 16ms intervals, none dropped.
    for (let i = 0; i < 5; i++) recordResizeFrame(1000 + i * 16);

    const rec = finishResizeDiag();
    expect(rec !== null).to.equal(true);
    expect(rec!.kind).to.equal('left');
    expect(rec!.moves).to.equal(3);
    expect(rec!.dispatchAvgMs).to.equal(2);
    expect(rec!.dispatchMaxMs).to.equal(3);
    expect(rec!.inputGapAvgMs).to.equal(13);
    expect(rec!.inputGapMaxMs).to.equal(14);
    expect(rec!.applies).to.equal(2);
    expect(rec!.applyAvgMs).to.equal(0.375);
    expect(rec!.applyMaxMs).to.equal(0.5);
    expect(rec!.updates).to.equal(4);
    expect(rec!.updateAvgMs).to.equal(3.5);
    expect(rec!.updateMaxMs).to.equal(5);
    expect(rec!.graphResizes).to.equal(2);
    expect(rec!.graphAvgMs).to.equal(5);
    expect(rec!.graphMaxMs).to.equal(6);
    expect(rec!.frameIntervals.join(',')).to.equal('16,16,16,16');
    expect(rec!.frameP50Ms).to.equal(16);
    expect(rec!.frameP95Ms).to.equal(16);
    expect(rec!.frameMaxMs).to.equal(16);
    expect(rec!.droppedFrames).to.equal(0);
    expect(rec!.durationMs >= 0).to.equal(true);

    // The session is consumed: finishing again yields null.
    expect(finishResizeDiag()).to.equal(null);
    expect(isResizeDiagActive()).to.equal(false);
  });

  it('counts frame gaps above 1.5x the median as dropped', () => {
    startResizeDiag('right');
    // Intervals 16, 16, 16, 50 -> median 16; the 50ms gap exceeds 24ms.
    [1000, 1016, 1032, 1048, 1098].forEach((t) => recordResizeFrame(t));
    const rec = finishResizeDiag();
    expect(rec!.frameIntervals.join(',')).to.equal('16,16,16,50');
    expect(rec!.droppedFrames).to.equal(1);
    expect(rec!.frameMaxMs).to.equal(50);
  });

  it('tolerates sessions with no frames or moves', () => {
    startResizeDiag('dock');
    const rec = finishResizeDiag();
    expect(rec!.moves).to.equal(0);
    expect(rec!.frameIntervals.join(',')).to.equal('');
    expect(rec!.frameP50Ms).to.equal(0);
    expect(rec!.frameMaxMs).to.equal(0);
    expect(rec!.droppedFrames).to.equal(0);
    expect(rec!.dispatchAvgMs).to.equal(0);
    expect(rec!.inputGapAvgMs).to.equal(0);
  });

  it('keeps consecutive sessions independent', () => {
    startResizeDiag('dock');
    recordResizeUpdate(10);
    recordResizeFrame(100);
    recordResizeFrame(116);
    finishResizeDiag();

    startResizeDiag('output');
    const rec = finishResizeDiag();
    expect(rec!.kind).to.equal('output');
    expect(rec!.updates).to.equal(0);
    expect(rec!.frameIntervals.join(',')).to.equal('');
  });

  it('formats a log block carrying the key fields and context', () => {
    startResizeDiag('left');
    recordResizeInput(100, 101);
    recordResizeUpdate(3);
    recordResizeGraph(2);
    recordResizeFrame(1000);
    recordResizeFrame(1016);
    const rec = finishResizeDiag();
    const text = formatResizeDiag(rec!, 'dpr=1.5 window=1920x1080');
    expect(text).to.include('kind=left');
    expect(text).to.include('moves=1');
    expect(text).to.include('updateAvgMs=3');
    expect(text).to.include('graphMaxMs=2');
    expect(text).to.include('frames=1');
    expect(text).to.include('dropped=0');
    expect(text).to.include('dpr=1.5 window=1920x1080');
  });
});

/**
 * Round-2 attribution fields. The first round exonerated the app's own
 * render pipeline (apply/update/graph all <6ms) yet frames still dropped
 * with 100-330ms input stalls — so the blocker lives in an unmeasured layer.
 * These recorders capture the two remaining suspects:
 *   - long tasks: any main-thread task >50ms, with its attribution bucket
 *     (script/style/layout/...), the definitive "who froze the thread" signal
 *   - forced layout: the style-recalc + reflow cost of the shell itself,
 *     measured by reading offsetHeight right after the width assignment
 */
describe('resize-diag round 2 (longtask + layout)', () => {
  afterEach(() => {
    finishResizeDiag();
  });

  it('aggregates long tasks with attribution buckets', () => {
    startResizeDiag('left');
    recordResizeLongTask(120, 'script');
    recordResizeLongTask(80, 'script');
    recordResizeLongTask(60, 'layout');
    const rec = finishResizeDiag();
    expect(rec!.longTasks).to.equal(3);
    expect(rec!.longTaskTotalMs).to.equal(260);
    expect(rec!.longTaskMaxMs).to.equal(120);
    expect(rec!.longTaskByAttribution.script).to.equal(200);
    expect(rec!.longTaskByAttribution.layout).to.equal(60);
  });

  it('defaults a missing attribution to "unknown"', () => {
    startResizeDiag('right');
    recordResizeLongTask(70, '');
    const rec = finishResizeDiag();
    expect(rec!.longTaskByAttribution.unknown).to.equal(70);
  });

  it('aggregates forced-layout cost', () => {
    startResizeDiag('dock');
    recordResizeLayout(4);
    recordResizeLayout(8); // avg 6, max 8
    const rec = finishResizeDiag();
    expect(rec!.layoutAvgMs).to.equal(6);
    expect(rec!.layoutMaxMs).to.equal(8);
  });

  it('treats longtask/layout recorders as no-ops without a session', () => {
    let threw = false;
    try {
      recordResizeLongTask(100, 'script');
      recordResizeLayout(5);
    } catch {
      threw = true;
    }
    expect(threw).to.equal(false);
    expect(finishResizeDiag()).to.equal(null);
  });

  it('reports zero longtask/layout stats for a session without them', () => {
    startResizeDiag('left');
    recordResizeUpdate(2);
    const rec = finishResizeDiag();
    expect(rec!.longTasks).to.equal(0);
    expect(rec!.longTaskTotalMs).to.equal(0);
    expect(rec!.longTaskMaxMs).to.equal(0);
    expect(rec!.layoutAvgMs).to.equal(0);
    expect(rec!.layoutMaxMs).to.equal(0);
  });

  it('formats longtask and layout fields into the log block', () => {
    startResizeDiag('left');
    recordResizeLongTask(150, 'script');
    recordResizeLayout(9);
    const rec = finishResizeDiag();
    const text = formatResizeDiag(rec!, 'ctx-test');
    expect(text).to.include('longTasks=1');
    expect(text).to.include('longTaskMaxMs=150');
    expect(text).to.include('script=150');
    expect(text).to.include('layoutMaxMs=9');
  });

  it('extracts the bucket name from a TaskAttributionTiming-like object', () => {
    // The real PerformanceEventTiming.attribution is a TaskAttributionTiming
    // OBJECT (or an array), not a string — round-2 logs recorded
    // "[object TaskAttributionTiming]" as the bucket because of this.
    expect(
      longTaskAttributionName({ attribution: { name: 'layout' } } as never)
    ).to.equal('layout');
  });

  it('uses the first entry when attribution is an array', () => {
    expect(
      longTaskAttributionName({
        attribution: [{ name: 'script' }, { name: 'layout' }],
      } as never)
    ).to.equal('script');
  });

  it('falls back to unknown when attribution is missing or nameless', () => {
    expect(longTaskAttributionName(undefined)).to.equal('unknown');
    expect(longTaskAttributionName({} as never)).to.equal('unknown');
    expect(
      longTaskAttributionName({ attribution: { name: '' } } as never)
    ).to.equal('unknown');
  });

  it('names the background pipelines that overlapped the gesture', async () => {
    // Round-3: long tasks kept firing even on right/dock drags where layout
    // was ~0.5ms, proving bursty BACKGROUND work (refresh / graph chase /
    // cleanup scan) was the blocker. Record named work spans and report the
    // ones that overlap the gesture window.
    startResizeDiag('left');
    beginBgWork('refresh'); // starts inside the gesture
    beginBgWork('graph-chase'); // also inside
    // Let the clock advance so the overlap is strictly positive (the real
    // gestures last hundreds of ms; this only guards against same-tick 0s).
    await new Promise((r) => setTimeout(r, 5));
    const rec = finishResizeDiag();
    const names = rec!.bgSpans.map((s) => s.name).sort();
    expect(names).to.include('refresh');
    expect(names).to.include('graph-chase');
    // Close them so the still-open state does not leak into later tests.
    endBgWork('refresh');
    endBgWork('graph-chase');
  });

  it('drops background spans that never overlapped the gesture', () => {
    startResizeDiag('left');
    const now = performance.now();
    // A span entirely BEFORE the gesture must not be reported.
    beginBgWorkAt('old-work', now - 5000, now - 4000);
    const rec = finishResizeDiag();
    expect(rec!.bgSpans.length).to.equal(0);
  });

  it('formats bgSpans into the log block', async () => {
    startResizeDiag('left');
    beginBgWork('refresh');
    await new Promise((r) => setTimeout(r, 5));
    endBgWork('refresh');
    const rec = finishResizeDiag();
    const text = formatResizeDiag(rec!, 'ctx-test');
    expect(text).to.include('bgSpans=refresh');
  });
});