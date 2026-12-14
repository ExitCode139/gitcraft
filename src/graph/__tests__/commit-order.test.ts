/**
 * Unit tests for the commit order engine: topological ordering, mainline
 * color pinning, stable per-branch colors, one row per commit, and
 * pagination stability (appendOrder).
 *
 * Ported from the former lane-assignment tests when the lane graph was
 * removed (2026-12-14): the list-behavior cases stay, the lane/edge cases
 * go with the code they pinned.
 */
import { expect } from '@open-wc/testing';
import {
  assignOrder,
  appendOrder,
  type GraphCommit,
  type GraphLayout,
} from '../commit-order.ts';

function makeCommit(
  oid: string,
  parentIds: string[],
  timestamp: number
): GraphCommit {
  return {
    oid,
    parentIds,
    timestamp,
    message: `Commit ${oid}`,
    author: 'Test Author',
  };
}

/** A parent must never sit above its child — the invariant the list rows rely on. */
function assertTopological(layout: GraphLayout): void {
  for (const node of layout.nodes.values()) {
    for (const pid of node.commit.parentIds) {
      const parent = layout.nodes.get(pid);
      if (parent) {
        expect(parent.row, `parent ${pid} below child ${node.oid}`).to.be.greaterThan(node.row);
      }
    }
  }
}

