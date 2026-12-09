/**
 * Hover lane focus (S3a Task 3): with the pointer over the graph column, the
 * lane under the cursor keeps full opacity while every other lane's shapes
 * are dimmed. Moving off the column — or off the canvas — clears the focus,
 * and node selection / the context menu keep working while a lane is focused.
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
type MockInvoke = (command: string, args?: unknown) => Promise<unknown>;

let cbId = 0;
let mockInvoke: MockInvoke = () => Promise.resolve(null);

(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: unknown) => mockInvoke(command, args),
  transformCallback: () => cbId++,
};

// ── Imports (after Tauri mock) ─────────────────────────────────────────────
import { expect, fixture, html } from '@open-wc/testing';
import type { Commit, RefsByCommit } from '../../../types/git.types.ts';
import '../gn-graph-canvas.ts';
import type { GnGraphCanvas } from '../gn-graph-canvas.ts';
import { CanvasRenderer } from '../../../graph/canvas-renderer.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */

const REPO_PATH = '/test/repo/hover-focus';

function makeCommit(oid: string, parents: string[]): Commit {
  return {
    oid,
    shortId: oid.substring(0, 7),
    message: `Commit ${oid.substring(0, 7)}`,
    summary: `Commit ${oid.substring(0, 7)}`,
    body: '',
    author: { name: 'Test Author', email: 'test@example.com', timestamp: 1700000000 },
    committer: { name: 'Test Author', email: 'test@example.com', timestamp: 1700000000 },
    parentIds: parents,
    timestamp: 1700000000,
  };
}

// Divergent history: M merges X and Y. Y is the off-mainline parent, so it
// starts its own branch line (its own colorIndex) while M/X/R stay on the
// mainline (colorIndex 0) — the fixture needs two lanes to tell "focus the
// lane under the cursor" apart from "always focus lane 0".
const commitR = makeCommit('aaa1111111111111111111111111111111111111111', []);
const commitX = makeCommit('bbb2222222222222222222222222222222222222222', [commitR.oid]);
const commitY = makeCommit('ccc3333333333333333333333333333333333333333', [commitR.oid]);
const commitM = makeCommit(
  'ddd4444444444444444444444444444444444444444',
  [commitX.oid, commitY.oid],
);

const commits: Commit[] = [commitM, commitX, commitY, commitR];

const refs: RefsByCommit = {
  [commitM.oid]: [
    { name: 'refs/heads/main', shorthand: 'main', refType: 'localBranch', isHead: true },
  ],
};

mockInvoke = async (command: string, args?: unknown) => {
  switch (command) {
    case 'get_commit_history': {
      const typedArgs = args as { skip?: number } | undefined;
      if (typedArgs?.skip && typedArgs.skip > 0) return [];
      return commits;
    }
    case 'get_commit_total':
      return commits.length;
    case 'get_refs_by_commit':
      return refs;
    case 'detect_github_repo':
      return null;
    case 'get_commits_stats':
    case 'get_commits_signatures':
    case 'search_commits':
      return [];
    default:
      return null;
  }
};

interface HitTestResultLike {
  type: string;
  node?: any;
  distance: number;
}

