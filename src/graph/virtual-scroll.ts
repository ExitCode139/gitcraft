/**
 * Virtual Scrolling System for the Commit List
 *
 * Only renders visible content plus an overscan buffer.
 * Essential for maintaining 60fps with very large histories.
 *
 * History: this module used to carry lane geometry (scrollLeft, lane
 * width, edge culling, content width) for the graph visualization. The
 * lane graph was removed on 2026-12-14 (user ruling: "直接删了的好");
 * what remains is exactly what the Tower-style commit list consumes:
 * row windowing, scroll span, and per-row render data.
 */

import type { LayoutNode, GraphLayout } from './commit-order.ts';
import type { RefsByCommit } from '../types/git.types.ts';

export interface VirtualScrollConfig {
  /** Height of each row in pixels */
  rowHeight: number;
  /** Padding around the list */
  padding: number;
  /** Number of rows to render outside viewport (overscan) */
  overscanRows: number;
}

export interface Viewport {
  /** Scroll position from top */
  scrollTop: number;
  /** Visible width */
  width: number;
  /** Visible height */
  height: number;
}

export interface VisibleRange {
  /** First visible row (inclusive) */
  startRow: number;
  /** Last visible row (inclusive) */
  endRow: number;
}

/** Pull request info for list display */
export interface GraphPullRequest {
  /** PR number */
  number: number;
  /** PR state (open, closed, merged) */
  state: string;
  /** Whether it's a draft */
  draft: boolean;
  /** URL to open in browser */
  url: string;
}

export interface RenderData {
  /** Nodes to render (one per visible row) */
  nodes: LayoutNode[];
  /** Visible range */
  range: VisibleRange;
  /** Screen x of the row content origin (the list padding) */
  offsetX: number;
  /** Vertical offset for rendering (accounts for scroll position) */
  offsetY: number;
  /** Refs by commit OID */
  refsByCommit: RefsByCommit;
  /** Author emails by commit OID for avatar loading */
  authorEmails: Record<string, string>;
  /** Pull requests by commit SHA (head commit of PR) */
  pullRequestsByCommit?: Record<string, GraphPullRequest[]>;
}

const DEFAULT_CONFIG: VirtualScrollConfig = {
  rowHeight: 22,
  padding: 20,
  overscanRows: 15,
};

/**
 * Browsers cap element heights around ~33.5M px; past that the scrollable
 * range silently clamps and deep rows become unreachable. Content height is
 * capped below the browser limit — repos big enough to hit this (~1.3M+
 * commits at default zoom) degrade to a shorter scrollbar instead of a
 * broken one.
 */
const MAX_CONTENT_HEIGHT_PX = 30_000_000;

/**
 * Virtual scroll manager for the commit list
 */
export class VirtualScrollManager {
  private config: VirtualScrollConfig;
  private layout: GraphLayout | null = null;
  private virtualTotalRows: number | null = null;
  private nodesByRow: Map<number, LayoutNode[]> = new Map();
  private refsByCommit: RefsByCommit = {};
  private authorEmails: Record<string, string> = {};
  private pullRequestsByCommit: Record<string, GraphPullRequest[]> = {};

