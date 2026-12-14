/**
 * Detail dock — the Tower-style pane docked under the commit graph.
 *
 * Two responsibilities:
 * 1. A READ-ONLY file list with two modes ('working' = git status grouped
 *    into Staged/Unstaged/Untracked; 'commit' = one commit's file list) plus
 *    a display-only 'empty' prompt (Tower layout G1: non-graph modes with no
 *    selection). Staging actions arrive in P2.
 * 2. Hosting the detail views (diff / blame / file history) that used to be
 *    absolute overlays over the center panel. The shell keeps the dialogStore
 *    flags as the source of truth and maps them onto `view`; close/refresh
 *    events pass through the dock's shadow boundary (composed) and the shell
 *    branches on `view` in one handler.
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
import { getStatus, getCommitFiles, detectGitHubRepo as detectGitHubRepoCommand } from '../../services/git.service.ts';
import * as watcherService from '../../services/watcher.service.ts';
import type { StatusEntry, CommitFileEntry, Commit, RefInfo } from '../../types/git.types.ts';
// The detail views are hosted INSIDE the dock (Task 4): the shell no longer
// renders them as absolute overlays.
import './gn-diff-view.ts';
import './gn-blame-view.ts';
import './gn-file-history.ts';
// S5b Task 6: the commit-details surface (message/refs/notes) hosts inside
// the dock's collapsible header — it left the right panel's Details tab.
import './gn-commit-details.ts';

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

      .dock-body {
        display: flex;
        flex: 1;
        min-height: 0;
      }

      .dock-files {
        /* Tower Focus: the dock is a resizable right column (240px floor) while
           this column defaults to 280px — let it yield under a narrow dock so
           the detail pane keeps its floor instead of collapsing to zero. */
        flex-shrink: 1;
        overflow-y: auto;
        min-height: 0;
        border-right: 1px solid var(--color-border, #e2e2e5);
      }

      .dock-content {
        flex: 1;
        display: flex;
        flex-direction: column;
        min-width: 80px;
        min-height: 0;
        overflow: hidden;
        background: var(--color-bg-primary, #ffffff);
      }

      .dock-placeholder {
        flex: 1;
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 12px;
        color: var(--color-text-tertiary, #9a9aa0);
      }

      .dock-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 4px 8px 4px 12px;
        background: var(--color-bg-tertiary, #ececee);
        border-bottom: 1px solid var(--color-border, #e2e2e5);
        flex-shrink: 0;
      }

      .dock-header-left {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
        flex: 1;
      }

      .dock-title {
        font-size: 12px;
        font-weight: 600;
        color: var(--color-text-primary, #24242a);
        white-space: nowrap;
      }

      .dock-path {
        font-size: 11px;
        color: var(--color-text-secondary, #6b6b70);
        font-family: var(--font-mono, monospace);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .dock-close-btn {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 24px;
        height: 24px;
        border: none;
        border-radius: 4px;
        background: transparent;
        color: var(--color-text-secondary, #6b6b70);
        cursor: pointer;
        flex-shrink: 0;
      }

      .dock-close-btn:hover {
        background: var(--color-bg-hover, #ebebee);
        color: var(--color-text-primary, #24242a);
      }

      .dock-close-btn svg {
        width: 14px;
        height: 14px;
      }

      .dock-view-host {
        flex: 1;
        min-height: 0;
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }

      /* Drag handle between the file column and the detail content. */
      .dock-col-handle {
        width: 4px;
        cursor: col-resize;
        background: transparent;
        flex-shrink: 0;
        z-index: 5;
      }

      .dock-col-handle:hover {
        background: var(--color-primary, #4a90d9);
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
        /* S4a: counts recede to muted gray. */
        color: var(--color-text-muted, #6b7075);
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

      /* S5b Task 6: the commit-details header. Bounded so an expanded block
         never starves the file list + detail content; gn-commit-details
         scrolls inside its host. */
      .dock-commit-header {
        display: flex;
        flex-direction: column;
        flex-shrink: 0;
        max-height: 55%;
        min-height: 0;
        border-bottom: 1px solid var(--color-border, #e2e2e5);
      }

      .dock-commit-bar {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 4px 12px;
        background: var(--color-bg-tertiary, #ececee);
        cursor: pointer;
        flex-shrink: 0;
        user-select: none;
      }

      .dock-commit-bar:hover {
        background: var(--color-bg-hover, #ebebee);
      }

      .dock-commit-caret {
        flex-shrink: 0;
        font-size: 10px;
        color: var(--color-text-secondary, #6b6b70);
      }

      .dock-commit-oid {
        flex-shrink: 0;
        font-size: 11px;
        font-family: var(--font-mono, monospace);
        color: var(--color-text-secondary, #6b6b70);
      }

      .dock-commit-subject {
        font-size: 12px;
        font-weight: 600;
        color: var(--color-text-primary, #24242a);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .dock-commit-details-host {
        flex: 1;
        min-height: 0;
        overflow: hidden;
      }
    `,
  ];

  @property() repositoryPath = '';

  /** 'working' = live git status; 'commit' = the file list of one commit. */
  @property() mode: 'working' | 'commit' | 'empty' = 'working';

  @property() commitOid: string | null = null;

  /**
   * S5b Task 6: the selected commit and its refs, hosted as a collapsible
   * header block (gn-commit-details) while in commit mode — the metadata
   * surface that used to live in the right panel's Details tab.
   * `attribute: false`: object/array inputs, same as diffFile below.
   */
  @property({ attribute: false }) commit: Commit | null = null;
  @property({ attribute: false }) refs: RefInfo[] = [];
  @state() private commitHeaderCollapsed = false;

  /** Column width of the file list (Task 5 drives this from a drag handle). */
  @property({ type: Number }) fileColumnWidth = 280;

  /**
   * Paths that are partially staged in the index. The shell owns this
   * knowledge (it comes from gn-file-status' diff analysis); the dock only
   * renders the marker and forwards the flag on selection.
   */
  @property({ type: Array }) partialStagedPaths: string[] = [];

  // ── Detail view hosting (Task 4) ─────────────────────────────────────────
  // The shell keeps the dialogStore flags ('diff'/'blame'/'fileHistory') as
  // the source of truth and maps them onto this property; the dock never
  // opens or closes dialogs itself.
  @property() view: 'diff' | 'blame' | 'fileHistory' | 'none' = 'none';

  @property({ attribute: false }) diffFile: StatusEntry | null = null;
  @property({ attribute: false }) diffCommitFile: { commitOid: string; filePath: string } | null =
    null;
  @property({ type: Boolean }) hasPartialStaging = false;
  @property() title = '';
  @property() path = '';
  @property() blameFilePath: string | null = null;
  @property() blameCommitOid: string | null = null;
  @property() fileHistoryPath: string | null = null;

  @state() private workingEntries: StatusEntry[] = [];
  @state() private commitEntries: CommitFileEntry[] = [];
  @state() private loaded = false;
  // GitHub owner/repo of the active repo, detected the same way the old right
  // panel did it (gitService.detectGitHubRepo). gn-commit-details renders its
  // "Linked Issues" badges only when both are non-empty, so hardcoding '' here
  // silently dropped that feature when the panel moved into the dock (S5b
  // Task 6); the whole-branch review caught it and this restores the recipe.
  @state() private githubOwner = '';
  @state() private githubRepo = '';

  private readonly handleWindowRefresh = (): void => {
    // Re-pull the working list when the shell (or another component) reports
    // the repo changed. Listening only — never dispatching (guardrail).
    if (this.mode === 'working') {
      void this.loadWorking();
    }
  };

  // Watcher-driven refresh: files edited OUTSIDE GitCraft (VSCode & co.)
  // only reach the app through the watcher — the shell deliberately does not
  // fan those out as 'repository-refresh' (a full refresh would reload the
  // graph), so the working list subscribed itself, debounced like
  // gn-file-status / gn-file-tree. Commit mode never re-pulls status.
  private static readonly WATCHER_REFRESH_DEBOUNCE_MS = 300;
  private unsubscribeWatcher: (() => void) | null = null;
  private watcherRefreshTimeout: ReturnType<typeof setTimeout> | null = null;

  private handleWatcherEvent = (event: watcherService.FileChangeEvent): void => {
    if (this.mode !== 'working') return;
    if (event.repoPath !== this.repositoryPath) return;
    if (
      event.eventType !== 'workdir-changed' &&
      event.eventType !== 'index-changed'
    ) {
      return;
    }
    if (this.watcherRefreshTimeout) {
      clearTimeout(this.watcherRefreshTimeout);
    }
    this.watcherRefreshTimeout = setTimeout(() => {
      this.watcherRefreshTimeout = null;
      void this.loadWorking();
    }, GnDetailDock.WATCHER_REFRESH_DEBOUNCE_MS);
  };

  connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener('repository-refresh', this.handleWindowRefresh);
    this.unsubscribeWatcher = watcherService.onFileChange(this.handleWatcherEvent);
    void this.load();
    void this.detectGitHubRepo();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener('repository-refresh', this.handleWindowRefresh);
    this.unsubscribeWatcher?.();
    this.unsubscribeWatcher = null;
    if (this.watcherRefreshTimeout) {
      clearTimeout(this.watcherRefreshTimeout);
      this.watcherRefreshTimeout = null;
    }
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
    if (changed.has('repositoryPath')) {
      // Same rule for the GitHub binding: repo A's owner/repo must not linger
      // on repo B's header while the new detection is in flight.
      this.githubOwner = '';
      this.githubRepo = '';
    }
  }

  protected updated(changed: Map<PropertyKey, unknown>): void {
    if (changed.has('repositoryPath')) {
      void this.detectGitHubRepo();
    }
    if (
      changed.has('repositoryPath') ||
      changed.has('mode') ||
      changed.has('commitOid')
    ) {
      void this.load();
    }
  }

  /**
   * Detect the active repo's GitHub owner/repo (old right-panel recipe):
   * capture the path before the await, drop the result if the repo moved on,
   * and clear the binding on failure or a non-GitHub remote.
   */
  private async detectGitHubRepo(): Promise<void> {
    if (!this.repositoryPath) {
      this.githubOwner = '';
      this.githubRepo = '';
      return;
    }
    const repoPath = this.repositoryPath;
    try {
      const result = await detectGitHubRepoCommand(repoPath);
      if (repoPath !== this.repositoryPath) return;
      if (result.success && result.data) {
        this.githubOwner = result.data.owner;
        this.githubRepo = result.data.repo;
      } else {
        this.githubOwner = '';
        this.githubRepo = '';
      }
    } catch {
      if (repoPath !== this.repositoryPath) return;
      this.githubOwner = '';
      this.githubRepo = '';
    }
  }

  private async load(): Promise<void> {
    if (!this.repositoryPath) {
      this.loaded = true;
      return;
    }
    if (this.mode === 'commit') {
      await this.loadCommitFiles();
    } else if (this.mode === 'working') {
      await this.loadWorking();
    }
    // 'empty' (Tower layout G1) fetches nothing: the shell shows a prompt
    // instead of a file list, so no status/commit-files call is made.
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

  private renderDetailContent() {
    switch (this.view) {
      case 'diff':
        return html`
          <div class="dock-header">
            <div class="dock-header-left">
              <span class="dock-title">${this.title}</span>
              <span class="dock-path" title="${this.path}">${this.path}</span>
            </div>
            <button
              class="dock-close-btn"
              @click=${() => this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }))}
              title="Close diff (Esc)"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <line x1="18" y1="6" x2="6" y2="18"></line>
                <line x1="6" y1="6" x2="18" y2="18"></line>
              </svg>
            </button>
          </div>
          <gn-diff-view
            class="dock-view-host"
            .repositoryPath=${this.repositoryPath}
            .file=${this.diffFile}
            .commitFile=${this.diffCommitFile}
            .hasPartialStaging=${this.hasPartialStaging}
          ></gn-diff-view>
        `;
      case 'blame':
        return html`
          <gn-blame-view
            class="dock-view-host"
            .repositoryPath=${this.repositoryPath}
            .filePath=${this.blameFilePath}
            .commitOid=${this.blameCommitOid}
          ></gn-blame-view>
        `;
      case 'fileHistory':
        return html`
          <gn-file-history
            class="dock-view-host"
            .repositoryPath=${this.repositoryPath}
            .filePath=${this.fileHistoryPath}
          ></gn-file-history>
        `;
      default:
        return html`<div class="dock-placeholder">Select a file to view its diff</div>`;
    }
  }

  /**
   * S5b Task 6: collapsible commit-details header — the metadata surface
   * (message, refs, notes) that lived in the right panel's Details tab.
   * Shown in commit mode with a selected commit. Collapsing unmounts the
   * panel (its notes surface rebuilds on re-expand); the block is capped
   * so it never starves the file list + detail content below it.
   */
  private renderCommitHeader() {
    const commit = this.commit;
    if (!commit) return nothing;
    return html`
      <div class="dock-commit-header">
        <div
          class="dock-commit-bar"
          role="button"
          tabindex="0"
          title=${this.commitHeaderCollapsed ? 'Expand commit details' : 'Collapse commit details'}
          @click=${this.toggleCommitHeader}
          @keydown=${(e: KeyboardEvent) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              this.toggleCommitHeader();
            }
          }}
        >
          <span class="dock-commit-caret">${this.commitHeaderCollapsed ? '▸' : '▾'}</span>
          <span class="dock-commit-oid">${commit.shortId || commit.oid.slice(0, 7)}</span>
          <span class="dock-commit-subject" title=${commit.summary}>${commit.summary}</span>
        </div>
        ${this.commitHeaderCollapsed
          ? nothing
          : html`
              <div class="dock-commit-details-host">
                <gn-commit-details
                  .repositoryPath=${this.repositoryPath}
                  .commit=${this.commit}
                  .refs=${this.refs}
                  .githubOwner=${this.githubOwner}
                  .githubRepo=${this.githubRepo}
                ></gn-commit-details>
              </div>
            `}
      </div>
    `;
  }

  private toggleCommitHeader(): void {
    this.commitHeaderCollapsed = !this.commitHeaderCollapsed;
  }

  render() {
    // Tower layout (G1): 'empty' is the always-visible dock's nothing-to-show
    // state (non-graph modes without a selection) — a prompt only. No file
    // column, no header, no fetch: the loaders below are keyed on
    // 'working'/'commit' and never run for 'empty'.
    if (this.mode === 'empty') {
      return html`<div class="dock-placeholder">Select a commit to see its details</div>`;
    }
    return html`
      ${this.mode === 'commit' && this.commit ? this.renderCommitHeader() : nothing}
      <div class="dock-body">
        <div class="dock-files" style="width: ${this.fileColumnWidth}px">
          ${this.mode === 'commit' ? this.renderCommitList() : this.renderWorkingGroups()}
        </div>
        <div
          class="dock-col-handle"
          title="Resize file column"
          @mousedown=${(e: MouseEvent) => {
            // Hand the pointer position to the shell, which owns the drag
            // machinery (document-level mousemove/mouseup + persistence).
            this.dispatchEvent(
              new CustomEvent('dock-file-resize-start', {
                detail: { clientX: e.clientX },
                bubbles: true,
                composed: true,
              })
            );
          }}
        ></div>
        <div class="dock-content">${this.renderDetailContent()}</div>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'gn-detail-dock': GnDetailDock;
  }
}