describe('assignOrder', () => {
  it('returns an empty layout for no commits', () => {
    const layout = assignOrder([]);
    expect(layout.nodes.size).to.equal(0);
    expect(layout.totalRows).to.equal(0);
  });

  it('lays out linear history as one mainline color', () => {
    const commits = [
      makeCommit('c3', ['c2'], 3000),
      makeCommit('c2', ['c1'], 2000),
      makeCommit('c1', [], 1000),
    ];
    const layout = assignOrder(commits, { headOid: 'c3' });

    for (const node of layout.nodes.values()) {
      expect(node.colorIndex).to.equal(0);
      expect(node.mainline).to.be.true;
    }
    assertTopological(layout);
  });

  it('orders topologically even when a parent has a NEWER timestamp than its child (clock skew)', () => {
    const commits = [
      makeCommit('child', ['parent'], 1000),
      // Parent committed "later" according to its clock
      makeCommit('parent', [], 5000),
    ];
    const layout = assignOrder(commits);

    const childRow = layout.nodes.get('child')!.row;
    const parentRow = layout.nodes.get('parent')!.row;
    expect(childRow).to.be.lessThan(parentRow);
    assertTopological(layout);
  });

  it('keeps the HEAD first-parent chain on color 0 even when a side branch is newer', () => {
    // Side branch tip is the newest commit; without pinning it would take color 0
    const commits = [
      makeCommit('side2', ['side1'], 9000),
      makeCommit('side1', ['base'], 8000),
      makeCommit('head', ['base'], 3000),
      makeCommit('base', [], 1000),
    ];
    const layout = assignOrder(commits, { headOid: 'head' });

    expect(layout.nodes.get('head')!.colorIndex).to.equal(0);
    expect(layout.nodes.get('base')!.colorIndex).to.equal(0);
    expect(layout.nodes.get('head')!.mainline).to.be.true;
    expect(layout.nodes.get('base')!.mainline).to.be.true;

    // The side branch lives on a different color
    expect(layout.nodes.get('side1')!.colorIndex).to.be.greaterThan(0);
    expect(layout.nodes.get('side1')!.mainline).to.be.false;
    assertTopological(layout);
  });

  it('keeps one color along a branch line', () => {
    const commits = [
      makeCommit('main2', ['main1'], 9000),
      makeCommit('side2', ['side1'], 8000),
      makeCommit('side1', ['main1'], 7000),
      makeCommit('main1', [], 1000),
    ];
    const layout = assignOrder(commits, { headOid: 'main2' });

    const side1 = layout.nodes.get('side1')!;
    const side2 = layout.nodes.get('side2')!;
    expect(side1.colorIndex).to.equal(side2.colorIndex);
    expect(side1.colorIndex).to.not.equal(0);
  });

  it('gives unrelated branches different colors', () => {
    // branchA ends (merges into main), then branchB starts — it must NOT
    // reuse branchA's color
    const commits = [
      makeCommit('merge', ['main2', 'a1'], 9000),
      makeCommit('main2', ['main1'], 8000),
      makeCommit('a1', ['main1'], 7000),
      makeCommit('main1', ['main0', 'b1'], 6000),
      makeCommit('b1', ['main0'], 5000),
      makeCommit('main0', [], 1000),
    ];
    const layout = assignOrder(commits, { headOid: 'merge' });

    const a1 = layout.nodes.get('a1')!;
    const b1 = layout.nodes.get('b1')!;
    expect(a1.colorIndex).to.not.equal(b1.colorIndex);
    assertTopological(layout);
  });

  it('assigns exactly one row per commit', () => {
    const commits = [
      makeCommit('c3', ['c1'], 3000),
      makeCommit('c2', ['c1'], 2500),
      makeCommit('c1', [], 1000),
    ];
    const layout = assignOrder(commits, { headOid: 'c3' });

    const rows = [...layout.nodes.values()].map((n) => n.row).sort((a, b) => a - b);
    expect(rows).to.deep.equal([0, 1, 2]);
    expect(layout.totalRows).to.equal(3);
  });

  it('works without a headOid (no mainline pinning, colors still stable)', () => {
    const commits = [
      makeCommit('c2', ['c1'], 2000),
      makeCommit('c1', [], 1000),
    ];
    const layout = assignOrder(commits);

    expect(layout.nodes.get('c1')!.colorIndex).to.equal(
      layout.nodes.get('c2')!.colorIndex
    );
    expect(layout.nodes.get('c1')!.mainline).to.be.false;
    assertTopological(layout);
  });

  it('handles parents outside the loaded window without crashing', () => {
    const commits = [
      makeCommit('c2', ['c1'], 2000),
      makeCommit('c1', ['outside-window'], 1000),
    ];
    const layout = assignOrder(commits, { headOid: 'c2' });

    expect(layout.nodes.size).to.equal(2);
    assertTopological(layout);
  });

  it('reserves color 0 for the mainline even when HEAD is not in the first page', () => {
    // Detached HEAD on an older commit: page 1 holds only newer branch
    // commits; the mainline arrives in page 2
    const page1 = [
      makeCommit('branch2', ['branch1'], 9000),
      makeCommit('branch1', ['old-base'], 8000),
    ];
    const layout = assignOrder(page1, { headOid: 'head-commit' });

    // The unrelated branch must NOT take the mainline's color 0
    expect(layout.nodes.get('branch2')!.colorIndex).to.be.greaterThan(0);

    appendOrder(layout, [
      makeCommit('head-commit', ['old-base'], 3000),
      makeCommit('old-base', [], 1000),
    ]);

    expect(layout.nodes.get('head-commit')!.colorIndex).to.equal(0);
    expect(layout.nodes.get('head-commit')!.mainline).to.be.true;
    expect(layout.nodes.get('old-base')!.colorIndex).to.equal(0);
    expect(layout.nodes.get('old-base')!.mainline).to.be.true;
  });

  it('produces a valid order for a complex branchy history', () => {
    const commits = [
      makeCommit('h', ['g', 'f'], 9000),
      makeCommit('g', ['e'], 8000),
      makeCommit('f', ['d'], 7000),
      makeCommit('e', ['d', 'c'], 6000),
      makeCommit('d', ['b'], 5000),
      makeCommit('c', ['b'], 4000),
      makeCommit('b', ['a'], 2000),
      makeCommit('a', [], 1000),
    ];
    const layout = assignOrder(commits, { headOid: 'h' });

    expect(layout.nodes.size).to.equal(8);
    assertTopological(layout);
    // Mainline chain h -> g -> e -> d -> b -> a keeps color 0
    for (const oid of ['h', 'g', 'e', 'd', 'b', 'a']) {
      expect(layout.nodes.get(oid)!.colorIndex, `color of ${oid}`).to.equal(0);
      expect(layout.nodes.get(oid)!.mainline, `mainline ${oid}`).to.be.true;
    }
  });
});

