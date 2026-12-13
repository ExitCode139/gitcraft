/**
 * gn-remote-list — the Remotes group (P1-S2).
 *
 * Lists the repository's remotes with a right-click menu: Fetch, Prune
 * (remote tracking branches), and Manage Remotes… (opens the existing
 * remotes dialog via the host). Everything reuses existing services —
 * gitService.fetch keeps its network gating and token resolution, and
 * pruneRemoteTrackingBranches keeps its allowlist/tofu checks. Zero new
 * git capabilities, zero Rust changes.
 */
import { LitElement, html, css } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { sharedStyles } from '../../styles/shared-styles.ts';
import * as gitService from '../../services/git.service.ts';
import { showToast } from '../../services/notification.service.ts';
import type { Remote } from '../../types/git.types.ts';
import type { Branch } from '../../types/git.types.ts';
import { repositoryStore } from '../../stores/repository.store.ts';
import './gn-branch-list.ts';

interface ContextMenuState {
  visible: boolean;
  x: number;
  y: number;
  remote: Remote | null;
}

@customElement('gn-remote-list')
export class GnRemoteList extends LitElement {
  static override styles = [
    sharedStyles,
    css`
      :host {
        display: block;
      }
      .remote-row {
        display: flex;
        flex-direction: column;
        gap: 1px;
        font-size: var(--font-size-sm, 12px);
      }
      .remote-row-header {
        display: flex;
        align-items: center;
        gap: 4px;
        padding: 4px var(--spacing-sm, 8px);
        cursor: pointer;
        user-select: none;
        /* Full-bleed focusable row: an inset focus ring the scroll container
           cannot clip (mirrors the branch-list group-header convention). */
        --gn-focus-ring-offset: -2px;
      }
      .remote-row-header:hover {
        background: var(--color-surface-hover, rgba(255, 255, 255, 0.06));
      }
      .remote-chevron {
        flex: none;
        width: 12px;
        height: 12px;
        transition: transform 0.15s ease;
      }
      .remote-chevron.expanded {
        transform: rotate(90deg);
      }
      .remote-name {
        font-weight: 600;
      }
      .remote-url {
        flex: 1;
        min-width: 0;
        color: var(--color-text-muted, #888);
        font-size: 11px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .remote-count {
        flex: none;
        padding: 0 6px;
        border-radius: 8px;
        background: var(--color-surface-hover, rgba(255, 255, 255, 0.08));
        color: var(--color-text-muted, #888);
        font-size: 10px;
        line-height: 16px;
      }
      .empty-hint,
      .error-hint {
        padding: var(--spacing-sm, 8px);
        font-size: var(--font-size-sm, 12px);
        color: var(--color-text-muted, #888);
      }
      .error-hint {
        color: var(--color-danger, #c44);
      }
      .context-menu {
        position: fixed;
        z-index: 1000;
        min-width: 180px;
        padding: 4px;
        border-radius: 6px;
        border: 1px solid var(--color-border);
        background: var(--color-surface-raised, #2b2b2e);
        box-shadow: 0 6px 20px rgba(0, 0, 0, 0.4);
      }
      .context-menu-item {
        display: block;
        width: 100%;
        padding: 6px 10px;
        border: none;
        border-radius: 4px;
        background: transparent;
        color: var(--color-text-primary);
        font-size: var(--font-size-sm, 12px);
        text-align: left;
        cursor: pointer;
      }
      .context-menu-item:hover {
        background: var(--color-surface-hover, rgba(255, 255, 255, 0.08));
      }
    `,
  ];

  @property({ attribute: 'repository-path' })
  repositoryPath: string | null = null;

  @state() private remotes: Remote[] = [];
  @state() private loadError: string | null = null;
  @state() private contextMenu: ContextMenuState = {
    visible: false,
    x: 0,
    y: 0,
    remote: null,
  };
  private busy = false;

  /**
   * The owner branch list's mirror of this repo's branches (local + remote),
   * subscribed from repositoryStore. Remotes never fetch: an expanded row
   * feeds its VIEW-mode gn-branch-list from here.
   */
  @state() private branches: Branch[] | null = null;

  /** Remote rows collapsed per repo path (session-only; expanded by default). */
  private collapsed = new Map<string, Set<string>>();
  private unsubscribeRepo: (() => void) | null = null;

  private onDocClick = (): void => {
    if (this.contextMenu.visible) {
      this.contextMenu = { ...this.contextMenu, visible: false };
    }
  };

  connectedCallback(): void {
    super.connectedCallback();
    document.addEventListener('click', this.onDocClick);
    this.unsubscribeRepo = repositoryStore.subscribe(() => this.syncBranches());
    this.syncBranches();
    void this.load();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    document.removeEventListener('click', this.onDocClick);
    this.unsubscribeRepo?.();
    this.unsubscribeRepo = null;
  }

  override willUpdate(changed: Map<string, unknown>): void {
    if (changed.has('repositoryPath') && this.repositoryPath) {
      this.syncBranches();
      void this.load();
    }
  }

  private syncBranches(): void {
    const path = this.repositoryPath;
    if (!path) {
      this.branches = null;
      return;
    }
    const entry = repositoryStore
      .getState()
      .openRepositories.find((r) => r.repository.path === path);
    this.branches = entry?.branches ?? null;
  }

  private isCollapsed(name: string): boolean {
    return this.collapsed.get(this.repositoryPath ?? '')?.has(name) ?? false;
  }

