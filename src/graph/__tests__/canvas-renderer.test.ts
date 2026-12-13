/**
 * Unit tests for canvas-renderer utility functions.
 * Covers sortRefsForDisplay (most important refs shown first when the refs
 * column has limited space), renderer state getters used by graph export,
 * and the avatar cache (LRU + failure retry + fetch opt-out).
 */
import { expect } from '@open-wc/testing';
import { CanvasRenderer, sortRefsForDisplay } from '../canvas-renderer.ts';
import type { RefInfo } from '../../types/git.types.ts';

function makeRef(overrides: Partial<RefInfo>): RefInfo {
  return {
    name: `refs/heads/${overrides.shorthand ?? 'main'}`,
    shorthand: 'main',
    refType: 'localBranch',
    isHead: false,
    ...overrides,
  };
}

describe('sortRefsForDisplay', () => {
  it('returns the same array for 0 or 1 refs', () => {
    expect(sortRefsForDisplay([])).to.deep.equal([]);

    const single = [makeRef({ shorthand: 'main', isHead: true })];
    expect(sortRefsForDisplay(single)).to.deep.equal(single);
  });

  it('puts HEAD branch first', () => {
    const refs = [
      makeRef({ shorthand: 'origin/main', refType: 'remoteBranch', isHead: false }),
      makeRef({ shorthand: 'develop', isHead: false }),
      makeRef({ shorthand: 'main', isHead: true }),
    ];

    const sorted = sortRefsForDisplay(refs);
    expect(sorted[0].shorthand).to.equal('main');
    expect(sorted[0].isHead).to.be.true;
  });

  it('puts local branches before remote branches', () => {
    const refs = [
      makeRef({ shorthand: 'origin/feature/foo', refType: 'remoteBranch' }),
      makeRef({ shorthand: 'feature/foo', refType: 'localBranch' }),
    ];

    const sorted = sortRefsForDisplay(refs);
    expect(sorted[0].refType).to.equal('localBranch');
    expect(sorted[1].refType).to.equal('remoteBranch');
  });

  it('puts remote-only branches before remote duplicates of local branches', () => {
    // Scenario: feature/github-azure-devops-interop (local, HEAD) +
    // origin/feature/github-azure-devops-interop (remote duplicate) +
    // origin/new-nonprod-cert-dv3 (remote-only, no local counterpart)
    const refs = [
      makeRef({
        shorthand: 'feature/github-azure-devops-interop-vhDvn',
        refType: 'localBranch',
        isHead: true,
      }),
      makeRef({
        shorthand: 'origin/feature/github-azure-devops-interop-vhDvn',
        refType: 'remoteBranch',
      }),
      makeRef({
        shorthand: 'origin/new-nonprod-cert-dv3',
        refType: 'remoteBranch',
      }),
    ];

    const sorted = sortRefsForDisplay(refs);

    // HEAD local branch first
    expect(sorted[0].shorthand).to.equal('feature/github-azure-devops-interop-vhDvn');
    expect(sorted[0].isHead).to.be.true;

    // Remote-only branch (dv3) second — this is the crucial fix
    expect(sorted[1].shorthand).to.equal('origin/new-nonprod-cert-dv3');
    expect(sorted[1].refType).to.equal('remoteBranch');

    // Remote duplicate last
    expect(sorted[2].shorthand).to.equal('origin/feature/github-azure-devops-interop-vhDvn');
  });

  it('puts tags after branches', () => {
    const refs = [
      makeRef({ shorthand: 'v1.0.0', refType: 'tag' }),
      makeRef({ shorthand: 'main', refType: 'localBranch' }),
      makeRef({ shorthand: 'origin/main', refType: 'remoteBranch' }),
    ];

    const sorted = sortRefsForDisplay(refs);
    expect(sorted[0].refType).to.equal('localBranch');
    expect(sorted[1].refType).to.equal('remoteBranch');
    expect(sorted[2].refType).to.equal('tag');
  });

  it('within the same priority, shorter names come first', () => {
    const refs = [
      makeRef({ shorthand: 'origin/very-long-branch-name', refType: 'remoteBranch' }),
      makeRef({ shorthand: 'origin/short', refType: 'remoteBranch' }),
    ];

    const sorted = sortRefsForDisplay(refs);
    expect(sorted[0].shorthand).to.equal('origin/short');
    expect(sorted[1].shorthand).to.equal('origin/very-long-branch-name');
  });

  it('handles multiple local branches sorted by length', () => {
    const refs = [
      makeRef({ shorthand: 'feature/very-long-name', refType: 'localBranch' }),
      makeRef({ shorthand: 'main', refType: 'localBranch', isHead: true }),
      makeRef({ shorthand: 'dev', refType: 'localBranch' }),
    ];

    const sorted = sortRefsForDisplay(refs);
    expect(sorted[0].shorthand).to.equal('main'); // HEAD first
    expect(sorted[1].shorthand).to.equal('dev'); // shorter name
    expect(sorted[2].shorthand).to.equal('feature/very-long-name');
  });

  it('does not mutate the original array', () => {
    const refs = [
      makeRef({ shorthand: 'origin/main', refType: 'remoteBranch' }),
      makeRef({ shorthand: 'main', refType: 'localBranch', isHead: true }),
    ];
    const original = [...refs];

    sortRefsForDisplay(refs);

    expect(refs[0].shorthand).to.equal(original[0].shorthand);
    expect(refs[1].shorthand).to.equal(original[1].shorthand);
  });

  it('handles remote-only branch without slash in shorthand', () => {
    // Edge case: remote shorthand with no slash (shouldn't happen in practice
    // but should not crash)
    const refs = [
      makeRef({ shorthand: 'main', refType: 'localBranch' }),
      makeRef({ shorthand: 'somebranch', refType: 'remoteBranch' }),
    ];

    const sorted = sortRefsForDisplay(refs);
    expect(sorted[0].refType).to.equal('localBranch');
    // Remote branch 'somebranch' matches local 'main'? No.
    // With no slash, branchName = shorthand = 'somebranch' — not in local set
    // So it's remote-only (priority 2)
    expect(sorted[1].refType).to.equal('remoteBranch');
  });

  it('full scenario: multiple branch types on same commit', () => {
    const refs = [
      makeRef({ shorthand: 'v2.0', refType: 'tag', isAnnotated: true }),
      makeRef({ shorthand: 'origin/release/v2', refType: 'remoteBranch' }),
      makeRef({ shorthand: 'origin/main', refType: 'remoteBranch' }),
      makeRef({ shorthand: 'main', refType: 'localBranch', isHead: true }),
      makeRef({ shorthand: 'release/v2', refType: 'localBranch' }),
    ];

    const sorted = sortRefsForDisplay(refs);

    expect(sorted[0].shorthand).to.equal('main'); // HEAD
    expect(sorted[1].shorthand).to.equal('release/v2'); // local branch
    expect(sorted[2].shorthand).to.equal('origin/main'); // remote duplicate (main exists locally)
    expect(sorted[3].shorthand).to.equal('origin/release/v2'); // remote duplicate (release/v2 exists locally)
    expect(sorted[4].shorthand).to.equal('v2.0'); // tag
  });
});

// ── Renderer state (export support + avatar cache) ─────────────────────────
type RendererInternals = {
  avatarCache: Map<string, HTMLImageElement>;
  failedAvatars: Map<string, number>;
  avatarLoadingSet: Set<string>;
  pendingAvatarImages: Set<HTMLImageElement>;
  loadAvatar(email: string): void;
  getCachedAvatar(email: string): HTMLImageElement | undefined;
};

function makeRenderer(config: Record<string, unknown> = {}): CanvasRenderer {
  const canvas = document.createElement('canvas');
  canvas.width = 100;
  canvas.height = 100;
  return new CanvasRenderer(canvas, config);
}

