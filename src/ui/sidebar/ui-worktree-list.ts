/**
 * ui-worktree-list — the sidebar's Worktrees section body.
 *
 * Lists every worktree of the active repository and exposes the two actions a
 * worktree needs day-to-day: open it as a repository tab, and remove it. Both
 * delegate to the existing flows rather than reimplementing them —
 * `openOrSwitchWorktreeTab` for opening, and `runRemoveWorktreeFlow` (the same
 * guarded sequence the worktree dialog uses) for removal — so the hard-won
 * invariants (main/open guards, shared op lock, dirty force escalation, tab
 * close) live in exactly one place.
 *
 * Sidebar guardrails carried from the host:
 * 1. The body stays mounted when the section is collapsed (the host toggles a
 *    CSS class, never unmounts), so this list keeps its state across a
 *    collapse/expand cycle.
 * 2. A repository tab switch rebinds `repositoryPath`; the list clears and
 *    reloads so repo-A worktrees never linger onto repo B.
 * 3. `repository-refresh` (window event) reloads the list, mirroring the
 *    branch/tag lists, so an external `git worktree add/remove` is reflected.
 */

import { LitElement, html, css, nothing } from 'lit';
import { customElement, property, state, query } from 'lit/decorators.js';
import { localized, msg, str } from '@lit/localize';
import { sharedStyles } from '../../styles/shared-styles.ts';
import { getWorktrees, type Worktree } from '../../services/git.service.ts';
import { runRemoveWorktreeFlow } from '../../utils/worktree-removal.ts';
import { openOrSwitchWorktreeTab } from '../../utils/worktree-tabs.ts';
import { samePath } from '../../utils/path-compare.ts';
import { showToast } from '../../services/notification.service.ts';
import '../common/ui-context-menu.ts';
import type { UiContextMenu, UiContextMenuItemSpec } from '../common/ui-context-menu.ts';

@customElement('ui-worktree-list')
@localized()
export class UiWorktreeList extends LitElement {
  /** The active repository whose worktrees are listed. */
  @property({ attribute: false }) repositoryPath: string | null = null;

  @state() private worktrees: Worktree[] = [];
  @state() private loading = false;
  @state() private error = '';
  /** Path of a worktree whose removal is in flight (double-click guard). */
  @state() private removingPath: string | null = null;
  /** The worktree the open context menu belongs to. */
  @state() private contextMenu: { visible: boolean; worktree: Worktree | null } = {
    visible: false,
    worktree: null,
  };

  @query('ui-context-menu') private ctxMenu!: UiContextMenu;

  private lastLoadedPath: string | null = null;
  /**
   * Follows the embedded-list refresh convention (ui-branch-list / stash / tag):
   * ignore the intermediate `sidebar-panel` marker (the list that triggered a
   * refresh already reloaded) and refreshes aimed at a different repo.
   */
  private readonly handleRepositoryRefresh = (e: Event): void => {
    const detail = (e as CustomEvent<{ repoPath?: string; source?: string }>).detail;
    if (detail?.source === 'sidebar-panel') return;
    if (detail?.repoPath && detail.repoPath !== this.repositoryPath) return;
    void this.loadWorktrees();
  };

  override connectedCallback(): void {
    super.connectedCallback();
    // Registered before the first load: a repository-refresh raised during the
    // initial IPC round trip must not be dropped on the floor.
    window.addEventListener('repository-refresh', this.handleRepositoryRefresh);
    void this.loadWorktrees();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener('repository-refresh', this.handleRepositoryRefresh);
  }

  override updated(changed: Map<string, unknown>): void {
    // A repository tab switch rebinds repositoryPath. Clear first so no
    // repo-A row flashes onto repo B, then reload.
    if (changed.has('repositoryPath')) {
      if (this.repositoryPath !== this.lastLoadedPath) {
        this.worktrees = [];
        this.error = '';
        void this.loadWorktrees();
      }
    }
  }

