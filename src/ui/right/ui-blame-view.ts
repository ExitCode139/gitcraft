import { LitElement, html, css, nothing } from 'lit';
import { customElement, property, state, query } from 'lit/decorators.js';
import { localized, msg, str } from '@lit/localize';
import { sharedStyles } from '../../styles/shared-styles.ts';
import { codeStyles } from '../../styles/code-styles.ts';
import { getFileBlame } from '../../services/git.service.ts';
import { showToast } from '../../services/notification.service.ts';
import { formatRelativeTime } from '../../utils/format.ts';
import { CodeRenderMixin } from '../../mixins/code-render-mixin.ts';
import type { BlameLine } from '../../types/git.types.ts';
import { isTopOverlay } from '../../utils/overlay-stack.ts';
import '../common/ui-context-menu.ts';
import type { UiContextMenu, UiContextMenuItemSpec } from '../common/ui-context-menu.ts';

// Group of consecutive lines from the same commit
interface BlameGroup {
  commitOid: string;
  commitShortId: string;
  authorName: string;
  authorEmail: string;
  summary: string;
  timestamp: number;
  lines: BlameLine[];
}

interface BlameContextMenuState {
  visible: boolean;
  group: BlameGroup | null;
  line: BlameLine | null;
}

// Generate consistent color for author
function getAuthorColor(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = name.charCodeAt(i) + ((hash << 5) - hash);
  }
  const hue = Math.abs(hash % 360);
  return `hsl(${hue}, 50%, 55%)`;
}

@customElement('ui-blame-view')
@localized()
export class UiBlameView extends CodeRenderMixin(LitElement) {
  static styles = [
    sharedStyles,
    codeStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        height: 100%;
        overflow: hidden;
        font-family: var(--font-mono, monospace);
        font-size: var(--font-size-xs);
      }

