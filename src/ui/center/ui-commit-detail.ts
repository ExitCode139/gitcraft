/**
 * ui-commit-detail (Tower UI rewrite, Task 5) — the commit drill-down that
 * replaces the commit list when a row is double-clicked.
 *
 * Ports gn-commit-detail-view's anatomy to the prototype's detail styling
 * (docs/prototypes/2026-12-13-tower-replica.html detailViewHtml): a
 * `.view-head` with the back button, the subject, author/date and the oid
 * chip, then the file rows — status badge, path (old → new for renames) and
 * +/- stats from `get_commit_files`. Clicking a file routes its diff to the
 * always-visible dock (`commit-file-selected` — the shell reuses
 * handleCommitFileSelected); the back button returns to the list
 * (`back-to-history`). The shell keeps the commit list mounted-but-hidden
 * while this is shown, so the drill-down is a view swap, not a navigation.
 *
 * Fetch lifecycle mirrors the dock: repositoryPath/commitOid changes clear
 * the rows synchronously (no stale repo/commit files mid-load), and a result
 * whose (repo, oid) moved on during the IPC is dropped. The first load rides
 * the FIRST updated() pass — properties assigned before the element connects
 * appear in its changedProperties, so connectedCallback does not double-fetch.
 *
 * Guardrail (same rule as the dock): NEVER dispatch window events — composed
 * custom events only, so this view can never re-enter the shell's refresh
 * fan-out.
 */

import { LitElement, html, css, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { localized, msg, str } from '@lit/localize';
import { sharedStyles } from '../../styles/shared-styles.ts';
import { getCommitFiles } from '../../services/git.service.ts';
import type { Commit, CommitFileEntry } from '../../types/git.types.ts';

@customElement('ui-commit-detail')
@localized()
export class UiCommitDetail extends LitElement {
  static styles = [sharedStyles, css`
    :host {
      display: flex;
      flex: 1;
      min-height: 0;
      flex-direction: column;
      background: var(--bg);
      color: var(--text);
    }

    .view-head {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
      padding: 7px 12px;
      border-bottom: 1px solid var(--border);
      background: var(--bg);
      flex-shrink: 0;
    }

    .cdv-back {
      border: 1px solid var(--border);
      background: var(--bg-tertiary);
      color: var(--text-2);
      border-radius: 6px;
      padding: 2px 10px;
      font-size: 12px;
      cursor: pointer;
      white-space: nowrap;
    }

    .cdv-back:hover {
      background: var(--bg-hover);
    }

    .vh-title {
      font-weight: 600;
    }

    .cdv-subject {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-size: 12.5px;
    }

    .cdv-meta {
      display: flex;
      gap: 10px;
      font-size: 12px;
      color: var(--text-3);
      white-space: nowrap;
    }

    .cdv-oid {
      font-family: var(--font-mono, monospace);
      font-size: 11.5px;
      color: var(--text-3);
      background: var(--bg-tertiary);
      border-radius: 4px;
      padding: 1px 6px;
    }

    .view-body {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
    }

    .files-label {
      padding: 6px 12px 4px;
      font-size: 11px;
      font-weight: var(--font-weight-medium);
      color: var(--text-3);
    }

    .file-row {
      display: flex;
      align-items: center;
      gap: 10px;
      width: 100%;
      text-align: left;
      padding: 3px 12px;
      border: none;
      background: none;
      font: inherit;
      font-size: 12px;
      color: inherit;
      cursor: pointer;
    }

    .file-row:hover {
      background: var(--bg-hover);
    }

    .st-badge {
      width: 1em;
      text-align: center;
      font-family: var(--font-mono, monospace);
      font-weight: 600;
    }

    .st-badge.new {
      color: var(--green);
    }

    .st-badge.modified {
      color: var(--amber);
    }

    .st-badge.deleted {
      color: var(--red);
    }

    .st-badge.renamed,
    .st-badge.copied {
      color: var(--accent);
    }

    .path {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .stats {
      display: flex;
      gap: 8px;
      font-family: var(--font-mono, monospace);
      flex-shrink: 0;
    }

    .stats .additions {
      color: var(--green);
    }

    .stats .deletions {
      color: var(--red);
    }

    .cdv-empty {
      padding: 18px 12px;
      color: var(--text-3);
      font-size: 12.5px;
      text-align: center;
    }
  `];

  @property() repositoryPath = '';
  /** The drilled-into commit; null (or '') fetches nothing. */
  @property() commitOid: string | null = null;
  /** Optional metadata for the header; the view degrades to the truncated oid. */
  @property() commit: Commit | null = null;

  @state() private entries: CommitFileEntry[] = [];
  @state() private loaded = false;

  protected willUpdate(changed: Map<PropertyKey, unknown>): void {
    if (changed.has('repositoryPath') || changed.has('commitOid')) {
      // Clear synchronously with the change (dock rule): showing the previous
      // commit's files while the new ones load is stale-view residue.
      this.entries = [];
      this.loaded = false;
    }
  }

  protected updated(changed: Map<PropertyKey, unknown>): void {
    if (changed.has('repositoryPath') || changed.has('commitOid')) {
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
      <div class="view-head">
        <button
          class="cdv-back"
          title=${msg('Back to the commit list')}
          @click=${this.handleBack}
        >← ${msg('Back to history')}</button>
        <span class="vh-title">${msg('Commit Detail')}</span>
        <span class="cdv-oid">${shortOid}</span>
        ${subject ? html`<span class="cdv-subject" title=${subject}>${subject}</span>` : nothing}
        <span class="cdv-meta">
          ${author ? html`<span class="cdv-author">${author}</span>` : nothing}
          ${date ? html`<span class="cdv-date">${date}</span>` : nothing}
        </span>
      </div>
    `;
  }

  private renderFiles() {
    if (!this.loaded) return nothing;
    if (this.entries.length === 0) {
      return html`<div class="cdv-empty">${msg('No files in this commit')}</div>`;
    }
    return html`
      <div class="view-body">
        <div class="files-label">${msg(str`Files changed (${this.entries.length})`)}</div>
        ${this.entries.map(
          (entry) => html`
            <button
              class="file-row"
              title=${entry.oldPath ? `${entry.oldPath} → ${entry.path}` : entry.path}
              @click=${() => this.handleFileClick(entry)}
            >
              <span class="st-badge ${entry.status}">${this.statusLetter(entry.status)}</span>
              <span class="path">
                ${entry.oldPath ? `${entry.oldPath} → ${entry.path}` : entry.path}
              </span>
              <span class="stats">
                ${entry.additions > 0
                  ? html`<span class="additions">+${entry.additions}</span>`
                  : nothing}
                ${entry.deletions > 0
                  ? html`<span class="deletions">-${entry.deletions}</span>`
                  : nothing}
              </span>
            </button>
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
    'ui-commit-detail': UiCommitDetail;
  }
}