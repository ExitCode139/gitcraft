/**
 * Unit tests for the virtual scrolling system: row windowing over the
 * commit list, scroll-span handling, and direct (momentum-free) wheel
 * scrolling.
 *
 * History: the lane-culling and horizontal-axis tests were removed with the
 * lane graph on 2026-12-14; the commit list has no horizontal scroll.
 */
import { expect } from '@open-wc/testing';
import { VirtualScrollManager, ScrollStateManager, type Viewport } from '../virtual-scroll.ts';
import { assignOrder, type GraphCommit } from '../commit-order.ts';

function makeCommit(oid: string, parentIds: string[], timestamp: number): GraphCommit {
  return { oid, parentIds, timestamp, message: `Commit ${oid}`, author: 'Test' };
}

/** Linear chain of n commits, c0 (newest tip) ... c{n-1} (root) */
function makeChain(n: number): GraphCommit[] {
  const commits: GraphCommit[] = [];
  for (let i = 0; i < n; i++) {
    commits.push(makeCommit(`c${i}`, i < n - 1 ? [`c${i + 1}`] : [], (n - i) * 1000));
  }
  return commits;
}

describe('VirtualScrollManager', () => {
  const ROW_HEIGHT = 22;

  function makeManager(commits: GraphCommit[]): VirtualScrollManager {
    const manager = new VirtualScrollManager({
      rowHeight: ROW_HEIGHT,
      padding: 20,
      overscanRows: 2,
    });
    manager.setLayout(assignOrder(commits, { headOid: commits[0]?.oid }));
    return manager;
  }

  it('returns only the nodes near the viewport', () => {
    const manager = makeManager(makeChain(100));

    const data = manager.getRenderData({
      scrollTop: 0,
      width: 800,
      height: 10 * ROW_HEIGHT,
    });

    // ~10 visible rows + 2 overscan + padding slack, far fewer than 100
    expect(data.nodes.length).to.be.greaterThan(5);
    expect(data.nodes.length).to.be.lessThan(20);
    // One commit per row: every returned row appears exactly once
    expect(new Set(data.nodes.map((n) => n.row)).size).to.equal(data.nodes.length);
  });

  it('windows the rows around the scroll position', () => {
    const manager = makeManager(makeChain(100));

    const data = manager.getRenderData({
      scrollTop: 50 * ROW_HEIGHT,
      width: 800,
      height: 10 * ROW_HEIGHT,
    });

    // The visible window must contain the rows under the viewport
    const rows = data.nodes.map((n) => n.row);
    expect(rows).to.include(50);
    expect(Math.min(...rows)).to.be.lessThan(50);
    expect(Math.max(...rows)).to.be.greaterThan(50);
  });

  it('anchors content at the padding and offsets rows by the scroll', () => {
    const manager = makeManager(makeChain(100));

    const data = manager.getRenderData({
      scrollTop: 100,
      width: 800,
      height: 10 * ROW_HEIGHT,
    });

    expect(data.offsetX).to.equal(20);
    expect(data.offsetY).to.equal(20 - 100);
  });

  it('returns an empty window past the last row', () => {
    const manager = makeManager(makeChain(10));

    const data = manager.getRenderData({
      scrollTop: 500 * ROW_HEIGHT,
      width: 800,
      height: 10 * ROW_HEIGHT,
    });

    expect(data.nodes).to.have.length(0);
  });
});

describe('ScrollStateManager', () => {
  it('applies wheel deltas immediately with clamping', () => {
    const changes: number[] = [];
    const manager = new ScrollStateManager((top) => changes.push(top));

    manager.handleWheel(10, 300);
    expect(manager.getScroll()).to.equal(10);
    expect(changes).to.have.length(1);

    // Clamp at max
    manager.handleWheel(500, 200);
    expect(manager.getScroll()).to.equal(200);

    // Clamp at 0
    manager.handleWheel(-999, 200);
    expect(manager.getScroll()).to.equal(0);
  });

  it('reports setScroll positions through the change callback', () => {
    const changes: number[] = [];
    const manager = new ScrollStateManager((top) => changes.push(top));

    manager.setScroll(120);
    expect(manager.getScroll()).to.equal(120);
    expect(changes).to.deep.equal([120]);
  });

  it('does not keep scrolling after the wheel event (no synthetic momentum)', async () => {
    const manager = new ScrollStateManager();
    manager.handleWheel(0, 50);
    const after = manager.getScroll();

    // Wait a few frames — position must not drift
    await new Promise((r) => setTimeout(r, 100));
    expect(manager.getScroll()).to.equal(after);
    manager.destroy();
  });
});