describe('CanvasRenderer state getters', () => {
  it('returns commit stats set via setCommitStats (used by PNG export)', () => {
    const renderer = makeRenderer();
    const stats = new Map([
      ['abc', { additions: 5, deletions: 2, filesChanged: 1 }],
    ]);
    renderer.setCommitStats(stats);
    expect(renderer.getCommitStats().get('abc')).to.deep.equal({
      additions: 5,
      deletions: 2,
      filesChanged: 1,
    });
    renderer.destroy();
  });

  it('returns commit signatures set via setCommitSignatures (used by PNG export)', () => {
    const renderer = makeRenderer();
    const sigs = new Map([['abc', { signed: true, valid: true }]]);
    renderer.setCommitSignatures(sigs);
    expect(renderer.getCommitSignatures().get('abc')).to.deep.equal({
      signed: true,
      valid: true,
    });
    renderer.destroy();
  });
});

describe('CanvasRenderer hidden graph lanes', () => {
  // Tower-focus layout ruling (2026-12-13): showGraphLanes=false collapses the
  // lane column so History reads as a pure commit list; the text columns anchor
  // to the (now zero-width) column's right edge and shift left automatically.
  it('collapses the graph column to zero width when showGraphLanes is false', () => {
    const renderer = makeRenderer({ showGraphLanes: false });
    const column = renderer.getGraphColumnLayout(10, 8);

    expect(column.width, 'no lane area').to.equal(0);
    expect(column.right, 'text columns anchor to the padding').to.equal(8);
    expect(column.maxScrollLeft, 'no horizontal scroll').to.equal(0);
    renderer.destroy();
  });

  it('keeps a visible graph column by default', () => {
    const renderer = makeRenderer();
    const column = renderer.getGraphColumnLayout(10, 8);

    expect(column.width, 'lanes stay visible by default').to.be.greaterThan(0);
    expect(column.right, 'text columns start after the lanes').to.be.greaterThan(8);
    renderer.destroy();
  });
});

describe('CanvasRenderer contrast color', () => {
  type ContrastInternals = {
    getContrastingIconColor(bgColor: string): string;
  };

  it('returns a dark color for light hsl() backgrounds', () => {
    const renderer = makeRenderer();
    const internals = renderer as unknown as ContrastInternals;

    // Very light background — must NOT return white
    const color = internals.getContrastingIconColor('hsl(210, 100%, 90%)');
    expect(color).to.not.equal('#ffffff');
    renderer.destroy();
  });

  it('returns white for dark hsl() backgrounds', () => {
    const renderer = makeRenderer();
    const internals = renderer as unknown as ContrastInternals;

    expect(internals.getContrastingIconColor('hsl(210, 35%, 20%)')).to.equal('#ffffff');
    renderer.destroy();
  });

  it('still handles hex backgrounds', () => {
    const renderer = makeRenderer();
    const internals = renderer as unknown as ContrastInternals;

    expect(internals.getContrastingIconColor('#101010')).to.equal('#ffffff');
    expect(internals.getContrastingIconColor('#f0f0f0')).to.not.equal('#ffffff');
    renderer.destroy();
  });
});

describe('CanvasRenderer theme', () => {
  it('exposes theme-derived row/stats/badge colors with dark fallbacks', async () => {
    const { getThemeFromCSS } = await import('../canvas-renderer.ts');
    const theme = getThemeFromCSS();

    expect(theme.rowColors.selectedBg).to.be.a('string').and.to.not.equal('');
    expect(theme.rowColors.hoveredBg).to.be.a('string').and.to.not.equal('');
    expect(theme.statsColors.additions).to.be.a('string').and.to.not.equal('');
    expect(theme.statsColors.deletions).to.be.a('string').and.to.not.equal('');
    expect(theme.badgeColors.verified).to.be.a('string').and.to.not.equal('');
    expect(theme.prColors.merged).to.be.a('string').and.to.not.equal('');
  });

  it('uses 16 distinct branch colors (no duplicated palette entries)', async () => {
    const { getThemeFromCSS } = await import('../canvas-renderer.ts');
    const theme = getThemeFromCSS();

    expect(theme.laneColors).to.have.length(16);
    expect(new Set(theme.laneColors).size).to.equal(16);
  });

  it('exposes neutral S4a theme fields (avatarBg, messageColor, desaturated lanes)', async () => {
    const { getThemeFromCSS } = await import('../canvas-renderer.ts');
    const { desaturateLanePalette, LANE_COLORS_BASE } = await import('../branch-colors.ts');
    const theme = getThemeFromCSS();

    // Test environment has no tokens.css loaded, so these are the fallbacks.
    expect(theme.avatarBg).to.equal('#2a2d31');
    expect(theme.messageColor).to.equal('#e8eaed');
    expect(theme.laneColors).to.deep.equal(desaturateLanePalette(LANE_COLORS_BASE, 0.35));
  });
});

describe('CanvasRenderer text truncation cache', () => {
  type TruncationInternals = {
    ctx: CanvasRenderingContext2D;
    truncationCache: Map<string, string>;
    truncateToWidth(text: string, maxWidth: number): string;
  };

  it('truncates long text with an ellipsis and caches the result', () => {
    const renderer = makeRenderer();
    const internals = renderer as unknown as TruncationInternals;
    internals.ctx.font = '13px sans-serif';

    const longText = 'A very long commit message that cannot possibly fit';
    const truncated = internals.truncateToWidth(longText, 60);
    expect(truncated.endsWith('…')).to.be.true;
    expect(truncated.length).to.be.lessThan(longText.length);
    expect(internals.truncationCache.size).to.equal(1);

    // Second call is served from the cache
    expect(internals.truncateToWidth(longText, 60)).to.equal(truncated);
    expect(internals.truncationCache.size).to.equal(1);
    renderer.destroy();
  });

  it('returns short text unchanged', () => {
    const renderer = makeRenderer();
    const internals = renderer as unknown as TruncationInternals;
    internals.ctx.font = '13px sans-serif';

    expect(internals.truncateToWidth('short', 500)).to.equal('short');
    renderer.destroy();
  });

  it('keys the cache on width so resizes re-truncate', () => {
    const renderer = makeRenderer();
    const internals = renderer as unknown as TruncationInternals;
    internals.ctx.font = '13px sans-serif';

    const text = 'A very long commit message that cannot possibly fit';
    const narrow = internals.truncateToWidth(text, 60);
    const wide = internals.truncateToWidth(text, 200);
    expect(wide.length).to.be.greaterThan(narrow.length);
    expect(internals.truncationCache.size).to.equal(2);
    renderer.destroy();
  });
});