  private async loadWorktrees(): Promise<void> {
    const repoPath = this.repositoryPath;
    if (!repoPath) {
      this.worktrees = [];
      this.lastLoadedPath = null;
      return;
    }
    this.loading = true;
    try {
      const result = await getWorktrees(repoPath);
      // Guard against a late response from a repo the user already switched
      // away from: only commit the list if the binding still matches.
      if (this.repositoryPath !== repoPath) return;
      if (result.success && result.data) {
        this.worktrees = result.data;
        this.error = '';
      } else {
        this.error = result.error?.message || msg('Failed to load worktrees');
      }
      this.lastLoadedPath = repoPath;
    } finally {
      this.loading = false;
    }
  }

  /**
   * True when `worktree` is the one this list's repository is rooted at — the
   * one Remove must refuse. Mirrors the worktree dialog's resolution: trust the
   * backend's `isCurrent` (the only place a symlinked path can be settled), and
   * fall back to a normalized path compare against the bound repo.
   */
  private isCurrentWorktree(worktree: Worktree): boolean {
    if (worktree.isCurrent) return true;
    if (!this.repositoryPath) return false;
    return samePath(worktree.path, this.repositoryPath);
  }

  private handleRowClick(worktree: Worktree): void {
    if (worktree.isPrunable) return;
    void openOrSwitchWorktreeTab(worktree.path);
  }

  private handleContextMenu(e: MouseEvent, worktree: Worktree): void {
    e.preventDefault();
    e.stopPropagation();
    this.contextMenu = { visible: true, worktree };
    this.ctxMenu.show(e.clientX, e.clientY, this.buildMenuItems(worktree));
  }

  private buildMenuItems(worktree: Worktree): UiContextMenuItemSpec[] {
    return [
      { label: msg('Open in Tab'), action: 'open', arg: worktree.path },
      'sep',
      {
        label: msg('Remove'),
        action: 'remove',
        arg: worktree.path,
        disabled: worktree.isMain || this.isCurrentWorktree(worktree),
      },
    ];
  }

  private handleCtxAction(e: CustomEvent<{ action: string; arg: string }>): void {
    const worktree = this.contextMenu.worktree;
    if (!worktree) return;
    switch (e.detail.action) {
      case 'open':
        void openOrSwitchWorktreeTab(worktree.path);
        break;
      case 'remove':
        void this.handleRemove(worktree);
        break;
    }
    this.contextMenu = { visible: false, worktree: null };
  }

  private async handleRemove(worktree: Worktree): Promise<void> {
    // Double-click guard: the confirms are IPC round trips that take focus, and
    // a second click must not stack a second removal for the same path.
    if (this.removingPath === worktree.path) return;
    const repoPath = this.repositoryPath;
    if (!repoPath) return;

    this.removingPath = worktree.path;
    try {
      const outcome = await runRemoveWorktreeFlow(
        repoPath,
        worktree,
        this.isCurrentWorktree(worktree),
      );
      switch (outcome.status) {
        case 'removed':
          await this.loadWorktrees();
          this.dispatchEvent(
            new CustomEvent('worktrees-changed', {
              detail: { repositoryPath: repoPath },
              bubbles: true,
              composed: true,
            }),
          );
          break;
        case 'blocked':
        case 'failed':
          this.error = outcome.error;
          showToast(outcome.error, 'error');
          break;
        case 'cancelled':
        case 'busy':
          // Nothing happened; the lock path already warned.
          break;
      }
    } finally {
      this.removingPath = null;
    }
  }