describe('appendOrder', () => {
  it('does not disturb rows or colors of already-laid-out commits', () => {
    const page1 = [
      makeCommit('m3', ['m2'], 9000),
      makeCommit('side1', ['m1'], 8500),
      makeCommit('m2', ['m1'], 8000),
      makeCommit('m1', ['m0'], 7000), // m0 is beyond the window
    ];
    const layout = assignOrder(page1, { headOid: 'm3' });

    const before = new Map(
      [...layout.nodes.values()].map((n) => [
        n.oid,
        { row: n.row, colorIndex: n.colorIndex },
      ])
    );

    appendOrder(layout, [makeCommit('m0', [], 1000)]);

    for (const [oid, snapshot] of before) {
      const node = layout.nodes.get(oid)!;
      expect(node.row, `row of ${oid}`).to.equal(snapshot.row);
      expect(node.colorIndex, `color of ${oid}`).to.equal(snapshot.colorIndex);
    }
  });

  it('appends rows below the existing layout and updates totals', () => {
    const layout = assignOrder(
      [makeCommit('c1', ['c0'], 2000)],
      { headOid: 'c1' }
    );
    expect(layout.totalRows).to.equal(1);

    appendOrder(layout, [makeCommit('c0', [], 1000)]);

    expect(layout.totalRows).to.equal(2);
    expect(layout.nodes.get('c0')!.row).to.equal(1);
    assertTopological(layout);
  });

  it('skips commits that are already laid out', () => {
    const layout = assignOrder(
      [makeCommit('c1', ['c0'], 2000), makeCommit('c0', [], 1000)],
      { headOid: 'c1' }
    );

    appendOrder(layout, [makeCommit('c0', [], 1000)]);

    expect(layout.nodes.size).to.equal(2);
    expect(layout.totalRows).to.equal(2);
  });

  it('continues the mainline into the appended page (color 0)', () => {
    const page1 = [
      makeCommit('m2', ['m1'], 9000),
      makeCommit('side', ['m1'], 8500),
      makeCommit('m1', ['m0'], 8000),
    ];
    const layout = assignOrder(page1, { headOid: 'm2' });

    appendOrder(layout, [
      makeCommit('m0', ['root'], 2000),
      makeCommit('root', [], 1000),
    ]);

    expect(layout.nodes.get('m0')!.colorIndex).to.equal(0);
    expect(layout.nodes.get('m0')!.mainline).to.be.true;
    expect(layout.nodes.get('root')!.colorIndex).to.equal(0);
    expect(layout.nodes.get('root')!.mainline).to.be.true;
  });

  it('continues a side branch line with its original color', () => {
    const page1 = [
      makeCommit('m2', ['m1'], 9000),
      makeCommit('side2', ['side1'], 8500), // side1 beyond the window
      makeCommit('m1', ['m0'], 8000),
    ];
    const layout = assignOrder(page1, { headOid: 'm2' });
    const sideColor = layout.nodes.get('side2')!.colorIndex;

    appendOrder(layout, [
      makeCommit('m0', [], 2000),
      makeCommit('side1', ['m0'], 1500),
    ]);

    expect(layout.nodes.get('side1')!.colorIndex).to.equal(sideColor);
    assertTopological(layout);
  });

  it('produces a valid combined order across several pages', () => {
    // Linear history split into three pages
    const all: GraphCommit[] = [];
    for (let i = 0; i < 12; i++) {
      all.push(
        makeCommit(`c${i}`, i < 11 ? [`c${i + 1}`] : [], (12 - i) * 1000)
      );
    }
    const layout = assignOrder(all.slice(0, 4), { headOid: 'c0' });
    appendOrder(layout, all.slice(4, 8));
    appendOrder(layout, all.slice(8));

    expect(layout.nodes.size).to.equal(12);
    assertTopological(layout);
    // Whole chain is the mainline
    for (const node of layout.nodes.values()) {
      expect(node.colorIndex).to.equal(0);
    }
  });

  it('matches assignOrder totals when appending a branchy page', () => {
    const all = [
      makeCommit('h', ['g', 'f'], 9000),
      makeCommit('g', ['e'], 8000),
      makeCommit('f', ['d'], 7000),
      makeCommit('e', ['d', 'c'], 6000),
      makeCommit('d', ['b'], 5000),
      makeCommit('c', ['b'], 4000),
      makeCommit('b', ['a'], 2000),
      makeCommit('a', [], 1000),
    ];
    const layout = assignOrder(all.slice(0, 4), { headOid: 'h' });
    appendOrder(layout, all.slice(4));

    expect(layout.nodes.size).to.equal(8);
    assertTopological(layout);
    // Mainline chain stays on color 0 across the page boundary
    for (const oid of ['h', 'g', 'e', 'd', 'b', 'a']) {
      expect(layout.nodes.get(oid)!.colorIndex, `color of ${oid}`).to.equal(0);
    }
  });

  it('throws on a layout without append state', () => {
    const layout = {
      nodes: new Map(),
      totalRows: 0,
    };
    expect(() => appendOrder(layout, [makeCommit('x', [], 1)])).to.throw();
  });
});