describe('CanvasRenderer optional columns', () => {
  type ColumnInternals = {
    getRightColumnLayout(): {
      timeColumnX: number;
      statsColumnX: number;
      dateColumnX: number | null;
      authorColumnX: number | null;
      messageRightEdge: number;
    };
    formatAbsoluteDate(timestamp: number): string;
  };

  it('reserves no space for author/date when disabled', () => {
    const renderer = makeRenderer();
    const layout = (renderer as unknown as ColumnInternals).getRightColumnLayout();

    expect(layout.authorColumnX).to.be.null;
    expect(layout.dateColumnX).to.be.null;
    expect(layout.messageRightEdge).to.equal(layout.statsColumnX - 8);
    renderer.destroy();
  });

  it('places author and date columns left of the stats column when enabled', () => {
    const renderer = makeRenderer({ showAuthorColumn: true, showDateColumn: true });
    const layout = (renderer as unknown as ColumnInternals).getRightColumnLayout();

    expect(layout.dateColumnX).to.be.a('number');
    expect(layout.authorColumnX).to.be.a('number');
    expect(layout.dateColumnX!).to.be.lessThan(layout.statsColumnX);
    expect(layout.authorColumnX!).to.be.lessThan(layout.dateColumnX!);
    // Message space shrinks to end before the author column
    expect(layout.messageRightEdge).to.equal(layout.authorColumnX! - 8);
    renderer.destroy();
  });

  it('drops optional columns instead of squeezing the message on narrow canvases', () => {
    const canvas = document.createElement('canvas');
    canvas.width = 900;
    canvas.height = 100;
    const renderer = new CanvasRenderer(canvas, {
      showAuthorColumn: true,
      showDateColumn: true,
    });
    const internals = renderer as unknown as ColumnInternals & {
      getRightColumnLayout(messageColumnX?: number): {
        statsColumnX: number;
        dateColumnX: number | null;
        authorColumnX: number | null;
        messageRightEdge: number;
      };
    };

    // Plenty of room: both columns reserved
    const roomy = internals.getRightColumnLayout(100);
    expect(roomy.dateColumnX).to.be.a('number');
    expect(roomy.authorColumnX).to.be.a('number');

    // Message starts late: the author column yields first
    const tight = internals.getRightColumnLayout(450);
    expect(tight.dateColumnX).to.be.a('number');
    expect(tight.authorColumnX).to.be.null;

    // Tighter still: both optional columns yield, message keeps its width
    const cramped = internals.getRightColumnLayout(620);
    expect(cramped.dateColumnX).to.be.null;
    expect(cramped.authorColumnX).to.be.null;
    expect(cramped.messageRightEdge - 620).to.be.at.least(0);
    renderer.destroy();
  });

  it('formats and caches absolute dates', () => {
    const renderer = makeRenderer();
    const internals = renderer as unknown as ColumnInternals;

    const first = internals.formatAbsoluteDate(1700000000);
    expect(first).to.be.a('string').and.to.not.equal('');
    expect(internals.formatAbsoluteDate(1700000000)).to.equal(first);
    renderer.destroy();
  });
});

describe('CanvasRenderer merge edge dashing', () => {
  it('draws merge edges dashed and first-parent edges solid', () => {
    const renderer = makeRenderer();
    const internals = renderer as unknown as { ctx: CanvasRenderingContext2D };

    const dashCalls: number[][] = [];
    const originalSetLineDash = internals.ctx.setLineDash.bind(internals.ctx);
    internals.ctx.setLineDash = (segments: number[]) => {
      dashCalls.push([...segments]);
      originalSetLineDash(segments);
    };

    const commit = {
      oid: 'child',
      parentIds: ['p1', 'p2'],
      timestamp: 1,
      message: 'msg',
      author: 'a',
    };
    const makeNode = (oid: string, row: number) => ({
      oid,
      row,
      lane: 0,
      commit: { ...commit, oid },
      childLanes: [],
      parentLanes: [],
      colorIndex: 0,
      hasMissingParents: false,
    });

    renderer.render({
      nodes: [makeNode('child', 0), makeNode('p1', 1), makeNode('p2', 2)],
      edges: [
        {
          fromOid: 'p1', toOid: 'child', fromRow: 1, toRow: 0,
          fromLane: 0, toLane: 0, isMerge: false, colorIndex: 0,
        },
        {
          fromOid: 'p2', toOid: 'child', fromRow: 2, toRow: 0,
          fromLane: 1, toLane: 0, isMerge: true, colorIndex: 1,
        },
      ],
      range: { startRow: 0, endRow: 2, startLane: 0, endLane: 1 },
      offsetX: 20,
      scrollLeft: 0,
      offsetY: 20,
      refsByCommit: {},
      authorEmails: {},
      maxLane: 1,
    });

    // Solid for the first-parent edge, dashed for the merge edge, plus the
    // trailing reset to solid
    expect(dashCalls).to.deep.include([]);
    expect(dashCalls.some((d) => d.length === 2)).to.be.true;
    // Last call restores solid strokes
    expect(dashCalls[dashCalls.length - 1]).to.deep.equal([]);
    renderer.destroy();
  });
});

describe('CanvasRenderer branch color extension', () => {
  it('renders out-of-range colorIndex with a generated hsl() color', () => {
    const renderer = makeRenderer();
    renderer.setTheme({ laneColors: ['#ff0000', '#00ff00'] });
    const internals = renderer as unknown as { ctx: CanvasRenderingContext2D };

    const fillStyles: string[] = [];
    internals.ctx.fill = function () {
      fillStyles.push(String(this.fillStyle));
    };

    const commit = {
      oid: 'c0',
      parentIds: ['p1'],
      timestamp: 1,
      message: 'msg',
      author: 'a',
    };
    renderer.render({
      nodes: [
        {
          oid: 'c0',
          row: 0,
          lane: 0,
          commit: { ...commit },
          childLanes: [],
          parentLanes: [],
          colorIndex: 2,
          hasMissingParents: false,
        },
      ],
      edges: [],
      range: { startRow: 0, endRow: 0, startLane: 0, endLane: 0 },
      offsetX: 20,
      scrollLeft: 0,
      offsetY: 20,
      refsByCommit: {},
      authorEmails: {},
      maxLane: 0,
    });

    // Chrome normalizes fillStyle readback to hex, so compare against the
    // palette entries: the out-of-range node must NOT be painted with either
    // palette color (wrap-around) nor an empty/undefined value.
    const paletteEntries = ['#ff0000', '#00ff00'];
    expect(
      fillStyles.some((s) => s !== '' && s !== 'undefined' && !paletteEntries.includes(s)),
      `no generated color fill among: ${fillStyles.join(', ')}`,
    ).to.be.true;
    renderer.destroy();
  });
});

