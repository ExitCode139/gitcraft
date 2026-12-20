/**
 * ui-sidebar (Tower UI rewrite, Task 8) — the left navigation column.
 *
 * Replaces gn-left-panel (deleted with this task). One-to-one with the
 * prototype's #sidebar (docs/prototypes/2026-12-13-tower-replica.html):
 * a 250px column of `.side-row` entries under `.sec-label` section heads —
 * Working Copy + History mode rows, a Branches section (Local / Remote
 * toggles hosting ui-branch-list), a Tags section (All tags toggle hosting
 * ui-tag-list), Stashes + Pull Requests mode rows — and a `#side-bottom`
 * filter box that narrows every ref row in the column.
 *
 * Contract kept verbatim from the old panel (the shell's <aside> bindings
 * listen on the element itself, events bubble composed out of the shadow
 * root): mode-change, clear-ref-filter (the History row is the "back to the
 * full list" gesture), create-branch, create-tag, open-settings (palette
 * only now — the prototype has no settings row). The embedded lists keep
 * dispatching their own events (branch-selected, tag-selected,
 * reveal-in-history, …) straight through this host; nothing is re-wrapped.
 *
 * Tower layout guardrails carried over:
 * 1. Collapsed section bodies stay MOUNTED (display:none, never unmounted)
 *    so embedded dialogs and list state survive a collapse/expand cycle.
 * 2. Expansion memory is per repository under 'gn-sidebar-tree-expanded'
 *    (the old panel's key, kept so saved layouts survive the rename).
 * 3. A repository tab switch swaps the expansion set and clears every badge;
 *    no repo-A numbers may leak onto repo B.
 *
 * Badges: Working Copy = staged + unstaged (repositoryStore); Tags = the
 * embedded ui-tag-list's tag-count-changed; Stashes = a direct getStashes
 * read on connect and on repository-refresh (the stash list itself lives in
 * the center pane, so a hidden second instance would only double the read).
 * Pull Requests carries no badge: there is no provider-agnostic count source
 * short of mounting ui-pr-list, and the prototype badge is display-only.
 */