describe('VirtualScrollManager virtual total rows', () => {
  const ROW_HEIGHT = 22;
  const PADDING = 20;

  function makeManager(loadedRows: number): VirtualScrollManager {
    const manager = new VirtualScrollManager({
      rowHeight: ROW_HEIGHT,
      padding: PADDING,
      overscanRows: 2,
    });
    manager.setLayout(assignOrder(makeChain(loadedRows)));
    return manager;
  }

  it('extends the content height to the virtual total', () => {
    const manager = makeManager(10);
    expect(manager.getContentHeight()).to.equal(10 * ROW_HEIGHT + PADDING * 2);

    manager.setVirtualTotalRows(500);
    expect(manager.getContentHeight()).to.equal(500 * ROW_HEIGHT + PADDING * 2);
  });

  it('never shrinks below the loaded rows', () => {
    const manager = makeManager(10);
    manager.setVirtualTotalRows(5); // stale/smaller total
    expect(manager.getContentHeight()).to.equal(10 * ROW_HEIGHT + PADDING * 2);
  });

  it('clearing the virtual total restores the loaded height', () => {
    const manager = makeManager(10);
    manager.setVirtualTotalRows(500);
    manager.setVirtualTotalRows(null);
    expect(manager.getContentHeight()).to.equal(10 * ROW_HEIGHT + PADDING * 2);
  });

  it('caps the content height below the browser scroll limit', () => {
    const manager = makeManager(10);
    // 2M rows at 22px would be 44M px — past the ~33.5M px browser cap
    manager.setVirtualTotalRows(2_000_000);
    expect(manager.getContentHeight()).to.equal(30_000_000);
  });

  it('does not render rows in the unloaded region', () => {
    const manager = makeManager(10);
    manager.setVirtualTotalRows(500);

    // Viewport scrolled deep into the unloaded region
    const data = manager.getRenderData({
      scrollTop: 300 * ROW_HEIGHT,
      width: 800,
      height: 10 * ROW_HEIGHT,
    });
    expect(data.nodes).to.have.length(0);
  });
});

describe('VirtualScrollManager render data plumbing', () => {
  const ROW_HEIGHT = 22;

  function makeManager(rows: number): VirtualScrollManager {
    const manager = new VirtualScrollManager({
      rowHeight: ROW_HEIGHT,
      padding: 20,
      overscanRows: 2,
    });
    manager.setLayout(assignOrder(makeChain(rows)));
    return manager;
  }

  it('passes refs, author emails and pull requests through', () => {
    const manager = makeManager(5);
    manager.setRefs({ c0: [{ name: 'refs/heads/main', shorthand: 'main', refType: 'localBranch', isHead: true }] });
    manager.setAuthorEmails({ c0: 'dev@example.com' });
    manager.setPullRequests({ c0: [{ number: 7, state: 'open', draft: false, url: 'https://example/pr/7' }] });

    const data = manager.getRenderData({
      scrollTop: 0,
      width: 800,
      height: 10 * ROW_HEIGHT,
    });

    expect(data.refsByCommit.c0).to.have.length(1);
    expect(data.authorEmails.c0).to.equal('dev@example.com');
    expect(data.pullRequestsByCommit?.c0[0].number).to.equal(7);
  });

  it('reports the visible range including overscan', () => {
    const manager = makeManager(100);

    const range = manager.getVisibleRange({
      scrollTop: 20 * ROW_HEIGHT,
      width: 800,
      height: 5 * ROW_HEIGHT,
    });

    // Rows under the viewport start at 20; overscan widens the window both ways
    expect(range.startRow).to.be.lessThan(20);
    expect(range.endRow).to.be.greaterThan(24);
    expect(range.endRow).to.be.lessThan(100);
  });

  it('returns every visible row exactly once at any scroll depth', () => {
    const manager = makeManager(100);

    for (const scrollTop of [0, 3 * ROW_HEIGHT, 40 * ROW_HEIGHT]) {
      const viewport: Viewport = { scrollTop, width: 800, height: 10 * ROW_HEIGHT };
      const data = manager.getRenderData(viewport);
      const expectedRows = data.range.endRow - data.range.startRow + 1;
      expect(data.nodes.length, `scrollTop ${scrollTop}`).to.equal(expectedRows);
      expect(new Set(data.nodes.map((n) => n.row)).size).to.equal(expectedRows);
    }
  });
});