describe('CanvasRenderer HEAD lane emphasis', () => {
  type HeadTestInternals = {
    ctx: CanvasRenderingContext2D;
  };

  function makeHeadFixture() {
    // 3 nodes / 2 edges: c0 and p1 on lane 0 (colorIndex 0), p2 on lane 1.
    // Edge p1->c0 is the head-lane edge; p2->p1 is a normal edge.
    const mkCommit = (oid: string, parents: string[]) => ({
      oid,
      parentIds: parents,
      timestamp: 1,
      message: 'msg',
      author: 'a',
    });
    const mkNode = (oid: string, row: number, lane: number, colorIndex: number, parents: string[]) => ({
      oid,
      row,
      lane,
      commit: mkCommit(oid, parents),
      childLanes: [],
      parentLanes: [],
      colorIndex,
      hasMissingParents: false,
    });
    return {
      nodes: [
        mkNode('c0', 0, 0, 0, ['p1']),
        mkNode('p1', 1, 0, 0, ['p2']),
        mkNode('p2', 2, 1, 1, ['root']),
      ],
      edges: [
        {
          fromOid: 'p1', toOid: 'c0', fromRow: 1, toRow: 0,
          fromLane: 0, toLane: 0, isMerge: false, colorIndex: 0,
        },
        {
          fromOid: 'p2', toOid: 'p1', fromRow: 2, toRow: 1,
          fromLane: 1, toLane: 0, isMerge: false, colorIndex: 1,
        },
      ],
    };
  }

  function spyCanvas(internals: HeadTestInternals) {
    const strokes: Array<{ style: string; width: number }> = [];
    const arcs: Array<{ x: number; y: number; r: number }> = [];

    const originalStroke = internals.ctx.stroke.bind(internals.ctx);
    internals.ctx.stroke = () => {
      strokes.push({ style: String(internals.ctx.strokeStyle), width: internals.ctx.lineWidth });
      originalStroke();
    };
    const originalArc = internals.ctx.arc.bind(internals.ctx);
    internals.ctx.arc = (x: number, y: number, r: number, start?: number, end?: number) => {
      arcs.push({ x, y, r });
      originalArc(x, y, r, start ?? 0, end ?? Math.PI * 2);
    };

    return { strokes, arcs };
  }

  it('thickens head-lane edges by 1px and rings head-lane nodes', () => {
    const renderer = makeRenderer();
    renderer.setTheme({ laneColors: ['#ff0000', '#00ff00'] });
    const internals = renderer as unknown as HeadTestInternals;
    const { strokes, arcs } = spyCanvas(internals);

    renderer.setHeadColorIndex(0);
    const fixture = makeHeadFixture();
    renderer.render({
      nodes: fixture.nodes,
      edges: fixture.edges,
      range: { startRow: 0, endRow: 2, startLane: 0, endLane: 1 },
      offsetX: 20,
      scrollLeft: 0,
      offsetY: 20,
      refsByCommit: {},
      authorEmails: {},
      maxLane: 1,
    });

    const baseWidth = 1; // DEFAULT_CONFIG.lineWidth (S4a: 1px lanes)
    const radius = renderer.getNodeRadius('c0');

    // Head-lane edge (colorIndex 0 -> #ff0000) is 1px thicker...
    expect(
      strokes.filter((s) => s.style === '#ff0000' && s.width === baseWidth + 1),
    ).to.have.length(1);
    // ...the other edge keeps the base width...
    expect(
      strokes.filter((s) => s.style === '#00ff00' && s.width === baseWidth),
    ).to.have.length(1);
    // ...and head-lane nodes (c0, p1) get a thin ring at radius + 2.
    expect(arcs.filter((a) => a.r === radius + 2)).to.have.length(2);

    renderer.destroy();
  });

  it('draws no emphasis when headColorIndex is null', () => {
    const renderer = makeRenderer();
    renderer.setTheme({ laneColors: ['#ff0000', '#00ff00'] });
    const internals = renderer as unknown as HeadTestInternals;
    const { strokes, arcs } = spyCanvas(internals);

    renderer.setHeadColorIndex(null);
    const fixture = makeHeadFixture();
    renderer.render({
      nodes: fixture.nodes,
      edges: fixture.edges,
      range: { startRow: 0, endRow: 2, startLane: 0, endLane: 1 },
      offsetX: 20,
      scrollLeft: 0,
      offsetY: 20,
      refsByCommit: {},
      authorEmails: {},
      maxLane: 1,
    });

    const radius = renderer.getNodeRadius('c0');
    expect(strokes.filter((s) => s.width === 3)).to.have.length(0);
    expect(arcs.filter((a) => a.r === radius + 2)).to.have.length(0);

    renderer.destroy();
  });
});

describe('CanvasRenderer hover lane focus', () => {
  type FocusTestInternals = {
    ctx: CanvasRenderingContext2D;
  };

  function makeFocusFixture() {
    // 3 nodes / 2 edges: c0 and p1 on lane 0 (colorIndex 0), p2 on lane 1
    // (colorIndex 1). p1 has unloaded parents, so a fading stub is drawn for
    // it too — stubs must follow the focus dimming as well.
    const mkCommit = (oid: string, parents: string[]) => ({
      oid,
      parentIds: parents,
      timestamp: 1,
      message: 'msg',
      author: 'a',
    });
    const mkNode = (
      oid: string,
      row: number,
      lane: number,
      colorIndex: number,
      parents: string[],
      hasMissingParents = false,
    ) => ({
      oid,
      row,
      lane,
      commit: mkCommit(oid, parents),
      childLanes: [],
      parentLanes: [],
      colorIndex,
      hasMissingParents,
    });
    return {
      nodes: [
        mkNode('c0', 0, 0, 0, ['p1']),
        mkNode('p1', 1, 0, 0, ['p2'], true),
        mkNode('p2', 2, 1, 1, ['root']),
      ],
      edges: [
        {
          fromOid: 'p1', toOid: 'c0', fromRow: 1, toRow: 0,
          fromLane: 0, toLane: 0, isMerge: false, colorIndex: 0,
        },
        {
          fromOid: 'p2', toOid: 'p1', fromRow: 2, toRow: 1,
          fromLane: 1, toLane: 0, isMerge: false, colorIndex: 1,
        },
      ],
    };
  }

  /** Record the globalAlpha and style of every fill/stroke call. */
  function spyAlpha(internals: FocusTestInternals) {
    const calls: Array<{ kind: 'fill' | 'stroke'; alpha: number; style: string }> = [];

    const originalFill = internals.ctx.fill.bind(internals.ctx);
    internals.ctx.fill = () => {
      calls.push({
        kind: 'fill',
        alpha: internals.ctx.globalAlpha,
        style: String(internals.ctx.fillStyle),
      });
      originalFill();
    };
    const originalStroke = internals.ctx.stroke.bind(internals.ctx);
    internals.ctx.stroke = () => {
      calls.push({
        kind: 'stroke',
        alpha: internals.ctx.globalAlpha,
        style: String(internals.ctx.strokeStyle),
      });
      originalStroke();
    };

    return { calls };
  }

  function renderFixture(renderer: CanvasRenderer): void {
    const fixture = makeFocusFixture();
    renderer.render({
      nodes: fixture.nodes,
      edges: fixture.edges,
      range: { startRow: 0, endRow: 2, startLane: 0, endLane: 1 },
      offsetX: 20,
      scrollLeft: 0,
      offsetY: 20,
      refsByCommit: {},
      authorEmails: {},
      maxLane: 1,
    });
  }

  it('dims edges, nodes and stubs outside the focused lane to alpha 0.25', () => {
    const renderer = makeRenderer();
    renderer.setTheme({ laneColors: ['#ff0000', '#00ff00'] });
    const internals = renderer as unknown as FocusTestInternals;
    const { calls } = spyAlpha(internals);

    renderer.setFocusColorIndex(1);
    renderFixture(renderer);

    // Edge p1->c0 (colorIndex 0 -> #ff0000) is dimmed...
    expect(
      calls.filter((c) => c.kind === 'stroke' && c.style === '#ff0000').map((c) => c.alpha),
    ).to.deep.equal([0.25]);
    // ...while the focused edge (colorIndex 1 -> #00ff00) stays opaque.
    expect(
      calls.filter((c) => c.kind === 'stroke' && c.style === '#00ff00').map((c) => c.alpha),
    ).to.deep.equal([1]);
    // Nodes c0/p1 (colorIndex 0) are dimmed fills...
    expect(
      calls.filter((c) => c.kind === 'fill' && c.style === '#ff0000').map((c) => c.alpha),
    ).to.deep.equal([0.25, 0.25]);
    // ...while node p2 (colorIndex 1) stays opaque.
    expect(
      calls.filter((c) => c.kind === 'fill' && c.style === '#00ff00').map((c) => c.alpha),
    ).to.deep.equal([1]);
    // The fading stub under p1 (colorIndex 0, gradient stroke) is dimmed too.
    const stubs = calls.filter((c) => c.kind === 'stroke' && c.style.startsWith('[object'));
    expect(stubs.map((c) => c.alpha)).to.deep.equal([0.25]);

    renderer.destroy();
  });

  it('keeps every graph shape fully opaque when focus is off', () => {
    const renderer = makeRenderer();
    renderer.setTheme({ laneColors: ['#ff0000', '#00ff00'] });
    const internals = renderer as unknown as FocusTestInternals;
    const { calls } = spyAlpha(internals);

    renderer.setFocusColorIndex(null);
    renderFixture(renderer);

    // Only branch-colored shapes and stub gradients — header text and the
    // column separator legitimately draw at other alphas.
    const branchCalls = calls.filter(
      (c) => c.style === '#ff0000' || c.style === '#00ff00' || c.style.startsWith('[object'),
    );
    expect(branchCalls.length, 'the fixture must draw branch shapes').to.be.greaterThan(0);
    expect(branchCalls.every((c) => c.alpha === 1)).to.be.true;

    renderer.destroy();
  });
});

