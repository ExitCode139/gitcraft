/**
 * Tower commit list (Tower UI rewrite, Task 4).
 *
 * Replaces gn-graph-canvas's row surface with the approved prototype's DOM
 * list (docs/prototypes/2026-12-13-tower-replica.html): a `.cl-head` column
 * head over `.commit-row` buttons carrying the graph-dot column (hidden
 * until graph mode), the subject with inline ref badges, the author and the
 * date. Rows are windowed (a spacer pair around the visible slice) so deep
 * histories never build a DOM node per commit.
 *
 * The shell-facing contract is the canvas's, renamed: the same events
 * (commit-selected / commit-open / copy-sha / graph-notice /
 * graph-commits-changed …) and the same imperative surface
 * (selectCommit / hasLoadedCommit / getLoadedCommits / getTagTips /
 * refresh / jumpToHead / navigate*), so the shell's handlers, the palette
 * mirror and the keyboard shortcuts keep working across the swap.
 *
 * What the prototype does NOT have, and this list therefore drops with the
 * canvas: pull-request badges, avatars, column drag-resize, zoom, image
 * export and the multi-select gestures (Tower's list selects one commit).
 * refFilter narrowing stays client-side — get_commit_history takes a single
 * start_oid or the whole all-refs walk, never several refs.
 */