import { LitElement, html, css, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { sharedStyles } from '../../styles/shared-styles.ts';
import { repositoryStore } from '../../stores/index.ts';
import { loadJson, saveJson } from '../../utils/panel-persistence.ts';
import { getStashes } from '../../services/git/branches-tags.ts';
import { getSubmodules } from '../../services/git/remotes.ts';
import type { Branch, Tag } from '../../types/git.types.ts';
import type { RefFilter } from './ref-filter.ts';
import './ui-branch-list.ts';
import './ui-tag-list.ts';
import './ui-worktree-list.ts';
import './ui-submodule-list.ts';

type SidebarMode = 'graph' | 'working-copy' | 'stashes' | 'pull-requests' | 'branches-review' | 'forks';

/** Prototype default: Local and Tags open, Remote closed. Worktrees and
 *  Submodules added by the §12 sidebar-sections wave: open by default when
 *  visible (Tower shows them as top-level sections; Submodules only renders at
 *  all when the repo has some). */
const DEFAULT_SECTIONS = ['local', 'tags', 'worktrees', 'submodules'];

@customElement('ui-sidebar')
export class UiSidebar extends LitElement {
  static styles = [sharedStyles, css`
    :host {
      display: flex;
      flex-direction: column;
      height: 100%;
      min-height: 0;
      overflow: hidden;
      background: var(--bg-sidebar);
      border-right: 1px solid var(--border);
      color: var(--text-2);
      font-size: 13px;
    }

    .side-scroll {
      flex: 1;
      overflow-y: auto;
      overflow-x: hidden;
      padding: 6px 0;
    }

    .side-row {
      display: flex;
      align-items: center;
      gap: 7px;
      width: 100%;
      padding: 4px 10px;
      text-align: left;
      color: var(--text-2);
      position: relative;
      min-height: 27px;
      border: none;
      background: none;
      font: inherit;
      cursor: pointer;
      user-select: none;
    }

    .side-row:hover {
      background: var(--bg-hover);
      color: var(--text);
    }

    .side-row.active {
      background: var(--bg-selected);
      color: var(--text);
    }

    .side-row.active .side-title {
      font-weight: 600;
    }

    .side-title {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .badge {
      font-size: 11px;
      color: var(--text-3);
      background: var(--bg-tertiary);
      border-radius: 9px;
      padding: 0 6px;
      flex-shrink: 0;
    }

    .chev {
      width: 13px;
      height: 13px;
      flex-shrink: 0;
      color: var(--text-3);
      transition: transform 0.12s;
    }

    .chev.open {
      transform: rotate(90deg);
    }

    .ric {
      width: 15px;
      height: 15px;
      flex-shrink: 0;
    }

    .indent-1 {
      padding-left: 22px;
    }

    .side-empty {
      padding: 4px 12px 4px 38px;
      color: var(--text-3);
      font-size: 12px;
    }

    .sec-label {
      padding: 9px 12px 3px;
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.05em;
      text-transform: uppercase;
      color: var(--text-3);
      display: flex;
      align-items: center;
      gap: 6px;
    }

    .sec-label button {
      color: var(--text-3);
      padding: 1px 3px;
      border-radius: 4px;
      border: none;
      background: none;
      cursor: pointer;
      display: flex;
      align-items: center;
    }

    .sec-label button:hover {
      background: var(--bg-hover);
      color: var(--text);
    }

    /* Tower's "Hide" link: pushed to the label's right edge, sentence case
       (the label itself is uppercase). */
    .sec-label .sec-hide {
      margin-left: auto;
      text-transform: none;
      font-weight: 500;
      font-size: 11px;
    }

    /* Collapsed bodies stay mounted (guardrail 1): hidden, never unmounted. */
    .side-body.collapsed {
      display: none;
    }

    #side-bottom {
      flex-shrink: 0;
      border-top: 1px solid var(--border);
      padding: 7px 9px;
    }

    #side-filter {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 5px 9px;
      background: var(--bg-input);
      border: 1px solid var(--border);
      border-radius: 7px;
      color: var(--text-3);
    }

    #side-filter:focus-within {
      border-color: var(--accent);
    }

    #side-filter input {
      flex: 1;
      background: none;
      border: none;
      outline: none;
      color: var(--text);
      font-size: 12px;
      min-width: 0;
    }

    .placeholder {
      display: flex;
      align-items: center;
      justify-content: center;
      height: 100%;
      padding: 16px;
      color: var(--text-3);
      font-size: 12.5px;
      text-align: center;
    }
  `];

  /** Which pane the center shows; the shell owns persistence. */
  @property({ type: String })
  centerMode: SidebarMode = 'graph';

  /**
   * The shell's active ref filter, passed straight through to the branch/tag
   * lists so the row that produced the filter gets marked (user-reported
   * 2026-12-18: clicking a tag left the tree without selection feedback).
   */
  @property({ attribute: false }) activeRef: RefFilter | null = null;

  @state() private repositoryPath: string | null = null;
  @state() private expandedSections = new Set<string>(DEFAULT_SECTIONS);
  @state() private refFilterQuery = '';
  @state() private wcCount = 0;
  @state() private tagCount = 0;
  @state() private stashCount = 0;
  /** Submodule count drives the Submodules section's visibility: submodules are
   *  opt-in per repo, and a permanently-empty section in the 250px column is
   *  noise, so the section is hidden entirely when this is 0. */
  @state() private submoduleCount = 0;

  private static readonly EXPANDED_KEY = 'gn-sidebar-tree-expanded';
  private static readonly KNOWN_SECTIONS = ['local', 'remote', 'tags', 'worktrees', 'submodules'];

  private unsubscribe?: () => void;
  private boundHandleSlash?: (e: KeyboardEvent) => void;
  private boundHandleRefresh?: () => void;

  connectedCallback(): void {
    super.connectedCallback();
    const initialState = repositoryStore.getState();
    const activeRepo = initialState.getActiveRepository();
    this.repositoryPath = activeRepo?.repository.path ?? null;
    this.wcCount = this.countWorkingFiles(activeRepo);
    if (this.repositoryPath) {
      this.expandedSections = this.loadExpansionFor(this.repositoryPath);
      void this.refreshStashCount(this.repositoryPath);
      void this.refreshSubmoduleCount(this.repositoryPath);
    }
    // The Submodules section's visibility depends on the count, and submodule
    // add/remove (via the dialog) lands as a `repository-refresh` (the shell's
    // refreshConflictDialogRepo → handleRefresh broadcast), so re-read it here
    // — otherwise the section would not appear until the next tab switch.
    this.boundHandleRefresh = (): void => {
      if (this.repositoryPath) void this.refreshSubmoduleCount(this.repositoryPath);
    };
    window.addEventListener('repository-refresh', this.boundHandleRefresh);

    this.unsubscribe = repositoryStore.subscribe((state) => {
      const activeRepo = state.getActiveRepository();
      const nextPath = activeRepo?.repository.path ?? null;
      const switched = nextPath !== this.repositoryPath;
      if (switched) {
        // Guardrail 3: badges never survive a tab switch unread.
        this.wcCount = 0;
        this.tagCount = 0;
        this.stashCount = 0;
        this.submoduleCount = 0;
        this.expandedSections = nextPath
          ? this.loadExpansionFor(nextPath)
          : new Set(DEFAULT_SECTIONS);
      }
      this.repositoryPath = nextPath;
      this.wcCount = this.countWorkingFiles(activeRepo);
      // Submodule visibility is per-repo. Re-read it for the new tab AFTER
      // repositoryPath is updated — refreshSubmoduleCount stale-guards on it,
      // so calling it before the rebind would drop the read.
      if (switched && nextPath) void this.refreshSubmoduleCount(nextPath);
    });

    // Prototype affordance: "/" focuses the ref filter from anywhere outside
    // a text field.
    this.boundHandleSlash = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || target?.isContentEditable) return;
      e.preventDefault();
      const input = this.shadowRoot?.querySelector<HTMLInputElement>('#side-filter-input');
      input?.focus();
      input?.select();
    };
    window.addEventListener('keydown', this.boundHandleSlash);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsubscribe?.();
    if (this.boundHandleSlash) {
      window.removeEventListener('keydown', this.boundHandleSlash);
    }
    if (this.boundHandleRefresh) {
      window.removeEventListener('repository-refresh', this.boundHandleRefresh);
    }
  }

  private countWorkingFiles(
    repo: { stagedFiles?: unknown[]; unstagedFiles?: unknown[] } | null | undefined,
  ): number {
    if (!repo) return 0;
    return (repo.stagedFiles?.length ?? 0) + (repo.unstagedFiles?.length ?? 0);
  }

  private loadExpansionFor(repoPath: string): Set<string> {
    const map = loadJson<Record<string, string[]>>(UiSidebar.EXPANDED_KEY, {});
    const sections = map[repoPath];
    if (!Array.isArray(sections)) return new Set(DEFAULT_SECTIONS);
    // The key predates the Tower sidebar (old panel stored 'history' /
    // 'branches' / 'remotes' / 'worktrees' …). A saved set made only of
    // keys the new anatomy does not know falls back to the prototype
    // default instead of collapsing every section silently.
    const known = sections.filter((s) => UiSidebar.KNOWN_SECTIONS.includes(s));
    if (known.length === 0 && sections.length > 0) return new Set(DEFAULT_SECTIONS);
    return new Set(known);
  }

  private saveExpansion(): void {
    if (!this.repositoryPath) return;
    const map = loadJson<Record<string, string[]>>(UiSidebar.EXPANDED_KEY, {});
    map[this.repositoryPath] = [...this.expandedSections];
    saveJson(UiSidebar.EXPANDED_KEY, map);
  }

  private toggleSection(section: string): void {
    const next = new Set(this.expandedSections);
    if (next.has(section)) next.delete(section);
    else next.add(section);
    this.expandedSections = next;
    this.saveExpansion();
  }

  private async refreshStashCount(repoPath: string): Promise<void> {
    const result = await getStashes(repoPath);
    // Stale reads (repo switched mid-flight) must not paint the new repo's
    // badge with the old repo's number.
    if (repoPath !== this.repositoryPath) return;
    this.stashCount = result.success && Array.isArray(result.data) ? result.data.length : 0;
  }

  private async refreshSubmoduleCount(repoPath: string): Promise<void> {
    const result = await getSubmodules(repoPath);
    // Stale reads (repo switched mid-flight) must not decide the new repo's
    // section visibility with the old repo's count.
    if (repoPath !== this.repositoryPath) return;
    this.submoduleCount = result.success && Array.isArray(result.data) ? result.data.length : 0;
  }

  private handleModeChange(mode: SidebarMode): void {
    this.dispatchEvent(
      new CustomEvent('mode-change', { detail: mode, bubbles: true, composed: true })
    );
  }

  /**
   * The old panel's forwardRefresh, verbatim: a branch-checkout /
   * branches-changed from an embedded branch list becomes (1) a
   * repository-changed for the shell's conflict-dialog refresh and (2) an
   * intermediate window repository-refresh — source 'sidebar-panel', which
   * the sidebar lists themselves ignore so they never double-load after the
   * list that triggered the refresh already reloaded.
   */
  private handleBranchListRefresh(e?: Event): void {
    const repoPath = (e as CustomEvent<{ repositoryPath?: string }> | undefined)?.detail
      ?.repositoryPath;
    this.dispatchEvent(
      new CustomEvent('repository-changed', {
        detail: repoPath ? { repositoryPath: repoPath } : undefined,
        bubbles: true,
        composed: true,
      })
    );
    window.dispatchEvent(
      new CustomEvent('repository-refresh', {
        detail: { ...(repoPath ? { repoPath } : {}), source: 'sidebar-panel' },
      })
    );
  }

  /**
   * A worktree was added/removed from the sidebar Worktrees section. Forward a
   * PLAIN repository-refresh (no `sidebar-panel` marker) so the embedded
   * branch list reloads and its worktree badges stay in sync — unlike
   * handleBranchListRefresh, whose source marker is ignored by the very list
   * that triggered it, here the stale consumer (branch badges) is a DIFFERENT
   * list than the one that acted. The worktree list re-reads once more, which
   * is harmless for a rare operation.
   */
  private handleWorktreesChanged(e?: Event): void {
    const repoPath = (e as CustomEvent<{ repositoryPath?: string }> | undefined)?.detail
      ?.repositoryPath ?? this.repositoryPath;
    window.dispatchEvent(
      new CustomEvent('repository-refresh', {
        detail: { ...(repoPath ? { repoPath } : {}) },
      })
    );
  }

  private handleHistoryClick(): void {
    this.handleModeChange('graph');
    // Tower layout (G3): the History row is the "back to the full list"
    // gesture — clear any sidebar ref filter on the way.
    this.dispatchEvent(
      new CustomEvent('clear-ref-filter', { bubbles: true, composed: true })
    );
  }

  private handleCreateBranch(): void {
    this.dispatchEvent(
      new CustomEvent('create-branch', {
        bubbles: true,
        composed: true,
        detail: { startPoint: undefined },
      })
    );
  }

  private handleCreateTag(): void {
    this.dispatchEvent(new CustomEvent('create-tag', { bubbles: true, composed: true }));
  }

  private handleTagCountChanged(e: CustomEvent<{ count: number }>): void {
    this.tagCount = e.detail.count;
  }

  private handleFilterInput(e: Event): void {
    this.refFilterQuery = (e.target as HTMLInputElement).value;
  }

  render() {
    if (!this.repositoryPath) {
      return html`<div class="placeholder">No repository open</div>`;
    }

    const localOpen = this.expandedSections.has('local');
    const remoteOpen = this.expandedSections.has('remote');
    const tagsOpen = this.expandedSections.has('tags');
    const worktreesOpen = this.expandedSections.has('worktrees');
    const submodulesOpen = this.expandedSections.has('submodules');

    return html`
      <div class="side-scroll">
        <div class="sec-label">
          Workspace
          <button
            class="sec-hide"
            title="Hide the sidebar"
            @click=${this.handleHideSidebar}
          >
            Hide
          </button>
        </div>
        <button
          class="side-row ${this.centerMode === 'working-copy' ? 'active' : ''}"
          data-view="working-copy"
          title="Show the working copy in the center pane"
          @click=${() => this.handleModeChange('working-copy')}
        >
          ${ICON.wc}
          <span class="side-title">Working Copy</span>
          ${this.wcCount > 0 ? html`<span class="badge">${this.wcCount}</span>` : nothing}
        </button>
        <button
          class="side-row ${this.centerMode === 'graph' ? 'active' : ''}"
          data-view="history"
          title="Show the commit history in the center pane"
          @click=${this.handleHistoryClick}
        >
          ${ICON.hist}
          <span class="side-title">History</span>
        </button>
        <button
          class="side-row ${this.centerMode === 'stashes' ? 'active' : ''}"
          data-view="stashes"
          title="Show stashes in the center pane"
          @click=${() => this.handleModeChange('stashes')}
        >
          ${ICON.stash}
          <span class="side-title">Stashes</span>
          ${this.stashCount > 0 ? html`<span class="badge">${this.stashCount}</span>` : nothing}
        </button>
        <button
          class="side-row ${this.centerMode === 'pull-requests' ? 'active' : ''}"
          data-view="pull-requests"
          title="Show pull requests in the center pane"
          @click=${() => this.handleModeChange('pull-requests')}
        >
          ${ICON.pr}
          <span class="side-title">Pull Requests</span>
        </button>
        <button
          class="side-row ${this.centerMode === 'branches-review' ? 'active' : ''}"
          data-view="branches-review"
          title="Review how a branch relates to its base — ahead/behind, commits, changed files"
          @click=${() => this.handleModeChange('branches-review')}
        >
          ${ICON.review}
          <span class="side-title">Branches Review</span>
        </button>

        <!-- Account-level GitHub features live in their own top-level block,
             level with Workspace: they operate on the connected GitHub account,
             not on the open repository, so sitting inside Workspace (which reads
             as "this repo") misleads. Future account-level features join here. -->
        <div class="sec-label">GitHub</div>
        <button
          class="side-row ${this.centerMode === 'forks' ? 'active' : ''}"
          data-view="forks"
          title="See which of your GitHub forks are behind their parents and sync them"
          @click=${() => this.handleModeChange('forks')}
        >
          ${ICON.fork}
          <span class="side-title">Forks</span>
        </button>

        <div class="sec-label">
          Branches
          <button title="Create branch…" aria-label="Create branch" @click=${this.handleCreateBranch}>
            ${ICON.plus}
          </button>
        </div>
        <button class="side-row" data-node="local" @click=${() => this.toggleSection('local')}>
          ${this.chevron(localOpen)}
          ${ICON.branch}
          <span class="side-title">Local</span>
        </button>
        <div class="side-body ${localOpen ? '' : 'collapsed'}">
          <ui-branch-list
            .repositoryPath=${this.repositoryPath}
            .treeEmbed=${true}
            .filterQuery=${this.refFilterQuery}
            .activeRef=${this.activeRef}
            @branch-checkout=${this.handleBranchListRefresh}
            @branches-changed=${this.handleBranchListRefresh}
          ></ui-branch-list>
        </div>
        <div class="sec-label">
          Tags
          <button title="Create tag…" aria-label="Create tag" @click=${this.handleCreateTag}>
            ${ICON.plus}
          </button>
        </div>
        <button class="side-row" data-node="tags" @click=${() => this.toggleSection('tags')}>
          ${this.chevron(tagsOpen)}
          ${ICON.tag}
          <span class="side-title">All tags</span>
          ${this.tagCount > 0 ? html`<span class="badge">${this.tagCount}</span>` : nothing}
        </button>
        <div class="side-body ${tagsOpen ? '' : 'collapsed'}">
          <ui-tag-list
            .repositoryPath=${this.repositoryPath}
            .filterQuery=${this.refFilterQuery}
            .activeRef=${this.activeRef}
            @tag-count-changed=${this.handleTagCountChanged}
          ></ui-tag-list>
        </div>

        <!-- Tower full-sidebar reference (2026-12-18): Remotes is a TOP-LEVEL
             section peer of Branches and Tags, not nested inside Branches. -->
        <div class="sec-label">Remotes</div>
        <button class="side-row" data-node="remote" @click=${() => this.toggleSection('remote')}>
          ${this.chevron(remoteOpen)}
          ${ICON.remote}
          <span class="side-title">Remote</span>
        </button>
        <div class="side-body ${remoteOpen ? '' : 'collapsed'}">
          <ui-branch-list
            .repositoryPath=${this.repositoryPath}
            .treeEmbed=${true}
            .scope=${'remote'}
            .filterQuery=${this.refFilterQuery}
            .activeRef=${this.activeRef}
            @branch-checkout=${this.handleBranchListRefresh}
            @branches-changed=${this.handleBranchListRefresh}
          ></ui-branch-list>
        </div>

        <!-- §12 sidebar-sections wave: Worktrees is a TOP-LEVEL section peer of
             Branches / Tags / Remotes (Tower shows it there). The body stays
             mounted when collapsed (guardrail 1); adding a worktree stays at
             the existing worktree-dialog entry point, so no "+" here. -->
        <div class="sec-label">Worktrees</div>
        <button class="side-row" data-node="worktrees" @click=${() => this.toggleSection('worktrees')}>
          ${this.chevron(worktreesOpen)}
          ${ICON.worktree}
          <span class="side-title">Worktrees</span>
        </button>
        <div class="side-body ${worktreesOpen ? '' : 'collapsed'}">
          <ui-worktree-list
            .repositoryPath=${this.repositoryPath}
            @worktrees-changed=${this.handleWorktreesChanged}
          ></ui-worktree-list>
        </div>

        <!-- §12 sidebar-sections wave: Submodules is a TOP-LEVEL section peer,
             but hidden ENTIRELY when the repo has none — submodules are opt-in
             per repo and a permanently-empty section in the 250px column is
             noise (the count is re-read on repository-refresh, so the section
             appears as soon as the first submodule is added via the dialog).
             Row clicks delegate to the Submodules dialog (manage-submodules);
             the guarded init/update/remove flows stay in one place. -->
        ${this.submoduleCount > 0
          ? html`
            <div class="sec-label">Submodules</div>
            <button class="side-row" data-node="submodules" @click=${() => this.toggleSection('submodules')}>
              ${this.chevron(submodulesOpen)}
              ${ICON.submodule}
              <span class="side-title">Submodules</span>
            </button>
            <div class="side-body ${submodulesOpen ? '' : 'collapsed'}">
              <ui-submodule-list
                .repositoryPath=${this.repositoryPath}
              ></ui-submodule-list>
            </div>
          `
          : nothing}
      </div>
      <div id="side-bottom">
        <div id="side-filter">
          ${ICON.search}
          <input
            id="side-filter-input"
            type="text"
            placeholder="Filter refs…  ( / )"
            .value=${this.refFilterQuery}
            @input=${this.handleFilterInput}
          />
        </div>
      </div>
    `;
  }

  /** Tower's Workspace-head "Hide" link: ask the shell to collapse the panel. */
  private handleHideSidebar = (): void => {
    this.dispatchEvent(
      new CustomEvent('toggle-left-panel', { bubbles: true, composed: true }),
    );
  };

  private chevron(open: boolean) {
    return html`
      <svg class="chev ${open ? 'open' : ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
        <polyline points="9 18 15 12 9 6"></polyline>
      </svg>
    `;
  }
}

