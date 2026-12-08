/**
 * Detail dock — the Tower-style pane docked under the commit graph.
 *
 * Task 3 slice: a READ-ONLY file list with two modes.
 * - 'working': git status of the working tree, grouped into
 *   Staged / Unstaged / Untracked (same grouping the right-panel file list
 *   uses, minus the staging actions — those arrive in P2).
 * - 'commit': the file list of a single commit (get_commit_files).
 *
 * The dock is mounted permanently inside the shell (never conditionally
 * unmounted — a hidden-then-unmounted panel dead-letters its keyboard
 * dispatches), so it obeys two hard rules:
 * 1. It NEVER dispatches window events. The shell's refresh fan-out is
 *    request/response; a 'repository-refresh' from a dock re-render would
 *    re-enter it. It only LISTENS (to re-pull the working list).
 * 2. Switching repositoryPath clears the list synchronously, so a repo tab
 *    switch never shows the previous repo's files while the new ones load.
 */

import { LitElement, html, css, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { sharedStyles } from '../../styles/shared-styles.ts';
import { getStatus } from '../../services/git.service.ts';
import { getCommitFiles } from '../../services/git.service.ts';
import type { StatusEntry, CommitFileEntry } from '../../types/git.types.ts';

@customElement('gn-detail-dock')
export class GnDetailDock extends LitElement {
  static styles = [
    sharedStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        min-height: 0;
        background: var(--color-bg-secondary, #f7f7f8);
        border-top: 1px solid var(--color-border, #e2e2e5);
      }

      .dock-scroll {
        flex: 1;
        overflow-y: auto;
        min-height: 0;
      }

      .group-header {
        position: sticky;
        top: 0;
        z-index: 1;
        display: flex;
        align-items: center;
        gap: var(--spacing-2, 8px);
        padding: 4px 12px;
        font-size: 11px;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: var(--color-text-secondary, #6b6b70);
        background: var(--color-bg-tertiary, #ececee);
        border-bottom: 1px solid var(--color-border, #e2e2e5);
      }

      .group-count {
        font-weight: 500;
        color: var(--color-text-tertiary, #9a9aa0);
      }

      .dock-entry {
        display: flex;
        align-items: center;
        gap: var(--spacing-2, 8px);
        padding: 3px 12px;
        font-size: 12px;
        color: var(--color-text-primary, #24242a);
        cursor: pointer;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .dock-entry:hover {
        background: var(--color-bg-hover, #ebebee);
      }

      .status-letter {
        flex-shrink: 0;
        width: 16px;
        text-align: center;
        font-family: var(--font-mono, monospace);
        font-weight: 600;
        font-size: 11px;
      }

      .status-letter.modified { color: #b58105; }
      .status-letter.new { color: #2e7d32; }
      .status-letter.deleted { color: #c62828; }
      .status-letter.renamed { color: #1565c0; }
      .status-letter.copied { color: #1565c0; }
      .status-letter.untracked { color: #6a1b9a; }
      .status-letter.typechange { color: #00838f; }
      .status-letter.conflicted { color: #c62828; }

      .entry-path {
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .partial-marker {
        flex-shrink: 0;
        font-size: 10px;
        color: var(--color-text-tertiary, #9a9aa0);
      }

      .dock-empty {
        padding: 16px 12px;
        font-size: 12px;
        color: var(--color-text-tertiary, #9a9aa0);
        text-align: center;
      }
    `,
  ];

  @property() repositoryPath = '';

  /** 'working' = live git status; 'commit' = the file list of one commit. */
  @property() mode: 'working' | 'commit' = 'working';

  @property() commitOid: string | null = null;

  /** Column width of the file list (Task 5 drives this from a drag handle). */
  @property({ type: Number }) fileColumnWidth = 280;

  /**
   * Paths that are partially staged in the index. The shell owns this
   * knowledge (it comes from gn-file-status' diff analysis); the dock only
   * renders the marker and forwards the flag on selection.
   */
  @property({ type: Array }) partialStagedPaths: string[] = [];

  @state() private workingEntries: StatusEntry[] = [];
  @state() private commitEntries: CommitFileEntry[] = [];
  @state() private loaded = false;

  private readonly handleWindowRefresh = (): void => {
    // Re-pull the working list when the shell (or another component) reports
    // the repo changed. Listening only — never dispatching (guardrail).
    if (this.mode === 'working') {
      void this.loadWorking();
    }
  };

  connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener('repository-refresh', this.handleWindowRefresh);
    void this.load();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener('repository-refresh', this.handleWindowRefresh);
  }

  /** Property-change watcher: any input change clears stale rows and reloads. */
  protected willUpdate(changed: Map<PropertyKey, unknown>): void {
    if (
      changed.has('repositoryPath') ||
      changed.has('mode') ||
      changed.has('commitOid')
    ) {
      // Clear synchronously with the change: showing repo A's files while
      // repo B loads is exactly the stale-tab residue the plan forbids.
      this.workingEntries = [];
      this.commitEntries = [];
      this.loaded = false;
    }
  }

  protected updated(changed: Map<PropertyKey, unknown>): void {
    if (
      changed.has('repositoryPath') ||
      changed.has('mode') ||
      changed.has('commitOid')
    ) {
      void this.load();
    }
  }

  private async load(): Promise<void> {
    if (!this.repositoryPath) {
      this.loaded = true;
      return;
    }
    if (this.mode === 'commit') {
      await this.loadCommitFiles();
    } else {
      await this.loadWorking();
    }
  }

  private async loadWorking(): Promise<void> {
    const repoPath = this.repositoryPath;
    const result = await getStatus(repoPath);
    // Drop the result if the repo/path moved on while the IPC was in flight.
    if (repoPath !== this.repositoryPath || this.mode !== 'working') return;
    this.workingEntries = result.success && result.data ? result.data : [];
    this.loaded = true;
  }

  private async loadCommitFiles(): Promise<void> {
    const repoPath = this.repositoryPath;
    const oid = this.commitOid;
    if (!oid) {
      this.commitEntries = [];
      this.loaded = true;
      return;
    }
    const result = await getCommitFiles(repoPath, oid);
    if (repoPath !== this.repositoryPath || this.commitOid !== oid || this.mode !== 'commit') {
      return;
    }
    this.commitEntries = result.success && result.data ? result.data : [];
    this.loaded = true;
  }

  private groupWorking(entries: StatusEntry[]): {
    staged: StatusEntry[];
    unstaged: StatusEntry[];
    untracked: StatusEntry[];
  } {
    const staged: StatusEntry[] = [];
    const unstaged: StatusEntry[] = [];
    const untracked: StatusEntry[] = [];
    for (const entry of entries) {
      if (entry.status === 'untracked') untracked.push(entry);
      else if (entry.isStaged) staged.push(entry);
      else unstaged.push(entry);
    }
    return { staged, unstaged, untracked };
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

  private selectWorkingEntry(entry: StatusEntry): void {
    this.dispatchEvent(
      new CustomEvent('file-selected', {
        bubbles: true,
        composed: true,
        detail: {
          file: entry,
          isPartiallyStaged: this.partialStagedPaths.includes(entry.path),
        },
      })
    );
  }

  private selectCommitEntry(entry: CommitFileEntry): void {
    this.dispatchEvent(
      new CustomEvent('commit-file-selected', {
        bubbles: true,
        composed: true,
        detail: {
          commitOid: this.commitOid ?? '',
          filePath: entry.path,
        },
      })
    );
  }

  private renderWorkingGroups() {
    const { staged, unstaged, untracked } = this.groupWorking(this.workingEntries);
    const total = staged.length + unstaged.length + untracked.length;
    if (total === 0) {
      return html`<div class="dock-empty">No changes</div>`;
    }
    return html`
      ${staged.length > 0 ? this.renderGroup('staged', 'Staged', staged) : nothing}
      ${unstaged.length > 0 ? this.renderGroup('unstaged', 'Unstaged', unstaged) : nothing}
      ${untracked.length > 0 ? this.renderGroup('untracked', 'Untracked', untracked) : nothing}
    `;
  }

  private renderGroup(name: string, label: string, entries: StatusEntry[]) {
    return html`
      <div data-group="${name}">
        <div class="group-header">
          ${label} <span class="group-count">(${entries.length})</span>
        </div>
        ${entries.map(
          (entry) => html`
            <div
              class="dock-entry"
              title="${entry.path}"
              @click=${() => this.selectWorkingEntry(entry)}
            >
              <span class="status-letter ${entry.status}">${this.statusLetter(entry.status)}</span>
              <span class="entry-path">${entry.path}</span>
              ${this.partialStagedPaths.includes(entry.path)
                ? html`<span class="partial-marker" title="Partially staged">◐</span>`
                : nothing}
            </div>
          `
        )}
      </div>
    `;
  }

  private renderCommitList() {
    if (this.commitEntries.length === 0) {
      return html`<div class="dock-empty">No files in this commit</div>`;
    }
    return html`
      <div data-group="commit">
        ${this.commitEntries.map(
          (entry) => html`
            <div
              class="dock-entry"
              title="${entry.path}"
              @click=${() => this.selectCommitEntry(entry)}
            >
              <span class="status-letter ${entry.status}">${this.statusLetter(entry.status)}</span>
              <span class="entry-path">${entry.path}</span>
            </div>
          `
        )}
      </div>
    `;
  }

  render() {
    return html`
      <div class="dock-scroll" style="width: ${this.fileColumnWidth}px">
        ${this.mode === 'commit' ? this.renderCommitList() : this.renderWorkingGroups()}
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'gn-detail-dock': GnDetailDock;
  }
}