async function mountCanvas() {
  const el = await fixture<GnGraphCanvas>(
    html`<gn-graph-canvas .repositoryPath=${REPO_PATH} .commitCount=${100}></gn-graph-canvas>`
  );
  await el.updateComplete;

  // firstUpdated() creates the renderer and attaches the listeners
  // asynchronously, and the layout lands after get_commit_history resolves —
  // poll until both exist.
  const deadline = Date.now() + 4000;
  while (!(el as any).renderer || (el as any).sortedNodesByRow.length < commits.length) {
    if (Date.now() > deadline) throw new Error('graph never finished laying out');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  await el.updateComplete;

  // Never report a ref label under the cursor — this suite is about commits.
  (el as any).renderer.getRefLabelAtPoint = () => null;

  const canvas = el.shadowRoot!.querySelector('canvas');
  expect(canvas, 'the canvas must be rendered').to.not.be.null;

  // Stub hitTest so node hits are deterministic; the graph column geometry
  // stays real, so inside/outside-column dispatch coordinates are honest.
  let hit: HitTestResultLike = { type: 'none', distance: Infinity };
  (el as any).hitTest = (): HitTestResultLike => hit;

  const setHitOid = (oid: string | null): void => {
    if (oid === null) {
      hit = { type: 'none', distance: Infinity };
    } else {
      const node = (el as any).sortedNodesByRow.find((n: any) => n.oid === oid);
      expect(node, `fixture must contain node ${oid}`).to.not.be.undefined;
      hit = { type: 'node', node, distance: 0 };
    }
  };

  const column = (el as any).getGraphColumn() as { left: number; right: number } | null;
  expect(column, 'the graph column must exist after layout').to.not.be.null;
  const rect = canvas!.getBoundingClientRect();
  const insideX = rect.left + (column!.left + column!.right) / 2;
  const outsideX = rect.left + column!.right + 80; // message text area
  const rowY = rect.top + 38; // below the 28px header

  const dispatch = async (type: string, clientX: number): Promise<void> => {
    canvas!.dispatchEvent(
      new MouseEvent(type, { clientX, clientY: rowY, bubbles: true })
    );
    await el.updateComplete;
  };

  return { el, setHitOid, dispatch, insideX, outsideX };
}

describe('gn-graph-canvas hover lane focus', () => {
  let focusCalls: Array<number | null>;
  let originalSetFocusColorIndex: CanvasRenderer['setFocusColorIndex'];

  beforeEach(() => {
    focusCalls = [];
    originalSetFocusColorIndex = CanvasRenderer.prototype.setFocusColorIndex;
    CanvasRenderer.prototype.setFocusColorIndex = function (
      this: CanvasRenderer,
      index: number | null,
    ) {
      focusCalls.push(index);
      originalSetFocusColorIndex.call(this, index);
    };
  });

  afterEach(() => {
    CanvasRenderer.prototype.setFocusColorIndex = originalSetFocusColorIndex;
  });

  it('focuses the lane of the node under the cursor inside the column', async () => {
    const h = await mountCanvas();

    const layout = (h.el as any).layout as { nodes: Map<string, { colorIndex: number }> };
    const yColor = layout.nodes.get(commitY.oid)!.colorIndex;
    const mColor = layout.nodes.get(commitM.oid)!.colorIndex;
    expect(yColor, 'fixture sanity: Y must be on its own branch line').to.not.equal(mColor);

    h.setHitOid(commitY.oid);
    await h.dispatch('mousemove', h.insideX);
    expect(focusCalls, 'hovering Y must focus Y lane').to.include(yColor);

    h.setHitOid(commitM.oid);
    await h.dispatch('mousemove', h.insideX);
    expect(focusCalls, 'hovering M must focus M lane').to.include(mColor);
  });

  it('clears focus when the pointer leaves the column, even over a node', async () => {
    const h = await mountCanvas();

    h.setHitOid(commitY.oid);
    await h.dispatch('mousemove', h.insideX);

    // Still hitting a node, but outside the graph column (message area).
    h.setHitOid(commitM.oid);
    await h.dispatch('mousemove', h.outsideX);
    expect(focusCalls[focusCalls.length - 1], 'leaving the column must clear focus').to.equal(null);
  });

  it('clears focus on mouseleave', async () => {
    const h = await mountCanvas();

    h.setHitOid(commitY.oid);
    await h.dispatch('mousemove', h.insideX);
    await h.dispatch('mouseleave', h.insideX);

    expect(focusCalls[focusCalls.length - 1], 'mouseleave must clear focus').to.equal(null);
  });

  it('keeps the context menu working while a lane is focused', async () => {
    const h = await mountCanvas();

    h.setHitOid(commitY.oid);
    await h.dispatch('mousemove', h.insideX);
    expect(focusCalls.length, 'precondition: a lane must be focused').to.be.greaterThan(0);

    const menus: CustomEvent[] = [];
    h.el.addEventListener('commit-context-menu', (e) => menus.push(e as CustomEvent));

    await h.dispatch('contextmenu', h.insideX);
    expect(menus.length, 'right-click must still open the commit menu').to.equal(1);
    expect((menus[0].detail as { commit: Commit }).commit.oid).to.equal(commitY.oid);
  });
});
/* eslint-enable @typescript-eslint/no-explicit-any */