describe('CanvasRenderer merge emphasis', () => {
  type MergeTestInternals = {
    ctx: CanvasRenderingContext2D;
  };

  const mkCommit = (oid: string, parents: string[], message = 'msg') => ({
    oid,
    parentIds: parents,
    timestamp: 1,
    message,
    author: 'a',
  });

  const mkNode = (
    oid: string,
    row: number,
    lane: number,
    colorIndex: number,
    parents: string[],
    message = 'msg',
  ) => ({
    oid,
    row,
    lane,
    commit: mkCommit(oid, parents, message),
    childLanes: [],
    parentLanes: [],
    colorIndex,
    hasMissingParents: false,
  });

  it('narrows merge edges and keeps the head-edge bump composable', () => {
    const renderer = makeRenderer();
    renderer.setTheme({ laneColors: ['#ff0000', '#00ff00'] });
    const internals = renderer as unknown as MergeTestInternals;

    const strokes: Array<{ lineWidth: number; dash: number[]; style: string }> = [];
    const originalStroke = internals.ctx.stroke.bind(internals.ctx);
    internals.ctx.stroke = () => {
      strokes.push({
        lineWidth: internals.ctx.lineWidth,
        dash: internals.ctx.getLineDash(),
        style: String(internals.ctx.strokeStyle),
      });
      originalStroke();
    };

    // config.lineWidth defaults to 1 (S4a), head lane = colorIndex 0:
    // 1. head + normal      -> max(1, 1-0) + 1 = 2
    // 2. head + merge       -> max(1, 1-1) + 1 = 2  (floor clamps the merge nib)
    // 3. non-head + normal  -> max(1, 1-0) + 0 = 1
    // 4. non-head + merge   -> max(1, 1-1) + 0 = 1
    renderer.setHeadColorIndex(0);
    renderer.render({
      nodes: [],
      edges: [
        {
          fromOid: 'p1', toOid: 'c0', fromRow: 1, toRow: 0,
          fromLane: 0, toLane: 0, isMerge: false, colorIndex: 0,
        },
        {
          fromOid: 'p2', toOid: 'c0', fromRow: 2, toRow: 0,
          fromLane: 1, toLane: 0, isMerge: true, colorIndex: 0,
        },
        {
          fromOid: 'q1', toOid: 'c1', fromRow: 1, toRow: 0,
          fromLane: 1, toLane: 1, isMerge: false, colorIndex: 1,
        },
        {
          fromOid: 'q2', toOid: 'c1', fromRow: 2, toRow: 0,
          fromLane: 0, toLane: 1, isMerge: true, colorIndex: 1,
        },
      ],
      range: { startRow: 0, endRow: 2, startLane: 0, endLane: 1 },
      offsetX: 20,
      scrollLeft: 0,
      offsetY: 20,
      refsByCommit: {},
      authorEmails: {},
      maxLane: 1,
    });

    // Only branch-colored strokes are edges (header/separator strokes use
    // theme colors), in edge order.
    const edgeStrokes = strokes.filter(
      (s) => s.style === '#ff0000' || s.style === '#00ff00',
    );
    expect(edgeStrokes.length, 'fixture sanity: all four edges drawn').to.equal(4);
    expect(edgeStrokes.map((s) => s.lineWidth)).to.deep.equal([2, 2, 1, 1]);
    expect(edgeStrokes.map((s) => s.dash)).to.deep.equal([[], [5, 4], [], [5, 4]]);
    renderer.destroy();
  });

  it('draws the merge outer ring and skips the head ring on merge nodes', () => {
    const renderer = makeRenderer();
    renderer.setTheme({ laneColors: ['#ff0000', '#00ff00'] });
    const internals = renderer as unknown as MergeTestInternals;

    const strokes: Array<{ alpha: number; lineWidth: number; style: string }> = [];
    const originalStroke = internals.ctx.stroke.bind(internals.ctx);
    internals.ctx.stroke = () => {
      strokes.push({
        alpha: internals.ctx.globalAlpha,
        lineWidth: internals.ctx.lineWidth,
        style: String(internals.ctx.strokeStyle),
      });
      originalStroke();
    };

    // A merge commit on the head lane: the merge ring wins, so the head ring
    // (alpha 0.5, lineWidth 1) must NOT be drawn on top of it.
    renderer.setHeadColorIndex(0);
    renderer.render({
      nodes: [mkNode('m0', 0, 0, 0, ['p1', 'p2'])],
      edges: [],
      range: { startRow: 0, endRow: 0, startLane: 0, endLane: 0 },
      offsetX: 20,
      scrollLeft: 0,
      offsetY: 20,
      refsByCommit: {},
      authorEmails: {},
      maxLane: 0,
    });

    // The hollow-circle body keeps its thick border...
    expect(
      strokes.some((s) => s.style === '#ff0000' && s.lineWidth === 2.5),
      'merge node keeps its thick-bordered circle',
    ).to.be.true;
    // ...and exactly one thin lane-colored outer ring, at alpha 0.9.
    const rings = strokes.filter((s) => s.style === '#ff0000' && s.lineWidth === 1);
    expect(rings.length, 'merge ring replaces the head ring on merge nodes').to.equal(1);
    expect(rings[0].alpha).to.equal(0.9);
    renderer.destroy();
  });

  it('draws a merge badge and shifts the merge message right by 16px', () => {
    // Wide canvas: the message column only renders when at least
    // MIN_MESSAGE_WIDTH (160px) remains after the graph/avatar/refs columns.
    const canvas = document.createElement('canvas');
    canvas.width = 800;
    canvas.height = 100;
    const renderer = new CanvasRenderer(canvas, {});
    renderer.setTheme({ laneColors: ['#ff0000', '#00ff00'] });
    const internals = renderer as unknown as MergeTestInternals;

    const texts: Array<{ text: string; x: number }> = [];
    const originalFillText = internals.ctx.fillText.bind(internals.ctx);
    internals.ctx.fillText = (text: string, x: number, y: number) => {
      texts.push({ text: String(text), x });
      originalFillText(text, x, y);
    };

    const badgeStrokes: number[] = [];
    const originalStroke = internals.ctx.stroke.bind(internals.ctx);
    internals.ctx.stroke = () => {
      if (internals.ctx.lineWidth === 1.5) {
        badgeStrokes.push(internals.ctx.globalAlpha);
      }
      originalStroke();
    };

    renderer.render({
      nodes: [
        mkNode('m0', 0, 0, 0, ['p1', 'p2'], 'merge msg'),
        mkNode('p1', 1, 1, 1, [], 'plain msg'),
      ],
      edges: [],
      range: { startRow: 0, endRow: 1, startLane: 0, endLane: 1 },
      offsetX: 20,
      scrollLeft: 0,
      offsetY: 20,
      refsByCommit: {},
      authorEmails: {},
      maxLane: 1,
    });

    const mergeText = texts.find((t) => t.text === 'merge msg');
    const plainText = texts.find((t) => t.text === 'plain msg');
    expect(mergeText, 'merge row message is drawn').to.not.be.undefined;
    expect(plainText, 'plain row message is drawn').to.not.be.undefined;
    expect(
      mergeText!.x - plainText!.x,
      'the merge message starts 16px right of the plain message',
    ).to.equal(16);
    // The badge symbol is the only thing drawn at lineWidth 1.5.
    expect(badgeStrokes.length, 'merge badge paths are drawn').to.be.greaterThan(0);
    renderer.destroy();
  });
});