  private renderRow(worktree: Worktree) {
    const branchLabel = worktree.branch
      ? worktree.branch
      : worktree.headOid
        ? msg(str`detached @ ${worktree.headOid.slice(0, 7)}`)
        : msg('detached');
    const folderName =
      worktree.path.replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop() || worktree.path;
    const isCurrent = this.isCurrentWorktree(worktree);
    const removing = this.removingPath === worktree.path;

    return html`
      <div
        class="wt-item ${worktree.isPrunable ? 'prunable' : ''} ${isCurrent ? 'current' : ''}"
        title="${worktree.path}${isCurrent ? msg(' — current repository') : ''}"
        @click=${() => this.handleRowClick(worktree)}
        @contextmenu=${(e: MouseEvent) => this.handleContextMenu(e, worktree)}
      >
        <span class="wt-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <circle cx="6" cy="6" r="3"></circle>
            <circle cx="18" cy="18" r="3"></circle>
            <path d="M6 9v3a3 3 0 0 0 3 3h6"></path>
          </svg>
        </span>
        <span class="wt-info">
          <span class="wt-name">${branchLabel}</span>
          <span class="wt-path">${folderName}</span>
        </span>
        ${worktree.isLocked
          ? html`<span class="wt-chip locked" title="${worktree.lockReason || msg('Locked')}">${msg('locked')}</span>`
          : nothing}
        ${worktree.isPrunable
          ? html`<span class="wt-chip prunable" title=${msg('Directory is missing — prune to remove')}>${msg('prunable')}</span>`
          : nothing}
        ${removing ? html`<span class="wt-spinner" aria-label=${msg('Removing')}></span>` : nothing}
      </div>
    `;
  }

  static override styles = [
    sharedStyles,
    css`
      :host {
        display: block;
      }

      .wt-list {
        display: flex;
        flex-direction: column;
      }

      .wt-item {
        display: flex;
        align-items: center;
        gap: 6px;
        min-height: 26px;
        padding: 2px 10px;
        cursor: pointer;
        font-size: var(--font-size-sm);
        content-visibility: auto;
        contain-intrinsic-size: auto 26px;
      }

      .wt-item:hover {
        background: var(--color-bg-hover);
      }

      .wt-item.prunable {
        opacity: 0.6;
      }

      .wt-icon {
        display: inline-flex;
        align-items: center;
        flex-shrink: 0;
        color: var(--color-text-muted);
      }

      .wt-icon svg {
        width: 14px;
        height: 14px;
      }

      .wt-info {
        display: flex;
        flex-direction: column;
        min-width: 0;
        flex: 1;
      }

      .wt-name {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        color: var(--color-text-primary);
      }

      .wt-path {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: var(--font-size-xs);
        color: var(--color-text-muted);
      }

      .wt-chip {
        flex-shrink: 0;
        padding: 1px 6px;
        border-radius: 8px;
        font-size: var(--font-size-xs);
        line-height: 1.4;
      }

      .wt-chip.locked {
        background: var(--color-bg-hover);
        color: var(--color-text-muted);
      }

      .wt-chip.prunable {
        background: color-mix(in srgb, var(--color-warning) 18%, transparent);
        color: var(--color-warning);
      }

      .wt-spinner {
        flex-shrink: 0;
        width: 12px;
        height: 12px;
        border: 2px solid var(--color-bg-hover);
        border-top-color: var(--color-accent);
        border-radius: 50%;
        animation: wt-spin 0.8s linear infinite;
      }

      @keyframes wt-spin {
        to {
          transform: rotate(360deg);
        }
      }

      .empty {
        padding: 6px 10px;
        font-size: var(--font-size-sm);
        color: var(--color-text-muted);
      }

      .error {
        padding: 6px 10px;
        font-size: var(--font-size-sm);
        color: var(--color-error);
      }
    `,
  ];

  protected override render() {
    if (this.error && this.worktrees.length === 0) {
      return html`<div class="error">${this.error}</div>`;
    }
    if (this.worktrees.length === 0) {
      return html`<div class="empty">${msg('No worktrees')}</div>`;
    }
    return html`
      <div class="wt-list">
        ${this.worktrees.map((w) => this.renderRow(w))}
      </div>
      <ui-context-menu
        aria-label=${msg('Worktree actions')}
        @ctx-action=${this.handleCtxAction}
      ></ui-context-menu>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ui-worktree-list': UiWorktreeList;
  }
}