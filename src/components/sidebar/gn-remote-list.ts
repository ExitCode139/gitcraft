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
        padding: 4px var(--spacing-sm, 8px);
        font-size: var(--font-size-sm, 12px);
        cursor: pointer;
        user-select: none;
      }
      .remote-row:hover {
        background: var(--color-surface-hover, rgba(255, 255, 255, 0.06));
      }
      .remote-name {
        font-weight: 600;
      }
      .remote-url {
        color: var(--color-text-muted, #888);
        font-size: 11px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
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

  private onDocClick = (): void => {
    if (this.contextMenu.visible) {
      this.contextMenu = { ...this.contextMenu, visible: false };
    }
  };

  connectedCallback(): void {
    super.connectedCallback();
    document.addEventListener('click', this.onDocClick);
    void this.load();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    document.removeEventListener('click', this.onDocClick);
  }

  override willUpdate(changed: Map<string, unknown>): void {
    if (changed.has('repositoryPath') && this.repositoryPath) {
      void this.load();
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
              <div
                class="remote-row"
                @contextmenu=${(e: MouseEvent) =>
                  this.handleContextMenu(e, remote)}
              >
                <span class="remote-name">${remote.name}</span>
                <span class="remote-url">${remote.url}</span>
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