describe('CanvasRenderer density tiers', () => {
  type DensityInternals = {
    ctx: CanvasRenderingContext2D;
    getRightColumnLayout(messageColumnX?: number): {
      timeColumnX: number | null;
      timeColumnWidth: number;
      statsColumnX: number | null;
      dateColumnX: number | null;
      authorColumnX: number | null;
      messageRightEdge: number;
    };
  };

  const OID = 'abc1234567890def1234567890def1234567890';

  // Wide canvas: the message column only renders when at least
  // MIN_MESSAGE_WIDTH (160px) remains after the text columns.
  function makeDensityRenderer(config: Record<string, unknown>): CanvasRenderer {
    const canvas = document.createElement('canvas');
    canvas.width = 900;
    canvas.height = 120;
    const renderer = new CanvasRenderer(canvas, config);
    renderer.setTheme({ laneColors: ['#ff0000', '#00ff00'] });
    return renderer;
  }

  const mkNode = (oid: string, row: number) => ({
    oid,
    row,
    lane: 0,
    commit: {
      oid,
      parentIds: [],
      timestamp: 1,
      message: `msg ${row}`,
      author: 'Alice Example',
    },
    childLanes: [],
    parentLanes: [],
    colorIndex: 0,
    hasMissingParents: false,
  });

  function renderOneRow(renderer: CanvasRenderer): void {
    renderer.render({
      nodes: [mkNode(OID, 0)],
      edges: [],
      range: { startRow: 0, endRow: 0, startLane: 0, endLane: 0 },
      offsetX: 20,
      scrollLeft: 0,
      offsetY: 20,
      refsByCommit: {},
      authorEmails: { [OID]: 'alice@example.com' },
      maxLane: 0,
    });
  }

  /** Record every fillText call (text + x). */
  function spyFillText(
    internals: DensityInternals,
  ): { texts: Array<{ text: string; x: number }> } {
    const texts: Array<{ text: string; x: number }> = [];
    const originalFillText = internals.ctx.fillText.bind(internals.ctx);
    internals.ctx.fillText = (text: string, x: number, y: number) => {
      texts.push({ text: String(text), x });
      originalFillText(text, x, y);
    };
    return { texts };
  }

  it('compact drops the CHANGES/TIME/AUTHOR headers, the avatar column and stats/time cells', () => {
    const renderer = makeDensityRenderer({
      density: 'compact',
      showAvatars: true,
      showAuthorColumn: true,
      showDateColumn: true,
    });
    const internals = renderer as unknown as DensityInternals;
    const { texts } = spyFillText(internals);

    renderOneRow(renderer);

    // The only text a compact row may draw: the two headers that stay, and
    // the message itself. Any CHANGES/TIME/AUTHOR/DATE header, avatar
    // initials ('AE') or stats/time cell text shows up as unexpected.
    const allowed = new Set(['GRAPH', 'COMMIT', 'msg 0']);
    const unexpected = texts.filter((t) => !allowed.has(t.text));
    expect(
      unexpected.map((t) => t.text),
      'compact renders nothing beyond GRAPH/COMMIT/message',
    ).to.deep.equal([]);
    renderer.destroy();
  });

  it('compact starts the COMMIT header left of the standard layout', () => {
    const compactRenderer = makeDensityRenderer({ density: 'compact' });
    const standardRenderer = makeDensityRenderer({ density: 'standard' });
    const compactInternals = compactRenderer as unknown as DensityInternals;
    const standardInternals = standardRenderer as unknown as DensityInternals;
    const compactSpy = spyFillText(compactInternals);
    const standardSpy = spyFillText(standardInternals);

    renderOneRow(compactRenderer);
    renderOneRow(standardRenderer);

    const compactCommitX = compactSpy.texts.find((t) => t.text === 'COMMIT')?.x;
    const standardCommitX = standardSpy.texts.find((t) => t.text === 'COMMIT')?.x;
    expect(compactCommitX, 'compact draws a COMMIT header').to.be.a('number');
    expect(standardCommitX, 'standard draws a COMMIT header').to.be.a('number');
    expect(
      compactCommitX!,
      'the avatar block is gone, so COMMIT moves left',
    ).to.be.lessThan(standardCommitX!);
    compactRenderer.destroy();
    standardRenderer.destroy();
  });

  it('rich adds the SHA column and forces the author column on', () => {
    const renderer = makeDensityRenderer({
      density: 'rich',
      showAuthorColumn: false,
    });
    const internals = renderer as unknown as DensityInternals;
    const { texts } = spyFillText(internals);

    renderOneRow(renderer);

    // Header gains SHA...
    expect(texts.some((t) => t.text === 'SHA'), 'rich header has SHA').to.be.true;
    // ...rows show the 7-char oid...
    expect(
      texts.some((t) => t.text === OID.slice(0, 7)),
      'rich rows show the short oid',
    ).to.be.true;
    // ...and the author column is forced on despite the user switch being off.
    expect(
      texts.some((t) => t.text.startsWith('Alice')),
      'rich draws the author even with showAuthorColumn off',
    ).to.be.true;

    const layout = internals.getRightColumnLayout(300);
    expect(layout.authorColumnX, 'rich forces authorColumnX').to.not.be.null;
    expect(layout.timeColumnX, 'rich keeps the time column').to.not.be.null;
    expect(layout.statsColumnX, 'rich keeps the stats column').to.not.be.null;
    renderer.destroy();
  });

  it('standard keeps every right column and honors the author switch', () => {
    const renderer = makeDensityRenderer({});
    const internals = renderer as unknown as DensityInternals;

    const layout = internals.getRightColumnLayout(500);
    expect(layout.timeColumnX, 'standard keeps time').to.not.be.null;
    expect(layout.statsColumnX, 'standard keeps stats').to.not.be.null;
    expect(
      layout.authorColumnX,
      'standard respects showAuthorColumn: false',
    ).to.be.null;
    renderer.destroy();
  });
});