      .header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: var(--spacing-sm) var(--spacing-md);
        background: var(--bg-tertiary);
        border-bottom: 1px solid var(--border);
        flex-shrink: 0;
        gap: var(--spacing-md);
      }

      .file-info {
        display: flex;
        align-items: center;
        gap: var(--spacing-sm);
        flex: 1;
        min-width: 0;
      }

      .file-icon {
        width: 16px;
        height: 16px;
        color: var(--text-3);
        flex-shrink: 0;
      }

      .file-path {
        font-weight: var(--font-weight-medium);
        color: var(--text);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .commit-badge {
        display: flex;
        align-items: center;
        gap: var(--spacing-xs);
        padding: 2px 8px;
        background: var(--bg-sidebar);
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
        font-size: 11px;
        color: var(--text-2);
        flex-shrink: 0;
      }

      .commit-badge code {
        color: var(--accent);
        font-weight: var(--font-weight-medium);
      }

      .close-btn {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 28px;
        height: 28px;
        border: none;
        background: transparent;
        color: var(--text-2);
        cursor: pointer;
        border-radius: var(--radius-sm);
        transition: all var(--transition-fast);
        flex-shrink: 0;
      }

      .close-btn:hover {
        background: var(--bg-hover);
        color: var(--text);
      }

      .close-btn svg {
        width: 16px;
        height: 16px;
      }

      .blame-content {
        flex: 1;
        overflow: auto;
      }

      .blame-table {
        width: 100%;
        min-width: max-content;
      }

      /* Group container - holds commit info and lines together */
      .blame-group {
        display: flex;
        border-bottom: 1px solid var(--border);
      }

      .blame-group:last-child {
        border-bottom: none;
      }

      /* Left side: commit info panel */
      .group-info {
        display: flex;
        width: 240px;
        min-width: 240px;
        flex-shrink: 0;
        cursor: pointer;
        background: var(--bg-sidebar);
        border-right: 1px solid var(--border);
        transition: background-color 0.1s ease;
      }

      .group-info:hover {
        background: var(--bg-hover);
      }

      .author-indicator {
        width: 3px;
        flex-shrink: 0;
      }

      .commit-details {
        display: flex;
        flex-direction: column;
        padding: var(--spacing-xs) var(--spacing-sm);
        gap: 2px;
        min-width: 0;
      }

      .commit-top-row {
        display: flex;
        align-items: center;
        gap: var(--spacing-xs);
      }

      .commit-hash {
        font-size: 11px;
        color: var(--accent);
        font-weight: var(--font-weight-medium);
        flex-shrink: 0;
      }

      .commit-message {
        font-size: 11px;
        color: var(--text);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .commit-bottom-row {
        display: flex;
        align-items: center;
        gap: var(--spacing-xs);
        font-size: 10px;
        color: var(--text-3);
      }

      .author-name {
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        max-width: 100px;
      }

      .commit-date {
        white-space: nowrap;
        flex-shrink: 0;
      }

      /* Right side: lines container */
      .group-lines {
        display: flex;
        flex-direction: column;
        flex: 1;
        min-width: 0;
      }

      .blame-line {
        display: flex;
        height: 20px;
        line-height: 20px;
      }

      .blame-line:hover {
        background: var(--bg-hover);
      }

      .line-number {
        width: 50px;
        min-width: 50px;
        padding: 0 var(--spacing-xs);
        flex-shrink: 0;
      }

      .line-content {
        flex: 1;
        padding: 0 var(--spacing-sm);
        white-space: pre;
        overflow-x: visible;
        color: var(--text);
      }

      .loading {
        display: flex;
        align-items: center;
        justify-content: center;
        height: 100%;
        color: var(--text-3);
        gap: var(--spacing-sm);
      }

      .loading-spinner {
        width: 20px;
        height: 20px;
        border: 2px solid var(--border);
        border-top-color: var(--accent);
        border-radius: 50%;
        animation: spin 1s linear infinite;
      }

      @keyframes spin {
        to { transform: rotate(360deg); }
      }

      .error {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        height: 100%;
        color: var(--red);
        padding: var(--spacing-lg);
        text-align: center;
        gap: var(--spacing-sm);
      }

      .error-icon {
        width: 48px;
        height: 48px;
        opacity: 0.5;
      }

      .empty {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        height: 100%;
        color: var(--text-3);
        padding: var(--spacing-lg);
        text-align: center;
      }

      .stats-bar {
        display: flex;
        align-items: center;
        gap: var(--spacing-md);
        padding: var(--spacing-xs) var(--spacing-md);
        background: var(--bg-sidebar);
        border-bottom: 1px solid var(--border);
        font-size: 11px;
        color: var(--text-3);
      }

      .stat {
        display: flex;
        align-items: center;
        gap: var(--spacing-xs);
      }

      .stat-value {
        color: var(--text);
        font-weight: var(--font-weight-medium);
      }
    `,
  ];

  @property({ type: String }) repositoryPath = '';
  @property({ type: String }) filePath = '';
  @property({ type: String }) commitOid: string | null = null;

  @state() private lines: BlameLine[] = [];
  @state() private groups: BlameGroup[] = [];
  @state() private isLoading = false;
  @state() private error: string | null = null;
  @state() private contextMenu: BlameContextMenuState = { visible: false, group: null, line: null };
  @query('ui-context-menu') private ctxMenu!: UiContextMenu;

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
  private authorColors: Map<string, string> = new Map();
  private uniqueAuthors: Set<string> = new Set();
  private uniqueCommits: Set<string> = new Set();
  private loadSeq = 0;

  updated(changedProps: Map<string, unknown>): void {
    if (
      changedProps.has('filePath') ||
      changedProps.has('repositoryPath') ||
      changedProps.has('commitOid')
    ) {
      this.loadBlame();
    }
  }

  private async loadBlame(): Promise<void> {
    const seq = ++this.loadSeq;
    this.contextMenu = { ...this.contextMenu, visible: false };
    this.ctxMenu?.hide();

    if (!this.repositoryPath || !this.filePath) {
      this.lines = [];
      this.processLinesIntoGroups();
      this.error = null;
      this.isLoading = false;
      return;
    }

    const repoPath = this.repositoryPath;
    const filePath = this.filePath;
    const commitOid = this.commitOid ?? undefined;

    this.isLoading = true;
    this.error = null;

    try {
      // Initialize Shiki highlighter and detect language
      await this.initCodeLanguage(filePath);
      if (seq !== this.loadSeq) return;

      const result = await getFileBlame(repoPath, filePath, commitOid);
      if (seq !== this.loadSeq) return;

      if (result.success && result.data) {
        this.lines = result.data.lines;
        this.processLinesIntoGroups();
      } else {
        this.lines = [];
        this.processLinesIntoGroups();
        this.error = result.error?.message ?? msg('Failed to load blame');
      }
    } catch (e) {
      if (seq !== this.loadSeq) return;
      this.lines = [];
      this.processLinesIntoGroups();
      this.error = e instanceof Error ? e.message : msg('Failed to load blame');
    } finally {
      if (seq === this.loadSeq) {
        this.isLoading = false;
      }
    }
  }

  private processLinesIntoGroups(): void {
    this.authorColors.clear();
    this.uniqueAuthors.clear();
    this.uniqueCommits.clear();
    this.groups = [];

    if (this.lines.length === 0) return;

    let currentGroup: BlameGroup | null = null;

    for (const line of this.lines) {
      this.uniqueAuthors.add(line.authorName);
      this.uniqueCommits.add(line.commitOid);
      if (!this.authorColors.has(line.authorName)) {
        this.authorColors.set(line.authorName, getAuthorColor(line.authorName));
      }

      // Start a new group if commit changed
      if (!currentGroup || currentGroup.commitOid !== line.commitOid) {
        currentGroup = {
          commitOid: line.commitOid,
          commitShortId: line.commitShortId,
          authorName: line.authorName,
          authorEmail: line.authorEmail,
          summary: line.summary,
          timestamp: line.timestamp,
          lines: [],
        };
        this.groups.push(currentGroup);
      }

      currentGroup.lines.push(line);
    }
  }

  private handleClose(): void {
    this.dispatchEvent(new CustomEvent('close'));
  }

  private handleCommitClick(group: BlameGroup): void {
    this.dispatchEvent(
      new CustomEvent('commit-click', {
        detail: { oid: group.commitOid },
        bubbles: true,
        composed: true,
      })
    );
  }

  // Context menu handlers
  private handleContextMenu(e: MouseEvent, group: BlameGroup, line: BlameLine): void {
    e.preventDefault();
    e.stopPropagation();
    this.contextMenu = { visible: true, group, line };
    this.ctxMenu.show(e.clientX, e.clientY, this.buildBlameMenuItems());
  }

  /**
   * The menu's entries, same labels, divider and order as the old inline
   * markup (icons go with it per the spec's vocabulary unification). No
   * disabled bindings: every entry works whenever the menu is open.
   */
  private buildBlameMenuItems(): UiContextMenuItemSpec[] {
    return [
      { label: msg('Show commit details'), action: 'show-commit' },
      { label: msg('Copy commit hash'), action: 'copy-hash' },
      'sep',
      { label: msg('Copy line'), action: 'copy-line' },
    ];
  }

  /** Routes a primitive menu click to the handler the inline button called. */
  private handleCtxAction(e: CustomEvent<{ action: string; arg: string }>): void {
    switch (e.detail.action) {
      case 'show-commit':
        this.handleContextShowCommit();
        break;
      case 'copy-hash':
        void this.handleContextCopyHash();
        break;
      case 'copy-line':
        void this.handleContextCopyLine();
        break;
    }
  }

  private handleContextShowCommit(): void {
    const group = this.contextMenu.group;
    if (!group) return;
    this.contextMenu = { ...this.contextMenu, visible: false };
    this.handleCommitClick(group);
  }

  private async handleContextCopyHash(): Promise<void> {
    const group = this.contextMenu.group;
    if (!group) return;
    this.contextMenu = { ...this.contextMenu, visible: false };
    try {
      await navigator.clipboard.writeText(group.commitOid);
      showToast(
        msg(str`Copied SHA ${group.commitShortId || group.commitOid.substring(0, 7)} to clipboard`),
        'success'
      );
    } catch (err) {
      console.error('Failed to copy hash:', err);
      showToast(msg('Failed to copy hash to clipboard'), 'error');
    }
  }

  private async handleContextCopyLine(): Promise<void> {
    const line = this.contextMenu.line;
    if (!line) return;
    this.contextMenu = { ...this.contextMenu, visible: false };
    try {
      await navigator.clipboard.writeText(line.content);
      showToast(msg('Copied line to clipboard'), 'success');
    } catch (err) {
      console.error('Failed to copy line:', err);
      showToast(msg('Failed to copy line to clipboard'), 'error');
    }
  }

  private getFileName(): string {
    return this.filePath.split('/').pop() || this.filePath;
  }

  render() {
    if (this.isLoading) {
      return html`
        <div class="header">
          <div class="file-info">
            <svg class="file-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
              <polyline points="14 2 14 8 20 8"></polyline>
            </svg>
            <span class="file-path">${this.filePath}</span>
          </div>
          <button class="close-btn" @click=${this.handleClose} title=${msg('Close')}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <line x1="18" y1="6" x2="6" y2="18"></line>
              <line x1="6" y1="6" x2="18" y2="18"></line>
            </svg>
          </button>
        </div>
        <div class="loading">
          <div class="loading-spinner"></div>
          <span>${msg('Loading blame...')}</span>
        </div>
      `;
    }

    if (this.error) {
      return html`
        <div class="header">
          <div class="file-info">
            <svg class="file-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
              <polyline points="14 2 14 8 20 8"></polyline>
            </svg>
            <span class="file-path">${this.filePath}</span>
          </div>
          <button class="close-btn" @click=${this.handleClose} title=${msg('Close')}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <line x1="18" y1="6" x2="6" y2="18"></line>
              <line x1="6" y1="6" x2="18" y2="18"></line>
            </svg>
          </button>
        </div>
        <div class="error">
          <svg class="error-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <circle cx="12" cy="12" r="10"></circle>
            <line x1="12" y1="8" x2="12" y2="12"></line>
            <line x1="12" y1="16" x2="12.01" y2="16"></line>
          </svg>
          <span>${this.error}</span>
        </div>
      `;
    }

    if (!this.filePath) {
      return html`<div class="empty">${msg('Select a file to view blame')}</div>`;
    }

    return html`
      <div class="header">
        <div class="file-info">
          <svg class="file-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
            <polyline points="14 2 14 8 20 8"></polyline>
          </svg>
          <span class="file-path" title="${this.filePath}">${this.getFileName()}</span>
        </div>
        ${this.commitOid ? html`
          <div class="commit-badge">
            <span>${msg('at')}</span>
            <code>${this.commitOid.substring(0, 7)}</code>
          </div>
        ` : nothing}
        <button class="close-btn" @click=${this.handleClose} title=${msg('Close blame view (Esc)')}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <line x1="18" y1="6" x2="6" y2="18"></line>
            <line x1="6" y1="6" x2="18" y2="18"></line>
          </svg>
        </button>
      </div>

      <div class="stats-bar">
        <div class="stat">
          <span>${msg('Lines:')}</span>
          <span class="stat-value">${this.lines.length}</span>
        </div>
        <div class="stat">
          <span>${msg('Authors:')}</span>
          <span class="stat-value">${this.uniqueAuthors.size}</span>
        </div>
        <div class="stat">
          <span>${msg('Commits:')}</span>
          <span class="stat-value">${this.uniqueCommits.size}</span>
        </div>
      </div>

      <div class="blame-content">
        <div class="blame-table">
          ${this.groups.map((group) => {
            const authorColor = this.authorColors.get(group.authorName) || '#888';

            return html`
              <div class="blame-group">
                <div
                  class="group-info"
                  @click=${() => this.handleCommitClick(group)}
                  title="${group.summary}&#10;&#10;${group.authorName}&#10;${new Date(group.timestamp * 1000).toLocaleString()}"
                >
                  <div
                    class="author-indicator"
                    style="background: ${authorColor}"
                  ></div>
                  <div class="commit-details">
                    <div class="commit-top-row">
                      <span class="commit-hash">${group.commitShortId}</span>
                      <span class="commit-message">${group.summary}</span>
                    </div>
                    <div class="commit-bottom-row">
                      <span class="author-name" style="color: ${authorColor}">${group.authorName}</span>
                      <span>•</span>
                      <!-- Seconds, not milliseconds: formatRelativeTime does the
                           *1000 itself. Converting here too made every diff
                           hugely negative, so "seconds < 60" always won and
                           every blame group read "just now" — contradicting the
                           tooltip above, which formats the same value correctly. -->
                      <span class="commit-date">${formatRelativeTime(group.timestamp)}</span>
                    </div>
                  </div>
                </div>
                <div class="group-lines">
                  ${group.lines.map(
                    (line) => html`
                      <div
                        class="blame-line"
                        @contextmenu=${(e: MouseEvent) => this.handleContextMenu(e, group, line)}
                      >
                        <div class="line-number code-line-no">${line.lineNumber}</div>
                        <div class="line-content">${this.renderHighlightedContent(line.content)}</div>
                      </div>
                    `
                  )}
                </div>
              </div>
            `;
          })}
        </div>
      </div>
      ${this.renderContextMenu()}
    `;
  }

  /**
   * The shared menu primitive, rendered unconditionally: it hides itself
   * until `handleContextMenu` shows it. Migration off the inline
   * `.context-menu` markup onto the prototype's vocabulary.
   */
  private renderContextMenu() {
    return html`
      <ui-context-menu
        aria-label=${msg('Blame line actions')}
        @ctx-action=${this.handleCtxAction}
      ></ui-context-menu>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ui-blame-view': UiBlameView;
  }
}