/** Original minimal stroke icons (no Tower art copied), same lineage as the
 *  old left panel's renderModeIcon set. */
const ICON = {
  wc: html`
    <svg class="ric" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
      <path d="M12 20h9"></path>
      <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"></path>
    </svg>
  `,
  hist: html`
    <svg class="ric" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
      <circle cx="6" cy="6" r="2"></circle>
      <circle cx="6" cy="18" r="2"></circle>
      <circle cx="18" cy="12" r="2"></circle>
      <path d="M6 8v8"></path>
      <path d="M8 6h6a2 2 0 0 1 2 2v2"></path>
    </svg>
  `,
  branch: html`
    <svg class="ric" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
      <line x1="6" y1="3" x2="6" y2="15"></line>
      <circle cx="18" cy="6" r="3"></circle>
      <circle cx="6" cy="18" r="3"></circle>
      <path d="M18 9a9 9 0 0 1-9 9"></path>
    </svg>
  `,
  remote: html`
    <svg class="ric" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
      <circle cx="12" cy="12" r="10"></circle>
      <line x1="2" y1="12" x2="22" y2="12"></line>
      <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"></path>
    </svg>
  `,
  worktree: html`
    <svg class="ric" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
      <circle cx="6" cy="6" r="3"></circle>
      <circle cx="18" cy="18" r="3"></circle>
      <path d="M6 9v3a3 3 0 0 0 3 3h6"></path>
    </svg>
  `,
  submodule: html`
    <svg class="ric" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
      <path d="M12 2v6"></path>
      <circle cx="12" cy="10" r="2"></circle>
      <path d="M12 12v4a4 4 0 0 0 4 4h2"></path>
      <circle cx="20" cy="20" r="2"></circle>
    </svg>
  `,
  tag: html`
    <svg class="ric" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
      <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"></path>
      <line x1="7" y1="7" x2="7.01" y2="7"></line>
    </svg>
  `,
  stash: html`
    <svg class="ric" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
      <path d="M4 8h16v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Z"></path>
      <path d="M4 8l2-4h12l2 4"></path>
      <path d="M10 12h4"></path>
    </svg>
  `,
  pr: html`
    <svg class="ric" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
      <circle cx="6" cy="6" r="2"></circle>
      <circle cx="6" cy="18" r="2"></circle>
      <circle cx="18" cy="18" r="2"></circle>
      <path d="M6 8v8"></path>
      <path d="M13 6l3-3 3 3"></path>
      <path d="M16 3v8a4 4 0 0 1-4 4h-2"></path>
    </svg>
  `,
  review: html`
    <svg class="ric" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
      <path d="M16 3l4 4-4 4"></path>
      <path d="M20 7H8"></path>
      <path d="M8 21l-4-4 4-4"></path>
      <path d="M4 17h12"></path>
    </svg>
  `,
  fork: html`
    <svg class="ric" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
      <circle cx="6" cy="5" r="2"></circle>
      <circle cx="18" cy="5" r="2"></circle>
      <circle cx="12" cy="19" r="2"></circle>
      <path d="M6 7v2a3 3 0 0 0 3 3h6a3 3 0 0 0 3-3V7"></path>
      <path d="M12 12v5"></path>
    </svg>
  `,
  plus: html`
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
      <line x1="12" y1="5" x2="12" y2="19"></line>
      <line x1="5" y1="12" x2="19" y2="12"></line>
    </svg>
  `,
  search: html`
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
      <circle cx="11" cy="11" r="8"></circle>
      <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
    </svg>
  `,
};

declare global {
  interface HTMLElementTagNameMap {
    'ui-sidebar': UiSidebar;
  }
}

// Type-only references so the imported types stay load-bearing for consumers
// that re-export this module (branches/tags flow through the embedded lists).
export type { Branch, Tag };