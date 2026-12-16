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
import { sharedStyles } from '../../styles/shared-styles.ts';
import { getCommitHistory, getCommitTotal } from '../../services/git/repository.ts';
import { getRefsByCommit } from '../../services/git/diff-blame.ts';
import type { Commit, RefInfo, RefsByCommit } from '../../types/git.types.ts';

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
const ROW_HEIGHT = 30;
const DENSE_ROW_HEIGHT = 25;
const OVERSCAN_ROWS = 15;
const LOAD_MORE_PX = 500;

@customElement('ui-commit-list')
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

    .cl-head {
      position: sticky;
      top: 0;
      z-index: 5;
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 5px 12px;
      font-size: 11px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--text-3);
      background: var(--bg);
      border-bottom: 1px solid var(--border);
    }

    .commit-row {
      display: flex;
      align-items: center;
      gap: 10px;
      width: 100%;
      text-align: left;
      padding: 0 12px;
      min-height: 30px;
      border: none;
      background: none;
      font: inherit;
      color: inherit;
      cursor: pointer;
      border-left: 2px solid transparent;
      box-sizing: border-box;
    }

    :host(.dense) .commit-row {
      min-height: 25px;
    }

    .commit-row:hover {
      background: var(--bg-hover);
    }

    .commit-row.selected {
      background: var(--bg-selected);
      border-left-color: var(--accent);
    }

    .cg {
      width: 26px;
      flex-shrink: 0;
      display: none;
      align-items: center;
      justify-content: center;
      position: relative;
    }

    :host(.graph-on) .cg {
      display: flex;
    }

    .cg .dot {
      width: 9px;
      height: 9px;
      border-radius: 50%;
      background: var(--accent);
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
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      display: flex;
      align-items: center;
      gap: 0;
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

    .c-author {
      width: 110px;
      flex-shrink: 0;
      color: var(--text-2);
      font-size: 12px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .c-date {
      width: 92px;
      flex-shrink: 0;
      color: var(--text-3);
      font-size: 12px;
      text-align: right;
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
        this.error = history.error?.message ?? 'Failed to load commit history';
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
      this.error = err instanceof Error ? err.message : 'Failed to load commit history';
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
        this.notify({ message: 'Failed to load more history', type: 'error' });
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
      this.notify({ message: 'Failed to copy the commit id', type: 'error' });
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
    return new Date(timestamp * 1000).toISOString().slice(0, 10);
  }

  private badgeClass(r: RefInfo): string {
    if (r.isHead) return 'head';
    if (r.refType === 'tag') return 'tag';
    if (r.refType === 'remoteBranch') return 'remote';
    return 'branch';
  }

  private renderRow(commit: Commit) {
    const refs = this.refsByCommit[commit.oid] ?? [];
    const selected = commit.oid === this.selectedOid;
    return html`
      <button
        class="commit-row ${selected ? 'selected' : ''}"
        data-oid=${commit.oid}
        role="option"
        aria-selected=${selected ? 'true' : 'false'}
        title=${commit.oid}
        @click=${(e: MouseEvent) => this.handleRowClick(e, commit.oid)}
        @dblclick=${(e: MouseEvent) => this.handleRowDblClick(e, commit.oid)}
      >
        <span class="cg" aria-hidden="true">
          <span class="stem"></span>
          <span class="dot"></span>
        </span>
        <span class="c-subj">
          ${commit.summary ?? commit.message}
          ${refs.map(
            (r) => html`<span class="ref-badge ${this.badgeClass(r)}" title=${r.name}>
              ${r.isHead ? '⎇ ' : r.refType === 'tag' ? '🏷 ' : ''}${r.shorthand}
            </span>`,
          )}
        </span>
        <span class="c-author" title=${commit.author.name}>${commit.author.name}</span>
        <span class="c-date">${this.formatDate(commit.timestamp)}</span>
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
        <span class="vh-title">History</span>
        <span class="vh-sub">
          ${this.hasCompletedLoad && !this.error
            ? `${visible.length} commit${visible.length === 1 ? '' : 's'}`
            : ''}
        </span>
      </div>
      <div
        class="view-body"
        tabindex="0"
        role="listbox"
        aria-label="Commit history"
        @scroll=${this.handleScroll}
        @keydown=${this.handleKeyDown}
      >
        <div class="cl-head">
          <span style="width: 26px"></span>
          <span style="flex: 1">Commit</span>
          <span style="width: 110px">Author</span>
          <span style="width: 92px; text-align: right">Date</span>
        </div>
        ${this.error
          ? html`<div class="error-panel" role="alert">
              ${this.error}
              <button @click=${() => void this.load()}>Retry</button>
            </div>`
          : nothing}
        ${this.loading && !this.hasCompletedLoad
          ? html`<div class="spinner" role="status">Loading history…</div>`
          : nothing}
        ${this.hasCompletedLoad && !this.error && visible.length === 0
          ? html`<div class="empty-note">
              ${this.searchFilter?.query || this.refFilter ? 'No commits match.' : 'No commits yet.'}
            </div>`
          : nothing}
        {/* Fixed-height sizer + translated window. Keeping the scroll extent
            constant (visible.length * rh) means the scroller's scrollHeight
            never changes while scrolling, so the browser's live scroll position
            is never re-clamped or fought by spacer resize — the stable fix for
            the windowed list's wheel runaway. The visible slice is absolutely
            positioned at top = start * rh inside the sizer. */}
        <div class="cl-sizer" style="height: ${visible.length * rh}px; position: relative;">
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
