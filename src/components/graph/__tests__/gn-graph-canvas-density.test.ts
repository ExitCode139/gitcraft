/**
 * Density switcher (S3a Task 6): the toolbar density menu drives the row
 * height (compact 18 / standard 22 / rich 32 at zoom 1), persists under
 * `gitcraft-graph-density`, reconfigures the scroll + hit subsystems with an
 * anchored viewport, and forces the author column on in rich density without
 * touching the user's Author switch.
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
import type { Commit } from '../../../types/git.types.ts';
import '../gn-graph-canvas.ts';
import type { GnGraphCanvas } from '../gn-graph-canvas.ts';
import { CanvasRenderer } from '../../../graph/canvas-renderer.ts';
import { VirtualScrollManager } from '../../../graph/virtual-scroll.ts';
import { GRAPH_DENSITY_STORAGE_KEY } from '../../../graph/graph-density.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */

const REPO_PATH = '/test/repo/density';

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

// 100 linear commits: enough rows for the scroll-anchoring test to have a
// non-zero scroll range at both 22px and 32px row heights.
const commits: Commit[] = [];
for (let i = 0; i < 100; i++) {
  const oid = `oid${String(i).padStart(37, '0')}`;
  commits.push(makeCommit(oid, i > 0 ? [commits[i - 1].oid] : []));
}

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
      return {};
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

const OPTIONAL_COLUMNS_KEY = 'gitcraft-graph-optional-columns';