describe('CanvasRenderer avatar cache', () => {
  it('does not start avatar loads when fetchAvatars is false', () => {
    const renderer = makeRenderer({ fetchAvatars: false });
    const internals = renderer as unknown as RendererInternals;

    internals.loadAvatar('someone@example.com');
    expect(internals.avatarLoadingSet.size).to.equal(0);
    expect(internals.pendingAvatarImages.size, 'no Image() request created').to.equal(0);
    renderer.destroy();
  });

  it('defaults to NOT fetching when no policy is supplied', () => {
    // Default-deny: a renderer built without an explicit decision must not
    // reach out to gravatar.com.
    const renderer = makeRenderer();
    const internals = renderer as unknown as RendererInternals;

    internals.loadAvatar('someone@example.com');
    expect(internals.pendingAvatarImages.size).to.equal(0);
    expect(internals.avatarLoadingSet.size).to.equal(0);
    renderer.destroy();
  });

  it('creates exactly one Image request per author when fetching is allowed', () => {
    const renderer = makeRenderer({ fetchAvatars: true });
    const internals = renderer as unknown as RendererInternals;

    internals.loadAvatar('someone@example.com');
    internals.loadAvatar('someone@example.com');

    expect(internals.pendingAvatarImages.size).to.equal(1);
    expect(internals.avatarLoadingSet.has('someone@example.com')).to.be.true;
    renderer.destroy();
  });

  it('stops loads and aborts in-flight requests when fetching is turned off', () => {
    // Switching Offline Mode on mid-session must stop the requests already on
    // the wire, not just the next ones.
    const renderer = makeRenderer({ fetchAvatars: true });
    const internals = renderer as unknown as RendererInternals;

    internals.loadAvatar('someone@example.com');
    const inFlight = [...internals.pendingAvatarImages][0];
    expect(inFlight, 'a request was started').to.not.be.undefined;

    renderer.setConfig({ fetchAvatars: false });

    expect(internals.pendingAvatarImages.size, 'in-flight requests aborted').to.equal(0);
    expect(internals.avatarLoadingSet.size).to.equal(0);
    expect(inFlight.onload, 'callbacks released').to.equal(null);

    // And no new request starts afterwards
    internals.loadAvatar('another@example.com');
    expect(internals.pendingAvatarImages.size).to.equal(0);
    renderer.destroy();
  });

  it('keeps in-flight requests when an unrelated config change lands', () => {
    const renderer = makeRenderer({ fetchAvatars: true });
    const internals = renderer as unknown as RendererInternals;

    internals.loadAvatar('someone@example.com');
    renderer.setConfig({ scaleNodesByCommitSize: false });

    expect(internals.pendingAvatarImages.size).to.equal(1);
    renderer.destroy();
  });

  it('does not retry a recently failed avatar load', () => {
    const renderer = makeRenderer({ fetchAvatars: true });
    const internals = renderer as unknown as RendererInternals;

    internals.failedAvatars.set('someone@example.com', Date.now());
    internals.loadAvatar('someone@example.com');
    expect(internals.avatarLoadingSet.size).to.equal(0);
    renderer.destroy();
  });

  it('retries a failed avatar load after the retry window has passed', () => {
    const renderer = makeRenderer({ fetchAvatars: true });
    const internals = renderer as unknown as RendererInternals;

    // Failure recorded 10 minutes ago — outside the 5-minute retry window
    internals.failedAvatars.set('someone@example.com', Date.now() - 10 * 60 * 1000);
    internals.loadAvatar('someone@example.com');
    expect(internals.avatarLoadingSet.has('someone@example.com')).to.be.true;
    renderer.destroy();
  });

  it('refreshes LRU position when a cached avatar is read', () => {
    const renderer = makeRenderer();
    const internals = renderer as unknown as RendererInternals;

    internals.avatarCache.set('first@example.com', new Image());
    internals.avatarCache.set('second@example.com', new Image());

    // Reading the oldest entry moves it to the most-recent end
    internals.getCachedAvatar('first@example.com');
    const keys = [...internals.avatarCache.keys()];
    expect(keys).to.deep.equal(['second@example.com', 'first@example.com']);
    renderer.destroy();
  });

  it('bounds the failed-avatar map when loads keep failing', () => {
    const renderer = makeRenderer({ fetchAvatars: true });
    const internals = renderer as unknown as RendererInternals & {
      pendingAvatarImages: Set<HTMLImageElement>;
    };

    // Simulate a long offline session with many distinct failed authors
    for (let i = 0; i < 500; i++) {
      internals.failedAvatars.set(`author${i}@example.com`, Date.now());
    }

    // The next failure must evict rather than grow unbounded
    internals.loadAvatar('one-more@example.com');
    const img = [...internals.pendingAvatarImages][0];
    expect(img).to.not.be.undefined;
    img.onerror?.(new Event('error'));

    expect(internals.failedAvatars.size).to.be.at.most(500);
    expect(internals.failedAvatars.has('one-more@example.com')).to.be.true;
    renderer.destroy();
  });

  it('returns undefined for uncached avatars without touching the cache', () => {
    const renderer = makeRenderer();
    const internals = renderer as unknown as RendererInternals;

    expect(internals.getCachedAvatar('missing@example.com')).to.be.undefined;
    expect(internals.avatarCache.size).to.equal(0);
    renderer.destroy();
  });
});

describe('CanvasRenderer commit-size node scaling', () => {
  type NodeRadiusInternals = { getNodeRadius(oid: string): number };

  // A fresh Map per test: CanvasRenderer.destroy() clears the Map it was
  // handed, so a shared instance would silently empty out between tests.
  const bigStats = () =>
    new Map([['a', { additions: 5000, deletions: 5000, filesChanged: 20 }]]);

  it('scales the node radius by change volume by default', () => {
    const renderer = makeRenderer({ nodeRadius: 6, minNodeRadius: 5, maxNodeRadius: 10 });
    renderer.setCommitStats(bigStats());
    const internals = renderer as unknown as NodeRadiusInternals;

    expect(internals.getNodeRadius('a')).to.be.greaterThan(6);
    renderer.destroy();
  });

  it('uses the configured node radius when scaleNodesByCommitSize is false', () => {
    const renderer = makeRenderer({
      nodeRadius: 6,
      minNodeRadius: 5,
      maxNodeRadius: 10,
      scaleNodesByCommitSize: false,
    });
    renderer.setCommitStats(bigStats());
    const internals = renderer as unknown as NodeRadiusInternals;

    expect(internals.getNodeRadius('a')).to.equal(6);
    renderer.destroy();
  });

  it('falls back to the configured radius for commits with no stats', () => {
    const renderer = makeRenderer({
      nodeRadius: 6,
      minNodeRadius: 5,
      maxNodeRadius: 10,
      scaleNodesByCommitSize: false,
    });
    renderer.setCommitStats(new Map());
    const internals = renderer as unknown as NodeRadiusInternals;

    expect(internals.getNodeRadius('missing')).to.equal(6);
    renderer.destroy();
  });
});