  constructor(config: Partial<VirtualScrollConfig> = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  /**
   * Set refs by commit
   */
  setRefs(refs: RefsByCommit): void {
    this.refsByCommit = refs;
  }

  /**
   * Set author emails by commit OID
   */
  setAuthorEmails(emails: Record<string, string>): void {
    this.authorEmails = emails;
  }

  /**
   * Set pull requests by commit SHA
   */
  setPullRequests(prs: Record<string, GraphPullRequest[]>): void {
    this.pullRequestsByCommit = prs;
  }

  /**
   * Update configuration
   */
  setConfig(config: Partial<VirtualScrollConfig>): void {
    this.config = { ...this.config, ...config };
  }

  /**
   * Set the layout to virtualize
   */
  setLayout(layout: GraphLayout): void {
    this.layout = layout;
    this.buildIndices();
  }

  /**
   * Rows not yet loaded but known to exist (true history total). When set,
   * the content height covers them so the scrollbar reflects the real
   * history length; scrolling into the unloaded region is the caller's cue
   * to load more pages.
   */
  setVirtualTotalRows(totalRows: number | null): void {
    this.virtualTotalRows = totalRows;
  }

  private effectiveTotalRows(): number {
    const loaded = this.layout?.totalRows ?? 0;
    return Math.max(loaded, this.virtualTotalRows ?? 0);
  }

  /**
   * Build row-based indices for fast lookup
   */
  private buildIndices(): void {
    this.nodesByRow.clear();

    if (!this.layout) return;

    // Index nodes by row
    for (const node of this.layout.nodes.values()) {
      let rowNodes = this.nodesByRow.get(node.row);
      if (!rowNodes) {
        rowNodes = [];
        this.nodesByRow.set(node.row, rowNodes);
      }
      rowNodes.push(node);
    }
  }

  /**
   * Total scrollable content height in pixels
   */
  getContentHeight(): number {
    if (!this.layout) {
      return 0;
    }
    return Math.min(
      this.effectiveTotalRows() * this.config.rowHeight + this.config.padding * 2,
      MAX_CONTENT_HEIGHT_PX
    );
  }

  /**
   * Calculate visible range from viewport
   */
  getVisibleRange(viewport: Viewport): VisibleRange {
    if (!this.layout) {
      return { startRow: 0, endRow: 0 };
    }

    const { rowHeight, padding, overscanRows } = this.config;

    const startRow = Math.max(
      0,
      Math.floor((viewport.scrollTop - padding) / rowHeight) - overscanRows
    );
    const endRow = Math.min(
      this.layout.totalRows - 1,
      Math.ceil((viewport.scrollTop + viewport.height - padding) / rowHeight) + overscanRows
    );

    return { startRow, endRow };
  }

  /**
   * Get render data for current viewport
   */
  getRenderData(viewport: Viewport): RenderData {
    const range = this.getVisibleRange(viewport);
    const nodes = this.getVisibleNodes(range);

    return {
      nodes,
      range,
      offsetX: this.config.padding,
      offsetY: this.config.padding - viewport.scrollTop,
      refsByCommit: this.refsByCommit,
      authorEmails: this.authorEmails,
      pullRequestsByCommit: this.pullRequestsByCommit,
    };
  }

  /**
   * Get nodes in visible range. One commit per row, rows are contiguous,
   * so this is a plain window walk — no culling dimension remains.
   */
  private getVisibleNodes(range: VisibleRange): LayoutNode[] {
    const nodes: LayoutNode[] = [];

    for (let row = range.startRow; row <= range.endRow; row++) {
      const rowNodes = this.nodesByRow.get(row);
      if (rowNodes) {
        for (const node of rowNodes) {
          nodes.push(node);
        }
      }
    }

    return nodes;
  }
}

/**
 * Scroll state manager.
 *
 * Wheel deltas are applied directly with no synthetic momentum: trackpads
 * already deliver their own inertia through wheel events, so animating an
 * extra glide on top made scrolling drift after the user stopped (and its
 * per-frame friction decayed twice as fast on 120 Hz displays).
 *
 * Vertical only since the lane-graph removal (2026-12-14): the commit list
 * has no horizontal scroll axis.
 */
export class ScrollStateManager {
  private scrollTop = 0;

  private onChange?: (scrollTop: number) => void;

  constructor(onChange?: (scrollTop: number) => void) {
    this.onChange = onChange;
  }

  getScroll(): number {
    return this.scrollTop;
  }

  setScroll(scrollTop: number): void {
    this.scrollTop = scrollTop;
    this.onChange?.(this.scrollTop);
  }

  /**
   * Apply a wheel delta, clamped to the scrollable area
   */
  handleWheel(deltaY: number, maxScrollY: number): void {
    this.scrollTop = Math.max(0, Math.min(this.scrollTop + deltaY, maxScrollY));
    this.onChange?.(this.scrollTop);
  }

  destroy(): void {
    // Nothing to clean up — kept for API compatibility with callers
  }
}