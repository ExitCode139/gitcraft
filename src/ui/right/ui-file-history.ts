/**
 * File History Panel Component
 * Shows all commits that modified a specific file
 */

import { LitElement, html, css, nothing } from 'lit';
import { customElement, property, state, query } from 'lit/decorators.js';
import { localized, msg, str } from '@lit/localize';
import { sharedStyles } from '../../styles/shared-styles.ts';
import * as gitService from '../../services/git.service.ts';
import { showToast } from '../../services/notification.service.ts';
import type { FileHistoryEntry } from '../../types/git.types.ts';
import { restoreFileFromCommit } from '../../utils/restore-file.ts';
import { isTopOverlay } from '../../utils/overlay-stack.ts';
import '../common/ui-context-menu.ts';
import type { UiContextMenu, UiContextMenuItemSpec } from '../common/ui-context-menu.ts';

interface HistoryContextMenuState {
  visible: boolean;
  entry: FileHistoryEntry | null;
}

@customElement('ui-file-history')
@localized()
export class UiFileHistory extends LitElement {
  static styles = [
    sharedStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        height: 100%;
        background: var(--bg);
      }

      .header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: var(--spacing-sm) var(--spacing-md);
        background: var(--bg-tertiary);
        border-bottom: 1px solid var(--border);
        flex-shrink: 0;
      }

      .header-left {
        display: flex;
        align-items: center;
        gap: var(--spacing-sm);
        min-width: 0;
        flex: 1;
      }

      .header-icon {
        width: 18px;
        height: 18px;
        color: var(--text-2);
        flex-shrink: 0;
      }

      .header-title {
        font-size: var(--font-size-sm);
        font-weight: var(--font-weight-semibold);
        color: var(--text);
      }

      .file-path {
        font-size: var(--font-size-xs);
        color: var(--text-3);
        font-family: var(--font-mono);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .close-btn {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 24px;
        height: 24px;
        border: none;
        border-radius: var(--radius-sm);
        background: transparent;
        color: var(--text-2);
        cursor: pointer;
        transition: all var(--transition-fast);
        flex-shrink: 0;
      }

      .close-btn:hover {
        background: var(--bg-hover);
        color: var(--text);
      }

      .close-btn svg {
        width: 14px;
        height: 14px;
      }

      .content {
        flex: 1;
        overflow-y: auto;
      }

      .loading, .empty {
        display: flex;
        align-items: center;
        justify-content: center;
        padding: var(--spacing-xl);
        color: var(--text-3);
        font-size: var(--font-size-sm);
      }

      .error {
        display: flex;
        align-items: center;
        justify-content: center;
        padding: var(--spacing-xl);
        color: var(--red);
        font-size: var(--font-size-sm);
      }

      .commit-list {
        display: flex;
        flex-direction: column;
      }

      .commit-item {
        display: flex;
        flex-direction: column;
        gap: var(--spacing-xs);
        padding: var(--spacing-sm) var(--spacing-md);
        border-bottom: 1px solid var(--border);
        cursor: pointer;
        transition: background var(--transition-fast);
      }

      .commit-item:hover {
        background: var(--bg-hover);
      }

      .commit-item.selected {
        background: var(--bg-selected);
      }

      .commit-row {
        display: flex;
        align-items: center;
        gap: var(--spacing-sm);
      }

      .commit-oid {
        font-family: var(--font-mono);
        font-size: var(--font-size-xs);
        color: var(--accent);
        flex-shrink: 0;
      }

      .commit-summary {
        font-size: var(--font-size-sm);
        color: var(--text);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        flex: 1;
      }

      .commit-meta {
        display: flex;
        align-items: center;
        gap: var(--spacing-md);
        font-size: var(--font-size-xs);
        color: var(--text-3);
      }

      .commit-author {
        display: flex;
        align-items: center;
        gap: var(--spacing-xs);
      }

      .commit-author svg {
        width: 12px;
        height: 12px;
      }

      .commit-date {
        display: flex;
        align-items: center;
        gap: var(--spacing-xs);
      }

      .commit-date svg {
        width: 12px;
        height: 12px;
      }

      .commit-path {
        font-family: var(--font-mono);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .view-diff-btn {
        padding: var(--spacing-xs) var(--spacing-sm);
        font-size: var(--font-size-xs);
        background: var(--bg-tertiary);
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
        color: var(--text-2);
        cursor: pointer;
        transition: all var(--transition-fast);
      }

      .view-diff-btn:hover {
        background: var(--bg-hover);
        color: var(--text);
      }

      .commit-count {
        font-size: var(--font-size-xs);
        color: var(--text-3);
        padding: 2px 6px;
        background: var(--bg-tertiary);
        border-radius: var(--radius-sm);
      }
    `,
  ];

  @property({ type: String }) repositoryPath = '';
  @property({ type: String }) filePath = '';

  @state() private entries: FileHistoryEntry[] = [];
  @state() private loading = false;
  @state() private error: string | null = null;
  @state() private selectedCommit: string | null = null;
  @state() private contextMenu: HistoryContextMenuState = { visible: false, entry: null };
  @query('ui-context-menu') private ctxMenu!: UiContextMenu;

  private loadSeq = 0;

  private handleDocumentClick = (): void => {
    if (this.contextMenu.visible) {
      this.contextMenu = { ...this.contextMenu, visible: false };
    }
  };

  private handleEscapeKeydown = (e: KeyboardEvent): void => {
    // The primitive owns the Escape key (topmost-overlay gated, and it hides
    // itself); this arm only resets the component state in step. Gate on the
    // PRIMITIVE's stack membership: with a dialog opened over the menu,
    // neither the menu nor this arm may fire.
    if (
      e.key === 'Escape' &&
      this.contextMenu.visible &&
      this.ctxMenu?.open &&
      isTopOverlay(this.ctxMenu)
    ) {
      this.contextMenu = { ...this.contextMenu, visible: false };
    }
  };

  connectedCallback(): void {
    super.connectedCallback();
    document.addEventListener('click', this.handleDocumentClick);
    document.addEventListener('keydown', this.handleEscapeKeydown);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    document.removeEventListener('click', this.handleDocumentClick);
    document.removeEventListener('keydown', this.handleEscapeKeydown);
  }

  async updated(changedProps: Map<string, unknown>): Promise<void> {
    if (changedProps.has('filePath') || changedProps.has('repositoryPath')) {
      if (this.filePath && this.repositoryPath) {
        await this.loadHistory();
      } else {
        this.loadSeq++;
        this.entries = [];
        this.selectedCommit = null;
        this.contextMenu = { ...this.contextMenu, visible: false };
        this.ctxMenu?.hide();
        this.error = null;
        this.loading = false;
      }
    }
  }

  private async loadHistory(): Promise<void> {
    const seq = ++this.loadSeq;
    const repoPath = this.repositoryPath;
    const filePath = this.filePath;
    this.loading = true;
    this.error = null;
    this.entries = [];
    this.selectedCommit = null;
    this.contextMenu = { ...this.contextMenu, visible: false };
    this.ctxMenu?.hide();

    try {
      const result = await gitService.getFileHistory(
        repoPath,
        filePath,
        100,
        true
      );
      if (seq !== this.loadSeq) return;

      if (result.success && result.data) {
        this.entries = result.data;
      } else if (!result.success) {
        this.error = result.error?.message ?? msg('Failed to load file history');
      }
    } catch (err) {
      if (seq !== this.loadSeq) return;
      this.error = err instanceof Error ? err.message : msg('Failed to load file history');
      console.error('Failed to load file history:', err);
    } finally {
      if (seq === this.loadSeq) {
        this.loading = false;
      }
    }
  }

  private handleClose(): void {
    this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
  }

  private handleCommitClick(entry: FileHistoryEntry): void {
    this.selectedCommit = entry.commit.oid;
    this.dispatchEvent(new CustomEvent('commit-selected', {
      detail: { commit: entry.commit },
      bubbles: true,
      composed: true,
    }));
  }

  private handleViewDiff(e: Event, entry: FileHistoryEntry): void {
    e.stopPropagation();
    this.dispatchEvent(new CustomEvent('view-diff', {
      // The path the file had AT THAT COMMIT, not this.filePath: before a
      // rename the current name does not exist in that commit's tree and the
      // diff would fail with "File not found in commit".
      detail: { commitOid: entry.commit.oid, filePath: entry.pathAtCommit },
      bubbles: true,
      composed: true,
    }));
  }

  private formatDate(timestamp: number): string {
    const date = new Date(timestamp * 1000);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));

    if (diffDays === 0) {
      return msg('Today');
    } else if (diffDays === 1) {
      return msg('Yesterday');
    } else if (diffDays < 7) {
      return msg(str`${diffDays} days ago`);
    } else if (diffDays < 30) {
      const weeks = Math.floor(diffDays / 7);
      return weeks > 1 ? msg(str`${weeks} weeks ago`) : msg(str`${weeks} week ago`);
    } else if (diffDays < 365) {
      const months = Math.floor(diffDays / 30);
      return months > 1 ? msg(str`${months} months ago`) : msg(str`${months} month ago`);
    } else {
      return date.toLocaleDateString();
    }
  }

  // Context menu handlers
  private handleContextMenuOpen(e: MouseEvent, entry: FileHistoryEntry): void {
    e.preventDefault();
    e.stopPropagation();
    this.contextMenu = { visible: true, entry };
    this.ctxMenu.show(e.clientX, e.clientY, this.buildHistoryMenuItems());
  }

  /**
   * The menu's entries, same labels, divider and order as the old inline
   * markup (icons go with it per the spec's vocabulary unification). No
   * disabled bindings: every entry works whenever the menu is open.
   */
  private buildHistoryMenuItems(): UiContextMenuItemSpec[] {
    return [
      { label: msg('View diff'), action: 'view-diff' },
      { label: msg('Show commit details'), action: 'show-commit' },
      { label: msg('View blame at this commit'), action: 'view-blame' },
      { label: msg('Restore this version'), action: 'restore-file' },
      'sep',
      { label: msg('Copy commit hash'), action: 'copy-hash' },
    ];
  }

  /** Routes a primitive menu click to the handler the inline button called. */
  private handleCtxAction(e: CustomEvent<{ action: string; arg: string }>): void {
    switch (e.detail.action) {
      case 'view-diff':
        this.handleContextViewDiff();
        break;
      case 'show-commit':
        this.handleContextShowCommit();
        break;
      case 'view-blame':
        this.handleContextViewBlame();
        break;
      case 'restore-file':
        void this.handleContextRestoreFile();
        break;
      case 'copy-hash':
        void this.handleContextCopyHash();
        break;
    }
  }

  private handleContextViewDiff(): void {
    const entry = this.contextMenu.entry;
    if (!entry) return;
    this.contextMenu = { ...this.contextMenu, visible: false };
    this.handleViewDiff(new Event('click'), entry);
  }

  private handleContextShowCommit(): void {
    const entry = this.contextMenu.entry;
    if (!entry) return;
    this.contextMenu = { ...this.contextMenu, visible: false };
    this.handleCommitClick(entry);
  }

  private handleContextViewBlame(): void {
    const entry = this.contextMenu.entry;
    if (!entry) return;
    this.contextMenu = { ...this.contextMenu, visible: false };
    this.dispatchEvent(new CustomEvent('show-blame', {
      // Same reason as view-diff: blaming a pre-rename commit under the file's
      // current name fails, the file did not exist under it yet.
      detail: { filePath: entry.pathAtCommit, commitOid: entry.commit.oid },
      bubbles: true,
      composed: true,
    }));
  }

  /**
   * Restore this panel's file to its version in the right-clicked commit.
   *
   * No "can restore" guard, unlike the commit-details menu: with follow=true
   * the history can include the commit that DELETED the file, and nothing in
   * the row says which one that is. The backend's "File '<path>' not found in
   * commit <oid>" comes back through the helper as an error toast, which is
   * the honest outcome.
   *
   * `entry.pathAtCommit` — not `this.filePath` — is the path to restore: we
   * load with follow=true, so every commit from before a rename holds the
   * file under its OLD name and its tree does not contain the current one.
   * Falls back to this.filePath for a backend that did not report a path.
   */
  private async handleContextRestoreFile(): Promise<void> {
    const entry = this.contextMenu.entry;
    if (!entry || !this.repositoryPath || !this.filePath) return;
    this.contextMenu = { ...this.contextMenu, visible: false };
    await restoreFileFromCommit(
      this.repositoryPath,
      entry.pathAtCommit ?? this.filePath,
      entry.commit.oid,
      entry.commit.shortId
    );
  }

  private async handleContextCopyHash(): Promise<void> {
    const entry = this.contextMenu.entry;
    if (!entry) return;
    this.contextMenu = { ...this.contextMenu, visible: false };
    try {
      await navigator.clipboard.writeText(entry.commit.oid);
      showToast(
        msg(str`Copied SHA ${entry.commit.shortId || entry.commit.oid.substring(0, 7)} to clipboard`),
        'success'
      );
    } catch (err) {
      console.error('Failed to copy hash:', err);
      showToast(msg('Failed to copy hash to clipboard'), 'error');
    }
  }

  render() {
    return html`
      <div class="header">
        <div class="header-left">
          <svg class="header-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <circle cx="12" cy="12" r="3"></circle>
            <line x1="12" y1="3" x2="12" y2="9"></line>
            <line x1="12" y1="15" x2="12" y2="21"></line>
          </svg>
          <div>
            <div class="header-title">${msg('File History')}</div>
            <div class="file-path" title="${this.filePath}">${this.filePath}</div>
          </div>
        </div>
        ${!this.loading ? html`
          <span class="commit-count">${msg(str`${this.entries.length} commits`)}</span>
        ` : nothing}
        <button class="close-btn" @click=${this.handleClose} title=${msg('Close')}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <line x1="18" y1="6" x2="6" y2="18"></line>
            <line x1="6" y1="6" x2="18" y2="18"></line>
          </svg>
        </button>
      </div>

      <div class="content">
        ${this.loading
          ? html`<div class="loading">${msg('Loading history...')}</div>`
          : this.error
            ? html`<div class="error">${this.error}</div>`
          : this.entries.length === 0
            ? html`<div class="empty">${msg('No history found for this file')}</div>`
            : html`
                <div class="commit-list">
                  ${this.entries.map(entry => html`
                    <div
                      class="commit-item ${this.selectedCommit === entry.commit.oid ? 'selected' : ''}"
                      @click=${() => this.handleCommitClick(entry)}
                      @contextmenu=${(e: MouseEvent) => this.handleContextMenuOpen(e, entry)}
                    >
                      <div class="commit-row">
                        <span class="commit-oid">${entry.commit.shortId}</span>
                        <span class="commit-summary">${entry.commit.summary}</span>
                        <button
                          class="view-diff-btn"
                          @click=${(e: Event) => this.handleViewDiff(e, entry)}
                          title=${msg(str`View diff of ${entry.pathAtCommit} at this commit`)}
                        >
                          ${msg('View')}
                        </button>
                      </div>
                      <div class="commit-meta">
                        <span class="commit-author">
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path>
                            <circle cx="12" cy="7" r="4"></circle>
                          </svg>
                          ${entry.commit.author.name}
                        </span>
                        <span class="commit-date">
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <circle cx="12" cy="12" r="10"></circle>
                            <polyline points="12 6 12 12 16 14"></polyline>
                          </svg>
                          ${this.formatDate(entry.commit.timestamp)}
                        </span>
                        ${entry.pathAtCommit !== this.filePath
                          ? html`<span class="commit-path" title="${entry.pathAtCommit}">${entry.pathAtCommit}</span>`
                          : nothing}
                      </div>
                    </div>
                  `)}
                </div>
              `}
      </div>
      ${this.renderContextMenu()}
    `;
  }

  /**
   * The shared menu primitive, rendered unconditionally: it hides itself
   * until `handleContextMenuOpen` shows it. Migration off the inline
   * `.context-menu` markup onto the prototype's vocabulary.
   */
  private renderContextMenu() {
    return html`
      <ui-context-menu
        aria-label=${msg('File history actions')}
        @ctx-action=${this.handleCtxAction}
      ></ui-context-menu>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ui-file-history': UiFileHistory;
  }
}
