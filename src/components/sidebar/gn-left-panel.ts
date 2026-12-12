import { LitElement, html, css } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { sharedStyles } from '../../styles/shared-styles.ts';
import { loadJson, saveJson } from '../../utils/panel-persistence.ts';
import { repositoryStore } from '../../stores/index.ts';
import './gn-branch-list.ts';
import './gn-file-tree.ts';
import './gn-worktree-list.ts';
import './gn-stash-list.ts';
import './gn-tag-list.ts';
import './gn-remote-list.ts';
import './gn-submodule-list.ts';
import './gn-pull-request-list.ts';
import './gn-gitflow-panel.ts';
import type { GnPullRequestList } from './gn-pull-request-list.ts';

/**
 * Left panel container component.
 *
 * Group order is pinned (P1-S2): Working Copy → Branches → Tags → Stashes →
 * Remotes → Submodules (conditional) → Worktrees → Pull Requests → Git Flow.
 */
@customElement('gn-left-panel')
export class GnLeftPanel extends LitElement {
  static styles = [
    sharedStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        height: 100%;
        overflow: hidden;
      }

      .section {
        display: flex;
        flex-direction: column;
        min-height: 0;
      }

      .section-header {
        display: flex;
        align-items: center;
        gap: 6px;
        height: 28px;
        padding: 0 10px;
        font-size: var(--font-size-xs);
        font-weight: var(--font-weight-semibold);
        /* S4a: de-emphasized group header — small-caps gray. */
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: var(--color-text-secondary);
        background: var(--color-bg-tertiary);
        border-bottom: 1px solid var(--color-border);
        user-select: none;
        cursor: pointer;
        flex-shrink: 0;
      }

      .section-header:hover {
        background: var(--color-bg-hover);
        color: var(--color-text-primary);
      }

      .section-header .chevron {
        width: 12px;
        height: 12px;
        transition: transform var(--transition-fast);
        flex-shrink: 0;
      }

      .section-header .chevron.expanded {
        transform: rotate(90deg);
      }

