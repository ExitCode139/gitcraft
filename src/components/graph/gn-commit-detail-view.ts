/**
 * Commit detail view — the Tower-style (G4) drill-down that replaces the
 * graph list when a commit row is double-clicked.
 *
 * Shows the commit's header (subject / author / date / short oid) and its
 * file list with +/- stats from `get_commit_files`. Clicking a file routes
 * its diff to the always-visible dock (`commit-file-selected` — the shell
 * reuses handleCommitFileSelected); the back button returns to the history
 * list (`back-to-history`). The shell keeps the canvas mounted-but-hidden
 * while this is shown, so the drill-down is a view swap, not a navigation.
 *
 * Fetch lifecycle mirrors gn-detail-dock: repositoryPath/commitOid changes
 * clear the rows synchronously (no stale repo/commit files mid-load), and a
 * result whose (repo, oid) moved on during the IPC is dropped. The first
 * load rides the FIRST updated() pass — properties assigned before the
 * element connects appear in its changedProperties, so connectedCallback
 * does not double-fetch.
 *
 * Guardrail (same rule as the dock): NEVER dispatch window events —
 * composed custom events only, so this view can never re-enter the shell's
 * refresh fan-out.
 */

import { LitElement, html, css, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { sharedStyles } from '../../styles/shared-styles.ts';
import { getCommitFiles } from '../../services/git.service.ts';
import type { Commit, CommitFileEntry } from '../../types/git.types.ts';

@customElement('gn-commit-detail-view')
export class GnCommitDetailView extends LitElement {
  static styles = [
    sharedStyles,
    css`
      :host {
        display: flex;
        flex: 1;
        min-height: 0;
        flex-direction: column;
        background: var(--color-bg-primary);
      }

      .cdv-header {
        display: flex;
        align-items: center;
        gap: var(--spacing-sm);
        flex-wrap: wrap;
        padding: var(--spacing-sm) var(--spacing-md);
        border-bottom: 1px solid var(--color-border);
      }

      .cdv-back {
        border: 1px solid var(--color-border);
        background: var(--color-bg-secondary);
        color: var(--color-text-primary);
        border-radius: var(--radius-md, 6px);
        padding: 2px var(--spacing-sm);
        font-size: var(--font-size-sm);
        cursor: pointer;
        white-space: nowrap;
      }

      .cdv-back:hover {
        background: var(--color-bg-hover, rgba(255, 255, 255, 0.08));
      }

      .cdv-title {
        display: flex;
        align-items: baseline;
        gap: var(--spacing-sm);
        flex: 1;
        min-width: 0;
      }

      .cdv-oid {
        font-family: var(--font-family-mono);
        font-size: 12px;
        color: var(--color-text-secondary);
      }

      .cdv-subject {
        font-size: var(--font-size-sm);
        color: var(--color-text-primary);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .cdv-meta {
        display: flex;
        gap: var(--spacing-sm);
        font-size: 12px;
        color: var(--color-text-secondary);
        white-space: nowrap;
      }

      .cdv-files {
        flex: 1;
        min-height: 0;
        overflow-y: auto;
      }

      .cdv-file {
        display: flex;
        align-items: center;
        gap: var(--spacing-sm);
        padding: 2px var(--spacing-md);
        font-size: 12px;
        cursor: pointer;
      }

      .cdv-file:hover {
        background: var(--color-bg-hover, rgba(255, 255, 255, 0.08));
      }

      .cdv-status {
        width: 1em;
        text-align: center;
        font-family: var(--font-family-mono);
      }

      .cdv-status.new {
        color: var(--color-success);
      }

      .cdv-status.modified {
        color: var(--color-warning);
      }

      .cdv-status.deleted {
        color: var(--color-error);
      }

      .cdv-status.renamed,
      .cdv-status.copied {
        color: var(--color-info);
      }

      .cdv-path {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        color: var(--color-text-primary);
      }

      .cdv-stats {
        display: flex;
        gap: var(--spacing-sm);
        font-family: var(--font-family-mono);
      }

      .cdv-stats .additions {
        color: var(--color-success);
      }

      .cdv-stats .deletions {
        color: var(--color-error);
      }

      .cdv-empty {
        padding: var(--spacing-md);
        color: var(--color-text-muted);
        font-size: var(--font-size-sm);
      }
    `,
  ];

  @property() repositoryPath: string = '';
  /** The drilled-into commit; null (or '') fetches nothing. */
  @property() commitOid: string | null = null;
  /** Optional metadata for the header; the view degrades to the truncated oid. */
  @property() commit: Commit | null = null;

  @state() private entries: CommitFileEntry[] = [];
  @state() private loaded = false;

  protected willUpdate(changed: Map<PropertyKey, unknown>): void {
    if (changed.has('repositoryPath') || changed.has('commitOid')) {
      // Clear synchronously with the change (dock rule): showing the previous
      // commit's files while the new ones load is stale-tab residue.
      this.entries = [];
      this.loaded = false;
    }
  }

  protected updated(changed: Map<PropertyKey, unknown>): void {
    if (
      changed.has('repositoryPath') ||
      changed.has('commitOid')
    ) {
      // Also covers the FIRST update: properties assigned before connect
      // appear here, so no connectedCallback fetch is needed (no double-fetch).
      void this.load();
    }
  }

  private async load(): Promise<void> {
    if (!this.repositoryPath || !this.commitOid) {
      this.entries = [];
      this.loaded = true;
      return;
    }
    const repoPath = this.repositoryPath;
    const oid = this.commitOid;
    const result = await getCommitFiles(repoPath, oid);
    // Drop the result if the repo or commit moved on while the IPC was in
    // flight (dock's guard, verbatim shape).
    if (repoPath !== this.repositoryPath || oid !== this.commitOid) return;
    this.entries = result.success && result.data ? result.data : [];
    this.loaded = true;
  }

  private statusLetter(status: string): string {
    switch (status) {
      case 'new': return 'A';
      case 'modified': return 'M';
      case 'deleted': return 'D';
      case 'renamed': return 'R';
      case 'copied': return 'C';
      case 'untracked': return 'U';
      case 'typechange': return 'T';
      case 'conflicted': return '!';
      default: return '–';
    }
  }

  private handleBack(): void {
    this.dispatchEvent(
      new CustomEvent('back-to-history', { bubbles: true, composed: true })
    );
  }

  private handleFileClick(entry: CommitFileEntry): void {
    if (!this.commitOid) return;
    this.dispatchEvent(
      new CustomEvent('commit-file-selected', {
        detail: { commitOid: this.commitOid, filePath: entry.path },
        bubbles: true,
        composed: true,
      })
    );
  }

  private renderHeader() {
    const commit = this.commit;
    // Short oid: the commit's own shortId when metadata arrived, else the
    // first 7 chars of the oid we were drilled in with (dock commit-bar rule).
    const shortOid = commit
      ? commit.shortId || commit.oid.slice(0, 7)
      : (this.commitOid ?? '').slice(0, 7);
    const subject = commit?.summary ?? '';
    const author = commit?.author.name ?? '';
    const date = commit
      ? new Date(commit.timestamp * 1000).toLocaleString()
      : '';
    return html`
      <div class="cdv-header">
        <button
          class="cdv-back"
          title="Back to the commit list"
          @click=${this.handleBack}
        >← Back to history</button>
        <div class="cdv-title">
          <span class="cdv-oid">${shortOid}</span>
          ${subject
            ? html`<span class="cdv-subject" title=${subject}>${subject}</span>`
            : nothing}
        </div>
        <div class="cdv-meta">
          ${author ? html`<span class="cdv-author">${author}</span>` : nothing}
          ${date ? html`<span class="cdv-date">${date}</span>` : nothing}
        </div>
      </div>
    `;
  }

  private renderFiles() {
    if (!this.loaded) return nothing;
    if (this.entries.length === 0) {
      return html`<div class="cdv-empty">No files in this commit</div>`;
    }
    return html`
      <div class="cdv-files">
        ${this.entries.map(
          (entry) => html`
            <div
              class="cdv-file"
              title=${entry.oldPath ? `${entry.oldPath} → ${entry.path}` : entry.path}
              @click=${() => this.handleFileClick(entry)}
            >
              <span class="cdv-status ${entry.status}">${this.statusLetter(entry.status)}</span>
              <span class="cdv-path">
                ${entry.oldPath ? `${entry.oldPath} → ${entry.path}` : entry.path}
              </span>
              <span class="cdv-stats">
                ${entry.additions > 0
                  ? html`<span class="additions">+${entry.additions}</span>`
                  : nothing}
                ${entry.deletions > 0
                  ? html`<span class="deletions">-${entry.deletions}</span>`
                  : nothing}
              </span>
            </div>
          `
        )}
      </div>
    `;
  }

  render() {
    return html`
      ${this.renderHeader()}
      ${this.renderFiles()}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'gn-commit-detail-view': GnCommitDetailView;
  }
}