describe('CanvasRenderer graph column', () => {
  const LANE = 16;
  const PADDING = 20;

  function makeWideRenderer(
    canvasWidth: number,
    config: Record<string, unknown> = {}
  ): CanvasRenderer {
    const canvas = document.createElement('canvas');
    canvas.width = canvasWidth;
    canvas.height = 300;
    return new CanvasRenderer(canvas, { laneWidth: LANE, ...config });
  }

  it('hugs the lanes of a narrow graph', () => {
    const renderer = makeWideRenderer(1200);
    const column = renderer.getGraphColumnLayout(2, PADDING);

    expect(column.width).to.equal(3 * LANE);
    expect(column.maxScrollLeft).to.equal(0);
    renderer.destroy();
  });

  it('caps a wide graph at a share of the canvas by default', () => {
    const renderer = makeWideRenderer(1200);
    const column = renderer.getGraphColumnLayout(99, PADDING);

    expect(column.fullLaneWidth).to.equal(100 * LANE);
    expect(column.width).to.equal(Math.round(1200 * 0.35));
    expect(column.maxScrollLeft).to.equal(100 * LANE - column.width);
    renderer.destroy();
  });

  it('honours a user-chosen column width', () => {
    const renderer = makeWideRenderer(1200, { graphColumnWidth: 200 });
    const column = renderer.getGraphColumnLayout(99, PADDING);

    expect(column.width).to.equal(200);
    renderer.destroy();
  });

  it('never lets the column squeeze the message below its minimum width', () => {
    const renderer = makeWideRenderer(700, { graphColumnWidth: 2000 });
    const column = renderer.getGraphColumnLayout(99, PADDING);
    const bounds = renderer.getColumnBoundaries(99, PADDING);
    const internals = renderer as unknown as {
      getRightColumnLayout(messageColumnX?: number): { messageRightEdge: number };
    };
    // Message starts after avatar (20 + 22 + 8), refs (200) and gap (12)
    const messageColumnX = bounds.refsEnd + 12;
    const { messageRightEdge } = internals.getRightColumnLayout(messageColumnX);

    expect(column.width).to.be.lessThan(2000);
    expect(bounds.graphEnd).to.equal(column.right);
    expect(messageRightEdge - messageColumnX).to.be.at.least(160);
    renderer.destroy();
  });

  it('anchors the resize handles to the capped column, not the lane count', () => {
    const renderer = makeWideRenderer(1200);
    const bounds = renderer.getColumnBoundaries(99, PADDING);
    const column = renderer.getGraphColumnLayout(99, PADDING);

    expect(bounds.graphEnd).to.equal(column.right);
    expect(bounds.refsEnd).to.equal(column.right + 20 + 22 + 8 + 200);
    expect(bounds.refsEnd).to.be.lessThan(bounds.statsStart!);
    expect(bounds.statsStart).to.be.lessThan(1200);
    renderer.destroy();
  });

  function makeNode(oid: string, row: number, lane: number) {
    return {
      oid,
      row,
      lane,
      commit: { oid, parentIds: [], timestamp: 1, message: 'msg', author: 'a' },
      childLanes: [],
      parentLanes: [],
      colorIndex: 0,
      hasMissingParents: false,
    };
  }

  function renderWide(
    renderer: CanvasRenderer,
    scrollLeft: number,
    nodes = [makeNode('main', 0, 0), makeNode('far', 1, 99)]
  ): number[] {
    const internals = renderer as unknown as { ctx: CanvasRenderingContext2D };
    const arcXs: number[] = [];
    const originalArc = internals.ctx.arc.bind(internals.ctx);
    internals.ctx.arc = (x: number, ...rest: [number, number, number, number, boolean?]) => {
      arcXs.push(x);
      originalArc(x, ...rest);
    };

    renderer.markDirty();
    renderer.render({
      nodes,
      edges: [],
      range: { startRow: 0, endRow: 1, startLane: 0, endLane: 99 },
      offsetX: PADDING,
      scrollLeft,
      offsetY: PADDING,
      refsByCommit: {},
      authorEmails: {},
      maxLane: 99,
    });
    internals.ctx.arc = originalArc;
    return arcXs;
  }

  it('draws lane 0 against the column edge at the home position', () => {
    const renderer = makeWideRenderer(1200, { graphColumnWidth: 200 });
    const column = renderer.getGraphColumnLayout(99, PADDING);

    const arcXs = renderWide(renderer, column.maxScrollLeft);

    // Node circles (plus the avatar circle in the text column) are drawn
    // with arc(); the mainline node sits half a lane inside the right edge
    expect(arcXs).to.include(column.right - LANE / 2);
    renderer.destroy();
  });

  it('reveals the far lane when scrolled fully left', () => {
    const renderer = makeWideRenderer(1200, { graphColumnWidth: 200 });
    const column = renderer.getGraphColumnLayout(99, PADDING);

    const arcXs = renderWide(renderer, 0);

    expect(arcXs).to.include(column.left + LANE / 2);
    renderer.destroy();
  });

  it('clamps an out-of-range scroll to the home position', () => {
    const renderer = makeWideRenderer(1200, { graphColumnWidth: 200 });
    const column = renderer.getGraphColumnLayout(99, PADDING);

    const arcXs = renderWide(renderer, 99999);

    expect(arcXs).to.include(column.right - LANE / 2);
    renderer.destroy();
  });

  it('clips lane drawing to the column when lanes overflow it', () => {
    const renderer = makeWideRenderer(1200, { graphColumnWidth: 200 });
    const column = renderer.getGraphColumnLayout(99, PADDING);
    const internals = renderer as unknown as { ctx: CanvasRenderingContext2D };

    const clipRects: Array<[number, number, number, number]> = [];
    const originalRect = internals.ctx.rect.bind(internals.ctx);
    internals.ctx.rect = (x: number, y: number, w: number, h: number) => {
      clipRects.push([x, y, w, h]);
      originalRect(x, y, w, h);
    };
    renderWide(renderer, column.maxScrollLeft);
    internals.ctx.rect = originalRect;

    const columnClip = clipRects.find(([x]) => x === column.left);
    expect(columnClip, 'a clip rect starting at the column edge').to.not.be.undefined;
    // Wide enough for the column plus the overhang of a node on lane 0
    expect(columnClip![2]).to.equal(column.width + 10);
    renderer.destroy();
  });

  it('does not clip when every lane fits', () => {
    const renderer = makeWideRenderer(1200);
    const internals = renderer as unknown as { ctx: CanvasRenderingContext2D };

    const clipRects: number[] = [];
    const originalRect = internals.ctx.rect.bind(internals.ctx);
    internals.ctx.rect = (x: number, y: number, w: number, h: number) => {
      clipRects.push(x);
      originalRect(x, y, w, h);
    };
    renderer.markDirty();
    renderer.render({
      nodes: [makeNode('main', 0, 0)],
      edges: [],
      range: { startRow: 0, endRow: 0, startLane: 0, endLane: 0 },
      offsetX: PADDING,
      scrollLeft: 0,
      offsetY: PADDING,
      refsByCommit: {},
      authorEmails: {},
      maxLane: 0,
    });
    internals.ctx.rect = originalRect;

    // Only the header clip (which starts at x = 0)
    expect(clipRects.every((x) => x === 0)).to.be.true;
    renderer.destroy();
  });

  it('places the text columns after the capped column at any scroll', () => {
    const renderer = makeWideRenderer(1200, { graphColumnWidth: 200 });
    const column = renderer.getGraphColumnLayout(99, PADDING);
    const internals = renderer as unknown as { ctx: CanvasRenderingContext2D };

    for (const scrollLeft of [0, column.maxScrollLeft / 2, column.maxScrollLeft]) {
      const textXs: number[] = [];
      const originalFillText = internals.ctx.fillText.bind(internals.ctx);
      internals.ctx.fillText = (text: string, x: number, y: number, maxWidth?: number) => {
        if (text === 'msg') textXs.push(x);
        originalFillText(text, x, y, maxWidth);
      };
      renderWide(renderer, scrollLeft);
      internals.ctx.fillText = originalFillText;

      const expectedMessageX = column.right + 20 + 22 + 8 + 200 + 12;
      expect(textXs, `scrollLeft ${scrollLeft}`).to.deep.equal([
        expectedMessageX,
        expectedMessageX,
      ]);
    }
    renderer.destroy();
  });

  it('shows a "more" hint for the lanes hidden beyond the column', () => {
    const renderer = makeWideRenderer(1200, { graphColumnWidth: 320 });
    const column = renderer.getGraphColumnLayout(99, PADDING);
    const internals = renderer as unknown as { ctx: CanvasRenderingContext2D };

    const texts: string[] = [];
    const originalFillText = internals.ctx.fillText.bind(internals.ctx);
    internals.ctx.fillText = (text: string, x: number, y: number, maxWidth?: number) => {
      texts.push(text);
      originalFillText(text, x, y, maxWidth);
    };
    renderWide(renderer, column.maxScrollLeft);

    const hiddenLeft = (column.fullLaneWidth - column.width) / LANE;
    expect(texts).to.include(`◂ ${hiddenLeft} more`);
    expect(texts.some((t) => t.endsWith('more ▸'))).to.be.false;

    texts.length = 0;
    renderWide(renderer, 0);
    expect(texts).to.include(`${hiddenLeft} more ▸`);
    expect(texts.some((t) => t.startsWith('◂'))).to.be.false;
    internals.ctx.fillText = originalFillText;
    renderer.destroy();
  });

  it('shows no hint when every lane fits', () => {
    const renderer = makeWideRenderer(1200);
    const internals = renderer as unknown as { ctx: CanvasRenderingContext2D };

    const texts: string[] = [];
    const originalFillText = internals.ctx.fillText.bind(internals.ctx);
    internals.ctx.fillText = (text: string, x: number, y: number, maxWidth?: number) => {
      texts.push(text);
      originalFillText(text, x, y, maxWidth);
    };
    renderer.markDirty();
    renderer.render({
      nodes: [makeNode('main', 0, 0)],
      edges: [],
      range: { startRow: 0, endRow: 0, startLane: 0, endLane: 0 },
      offsetX: PADDING,
      scrollLeft: 0,
      offsetY: PADDING,
      refsByCommit: {},
      authorEmails: {},
      maxLane: 0,
    });
    internals.ctx.fillText = originalFillText;

    expect(texts.some((t) => t.includes('more'))).to.be.false;
    renderer.destroy();
  });
});
