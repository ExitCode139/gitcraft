import { LitElement, html, css, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { sharedStyles } from '../../styles/shared-styles.ts';
import { loadJson, saveJson } from '../../utils/panel-persistence.ts';
import { repositoryStore } from '../../stores/index.ts';
import './gn-branch-list.ts';
import './gn-worktree-list.ts';
import './gn-tag-list.ts';
import './gn-remote-list.ts';
import './gn-submodule-list.ts';
import './gn-gitflow-panel.ts';
import type { Branch } from '../../types/git.types.ts';

/**
 * Left panel — Tower-style navigation tree (P1-S5 Task 1).
 *
 * Workspace mode entries (Working Copy / History / Stashes / Pull Requests),
 * History-expandable children (Branches / Tags / Remotes), a
 * collapsed-by-default "more" group (Worktrees / Submodules / Git Flow) and a
 * bottom Settings node. The panel announces mode requests and forwards list
 * events; the shell owns persistence and the center-pane layout.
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

      .tree {
        display: flex;
        flex-direction: column;
        height: 100%;
        overflow-y: auto;
        overflow-x: hidden;
      }

      .tree-group-label {
        padding: 8px 10px 4px;
        font-size: var(--font-size-xs);
        font-weight: var(--font-weight-semibold);
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: var(--color-text-muted);
        user-select: none;
      }

      .tree-mode,
      .tree-node-header {
        display: flex;
        align-items: center;
        gap: 6px;
        width: 100%;
        height: 28px;
        padding: 0 10px;
        border: none;
        background: transparent;
        color: var(--color-text-secondary);
        font-size: var(--font-size-sm);
        font-family: inherit;
        text-align: left;
        cursor: pointer;
        user-select: none;
        flex-shrink: 0;
      }

      .tree-mode:hover,
      .tree-node-header:hover {
        background: var(--color-bg-hover);
        color: var(--color-text-primary);
      }

      .tree-mode.active {
        /* Single-accent discipline (S4a): the active mode entry uses the
           accent tint, same recipe as the S4b selected row. */
        background: color-mix(in srgb, var(--color-accent) 12%, transparent);
        color: var(--color-accent);
        font-weight: var(--font-weight-semibold);
      }

      .tree-mode .icon,
      .tree-node-header .chevron {
        width: 14px;
        height: 14px;
        flex-shrink: 0;
      }

      .tree-node-header .chevron {
        transition: transform var(--transition-fast);
      }

      .tree-node-header .chevron.expanded {
        transform: rotate(90deg);
      }

      .tree-node-header .title {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .tree-node-header .count {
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
      }

      .tree-node-header:hover .section-action {
        opacity: 1;
      }

      .section-action:hover {
        background: var(--color-bg-hover);
        color: var(--color-text-primary);
      }

      /* Child rows nest one level deeper than mode entries. */
      .tree-children .tree-node-header {
        padding-left: 24px;
      }

      /* Remote rows tuck in one level under the 'Remote' section header:
         without this the 'origin' row sits at the same left edge as the
         header and reads as a sibling competing with it. 14px aligns the
         remote rows (and their embedded branch lists) with the tree's
         child indent. */
      .remote-body {
        padding-left: 14px;
      }

      .tree-branch-row {
        display: flex;
        align-items: center;
        gap: 6px;
        height: 24px;
        padding: 0 10px 0 24px;
        font-size: var(--font-size-xs);
        color: var(--color-text-secondary);
        user-select: none;
      }

      .tree-branch-row .icon {
        width: 12px;
        height: 12px;
        flex-shrink: 0;
      }

      /* Collapsed child bodies stay mounted (single-template-position rule):
         hidden with CSS, never torn down, so embedded dialogs survive. */
      .tree-body.collapsed {
        display: none;
      }

      .tree-more {
        margin-top: 8px;
        border-top: 1px solid var(--color-border);
        padding-top: 4px;
      }

      .tree-more .tree-node-header {
        color: var(--color-text-muted);
      }

      .tree-spacer {
        flex: 1;
        min-height: 8px;
      }

      .tree-settings {
        display: flex;
        align-items: center;
        gap: 6px;
        height: 30px;
        padding: 0 10px;
        border: none;
        border-top: 1px solid var(--color-border);
        background: transparent;
        color: var(--color-text-muted);
        font-size: var(--font-size-sm);
        font-family: inherit;
        text-align: left;
        cursor: pointer;
        user-select: none;
        flex-shrink: 0;
      }

      .tree-settings:hover {
        background: var(--color-bg-hover);
        color: var(--color-text-primary);
      }

      .tree-settings .icon {
        width: 14px;
        height: 14px;
        flex-shrink: 0;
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
    `,
  ];

  @state() private repositoryPath: string | null = null;
  /** Which pane the center area shows (S5a: four modes). The shell owns persistence. */
  @property({ type: String })
  centerMode: 'graph' | 'working-copy' | 'stashes' | 'pull-requests' = 'graph';
  @state() private currentBranch: Branch | null = null;
  @state() private worktreeCount: number = 0;
  @state() private tagCount: number = 0;
  @state() private submoduleCount: number = 0;
  @state() private expandedSections = new Set<string>(GnLeftPanel.DEFAULT_SECTIONS);

  private unsubscribe?: () => void;

  /**
   * Expansion state is stored per repository under 'gn-sidebar-tree-expanded'
   * (Record<repoPath, nodeId[]>). The legacy 'gn-sidebar-expanded' key is
   * ignored on read (S5a tree replaced the flat section wall).
   */
  private static readonly EXPANDED_KEY = 'gn-sidebar-tree-expanded';
  private static readonly DEFAULT_SECTIONS = ['history'];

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
    const initialState = repositoryStore.getState();
    const activeRepo = initialState.getActiveRepository();
    this.repositoryPath = activeRepo?.repository.path ?? null;
    this.currentBranch = activeRepo?.currentBranch ?? null;
    if (this.repositoryPath) {
      this.expandedSections = this.loadExpansionFor(this.repositoryPath);
    }

    this.unsubscribe = repositoryStore.subscribe((state) => {
      const activeRepo = state.getActiveRepository();
      const nextPath = activeRepo?.repository.path ?? null;
      if (nextPath !== this.repositoryPath) {
        this.worktreeCount = 0;
        this.tagCount = 0;
        this.submoduleCount = 0;
        // Expansion memory is per repo: switching tabs swaps the set,
        // never carries repo A's sections onto repo B.
        this.expandedSections = nextPath
          ? this.loadExpansionFor(nextPath)
          : new Set(GnLeftPanel.DEFAULT_SECTIONS);
      }
      this.repositoryPath = nextPath;
      this.currentBranch = activeRepo?.currentBranch ?? null;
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

    const historyExpanded = this.expandedSections.has('history');
    const branchesExpanded = this.expandedSections.has('branches');
    const tagsExpanded = this.expandedSections.has('tags');
    const remotesExpanded = this.expandedSections.has('remotes');
    const worktreesExpanded = this.expandedSections.has('worktrees');
    const submodulesExpanded = this.expandedSections.has('submodules');
    const gitflowExpanded = this.expandedSections.has('gitflow');

    return html`
      <div class="tree">
        <div class="tree-group-label">Workspace</div>

        <button
          class="tree-mode ${this.centerMode === 'working-copy' ? 'active' : ''}"
          data-mode="working-copy"
          title="Show the working copy in the center pane"
          @click=${() => this.handleModeChange('working-copy')}
        >
          ${renderModeIcon('working-copy')}
          <span class="title">Working Copy</span>
        </button>

        <div class="tree-node">
          <header
            class="tree-mode tree-node-header ${this.centerMode === 'graph' ? 'active' : ''}"
            data-node="history"
            data-mode="graph"
            title="Show the commit graph in the center pane"
            @click=${() => {
              this.handleModeChange('graph');
              this.toggleSection('history');
            }}
          >
            ${this.renderChevron(historyExpanded)}
            ${renderModeIcon('graph')}
            <span class="title">History</span>
          </header>
          ${historyExpanded
            ? html`
                <div class="tree-children">
                  ${this.currentBranch
                    ? html`
                        <div class="tree-branch-row">
                          ${renderModeIcon('branch')}
                          <span>${this.currentBranch.name}</span>
                        </div>
                      `
                    : nothing}
                  <div class="tree-child">
                    <header
                      class="tree-node-header"
                      data-node="branches"
                      @click=${() => this.toggleSection('branches')}
                    >
                      ${this.renderChevron(branchesExpanded)}
                      <span class="title">Local</span>
                    </header>
                    <div class="tree-body ${branchesExpanded ? '' : 'collapsed'}">
                      <gn-branch-list
                        .repositoryPath=${this.repositoryPath}
                        @branch-checkout=${this.handleBranchCheckout}
                        @branches-changed=${this.handleBranchesChanged}
                      ></gn-branch-list>
                    </div>
                  </div>
                  <div class="tree-child">
                    <header
                      class="tree-node-header"
                      data-node="tags"
                      @click=${() => this.toggleSection('tags')}
                    >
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
                    <!-- ONE template position, hidden with CSS when empty
                         (single-template-position rule: gn-tag-list carries
                         an embedded create-tag dialog that must survive). -->
                    <div
                      class="tree-body ${tagsExpanded ? '' : 'collapsed'}"
                      style=${this.tagCount > 0 ? '' : 'display: none;'}
                    >
                      <gn-tag-list
                        .repositoryPath=${this.repositoryPath}
                        @tags-changed=${this.handleTagsChanged}
                        @tag-checkout=${this.handleTagCheckout}
                        @tag-count-changed=${this.handleTagCountChanged}
                      ></gn-tag-list>
                    </div>
                  </div>
                </div>
              `
            : nothing}
        </div>

        <button
          class="tree-mode ${this.centerMode === 'stashes' ? 'active' : ''}"
          data-mode="stashes"
          title="Show stashes in the center pane"
          @click=${() => this.handleModeChange('stashes')}
        >
          ${renderModeIcon('stashes')}
          <span class="title">Stashes</span>
        </button>

        <button
          class="tree-mode ${this.centerMode === 'pull-requests' ? 'active' : ''}"
          data-mode="pull-requests"
          title="Show pull requests in the center pane"
          @click=${() => this.handleModeChange('pull-requests')}
        >
          ${renderModeIcon('pull-requests')}
          <span class="title">Pull Requests</span>
        </button>

        <div class="tree-more">
          <div class="tree-child">
            <header
              class="tree-node-header"
              data-node="worktrees"
              @click=${() => this.toggleSection('worktrees')}
            >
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
            <div class="tree-body ${worktreesExpanded ? '' : 'collapsed'}">
              <gn-worktree-list
                .repositoryPath=${this.repositoryPath}
                @worktrees-changed=${this.handleWorktreesChanged}
                @worktree-count-changed=${this.handleWorktreeCountChanged}
              ></gn-worktree-list>
            </div>
          </div>
          <div class="tree-child">
            <header
              class="tree-node-header"
              data-node="submodules"
              @click=${() => this.toggleSection('submodules')}
            >
              ${this.renderChevron(submodulesExpanded)}
              <span class="title">Submodules</span>
              ${this.submoduleCount > 0 ? html`<span class="count">${this.submoduleCount}</span>` : ''}
            </header>
            <!-- ONE template position; the whole body hides at count 0
                 (unreadable submodule data is the safe hidden state). -->
            <div
              class="tree-body ${submodulesExpanded ? '' : 'collapsed'}"
              style=${this.submoduleCount > 0 ? '' : 'display: none;'}
            >
              <gn-submodule-list
                .repositoryPath=${this.repositoryPath}
                @submodule-count-changed=${this.handleSubmoduleCountChanged}
              ></gn-submodule-list>
            </div>
          </div>
          <div class="tree-child">
            <header
              class="tree-node-header"
              data-node="gitflow"
              @click=${() => this.toggleSection('gitflow')}
            >
              ${this.renderChevron(gitflowExpanded)}
              <span class="title">Git Flow</span>
            </header>
            <div class="tree-body ${gitflowExpanded ? '' : 'collapsed'}">
              <gn-gitflow-panel
                .repositoryPath=${this.repositoryPath}
              ></gn-gitflow-panel>
            </div>
          </div>
        </div>

        <!-- Tower Focus: Remotes is an independent bottom section (local
             above, remote below — the Tower left-column split), no longer a
             History child. ONE template position for gn-remote-list; its
             header IS the section label, so no separate group label. -->
        <div class="tree-child">
          <header
            class="tree-node-header"
            data-node="remotes"
            @click=${() => this.toggleSection('remotes')}
          >
            ${this.renderChevron(remotesExpanded)}
            <span class="title">Remote</span>
          </header>
          <div class="tree-body remote-body ${remotesExpanded ? '' : 'collapsed'}">
            <gn-remote-list
              .repositoryPath=${this.repositoryPath}
            ></gn-remote-list>
          </div>
        </div>

        <div class="tree-spacer"></div>

        <button class="tree-settings" title="Open settings" @click=${this.handleOpenSettings}>
          ${renderModeIcon('settings')}
          <span class="title">Settings</span>
        </button>
      </div>
    `;
  }

  /** Forward the originating repo path (captured pre-await by the list
   * handler) so the host pins the refresh to the repo the operation ran on. */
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

  private handleBranchCheckout(e?: Event): void {
    this.forwardRefresh(e);
  }

  private handleBranchesChanged(e?: Event): void {
    this.forwardRefresh(e);
  }

  private handleTagsChanged(e?: Event): void {
    this.forwardRefresh(e);
  }

  private handleTagCheckout(e?: Event): void {
    this.forwardRefresh(e);
  }

  private handleWorktreesChanged(e?: Event): void {
    this.forwardRefresh(e);
  }

  private handleWorktreeCountChanged(e: CustomEvent<{ count: number }>): void {
    this.worktreeCount = e.detail.count;
  }

  private handleTagCountChanged(e: CustomEvent<{ count: number }>): void {
    this.tagCount = e.detail.count;
  }

  private handleSubmoduleCountChanged(e: CustomEvent<{ count: number }>): void {
    this.submoduleCount = e.detail.count;
  }

  private handleManageWorktrees(e: Event): void {
    e.stopPropagation();
    this.dispatchEvent(new CustomEvent('manage-worktrees', {
      bubbles: true,
      composed: true,
    }));
  }

  private handleOpenSettings(): void {
    this.dispatchEvent(new CustomEvent('open-settings', {
      bubbles: true,
      composed: true,
    }));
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

  /** Announce a center-pane mode request; the shell persists it. */
  private handleModeChange(mode: GnLeftPanel['centerMode']): void {
    this.dispatchEvent(
      new CustomEvent('mode-change', {
        detail: mode,
        bubbles: true,
        composed: true,
      })
    );
  }

  private handleCreateTag(e: Event): void {
    e.stopPropagation();
    // Dispatch event for app-shell to handle (the dialog in gn-tag-list may
    // be hidden inside a collapsed body).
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

/** Original minimal stroke icons (no Tower art copied). */
function renderModeIcon(kind: string) {
  switch (kind) {
    case 'working-copy':
      return html`
        <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M12 20h9"></path>
          <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"></path>
        </svg>
      `;
    case 'graph':
      return html`
        <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <circle cx="6" cy="6" r="2"></circle>
          <circle cx="6" cy="18" r="2"></circle>
          <circle cx="18" cy="12" r="2"></circle>
          <path d="M6 8v8"></path>
          <path d="M8 6h6a2 2 0 0 1 2 2v2"></path>
        </svg>
      `;
    case 'branch':
      return html`
        <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <circle cx="6" cy="6" r="2"></circle>
          <circle cx="6" cy="18" r="2"></circle>
          <circle cx="18" cy="6" r="2"></circle>
          <path d="M6 8v8"></path>
          <path d="M18 8v2a4 4 0 0 1-4 4H8"></path>
        </svg>
      `;
    case 'stashes':
      return html`
        <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M4 8h16v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Z"></path>
          <path d="M4 8l2-4h12l2 4"></path>
          <path d="M10 12h4"></path>
        </svg>
      `;
    case 'pull-requests':
      return html`
        <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <circle cx="6" cy="6" r="2"></circle>
          <circle cx="6" cy="18" r="2"></circle>
          <circle cx="18" cy="18" r="2"></circle>
          <path d="M6 8v8"></path>
          <path d="M13 6l3-3 3 3"></path>
          <path d="M16 3v8a4 4 0 0 1-4 4h-2"></path>
        </svg>
      `;
    case 'settings':
      return html`
        <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <circle cx="12" cy="12" r="3"></circle>
          <path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M19.1 4.9L17 7M7 17l-2.1 2.1"></path>
        </svg>
      `;
    default:
      return nothing;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'gn-left-panel': GnLeftPanel;
  }
}