      .section-header .title {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .section-header .count {
        font-size: 10px;
        color: var(--color-text-muted);
        background: var(--color-bg-secondary);
        padding: 1px 6px;
        border-radius: var(--radius-full);
        font-weight: var(--font-weight-normal);
      }

      .section-action {
        width: 20px;
        height: 20px;
        padding: 0;
        border: none;
        background: transparent;
        display: flex;
        align-items: center;
        justify-content: center;
        border-radius: var(--radius-sm);
        color: var(--color-text-muted);
        cursor: pointer;
        flex-shrink: 0;
        opacity: 0.65;
        transition: all var(--transition-fast);
      }

      .section-header:hover .section-action {
        opacity: 1;
      }

      .section-action:hover {
        background: var(--color-bg-hover);
        color: var(--color-text-primary);
      }

      .section-content {
        flex: 1;
        overflow-y: auto;
        overflow-x: hidden;
      }

      .branches-section {
        flex: 1;
        min-height: 120px;
      }

      /* Working Copy shares the flexible space with Branches (Tower shows
         both prominent); it sits above Branches in the pinned group order. */
      .working-copy-section {
        flex: 1 1 auto;
        min-height: 100px;
        border-bottom: 1px solid var(--color-border);
      }

      .refs-section {
        flex: 0 0 auto;
        max-height: 42%;
        border-top: 1px solid var(--color-border);
      }

      .branches-section.collapsed ~ .refs-section:not(.collapsed) {
        flex: 1 1 auto;
        max-height: none;
      }

      .section.collapsed .section-content {
        display: none;
      }

      .section.collapsed {
        flex: 0 0 auto;
        min-height: 0;
        max-height: none;
      }

      .placeholder {
        display: flex;
        align-items: center;
        justify-content: center;
        height: 100%;
        padding: var(--spacing-md);
        color: var(--color-text-muted);
        font-size: var(--font-size-sm);
        text-align: center;
      }

      /* S4b-1: History / Working Copy segmented switch at the panel top. */
      .mode-switch {
        display: flex;
        gap: 4px;
        padding: 6px 8px;
        border-bottom: 1px solid var(--color-border);
        flex-shrink: 0;
      }

      .mode-btn {
        flex: 1;
        padding: 4px 8px;
        border: 1px solid var(--color-border);
        border-radius: var(--radius-sm);
        background: var(--color-bg-secondary);
        color: var(--color-text-secondary);
        font-size: var(--font-size-xs);
        font-weight: var(--font-weight-medium);
        cursor: pointer;
        transition: background 0.15s ease, color 0.15s ease;
        user-select: none;
      }

      .mode-btn:hover {
        background: var(--color-bg-hover);
        color: var(--color-text-primary);
      }

      .mode-btn.active {
        /* S4a: single-accent discipline — active segment uses the accent. */
        background: color-mix(in srgb, var(--color-accent) 12%, transparent);
        border-color: color-mix(in srgb, var(--color-accent) 40%, transparent);
        color: var(--color-accent);
        font-weight: var(--font-weight-semibold);
      }
    `,
  ];

  @state() private repositoryPath: string | null = null;
  /** Which pane the center area shows (S4b-1). The shell owns persistence. */
  @property({ type: String }) centerMode: 'graph' | 'working-copy' = 'graph';
  @state() private worktreeCount: number = 0;
  @state() private stashCount: number = 0;
  @state() private tagCount: number = 0;
  @state() private pullRequestCount: number = 0;
  @state() private submoduleCount: number = 0;
  @state() private expandedSections = new Set<string>(['branches']);

  private unsubscribe?: () => void;

  /**
   * Expansion state is stored per repository under 'gn-sidebar-expanded'
   * (Record<repoPath, sectionId[]>). Tower keeps several sections open at
   * once, so there is NO mutual exclusion here — toggleSection is a pure
   * add/remove and every change is written back.
   */
  private static readonly EXPANDED_KEY = 'gn-sidebar-expanded';
  private static readonly DEFAULT_SECTIONS = ['working-copy', 'branches'];

  private loadExpansionFor(repoPath: string): Set<string> {
    const map = loadJson<Record<string, string[]>>(
      GnLeftPanel.EXPANDED_KEY,
      {}
    );
    const sections = map[repoPath];
    if (!Array.isArray(sections)) {
      return new Set(GnLeftPanel.DEFAULT_SECTIONS);
    }
    return new Set(sections);
  }

  private saveExpansion(): void {
    if (!this.repositoryPath) return;
    const map = loadJson<Record<string, string[]>>(
      GnLeftPanel.EXPANDED_KEY,
      {}
    );
    map[this.repositoryPath] = [...this.expandedSections];
    saveJson(GnLeftPanel.EXPANDED_KEY, map);
  }

  connectedCallback(): void {
    super.connectedCallback();
    // Get initial state
    const initialState = repositoryStore.getState();
    const activeRepo = initialState.getActiveRepository();
    this.repositoryPath = activeRepo?.repository.path ?? null;
    if (this.repositoryPath) {
      this.expandedSections = this.loadExpansionFor(this.repositoryPath);
    }

    // Subscribe to changes
    this.unsubscribe = repositoryStore.subscribe((state) => {
      const activeRepo = state.getActiveRepository();
      const nextPath = activeRepo?.repository.path ?? null;
      if (nextPath !== this.repositoryPath) {
        this.worktreeCount = 0;
        this.stashCount = 0;
        this.tagCount = 0;
        this.pullRequestCount = 0;
        this.submoduleCount = 0;
        // Expansion memory is per repo: switching tabs swaps the set,
        // never carries repo A's sections onto repo B.
        this.expandedSections = nextPath
          ? this.loadExpansionFor(nextPath)
          : new Set(GnLeftPanel.DEFAULT_SECTIONS);
      }
      this.repositoryPath = nextPath;
    });
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsubscribe?.();
  }

  render() {
    if (!this.repositoryPath) {
      return html`<div class="placeholder">No repository open</div>`;
    }

    const workingCopyExpanded = this.expandedSections.has('working-copy');
    const branchesExpanded = this.expandedSections.has('branches');
    const tagsExpanded = this.expandedSections.has('tags');
    const stashesExpanded = this.expandedSections.has('stashes');
    const remotesExpanded = this.expandedSections.has('remotes');
    const submodulesExpanded = this.expandedSections.has('submodules');
    const worktreesExpanded = this.expandedSections.has('worktrees');
    const pullRequestsExpanded = this.expandedSections.has('pull-requests');
    const gitflowExpanded = this.expandedSections.has('gitflow');

    return html`
      <!-- S4b-1: center-pane mode switch. The shell owns persistence and the
           center-pane layout; this only announces the request. -->
      <div class="mode-switch">
        <button
          class="mode-btn ${this.centerMode === 'graph' ? 'active' : ''}"
          data-mode="graph"
          title="Show the commit graph in the center pane"
          @click=${() => this.handleModeChange('graph')}
        >
          History
        </button>
        <button
          class="mode-btn ${this.centerMode === 'working-copy' ? 'active' : ''}"
          data-mode="working-copy"
          title="Show the working copy in the center pane"
          @click=${() => this.handleModeChange('working-copy')}
        >
          Working Copy
        </button>
      </div>

      <!-- Working Copy Section (P1-S2) - the changed-file tree, first group.
           file-selected bubbles composed from gn-file-tree straight up to the
           app-shell <aside>, so no intermediate forwarding is needed here. -->
      <section class="section working-copy-section ${workingCopyExpanded ? '' : 'collapsed'}">
        <header class="section-header" @click=${() => this.toggleSection('working-copy')}>
          ${this.renderChevron(workingCopyExpanded)}
          <span class="title">Working Copy</span>
        </header>
        <div class="section-content">
          <gn-file-tree
            .repositoryPath=${this.repositoryPath}
          ></gn-file-tree>
        </div>
      </section>

      <!-- Branches Section -->
      <section class="section branches-section ${branchesExpanded ? '' : 'collapsed'}">
        <header class="section-header" @click=${() => this.toggleSection('branches')}>
          ${this.renderChevron(branchesExpanded)}
          <span class="title">Branches</span>
        </header>
        <div class="section-content">
          <gn-branch-list
            .repositoryPath=${this.repositoryPath}
            @branch-checkout=${this.handleBranchCheckout}
            @branches-changed=${this.handleBranchesChanged}
          ></gn-branch-list>
        </div>
      </section>

      <!-- Tags Section - always show header for discoverability -->
      <section class="section refs-section ${tagsExpanded ? '' : 'collapsed'}">
        <header class="section-header" @click=${() => this.toggleSection('tags')}>
          ${this.renderChevron(tagsExpanded)}
          <span class="title">Tags</span>
          ${this.tagCount > 0 ? html`<span class="count">${this.tagCount}</span>` : ''}
          <button
            class="section-action"
            title="Create tag"
            @click=${this.handleCreateTag}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <line x1="12" y1="5" x2="12" y2="19"></line>
              <line x1="5" y1="12" x2="19" y2="12"></line>
            </svg>
          </button>
        </header>
        <!-- ONE template position, hidden with CSS when empty. Two separate
             html template literals made lit tear down and rebuild gn-tag-list
             every time the count crossed 0 — taking its embedded create-tag
             dialog with it, mid-edit, with no warning. gn-tag-list and
             gn-branch-list each already carry this exact fix internally; the
             same hazard one level up was never addressed. An external
             "git tag -d" picked up by the watcher is enough to trigger it. -->
        <div
          class="section-content"
          style=${this.tagCount > 0 ? '' : 'display: none;'}
        >
          <gn-tag-list
            .repositoryPath=${this.repositoryPath}
            @tags-changed=${this.handleTagsChanged}
            @tag-checkout=${this.handleTagCheckout}
            @tag-count-changed=${this.handleTagCountChanged}
          ></gn-tag-list>
        </div>
      </section>

      <!-- Stashes Section - header always visible, like Tags.
           Hiding the whole SECTION at count 0 hid it in exactly the state
           where a user goes looking for it: a dirty tree with nothing stashed
           yet. That also made gn-stash-list's "Stash Changes" button and its
           "No stashes" empty state unreachable, so stashing was keyboard-only
           for anyone who had never stashed before. Only the body is hidden;
           ONE template position, as above, because swapping literals on the
           count rebuilt <gn-stash-list> and anything stateful inside it. -->
      <section class="section refs-section ${stashesExpanded ? '' : 'collapsed'}">
        <header class="section-header" @click=${() => this.toggleSection('stashes')}>
          ${this.renderChevron(stashesExpanded)}
          <span class="title">Stashes</span>
          ${this.stashCount > 0 ? html`<span class="count">${this.stashCount}</span>` : ''}
        </header>
        <div class="section-content">
          <gn-stash-list
            .repositoryPath=${this.repositoryPath}
            @stash-applied=${this.handleStashApplied}
            @stash-created=${this.handleStashCreated}
            @stash-dropped=${this.handleStashDropped}
            @stash-count-changed=${this.handleStashCountChanged}
          ></gn-stash-list>
        </div>
      </section>

      <!-- Remotes Section (P1-S2) - header always visible for discoverability,
           like Stashes/Tags; the list itself renders its own empty state. -->
      <section class="section refs-section ${remotesExpanded ? '' : 'collapsed'}">
        <header class="section-header" @click=${() => this.toggleSection('remotes')}>
          ${this.renderChevron(remotesExpanded)}
          <span class="title">Remotes</span>
        </header>
        <div class="section-content">
          <gn-remote-list
            .repositoryPath=${this.repositoryPath}
          ></gn-remote-list>
        </div>
      </section>

      <!-- Submodules Section (P1-S2) - CONDITIONAL group: the header stays but
           the body hides at count 0 (single-template-position rule, same as
           Tags above). gn-submodule-list reports its count upward via
           submodule-count-changed; failures report 0 too, which hides the
           group — the safe state when the data could not be read. -->
      <section class="section refs-section ${submodulesExpanded ? '' : 'collapsed'}"
        style=${this.submoduleCount > 0 ? '' : 'display: none;'}>
        <header class="section-header" @click=${() => this.toggleSection('submodules')}>
          ${this.renderChevron(submodulesExpanded)}
          <span class="title">Submodules</span>
          ${this.submoduleCount > 0 ? html`<span class="count">${this.submoduleCount}</span>` : ''}
        </header>
        <div class="section-content">
          <gn-submodule-list
            .repositoryPath=${this.repositoryPath}
            @submodule-count-changed=${this.handleSubmoduleCountChanged}
          ></gn-submodule-list>
        </div>
      </section>

      <!-- Worktrees Section -->
      <section class="section refs-section ${worktreesExpanded ? '' : 'collapsed'}">
        <header class="section-header" @click=${() => this.toggleSection('worktrees')}>
          ${this.renderChevron(worktreesExpanded)}
          <span class="title">Worktrees</span>
          ${this.worktreeCount > 0 ? html`<span class="count">${this.worktreeCount}</span>` : ''}
          <button
            class="section-action"
            title="Manage worktrees"
            @click=${this.handleManageWorktrees}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <line x1="12" y1="5" x2="12" y2="19"></line>
              <line x1="5" y1="12" x2="19" y2="12"></line>
            </svg>
          </button>
        </header>
        <div class="section-content">
          <gn-worktree-list
            .repositoryPath=${this.repositoryPath}
            @worktrees-changed=${this.handleWorktreesChanged}
            @worktree-count-changed=${this.handleWorktreeCountChanged}
          ></gn-worktree-list>
        </div>
      </section>

      <!-- Pull Requests Section - collapsed by default ON PURPOSE. Its content
           is the only sidebar section backed by a REMOTE API (GitHub / GitLab /
           Bitbucket / Azure DevOps), so it loads only once the user expands it:
           the child's .expanded property is its lazy-load trigger, and nothing
           is fetched at app start. It keeps its own per-repository cache, so
           collapsing and re-expanding costs no further API calls. -->
      <section class="section refs-section ${pullRequestsExpanded ? '' : 'collapsed'}">
        <header class="section-header" @click=${() => this.toggleSection('pull-requests')}>
          ${this.renderChevron(pullRequestsExpanded)}
          <span class="title">Pull Requests</span>
          ${this.pullRequestCount > 0 ? html`<span class="count">${this.pullRequestCount}</span>` : ''}
          ${pullRequestsExpanded ? html`
            <button
              class="section-action"
              title="Refresh pull requests"
              aria-label="Refresh pull requests"
              @click=${this.handleRefreshPullRequests}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <polyline points="23 4 23 10 17 10"></polyline>
                <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"></path>
              </svg>
            </button>
          ` : ''}
        </header>
        <div class="section-content">
          <gn-pull-request-list
            .repositoryPath=${this.repositoryPath}
            .expanded=${pullRequestsExpanded}
            @pull-request-count-changed=${this.handlePullRequestCountChanged}
          ></gn-pull-request-list>
        </div>
      </section>

      <!-- Git Flow Section -->
      <section class="section refs-section ${gitflowExpanded ? '' : 'collapsed'}">
        <header class="section-header" @click=${() => this.toggleSection('gitflow')}>
          ${this.renderChevron(gitflowExpanded)}
          <span class="title">Git Flow</span>
        </header>
        <div class="section-content">
          <gn-gitflow-panel
            .repositoryPath=${this.repositoryPath}
          ></gn-gitflow-panel>
        </div>
      </section>
    `;
  }

  /** Forward the originating repo path (captured pre-await by the sidebar
   * handler) so the host pins the refresh to the repo the operation ran on,
   * not whichever tab is active if the user switched mid-operation. */
  private forwardRefresh(e?: Event): void {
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

  private handleStashApplied(e?: Event): void {
    this.forwardRefresh(e);
  }

  private handleStashCreated(e?: Event): void {
    this.forwardRefresh(e);
  }

  private handleStashDropped(e?: Event): void {
    this.forwardRefresh(e);
  }

  private handleTagCheckout(e?: Event): void {
    this.forwardRefresh(e);
  }

  private handleBranchCheckout(e?: Event): void {
    this.forwardRefresh(e);
  }

  private handleBranchesChanged(e?: Event): void {
    this.forwardRefresh(e);
  }

  private handleWorktreesChanged(e?: Event): void {
    this.forwardRefresh(e);
  }

  private handleWorktreeCountChanged(e: CustomEvent<{ count: number }>): void {
    this.worktreeCount = e.detail.count;
  }

  private handleManageWorktrees(e: Event): void {
    e.stopPropagation();
    this.dispatchEvent(new CustomEvent('manage-worktrees', {
      bubbles: true,
      composed: true,
    }));
  }

  private handleTagsChanged(e?: Event): void {
    this.forwardRefresh(e);
  }

  private toggleSection(section: string): void {
    const newExpanded = new Set(this.expandedSections);
    if (newExpanded.has(section)) {
      newExpanded.delete(section);
    } else {
      newExpanded.add(section);
    }
    this.expandedSections = newExpanded;
    this.saveExpansion();
  }

  /** S4b-1: announce a center-pane mode request; the shell persists it. */
  private handleModeChange(mode: 'graph' | 'working-copy'): void {
    this.dispatchEvent(
      new CustomEvent('mode-change', {
        detail: mode,
        bubbles: true,
        composed: true,
      })
    );
  }

  private handleStashCountChanged(e: CustomEvent<{ count: number }>): void {
    this.stashCount = e.detail.count;
  }

  private handleTagCountChanged(e: CustomEvent<{ count: number }>): void {
    this.tagCount = e.detail.count;
  }

  private handlePullRequestCountChanged(e: CustomEvent<{ count: number }>): void {
    this.pullRequestCount = e.detail.count;
  }

  private handleSubmoduleCountChanged(e: CustomEvent<{ count: number }>): void {
    this.submoduleCount = e.detail.count;
  }

  /**
   * Explicit refresh of the pull request list. Called directly on the child
   * rather than dispatched as an event, because this element would be the only
   * possible listener - an event would just be a longer way to reach the same
   * instance.
   */
  private handleRefreshPullRequests(e: Event): void {
    // The button sits inside the header that toggles the section.
    e.stopPropagation();
    const list = this.renderRoot.querySelector('gn-pull-request-list') as GnPullRequestList | null;
    void list?.refresh();
  }

  private handleCreateTag(e: Event): void {
    e.stopPropagation();
    // Dispatch event for app-shell to handle (since the dialog in gn-tag-list may be hidden)
    this.dispatchEvent(new CustomEvent('create-tag', {
      bubbles: true,
      composed: true,
    }));
  }

  private renderChevron(expanded: boolean) {
    return html`
      <svg class="chevron ${expanded ? 'expanded' : ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <polyline points="9 18 15 12 9 6"></polyline>
      </svg>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'gn-left-panel': GnLeftPanel;
  }
}