import { LitElement, html, css, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { localized, msg, str } from '@lit/localize';
import { sharedStyles } from '../../styles/shared-styles.ts';
import { getCommitHistory, getCommitTotal } from '../../services/git/repository.ts';
import { getRefsByCommit } from '../../services/git/diff-blame.ts';
import type { Commit, RefInfo, RefsByCommit } from '../../types/git.types.ts';
import { dragDropService } from '../../services/drag-drop.service.ts';
import type { DragItem } from '../../services/drag-drop.service.ts';
import { computeReorder } from './commit-reorder.ts';
import { isRefOpRunning, tryAcquireRefOpOrWarn, releaseRefOp } from '../../utils/ref-lock.ts';
import { reorderCommits } from '../../services/git/branches-tags.ts';

/** The graph filter shape, mirrored from ui-shell's SearchFilter. */
export interface UiSearchFilter {
  query: string;
  author: string;
  dateFrom: string;
  dateTo: string;
  filePath: string;
  branch: string;
}

/** One ref whose reachable history the list narrows to. */
export interface UiRefFilter {
  refType: 'localBranch' | 'remoteBranch' | 'tag';
  name: string;
  oid: string;
}

/** The `commit-selected` payload (the canvas's shape, moved with the list). */
export interface CommitSelectedEvent {
  commit: Commit | null;
  commits: Commit[];
  refs: RefInfo[];
}

const INITIAL_LIMIT = 1000;
const PAGE_LIMIT = 500;
// Tower two-line rows (meta over subject). These MUST equal the rendered row
// height or the windowed sizer drifts.
const ROW_HEIGHT = 40;
const DENSE_ROW_HEIGHT = 32;
const OVERSCAN_ROWS = 15;
const LOAD_MORE_PX = 500;

@customElement('ui-commit-list')
@localized()
export class UiCommitList extends LitElement {
  static styles = [sharedStyles, css`
    :host {
      display: flex;
      flex-direction: column;
      min-height: 0;
      flex: 1;
      background: var(--bg);
      color: var(--text);
    }

    .view-head {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 7px 12px;
      border-bottom: 1px solid var(--border);
      background: var(--bg);
      flex-shrink: 0;
    }

    .vh-title {
      font-weight: 600;
    }

    .vh-sub {
      color: var(--text-3);
      font-size: 12px;
    }

    .view-body {
      flex: 1;
      overflow-y: auto;
      overflow-x: hidden;
      min-height: 0;
      outline: none;
    }

    .commit-row {
      display: flex;
      align-items: center;
      gap: 10px;
      width: 100%;
      text-align: left;
      padding: 0 12px;
      /* Exact height from the sizer's --row-h custom property — the windowed
         list's math requires rows to be exactly this tall (not min-height). */
      height: var(--row-h, 40px);
      border: none;
      background: none;
      font: inherit;
      color: inherit;
      cursor: pointer;
      border-left: 2px solid transparent;
      box-sizing: border-box;
      /* P2b slice 2: the insertion indicator is an absolute overlay anchored to
         the row, so it never adds to the row's exact height. */
      position: relative;
    }

    .commit-row:hover {
      background: var(--bg-hover);
    }

    .commit-row.selected {
      background: var(--bg-selected);
      border-left-color: var(--accent);
    }

    /* P2b slice 2: insertion indicator — a 2px accent line on the edge the
       dragged commit would land against. Overlay only; row height untouched. */
    .commit-row.reorder-above::before,
    .commit-row.reorder-below::after {
      content: '';
      position: absolute;
      left: 0;
      right: 0;
      height: 2px;
      background: var(--accent);
      pointer-events: none;
    }

    .commit-row.reorder-above::before {
      top: 0;
    }

    .commit-row.reorder-below::after {
      bottom: 0;
    }

    /* P2b slice 2: the row being dragged dims in place. */
    .commit-row.dragging {
      opacity: 0.5;
    }

    /* Tower's signature graph lane: a vertical stem with a commit dot, always
       shown in the history list. The dot is tinted by the commit's refs (see
       laneColor); the stem stays neutral since per-branch lineage lives in the
       graph canvas, not the flat list. */
    .cg {
      width: 26px;
      flex-shrink: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      position: relative;
    }

    .cg .dot {
      width: 9px;
      height: 9px;
      border-radius: 50%;
      background: var(--text-3);
      position: relative;
      z-index: 2;
    }

    .cg .stem {
      position: absolute;
      top: -50%;
      bottom: -50%;
      left: 50%;
      width: 1px;
      background: var(--border);
    }

    .c-subj {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      display: flex;
      align-items: center;
      gap: 0;
      font-size: 12.5px;
      font-weight: 500;
    }

    .ref-badge {
      display: inline-flex;
      align-items: center;
      padding: 0 7px;
      border-radius: 9px;
      font-size: 11px;
      flex-shrink: 0;
      max-width: 150px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      margin-left: 6px;
    }

    .ref-badge.head {
      background: var(--accent-soft);
      color: var(--accent);
      font-weight: 600;
    }

    .ref-badge.branch {
      background: var(--green-bg);
      color: var(--green);
    }

    .ref-badge.remote {
      background: rgba(11, 111, 206, 0.1);
      color: var(--accent);
    }

    .ref-badge.tag {
      background: rgba(154, 103, 0, 0.13);
      color: var(--amber);
    }

    /* Tower two-line row: an author avatar, then a body stacking the subject
       over a tight meta line (author · date · short oid). The subject is the
       dominant element; meta is secondary grey text. No rigid columns. */
    .avatar {
      width: 22px;
      height: 22px;
      border-radius: 50%;
      flex-shrink: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 10px;
      font-weight: 700;
      color: #fff;
      letter-spacing: 0.02em;
      user-select: none;
    }

    .c-body {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
      justify-content: center;
      gap: 1px;
    }

    .c-meta {
      display: flex;
      align-items: center;
      gap: 5px;
      min-width: 0;
      font-size: 11px;
      color: var(--text-3);
      overflow: hidden;
      white-space: nowrap;
    }

    .c-author {
      flex-shrink: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .c-sep {
      flex-shrink: 0;
      opacity: 0.6;
    }

    .c-date {
      flex-shrink: 0;
      font-variant-numeric: tabular-nums;
    }

    .c-oid {
      flex-shrink: 0;
      font-family: var(--font-mono);
      font-size: 10.5px;
    }

    .empty-note {
      padding: 18px 12px;
      color: var(--text-3);
      font-size: 12.5px;
      text-align: center;
    }

    .error-panel {
      margin: 18px 12px;
      padding: 12px;
      border: 1px solid var(--border);
      border-radius: 8px;
      color: var(--text-2);
      font-size: 12.5px;
      display: flex;
      align-items: center;
      gap: 10px;
    }

    .error-panel button {
      padding: 4px 10px;
      border-radius: 6px;
      background: var(--bg-tertiary);
      color: var(--text-2);
    }

    .spinner {
      padding: 18px 12px;
      color: var(--text-3);
      font-size: 12.5px;
      text-align: center;
    }
  `];

  /** The repository whose history this list shows. */
  @property() repositoryPath = '';

  /** Narrows rows to commits reachable from this ref's tip. */
  @property({ attribute: false }) refFilter: UiRefFilter | null = null;

  /** The toolbar's debounced search text, shaped like the graph filter. */
  @property({ attribute: false }) searchFilter: UiSearchFilter | null = null;

  /** Compact rows (the prototype's body.dense). */
  @property({ type: Boolean, reflect: true })
  set dense(v: boolean) {
    this._dense = v;
    this.classList.toggle('dense', v);
    this.requestUpdate();
  }
  get dense(): boolean {
    return this._dense;
  }
  private _dense = false;

  @state() private commits: Commit[] = [];
  @state() private refsByCommit: RefsByCommit = {};
  @state() private hasMore = false;
  @state() private loading = false;
  @state() private hasCompletedLoad = false;
  @state() private error: string | null = null;
  @state() private selectedOid: string | null = null;
  @state() private listScrollTop = 0;
  @state() private viewportRows = 10;

  /**
   * P2b slice 2 — reorder drop targets. `draggedOid` is the commit this list
   * started dragging (armed on dragstart, cleared on dragend); it is what lets
   * a dragover tell "my commit is in flight" from an unrelated drag. The data
   * Transfer wire is NOT readable during dragover (protected mode), so the
   * component tracks its own drag the same way the branch list tracks its
   * cherry-pick source. `reorderInsert` is the live insertion indicator.
   */
  @state() private draggedOid: string | null = null;
  @state() private reorderInsert: { oid: string; side: 'above' | 'below' } | null = null;
  /** Guard hints fire at most once per drag session (R6 throttling). */
  private reorderHintShown = false;

  private loadVersion = 0;
  private commitTotal: number | null = null;
  private changedQueued = false;
  private resizeObserver?: ResizeObserver;
  private rawScrollTop = 0;
  private scrollRaf: number | null = null;

  connectedCallback(): void {
    super.connectedCallback();
    if (this.repositoryPath) void this.load();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.resizeObserver?.disconnect();
    this.resizeObserver = undefined;
    if (this.scrollRaf !== null) cancelAnimationFrame(this.scrollRaf);
    this.scrollRaf = null;
  }

  protected willUpdate(changed: Map<PropertyKey, unknown>): void {
    if (changed.has('repositoryPath')) {
      // A repo switch is a clean slate: no rows, no selection, no refs of
      // the previous repository left on screen (the old canvas restored its
      // per-repo cache; the Tower list re-reads — pin: repo switch clears).
      this.loadVersion++; // invalidate any in-flight load
      this.commits = [];
      this.refsByCommit = {};
      this.hasMore = false;
      this.commitTotal = null;
      this.selectedOid = null;
      this.hasCompletedLoad = false;
      this.error = null;
      this.listScrollTop = 0;
      if (this.repositoryPath) void this.load();
      this.notifyChanged();
    }
    if (changed.has('refFilter')) {
      // Narrowing changes what the selection means; the canvas cleared it
      // for the same reason (pin: selection cleared on filter apply).
      this.selectedOid = null;
      this.listScrollTop = 0;
      // Re-root the walk at the new ref (or back to all-branches when cleared).
      // Without this the list kept the previous window and an older ref showed
      // an empty, filtered-to-nothing set.
      if (this.repositoryPath) void this.load();
    }
  }

  protected firstUpdated(): void {
    const body = this.shadowRoot!.querySelector('.view-body') as HTMLElement;
    this.resizeObserver = new ResizeObserver(() => {
      const rows = Math.max(1, Math.ceil(body.clientHeight / this.rowHeight));
      if (rows !== this.viewportRows) {
        this.viewportRows = rows;
        this.requestUpdate();
      }
    });
    this.resizeObserver.observe(body);
  }

  private get rowHeight(): number {
    return this.dense ? DENSE_ROW_HEIGHT : ROW_HEIGHT;
  }

  // ── data ────────────────────────────────────────────────────────────────

  private async load(): Promise<void> {
    const version = ++this.loadVersion;
    const path = this.repositoryPath;
    // A fresh load replaces the whole row set; a viewport scrolled deep into
    // the old set would be left staring at a blank region — the top spacer
    // keeps the scroll extent, so the browser never re-clamps. Go home: the
    // reload contract is "page 1, from the top" (the old canvas's
    // full-height scrollbar had the same failure and the same fix).
    this.listScrollTop = 0;
    const body = this.shadowRoot?.querySelector('.view-body') as HTMLElement | null;
    if (body) body.scrollTop = 0;
    this.loading = true;
    this.error = null;
    this.requestUpdate();

    try {
      const [history, refs] = await Promise.all([
        getCommitHistory({
          path,
          limit: INITIAL_LIMIT,
          // A ref filter roots the walk at the ref's tip so an older or
          // diverged branch shows ITS history. Client-side narrowing alone
          // left such refs with an empty list (their tip was never in the
          // all-branches window), which read as "branch has no commits".
          allBranches: !this.refFilter,
          ...(this.refFilter ? { startOid: this.refFilter.oid } : {}),
        }),
        getRefsByCommit(path),
      ]);
      if (version !== this.loadVersion) return;

      if (history.success && history.data) {
        this.commits = this.dedupe(history.data);
        this.refsByCommit = refs.success && refs.data ? refs.data : {};
      } else {
        this.error = history.error?.message ?? msg('Failed to load commit history');
      }

      const total = await getCommitTotal(path);
      if (version !== this.loadVersion) return;
      this.commitTotal = total.success && typeof total.data === 'number' ? total.data : null;
      this.hasMore = this.computeHasMore(
        history.success ? history.data?.length ?? 0 : 0,
        INITIAL_LIMIT,
      );
    } catch (err) {
      if (version !== this.loadVersion) return;
      this.error = err instanceof Error ? err.message : msg('Failed to load commit history');
    } finally {
      if (version === this.loadVersion) {
        this.loading = false;
        this.hasCompletedLoad = true;
        // A reload can rewrite history away from under the selection (amend /
        // rebase / squash): reconcile it so the details panel never keeps
        // showing a commit that is gone (the canvas's validateSelection).
        if (!this.error) this.revalidateSelection();
        this.notifyChanged();
      }
    }
  }

  private async loadMore(): Promise<void> {
    if (this.loading || !this.hasMore || !this.repositoryPath) return;
    const version = this.loadVersion;
    const path = this.repositoryPath;
    this.loading = true;
    this.requestUpdate();

    try {
      const page = await getCommitHistory({
        path,
        skip: this.commits.length,
        limit: PAGE_LIMIT,
        allBranches: true,
      });
      if (version !== this.loadVersion) return;
      if (page.success && page.data) {
        const seen = new Set(this.commits.map((c) => c.oid));
        const fresh = (page.data as Commit[]).filter((c) => !seen.has(c.oid));
        this.commits = [...this.commits, ...fresh];
        this.hasMore = this.computeHasMore(page.data.length, PAGE_LIMIT);
      } else {
        // A failed page keeps the list usable and stops the auto-chase;
        // the notice says so once (the old canvas did the same).
        this.hasMore = false;
        this.notify({ message: msg('Failed to load more history'), type: 'error' });
      }
    } catch {
      if (version === this.loadVersion) this.hasMore = false;
    } finally {
      if (version === this.loadVersion) {
        this.loading = false;
        this.notifyChanged();
      }
    }
  }

  private computeHasMore(pageLength: number, requestedLimit: number): boolean {
    if (this.commitTotal !== null) return this.commits.length < this.commitTotal;
    // Without a total, the page itself is the truth: a short page is the end.
    return pageLength >= requestedLimit;
  }

  /** The all-refs walk can repeat an oid across lanes; one row per commit. */
  private dedupe(list: Commit[]): Commit[] {
    const seen = new Set<string>();
    const out: Commit[] = [];
    for (const c of list) {
      if (seen.has(c.oid)) continue;
      seen.add(c.oid);
      out.push(c);
    }
    return out;
  }

  /** One coalesced mirror event per microtask, like the canvas's. */
  private notifyChanged(): void {
    if (this.changedQueued) return;
    this.changedQueued = true;
    queueMicrotask(() => {
      this.changedQueued = false;
      this.dispatchEvent(new CustomEvent('graph-commits-changed', { bubbles: true, composed: true }));
    });
  }

  private notify(detail: { message: string; type?: 'info' | 'success' | 'error' }): void {
    this.dispatchEvent(new CustomEvent('graph-notice', { detail, bubbles: true, composed: true }));
  }

  // ── visible rows ────────────────────────────────────────────────────────

  /** refFilter reachability walk over the LOADED commits (parent ids). */
  private reachableFromTip(): Set<string> | null {
    if (!this.refFilter) return null;
    const byOid = new Map(this.commits.map((c) => [c.oid, c]));
    if (!byOid.has(this.refFilter.oid)) return new Set();
    const reachable = new Set<string>();
    const stack = [this.refFilter.oid];
    while (stack.length > 0) {
      const oid = stack.pop()!;
      if (reachable.has(oid)) continue;
      reachable.add(oid);
      const commit = byOid.get(oid);
      for (const parent of commit?.parentIds ?? []) stack.push(parent);
    }
    return reachable;
  }

  private get visibleCommits(): Commit[] {
    let list = this.commits;
    const reachable = this.reachableFromTip();
    if (reachable) list = list.filter((c) => reachable.has(c.oid));
    const query = this.searchFilter?.query?.trim().toLowerCase();
    if (query) {
      list = list.filter(
        (c) =>
          (c.summary ?? c.message ?? '').toLowerCase().includes(query) ||
          c.author.name.toLowerCase().includes(query),
      );
    }
    return list;
  }

  // ── selection ───────────────────────────────────────────────────────────

  private select(oid: string | null): void {
    this.selectedOid = oid;
    const commit = oid ? (this.commits.find((c) => c.oid === oid) ?? null) : null;
    const refs = oid ? (this.refsByCommit[oid] ?? []) : [];
    this.dispatchEvent(
      new CustomEvent('commit-selected', {
        detail: { commit, commits: commit ? [commit] : [], refs },
        bubbles: true,
        composed: true,
      }),
    );
  }

  /**
   * Reconcile the selection with the freshly loaded row set. A reload after an
   * amend, rebase or squash rebuilds the history around different OIDs: without
   * this the details panel would keep showing a commit that is gone from the
   * repository and its actions would run against a dead OID (the canvas's
   * validateSelection, adapted to the tower list's single selection).
   */
  private revalidateSelection(): void {
    if (!this.selectedOid) return;
    // A survivor keeps its selection (pin: an ordinary refresh that keeps the
    // selected commit must not churn the details panel).
    if (this.commits.some((c) => c.oid === this.selectedOid)) return;
    // A reload restarts from the newest page, so a deeper row may simply not be
    // fetched yet — its absence is no proof the commit is gone. Wait for the
    // catch-up pages (each re-runs this) before pruning (the canvas's depth
    // guard). Only clear once the whole history is loaded.
    if (this.hasMore) return;
    this.select(null);
  }

  private handleRowClick(e: MouseEvent, oid: string): void {
    this.select(oid);
  }

  private handleRowDblClick(e: MouseEvent, oid: string): void {
    this.dispatchEvent(
      new CustomEvent('commit-open', { detail: { oid }, bubbles: true, composed: true }),
    );
  }

  private handleScroll(e: Event): void {
    const body = e.target as HTMLElement;
    this.rawScrollTop = body.scrollTop;
    if (body.scrollHeight - body.scrollTop - body.clientHeight < LOAD_MORE_PX) {
      void this.loadMore();
    }
    // Coalesce scroll-driven re-renders to at most one per frame, and only
    // commit the new scrollTop when the visible row-window actually moves.
    // Re-rendering on every scroll tick made the windowed spacers fight the
    // browser's live scroll position and amplified wheel input — the
    // "one notch flips the list to the top/bottom" bug.
    if (this.scrollRaf === null) {
      this.scrollRaf = requestAnimationFrame(() => {
        this.scrollRaf = null;
        const nextWindow = Math.floor(this.rawScrollTop / this.rowHeight);
        const curWindow = Math.floor(this.listScrollTop / this.rowHeight);
        if (nextWindow !== curWindow) this.listScrollTop = this.rawScrollTop;
      });
    }
  }

  private scrollToIndex(index: number): void {
    const body = this.shadowRoot!.querySelector('.view-body') as HTMLElement | null;
    if (!body) return;
    const top = index * this.rowHeight;
    const bottom = top + this.rowHeight;
    const margin = this.rowHeight * 2;
    if (top < body.scrollTop + margin && bottom > body.scrollTop + body.clientHeight - margin) {
      return;
    }
    body.scrollTop = Math.max(0, top - margin);
    this.listScrollTop = body.scrollTop;
  }

  private moveSelection(delta: number): void {
    const visible = this.visibleCommits;
    if (visible.length === 0) return;
    const current = visible.findIndex((c) => c.oid === this.selectedOid);
    const next =
      current < 0
        ? delta > 0
          ? 0
          : visible.length - 1
        : Math.min(visible.length - 1, Math.max(0, current + delta));
    const commit = visible[next];
    if (!commit) return;
    this.scrollToIndex(next);
    this.select(commit.oid);
  }

  private handleKeyDown(e: KeyboardEvent): void {
    const pageSize = Math.max(1, this.viewportRows);
    switch (e.key) {
      case 'ArrowDown':
      case 'j':
        e.preventDefault();
        this.moveSelection(1);
        break;
      case 'ArrowUp':
      case 'k':
        e.preventDefault();
        this.moveSelection(-1);
        break;
      case 'Home':
        e.preventDefault();
        this.scrollToIndex(0);
        this.moveSelectionToIndex(0);
        break;
      case 'End':
        e.preventDefault();
        this.moveSelectionToIndex(this.visibleCommits.length - 1);
        break;
      case 'PageDown':
        e.preventDefault();
        this.moveSelection(pageSize);
        break;
      case 'PageUp':
        e.preventDefault();
        this.moveSelection(-pageSize);
        break;
      case 'Escape':
        e.preventDefault();
        this.select(null);
        break;
      case 'c':
      case 'C':
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
          void this.copySelectedSha();
        }
        break;
      default:
        break;
    }
  }

  private moveSelectionToIndex(index: number): void {
    const visible = this.visibleCommits;
    const commit = visible[index];
    if (!commit) return;
    this.scrollToIndex(index);
    this.select(commit.oid);
  }

  private async copySelectedSha(): Promise<void> {
    const commit = this.commits.find((c) => c.oid === this.selectedOid);
    if (!commit) return;
    try {
      await navigator.clipboard.writeText(commit.shortId);
      this.dispatchEvent(
        new CustomEvent('copy-sha', {
          detail: { sha: commit.shortId },
          bubbles: true,
          composed: true,
        }),
      );
    } catch {
      this.notify({ message: msg('Failed to copy the commit id'), type: 'error' });
    }
  }

  // ── public API (the shell's imperative surface, ported from the canvas) ──

  /** Select + scroll to a loaded commit; false when the oid is not visible. */
  selectCommit(oid: string): boolean {
    const visible = this.visibleCommits;
    const index = visible.findIndex((c) => c.oid === oid);
    if (index < 0) return false;
    this.scrollToIndex(index);
    this.select(oid);
    return true;
  }

  hasLoadedCommit(oid: string): boolean {
    return this.commits.some((c) => c.oid === oid);
  }

  getLoadedCommits(): Commit[] {
    return this.commits;
  }

  getTagTips(): Array<{ name: string; oid: string }> {
    const tips: Array<{ name: string; oid: string }> = [];
    for (const [oid, refs] of Object.entries(this.refsByCommit)) {
      for (const r of refs) {
        // Display name — the same convention the row badges use (they render
        // r.shorthand) and the old canvas's tips followed: the palette labels
        // these "Reveal tag <name> in graph", and the full ref name
        // (refs/tags/v1.0.0) is internal chrome the user never sees on a row.
        if (r.refType === 'tag') tips.push({ name: r.shorthand ?? r.name, oid });
      }
    }
    return tips;
  }

  getHeadOid(): string | null {
    for (const [oid, refs] of Object.entries(this.refsByCommit)) {
      if (refs.some((r) => r.isHead)) return oid;
    }
    return null;
  }

  jumpToHead(): boolean {
    const head = this.getHeadOid();
    if (!head) return false;
    return this.selectCommit(head);
  }

  /** Reload; one follow-up is queued if a load is already in flight. */
  refresh(): void {
    if (this.loading) {
      // Version-guarded loads make a second concurrent load pointless; the
      // canvas queued exactly one follow-up, and this does the same by
      // re-running once the current one settles.
      const version = this.loadVersion;
      const check = (): void => {
        if (this.loadVersion !== version) return;
        if (!this.loading) void this.load();
        else setTimeout(check, 100);
      };
      setTimeout(check, 100);
      return;
    }
    void this.load();
  }

  navigatePrevious(): void {
    this.moveSelection(-1);
  }

  navigateNext(): void {
    this.moveSelection(1);
  }

  navigateFirst(): void {
    this.moveSelectionToIndex(0);
  }

  navigateLast(): void {
    this.moveSelectionToIndex(this.visibleCommits.length - 1);
  }

  navigatePageUp(): void {
    this.moveSelection(-Math.max(1, this.viewportRows));
  }

  navigatePageDown(): void {
    this.moveSelection(Math.max(1, this.viewportRows));
  }

  // ── render ──────────────────────────────────────────────────────────────

  private formatDate(timestamp: number): string {
    const then = new Date(timestamp * 1000);
    const now = new Date();
    const secs = Math.floor((now.getTime() - then.getTime()) / 1000);
    // Function-local (not a module constant) so the month names resolve in the
    // current locale rather than freezing at import time.
    const MONTHS = [
      msg('Jan'), msg('Feb'), msg('Mar'), msg('Apr'), msg('May'), msg('Jun'),
      msg('Jul'), msg('Aug'), msg('Sep'), msg('Oct'), msg('Nov'), msg('Dec'),
    ];
    if (secs >= 0 && secs < 60) return msg('just now');
    if (secs >= 0 && secs < 3600) return msg(str`${Math.floor(secs / 60)}m ago`);
    if (secs >= 0 && secs < 86400) return msg(str`${Math.floor(secs / 3600)}h ago`);
    if (secs >= 0 && secs < 172800) return msg('yesterday');
    if (secs >= 0 && secs < 604800) return msg(str`${Math.floor(secs / 86400)}d ago`);
    const sameYear = then.getFullYear() === now.getFullYear();
    const base = `${MONTHS[then.getMonth()]} ${then.getDate()}`;
    return sameYear ? base : `${base}, ${then.getFullYear()}`;
  }

  /** Two-letter monogram from an author name (first + last initial). */
  private initials(name: string): string {
    const parts = name.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return '?';
    const first = parts[0][0] ?? '';
    const last = parts.length > 1 ? (parts[parts.length - 1][0] ?? '') : '';
    return (first + last).toUpperCase() || '?';
  }

  /** Deterministic avatar hue from the name so the same author keeps a stable
   *  colour across rows; saturated enough to read on light and dark themes. */
  private avatarColor(name: string): string {
    let h = 0;
    for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
    return `hsl(${h % 360} 52% 44%)`;
  }

  private badgeClass(r: RefInfo): string {
    if (r.isHead) return 'head';
    if (r.refType === 'tag') return 'tag';
    if (r.refType === 'remoteBranch') return 'remote';
    return 'branch';
  }

  /** Tint a graph-lane dot by the commit's refs (real data only — no fabricated
   *  branch lineage). Mirrors the ref-badge palette so lane and badges agree. */
  private laneColor(refs: RefInfo[]): string {
    if (refs.some((r) => r.isHead)) return 'var(--accent)';
    if (refs.some((r) => r.refType === 'tag')) return 'var(--amber)';
    if (refs.some((r) => r.refType === 'remoteBranch')) return 'var(--accent)';
    if (refs.some((r) => r.refType === 'localBranch')) return 'var(--green)';
    return 'var(--text-3)';
  }

  /** P2b slice 1 drag source: template-bound, NOT makeDraggable — the list is
   *  virtualized (rows re-render on scroll), so imperative listener binding
   *  would leak. Payload contract: { type: 'commit', data: Commit } on the
   *  'application/json' channel; consumed by the branch list's HEAD-row drop
   *  (cherry-pick). The browser's default drag image (the row snapshot) is the
   *  drag preview; custom setDragImage is out of scope (spec §5 slice 1). */
  private handleRowDragStart(e: DragEvent, commit: Commit): void {
    const item: DragItem = { type: 'commit', data: commit };
    e.dataTransfer?.setData('application/json', dragDropService.createDragData(item));
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
    dragDropService.startDrag(item);
    // P2b slice 2: arm the reorder drop targets. The wire payload above is for
    // OTHER drop zones (the branch list's cherry-pick); within this list the
    // dragover handler reads `draggedOid` because dataTransfer is protected
    // during dragover. A fresh session also re-arms the once-per-drag hint.
    this.draggedOid = commit.oid;
    this.reorderHintShown = false;
  }

  /**
   * P2b slice 2 — reorder drop target. Runs the pure computation on every
   * dragover: when it yields a valid insertion, accept the drop (preventDefault
   * + move effect) and light the indicator; otherwise stay forbidden and, per
   * the guard, either say nothing (busy — the slice-1 pattern, no-op — same
   * forbidden look, R9) or hint once (filter / incomplete / merge / root /
   * off-HEAD). The reorder itself executes on drop (Task 3); this handler only
   * decides accept/refuse and shows the indicator.
   */
  private handleRowDragOver(e: DragEvent, commit: Commit): void {
    const dragged = this.draggedOid;
    if (dragged === null) return; // not this list's drag session
    if (commit.oid === dragged) return; // a self drop is never an insertion
    // Q4 guards — a filtered or partially-loaded list does not show the whole
    // reorderable history, so refuse and say why (hint throttled per session).
    if (this.searchFilter?.query?.trim() || this.refFilter) {
      this.reorderHint(msg('Reorder needs the full history — clear the filter first'));
      return;
    }
    if (!this.hasCompletedLoad || this.hasMore) {
      this.reorderHint(msg('Reorder needs the full history — keep scrolling until it is fully loaded'));
      return;
    }
    // Slice-1 busy pattern: a running operation forbids SILENTLY (no hint) —
    // the whole-repo lock is already reported by whoever holds it.
    if (isRefOpRunning(this.repositoryPath)) return;

    const side = this.reorderSideAt(e, e.currentTarget as HTMLElement);
    const result = computeReorder(this.commits, this.getHeadOid(), dragged, commit.oid, side);
    if (!result.ok) {
      if (result.reason === 'merge-in-range') {
        this.reorderHint(msg('History contains merges — use interactive rebase'));
      } else if (result.reason === 'no-base') {
        this.reorderHint(msg('Cannot reorder from the root commit'));
      } else if (result.reason === 'not-reachable') {
        this.reorderHint(msg('Only commits on the current branch history can be reordered'));
      }
      // 'noop' stays silent (R9): the forbidden look, no hint.
      return;
    }
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    this.reorderInsert = { oid: commit.oid, side };
  }

  /** Clear the indicator when the pointer leaves the row it was lit on. */
  private handleRowDragLeave(e: DragEvent, commit: Commit): void {
    const row = e.currentTarget as HTMLElement;
    const to = e.relatedTarget as Node | null;
    if (to && row.contains(to)) return; // moved onto a child, still inside
    if (this.reorderInsert?.oid === commit.oid) this.reorderInsert = null;
  }

  /**
   * P2b slice 2 — reorder execution. The drop runs the operation directly (the
   * repo's dominant pattern, R8): recompute the insertion defensively (the
   * guards or the history may have moved mid-drag), claim the ref-op lock,
   * call reorderCommits, and surface the outcome. Success AND conflict both
   * dispatch reorder-complete so the shell refetches through the canonical
   * path; an invoke-level guard error changed nothing, so it only toasts. The
   * drag session always ends and the indicator always clears (finally).
   */
  private async handleRowDrop(e: DragEvent, commit: Commit): Promise<void> {
    e.preventDefault();
    const dragged = this.draggedOid;
    const repo = this.repositoryPath;
    let locked = false;
    try {
      if (dragged === null || !repo || dragged === commit.oid) return;
      // Defense in depth: recompute at drop time — dragover accepted a slot,
      // but a guard state or the loaded history may have changed since.
      const side = this.reorderSideAt(e, e.currentTarget as HTMLElement);
      const computation = computeReorder(
        this.commits,
        this.getHeadOid(),
        dragged,
        commit.oid,
        side,
      );
      if (!computation.ok) return;
      // tryAcquireRefOpOrWarn raises the one standard busy toast on refusal; a
      // refused drop still falls through to the finally and ends the session.
      if (!tryAcquireRefOpOrWarn(repo)) return;
      locked = true;

      const result = await reorderCommits(repo, computation.base, computation.commitOrder);
      if (!result.success) {
        // Invoke-level guard (dirty tree, mid-operation, set mismatch): the
        // backend changed nothing, so surface its message and do NOT refetch.
        this.notify({
          message: result.error?.message ?? msg('Failed to reorder commits'),
          type: 'error',
        });
      } else {
        const data = result.data;
        if (data?.hasConflicts) {
          // Conflict: the backend restored HEAD and left the ref unmoved.
          this.notify({
            message: msg('Reorder hit a conflict — history left unchanged'),
            type: 'error',
          });
        } else if (data?.success) {
          this.notify({
            message:
              data.reorderedCount === 1
                ? msg(str`Reordered ${data.reorderedCount} commit`)
                : msg(str`Reordered ${data.reorderedCount} commits`),
            type: 'success',
          });
        } else {
          this.notify({ message: msg('Failed to reorder commits'), type: 'error' });
        }
        // Success and conflict both refetch: the rewrite (or the restore) can
        // leave the loaded list stale, and the shell's refresh revalidates the
        // selection (R8 canonical path).
        this.dispatchEvent(
          new CustomEvent('reorder-complete', {
            detail: { repositoryPath: repo },
            bubbles: true,
            composed: true,
          }),
        );
      }
    } finally {
      if (locked) releaseRefOp(repo);
      dragDropService.endDrag();
      this.draggedOid = null;
      this.reorderInsert = null;
      this.reorderHintShown = false;
    }
  }

  /** End of the drag session: clear every piece of reorder state. */
  private handleRowDragEnd(): void {
    this.draggedOid = null;
    this.reorderInsert = null;
    this.reorderHintShown = false;
    dragDropService.endDrag();
  }

  /** Which half of the row the pointer is over: 'above' = the top half. */
  private reorderSideAt(e: DragEvent, row: HTMLElement): 'above' | 'below' {
    const rect = row.getBoundingClientRect();
    return e.clientY < rect.top + rect.height / 2 ? 'above' : 'below';
  }

  /** Emit a guard hint at most once per drag session (R6). */
  private reorderHint(message: string): void {
    if (this.reorderHintShown) return;
    this.reorderHintShown = true;
    this.notify({ message, type: 'info' });
  }

  private renderRow(commit: Commit) {
    const refs = this.refsByCommit[commit.oid] ?? [];
    const selected = commit.oid === this.selectedOid;
    // P2b slice 2: the insertion indicator rides on the row's class list. The
    // indicator itself is an absolute overlay (::before/::after), so the
    // windowed list's exact row height never changes.
    const insertClass =
      this.reorderInsert?.oid === commit.oid
        ? this.reorderInsert.side === 'above'
          ? 'reorder-above'
          : 'reorder-below'
        : '';
    const draggingClass = this.draggedOid === commit.oid ? 'dragging' : '';
    return html`
      <button
        class="commit-row ${selected ? 'selected' : ''} ${insertClass} ${draggingClass}"
        data-oid=${commit.oid}
        role="option"
        aria-selected=${selected ? 'true' : 'false'}
        title=${commit.oid}
        draggable="true"
        @dragstart=${(e: DragEvent) => this.handleRowDragStart(e, commit)}
        @dragover=${(e: DragEvent) => this.handleRowDragOver(e, commit)}
        @dragleave=${(e: DragEvent) => this.handleRowDragLeave(e, commit)}
        @drop=${(e: DragEvent) => this.handleRowDrop(e, commit)}
        @dragend=${() => this.handleRowDragEnd()}
        @click=${(e: MouseEvent) => this.handleRowClick(e, commit.oid)}
        @dblclick=${(e: MouseEvent) => this.handleRowDblClick(e, commit.oid)}
      >
        <span class="cg" aria-hidden="true">
          <span class="stem"></span>
          <span class="dot" style="background: ${this.laneColor(refs)}"></span>
        </span>
        <span
          class="avatar"
          style="background: ${this.avatarColor(commit.author.name)}"
          aria-hidden="true"
          >${this.initials(commit.author.name)}</span
        >
        <span class="c-body">
          <span class="c-subj">
            ${commit.summary ?? commit.message}
            ${refs.map(
              (r) => html`<span class="ref-badge ${this.badgeClass(r)}" title=${r.name}>
                ${r.isHead ? '⎇ ' : r.refType === 'tag' ? '🏷 ' : ''}${r.shorthand}
              </span>`,
            )}
          </span>
          <span class="c-meta">
            <span class="c-author" title=${commit.author.name}>${commit.author.name}</span>
            <span class="c-sep">·</span>
            <span class="c-date">${this.formatDate(commit.timestamp)}</span>
            <span class="c-sep">·</span>
            <span class="c-oid">${commit.oid.slice(0, 7)}</span>
          </span>
        </span>
      </button>
    `;
  }

  render() {
    const visible = this.visibleCommits;
    const rh = this.rowHeight;
    const start = Math.max(0, Math.floor(this.listScrollTop / rh) - OVERSCAN_ROWS);
    const end = Math.min(visible.length, start + this.viewportRows + OVERSCAN_ROWS * 2);

    return html`
      <div class="view-head">
        <span class="vh-title">${msg('History')}</span>
        <span class="vh-sub">
          ${this.hasCompletedLoad && !this.error
            ? visible.length === 1
              ? msg(str`${visible.length} commit`)
              : msg(str`${visible.length} commits`)
            : ''}
        </span>
      </div>
      <div
        class="view-body"
        tabindex="0"
        role="listbox"
        aria-label=${msg('Commit history')}
        @scroll=${this.handleScroll}
        @keydown=${this.handleKeyDown}
      >
        ${this.error
          ? html`<div class="error-panel" role="alert">
              ${this.error}
              <button @click=${() => void this.load()}>${msg('Retry')}</button>
            </div>`
          : nothing}
        ${this.loading && !this.hasCompletedLoad
          ? html`<div class="spinner" role="status">${msg('Loading history…')}</div>`
          : nothing}
        ${this.hasCompletedLoad && !this.error && visible.length === 0
          ? html`<div class="empty-note">
              ${this.searchFilter?.query || this.refFilter ? msg('No commits match.') : msg('No commits yet.')}
            </div>`
          : nothing}
        <div
          class="cl-sizer"
          style="height: ${visible.length * rh}px; position: relative; --row-h: ${rh}px;"
        >
          <div style="position: absolute; left: 0; right: 0; top: ${start * rh}px;">
            ${visible.slice(start, end).map((c) => this.renderRow(c))}
          </div>
        </div>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ui-commit-list': UiCommitList;
  }
}