  private toggleRemote(name: string): void {
    const key = this.repositoryPath ?? '';
    const set = this.collapsed.get(key) ?? new Set<string>();
    if (set.has(name)) set.delete(name);
    else set.add(name);
    this.collapsed.set(key, set);
    // Force a render: the set is mutated in place, not a @state.
    this.requestUpdate();
  }

  private remoteBranchCount(remote: Remote): number {
    return (
      this.branches?.filter(
        (b) => b.isRemote && b.name.startsWith(`${remote.name}/`)
      ).length ?? 0
    );
  }

  private handleRemoteKeydown(e: KeyboardEvent, remote: Remote): void {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      this.toggleRemote(remote.name);
    }
  }

  private async load(): Promise<void> {
    if (!this.repositoryPath) return;
    const result = await gitService.getRemotes(this.repositoryPath);
    if (result.success) {
      this.remotes = result.data ?? [];
      this.loadError = null;
    } else {
      this.remotes = [];
      this.loadError = result.error?.message ?? 'Failed to load remotes';
    }
  }

  private announceRefresh(): void {
    if (!this.repositoryPath) return;
    window.dispatchEvent(
      new CustomEvent('repository-refresh', {
        detail: { source: 'sidebar-panel', repoPath: this.repositoryPath },
      })
    );
  }

  private handleContextMenu(e: MouseEvent, remote: Remote): void {
    e.preventDefault();
    e.stopPropagation();
    this.contextMenu = {
      visible: true,
      x: e.clientX,
      y: e.clientY,
      remote,
    };
  }

  private async handleFetch(): Promise<void> {
    const remote = this.contextMenu.remote;
    this.contextMenu = { ...this.contextMenu, visible: false };
    if (!remote || !this.repositoryPath || this.busy) return;
    this.busy = true;
    try {
      // gitService.fetch keeps the network gate, token resolution and the
      // success/failure toast — do not bypass it with a raw invoke.
      const result = await gitService.fetch({
        path: this.repositoryPath,
        remote: remote.name,
      });
      if (result.success) this.announceRefresh();
    } finally {
      this.busy = false;
    }
  }

  private async handlePrune(): Promise<void> {
    const remote = this.contextMenu.remote;
    this.contextMenu = { ...this.contextMenu, visible: false };
    if (!remote || !this.repositoryPath || this.busy) return;
    this.busy = true;
    try {
      const result = await gitService.pruneRemoteTrackingBranches(
        this.repositoryPath,
        remote.name
      );
      if (result.success) {
        this.announceRefresh();
        const pruned = (result.data as { pruned?: number } | null)?.pruned;
        if (pruned !== undefined) {
          showToast(
            `Pruned ${pruned} remote-tracking branch${pruned === 1 ? '' : 'es'}.`,
            'info'
          );
        }
      } else {
        showToast(result.error?.message ?? 'Failed to prune', 'error');
      }
    } finally {
      this.busy = false;
    }
  }

  private handleManage(): void {
    this.contextMenu = { ...this.contextMenu, visible: false };
    this.dispatchEvent(
      new CustomEvent('manage-remotes', {
        bubbles: true,
        composed: true,
      })
    );
  }

  override render() {
    if (this.loadError) {
      return html`<div class="error-hint">${this.loadError}</div>`;
    }
    return html`
      ${this.remotes.length === 0
        ? html`<div class="empty-hint">No remotes</div>`
        : this.remotes.map(
            (remote) => html`
              <div class="remote-row">
                <div
                  class="remote-row-header"
                  role="button"
                  tabindex="0"
                  aria-expanded=${!this.isCollapsed(remote.name)}
                  title=${remote.name}
                  @click=${() => this.toggleRemote(remote.name)}
                  @keydown=${(e: KeyboardEvent) =>
                    this.handleRemoteKeydown(e, remote)}
                  @contextmenu=${(e: MouseEvent) =>
                    this.handleContextMenu(e, remote)}
                >
                  <svg
                    class="remote-chevron ${this.isCollapsed(remote.name) ? '' : 'expanded'}"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    aria-hidden="true"
                  >
                    <polyline points="9 18 15 12 9 6"></polyline>
                  </svg>
                  <span class="remote-name">${remote.name}</span>
                  <span class="remote-url">${remote.url}</span>
                  <span class="remote-count">${this.branches ? this.remoteBranchCount(remote) : ''}</span>
                </div>
                ${!this.isCollapsed(remote.name) && this.branches
                  ? html`<gn-branch-list
                      .repositoryPath=${this.repositoryPath ?? ''}
                      .branches=${this.branches}
                      .remoteName=${remote.name}
                    ></gn-branch-list>`
                  : ''}
              </div>
            `
          )}
      ${this.contextMenu.visible && this.contextMenu.remote
        ? html`
            <div
              class="context-menu"
              style="left:${this.contextMenu.x}px; top:${this.contextMenu.y}px"
              @click=${(e: MouseEvent) => e.stopPropagation()}
            >
              <button class="context-menu-item" @click=${this.handleFetch}>
                Fetch
              </button>
              <button class="context-menu-item" @click=${this.handlePrune}>
                Prune
              </button>
              <button class="context-menu-item" @click=${this.handleManage}>
                Manage Remotes…
              </button>
            </div>
          `
        : ''}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'gn-remote-list': GnRemoteList;
  }
}