async function mountCanvas(): Promise<GnGraphCanvas> {
  const el = await fixture<GnGraphCanvas>(
    html`<gn-graph-canvas .repositoryPath=${REPO_PATH} .commitCount=${100}></gn-graph-canvas>`
  );
  await el.updateComplete;
  const deadline = Date.now() + 4000;
  while (!(el as any).renderer || (el as any).sortedNodesByRow.length < commits.length) {
    if (Date.now() > deadline) throw new Error('graph never finished laying out');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  await el.updateComplete;
  return el;
}

describe('gn-graph-canvas density switcher', () => {
  let originalRendererSetConfig: typeof CanvasRenderer.prototype.setConfig;
  let originalVirtualSetConfig: typeof VirtualScrollManager.prototype.setConfig;

  beforeEach(() => {
    localStorage.removeItem(GRAPH_DENSITY_STORAGE_KEY);
    localStorage.removeItem('gitcraft-graph-zoom');
    localStorage.removeItem(OPTIONAL_COLUMNS_KEY);
    // Record every renderer / virtualScroll reconfiguration
    originalRendererSetConfig = CanvasRenderer.prototype.setConfig;
    originalVirtualSetConfig = VirtualScrollManager.prototype.setConfig;
    (CanvasRenderer as any).__densityCalls = [];
    (VirtualScrollManager as any).__densityCalls = [];
    CanvasRenderer.prototype.setConfig = function (this: CanvasRenderer, cfg: any) {
      ((CanvasRenderer as any).__densityCalls as any[]).push({ ...cfg });
      return originalRendererSetConfig.call(this, cfg);
    };
    VirtualScrollManager.prototype.setConfig = function (this: VirtualScrollManager, cfg: any) {
      ((VirtualScrollManager as any).__densityCalls as any[]).push({ ...cfg });
      return originalVirtualSetConfig.call(this, cfg);
    };
  });

  afterEach(() => {
    CanvasRenderer.prototype.setConfig = originalRendererSetConfig;
    VirtualScrollManager.prototype.setConfig = originalVirtualSetConfig;
  });

  const rowHeightOf = (el: GnGraphCanvas): number => (el as any).ROW_HEIGHT as number;

  describe('initial load', () => {
    it('defaults to the standard 22px row when no tier is stored', async () => {
      const el = await mountCanvas();
      expect(rowHeightOf(el)).to.equal(22);
    });

    it('applies a stored rich tier at construction', async () => {
      localStorage.setItem(GRAPH_DENSITY_STORAGE_KEY, 'rich');
      const el = await mountCanvas();
      expect(rowHeightOf(el)).to.equal(32);
    });

    it('falls back to standard and still renders on a corrupt stored value', async () => {
      localStorage.setItem(GRAPH_DENSITY_STORAGE_KEY, 'huge');
      const el = await mountCanvas();
      expect(rowHeightOf(el)).to.equal(22);
      expect((el as any).sortedNodesByRow.length).to.equal(commits.length);
    });
  });

  describe('setDensity', () => {
    it('persists the tier and reconfigures scroll + renderer metrics', async () => {
      const el = await mountCanvas();
      (CanvasRenderer as any).__densityCalls.length = 0;
      (VirtualScrollManager as any).__densityCalls.length = 0;

      el.setDensity('compact');
      await el.updateComplete;

      expect(
        localStorage.getItem(GRAPH_DENSITY_STORAGE_KEY),
        'the tier is persisted',
      ).to.equal('compact');
      expect(rowHeightOf(el)).to.equal(18);
      expect(
        (CanvasRenderer as any).__densityCalls.some(
          (c: any) => c.rowHeight === 18 && c.density === 'compact',
        ),
        'renderer receives the new rowHeight and density',
      ).to.be.true;
      expect(
        (VirtualScrollManager as any).__densityCalls.some((c: any) => c.rowHeight === 18),
        'virtual scroll receives the new rowHeight',
      ).to.be.true;

      // Same value is a no-op (no second round of reconfiguration)
      (CanvasRenderer as any).__densityCalls.length = 0;
      el.setDensity('compact');
      expect(
        (CanvasRenderer as any).__densityCalls.some((c: any) => c.density !== undefined),
        'setting the same density again does nothing',
      ).to.be.false;
    });

    it('keeps click hits correct after a density change', async () => {
      const el = await mountCanvas();
      el.setDensity('compact');
      await el.updateComplete;

      const canvas = el.shadowRoot!.querySelector('canvas')!;
      const rect = canvas.getBoundingClientRect();
      // Row 2 in compact coordinates: rows sit at offsetY(20) + row*18;
      // hitTest subtracts the 28px header. The hit test is Y-only (one
      // commit per row), so the X coordinate is irrelevant.
      const graphX = 20; // offsetX
      const graphY = 20 + 2 * 18;
      const result = (el as any).hitTest({
        clientX: rect.left + graphX,
        clientY: rect.top + 28 + graphY,
      });
      expect(result.type, 'row 2 is hit in compact geometry').to.equal('node');
      // Rows are laid out oldest-at-top; look up whichever commit owns row 2
      // and require the row table to agree with the hit test.
      const rowTwo = (el as any).sortedNodesByRow.find((n: any) => n.row === 2);
      expect(rowTwo, 'the fixture has a row-2 node').to.not.be.undefined;
      expect(result.node.oid).to.equal(rowTwo.oid);
    });

    it('anchors the viewport on the same rows when the row height changes', async () => {
      const el = await mountCanvas();
      (el as any).scrollState.setScroll(500);
      expect(rowHeightOf(el)).to.equal(22);

      el.setDensity('rich');
      await el.updateComplete;

      const expected = Math.round(500 * (32 / 22));
      const actual = (el as any).scrollState.getScroll() as number;
      // Tolerance: one standard row of drift is acceptable; the intent is
      // "stay on the same commits", which a ratio-preserving anchor does.
      expect(Math.abs(actual - expected), 'anchored within one row').to.be.at.most(22);
      expect(actual).to.be.greaterThan(500);
    });
  });

  describe('toolbar density menu', () => {
    it('opens from the toolbar button, marks the active tier and switches on click', async () => {
      const el = await mountCanvas();
      const buttons = Array.from(
        el.shadowRoot!.querySelectorAll<HTMLButtonElement>('.toolbar-btn'),
      );
      const densityBtn = buttons.find((b) => b.title === 'Row density');
      expect(densityBtn, 'the toolbar has a Density button').to.not.be.undefined;

      densityBtn!.click();
      await el.updateComplete;
      const menu = el.shadowRoot!.querySelector('.density-menu');
      expect(menu, 'clicking opens the density menu').to.not.be.null;
      const items = Array.from(menu!.querySelectorAll<HTMLElement>('[data-density]'));
      expect(items.map((i) => i.dataset.density)).to.deep.equal([
        'compact',
        'standard',
        'rich',
      ]);
      const active = items.filter((i) => i.classList.contains('active'));
      expect(active.map((i) => i.dataset.density)).to.deep.equal(['standard']);

      // Switch to compact via the menu
      (items.find((i) => i.dataset.density === 'compact') as HTMLElement).click();
      await el.updateComplete;
      expect(el.shadowRoot!.querySelector('.density-menu'), 'menu closes').to.be.null;
      expect(localStorage.getItem(GRAPH_DENSITY_STORAGE_KEY)).to.equal('compact');
      expect(rowHeightOf(el)).to.equal(18);
    });
  });

  describe('Columns menu override', () => {
    it('forces Author checked and disabled in rich, restoring the switch after', async () => {
      localStorage.setItem(GRAPH_DENSITY_STORAGE_KEY, 'rich');
      localStorage.setItem(OPTIONAL_COLUMNS_KEY, JSON.stringify({ author: false, date: false }));
      const el = await mountCanvas();

      const columnsBtn = Array.from(
        el.shadowRoot!.querySelectorAll<HTMLButtonElement>('.toolbar-btn'),
      ).find((b) => b.title === 'Toggle optional columns');
      expect(columnsBtn, 'the Columns button exists').to.not.be.undefined;
      columnsBtn!.click();
      await el.updateComplete;

      const authorInput = el.shadowRoot!.querySelector(
        '.columns-menu input[type="checkbox"]',
      ) as HTMLInputElement;
      expect(authorInput, 'the Author checkbox exists').to.not.be.null;
      expect(authorInput.checked, 'rich forces Author on').to.be.true;
      expect(authorInput.disabled, 'rich disables the Author switch').to.be.true;
      expect(authorInput.title).to.equal('Forced by Rich density');

      el.setDensity('standard');
      await el.updateComplete;
      const authorAfter = el.shadowRoot!.querySelector(
        '.columns-menu input[type="checkbox"]',
      ) as HTMLInputElement;
      expect(authorAfter.checked, 'the user switch was off and stays off').to.be.false;
      expect(authorAfter.disabled).to.be.false;
      expect(
        localStorage.getItem(OPTIONAL_COLUMNS_KEY),
        'switching density never rewrites the stored switch',
      ).to.equal(JSON.stringify({ author: false, date: false }));
    });
  });
});