import { expect } from '@open-wc/testing';
import {
  finishResizeDiag,
  formatResizeDiag,
  isResizeDiagActive,
  recordResizeApply,
  recordResizeFrame,
  recordResizeGraph,
  recordResizeInput,
  recordResizeUpdate,
  startResizeDiag,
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