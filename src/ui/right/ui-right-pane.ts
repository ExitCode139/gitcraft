/**
 * ui-right-pane (Tower UI rewrite, Task 7) — the right-hand detail pane.
 *
 * Replaces gn-detail-dock (deleted with this task). Two responsibilities,
 * ported verbatim from the dock:
 * 1. A READ-ONLY file list with two modes ('working' = git status grouped
 *    into Staged/Unstaged/Untracked; 'commit' = one commit's file list) plus
 *    a display-only 'empty' prompt (Tower layout G1: non-graph modes with no
 *    selection).
 * 2. Hosting the detail views (diff / blame / file history) — the shell keeps
 *    the dialogStore flags as the source of truth and maps them onto `view`;
 *    close/refresh events pass through the shadow boundary (composed) and
 *    the shell branches on `view` in one handler.
 *
 * Restyled onto the prototype's right-pane anatomy
 * (docs/prototypes/2026-12-13-tower-replica.html commitRightHtml /
 * detailRightHtml): an `.rp-head` commit bar with the subject, author avatar
 * initials, date, oid chip and ref badges; sticky group labels; `.rp-file`
 * rows with colored `.st-badge` chips and +/- stats; `.rp-empty` prompts.
 * The four renderers (ui-diff-view / ui-blame-view / ui-file-history /
 * ui-image-diff) moved into src/ui/right/ with this task; ui-commit-details
 * stays in components/panels/ and is hosted in the collapsible header.
 *
 * The pane is mounted permanently inside the shell (never conditionally
 * unmounted), so it obeys two hard rules:
 * 1. It NEVER dispatches window events. The shell's refresh fan-out is
 *    request/response; a 'repository-refresh' from a pane re-render would
 *    re-enter it. It only LISTENS (to re-pull the working list).
 * 2. Switching repositoryPath clears the list synchronously, so a repo tab
 *    switch never shows the previous repo's files while the new ones load.
 */

import { LitElement, html, css, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { localized, msg } from '@lit/localize';
import { sharedStyles } from '../../styles/shared-styles.ts';
import {
  getStatus,
  getCommitFiles,
  detectGitHubRepo as detectGitHubRepoCommand,
} from '../../services/git.service.ts';
import * as watcherService from '../../services/watcher.service.ts';
import type { StatusEntry, CommitFileEntry, Commit, RefInfo } from '../../types/git.types.ts';
import './ui-diff-view.ts';
import './ui-blame-view.ts';
import './ui-file-history.ts';
import '../panels/ui-commit-details.ts';

/** Initials for the prototype's avatar chip ("Jane Doe" → "JD"). */
function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  const first = parts[0][0] ?? '';
  const second = parts.length > 1 ? parts[parts.length - 1][0] ?? '' : '';
  return (first + second).toUpperCase() || '?';
}

@customElement('ui-right-pane')
@localized()
export class UiRightPane extends LitElement {
  static styles = [sharedStyles, css`
    :host {
      display: flex;
      flex-direction: column;
      min-height: 0;
      background: var(--bg);
      color: var(--text);
    }

    .rp-split {
      display: flex;
      flex: 1;
      min-height: 0;
    }

    .rp-files {
      /* Tower Focus: the pane is a resizable right column (240px floor) while
         this column defaults to 280px — let it yield under a narrow pane so
         the detail content keeps its floor instead of collapsing to zero. */
      flex-shrink: 1;
      overflow-y: auto;
      min-height: 0;
      border-right: 1px solid var(--border);
    }

    .rp-content {
      flex: 1;
      display: flex;
      flex-direction: column;
      min-width: 80px;
      min-height: 0;
      overflow: hidden;
    }

    .rp-empty {
      flex: 1;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 0 12px;
      font-size: 12px;
      color: var(--text-3);
      text-align: center;
    }

    .rp-list-empty {
      padding: 16px 12px;
      font-size: 12px;
      color: var(--text-3);
      text-align: center;
    }

    .rp-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 4px 8px 4px 12px;
      background: var(--bg-tertiary);
      border-bottom: 1px solid var(--border);
      flex-shrink: 0;
    }

    .rp-header-left {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
      flex: 1;
    }

    .rp-title {
      font-size: 12px;
      font-weight: 600;
      color: var(--text);
      white-space: nowrap;
    }

    .rp-path {
      font-size: 11px;
      color: var(--text-2);
      font-family: var(--font-mono, monospace);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .rp-close-btn {
      display: flex;
      align-items: center;
      justify-content: center;
      width: 24px;
      height: 24px;
      border: none;
      border-radius: 4px;
      background: transparent;
      color: var(--text-2);
      cursor: pointer;
      flex-shrink: 0;
    }

    .rp-close-btn:hover {
      background: var(--bg-hover);
      color: var(--text);
    }

    .rp-close-btn svg {
      width: 14px;
      height: 14px;
    }

    .rp-view-host {
      flex: 1;
      min-height: 0;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }

    /* Drag handle between the file column and the detail content. */
    .rp-col-handle {
      width: 4px;
      cursor: col-resize;
      background: transparent;
      flex-shrink: 0;
      z-index: 5;
    }

    .rp-col-handle:hover {
      background: var(--accent);
    }

    /* Drag handle between the commit-details header and the file/diff row:
       dragging it sets an explicit header height (the shell owns the drag and
       persists it as gn-dock-header-height); double-click forgets the height
       and returns to the content-driven auto behavior. */
    .rp-row-handle {
      height: 4px;
      cursor: row-resize;
      background: transparent;
      flex-shrink: 0;
      z-index: 5;
    }

    .rp-row-handle:hover {
      background: var(--accent);
    }

    .rp-group-label {
      position: sticky;
      top: 0;
      z-index: 1;
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 5px 12px;
      font-size: 11px;
      font-weight: var(--font-weight-medium);
      color: var(--text-3);
      background: var(--bg);
      border-bottom: 1px solid var(--border);
    }

    .rp-group-count {
      font-weight: 500;
      color: var(--text-3);
    }

    .rp-file {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 3px 12px;
      font-size: 12px;
      color: var(--text);
      cursor: pointer;
      white-space: nowrap;
      overflow: hidden;
    }

    .rp-file:hover {
      background: var(--bg-hover);
    }

    /* The row whose diff is open (same idiom as ui-commit-details'
       .file-item.selected). Placed after :hover so a hovered selected row
       keeps the selection colour instead of flickering back to it. */
    .rp-file.selected {
      background: var(--accent-soft);
    }

    .st-badge {
      width: 16px;
      height: 16px;
      border-radius: 4px;
      flex-shrink: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 10px;
      font-weight: 700;
      color: #fff;
      font-family: var(--font-mono, monospace);
    }

    .st-badge.m {
      background: var(--amber);
    }
    .st-badge.a {
      background: var(--green);
    }
    .st-badge.d {
      background: var(--red);
    }
    .st-badge.u {
      background: var(--accent);
    }
    .st-badge.r,
    .st-badge.c {
      background: var(--accent);
    }
    .st-badge.t,
    .st-badge.i {
      background: var(--text-3);
    }
    .st-badge.conflicted {
      background: var(--red);
    }

    .rp-file .path {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .stats {
      display: flex;
      gap: 8px;
      font-family: var(--font-mono, monospace);
      font-size: 11px;
      flex-shrink: 0;
    }

    .stats .additions {
      color: var(--green);
    }

    .stats .deletions {
      color: var(--red);
    }

    .partial-marker {
      flex-shrink: 0;
      font-size: 10px;
      color: var(--text-3);
    }

    /* ── Commit header (collapsible; ui-commit-details inside) ─────── */
    .rp-commit-header {
      display: flex;
      flex-direction: column;
      flex-shrink: 0;
      max-height: 55%;
      min-height: 0;
      border-bottom: 1px solid var(--border);
    }

    .rp-commit-bar {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 6px 12px;
      cursor: pointer;
      flex-shrink: 0;
      user-select: none;
      flex-wrap: wrap;
    }

    .rp-commit-bar:hover {
      background: var(--bg-hover);
    }

    .rp-commit-caret {
      flex-shrink: 0;
      font-size: 10px;
      color: var(--text-2);
    }

    .rp-subject {
      font-size: 12.5px;
      font-weight: 600;
      color: var(--text);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      min-width: 0;
    }

    .rp-meta {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-left: auto;
      flex-shrink: 0;
    }

    .avatar {
      width: 20px;
      height: 20px;
      border-radius: 50%;
      background: var(--accent-soft);
      color: var(--accent);
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 9px;
      font-weight: 700;
      flex-shrink: 0;
    }

    .rp-author {
      font-size: 11px;
      color: var(--text-2);
      white-space: nowrap;
    }

    .rp-date {
      font-size: 11px;
      color: var(--text-3);
      white-space: nowrap;
    }

    .oid-chip {
      font-family: var(--font-mono, monospace);
      font-size: 11px;
      color: var(--text-3);
      background: var(--bg-tertiary);
      border-radius: 4px;
      padding: 1px 6px;
      flex-shrink: 0;
    }

    .ref-badge {
      font-size: 10px;
      border-radius: 4px;
      padding: 1px 6px;
      flex-shrink: 0;
      white-space: nowrap;
    }

    .ref-badge.local {
      background: var(--accent-soft);
      color: var(--accent);
    }

    .ref-badge.remote {
      background: var(--green-bg);
      color: var(--green);
    }

    .ref-badge.tag {
      background: color-mix(in srgb, var(--amber) 14%, transparent);
      color: var(--amber);
    }

    .rp-commit-details-host {
      flex: 1;
      min-height: 0;
      overflow: hidden;
    }
  `];

  @property() repositoryPath = '';

  /** 'working' = live git status; 'commit' = the file list of one commit. */
  @property() mode: 'working' | 'commit' | 'empty' = 'working';

  @property() commitOid: string | null = null;

  /**
   * The selected commit and its refs, hosted as a collapsible header block
   * (ui-commit-details) while in commit mode. `attribute: false`: object/
   * array inputs, same as diffFile below.
   */
  @property({ attribute: false }) commit: Commit | null = null;
  @property({ attribute: false }) refs: RefInfo[] = [];
  @state() private commitHeaderCollapsed = false;

  /** Column width of the file list (the shell drives it from a drag handle). */
  @property({ type: Number }) fileColumnWidth = 280;

  /**
   * Explicit pixel height of the commit-details header, driven by the shell
   * from the .rp-row-handle drag. 0 = auto (content-driven, capped at 55% by
   * the class CSS) — the pre-resize behavior, and what a fresh install gets.
   */
  @property({ type: Number }) commitHeaderHeight = 0;

  /**
   * Whether to render the internal file-list column. The shell hides it in
   * working-copy mode: the center pane already owns the working-tree file
   * list, so the dock gives its whole width to the diff instead of duplicating
   * the list. Defaults to true (graph mode keeps the list).
   */
  @property({ type: Boolean }) showFileList = true;

  /**
   * Paths that are partially staged in the index. The shell owns this
   * knowledge; the pane only renders the marker and forwards the flag on
   * selection.
   */
  @property({ type: Array }) partialStagedPaths: string[] = [];

  // ── Detail view hosting ───────────────────────────────────────────────────
  // The shell keeps the dialogStore flags ('diff'/'blame'/'fileHistory') as
  // the source of truth and maps them onto this property; the pane never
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
  // GitHub owner/repo of the active repo (detectGitHubRepo recipe): gn-commit-
  // details renders its "Linked Issues" badges only when both are non-empty.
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
  // graph), so the file list subscribed itself, debounced like gn-file-status
  // / gn-file-tree. Commit mode never re-pulls status.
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
    }, UiRightPane.WATCHER_REFRESH_DEBOUNCE_MS);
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
   * Detect the active repo's GitHub owner/repo: capture the path before the
   * await, drop the result if the repo moved on, and clear the binding on
   * failure or a non-GitHub remote.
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

  private badgeClass(status: string): string {
    const letter = this.statusLetter(status);
    return letter === '!' ? 'conflicted' : letter.toLowerCase();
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

  /**
   * The row that carries the selection highlight: the file whose diff is
   * open. Derived from the already-bound diff state, so it can never disagree
   * with the open diff — closing the diff (view leaves 'diff') clears it.
   */
  private get selectedFilePath(): string | null {
    if (this.view !== 'diff') return null;
    if (this.mode === 'commit') {
      const cf = this.diffCommitFile;
      return cf && cf.commitOid === this.commitOid ? cf.filePath : null;
    }
    return this.diffFile?.path ?? null;
  }

  // ── Render: file list ─────────────────────────────────────────────────────

  private renderWorkingGroups() {
    const { staged, unstaged, untracked } = this.groupWorking(this.workingEntries);
    const total = staged.length + unstaged.length + untracked.length;
    if (total === 0) {
      return html`<div class="rp-list-empty">${msg('No changes')}</div>`;
    }
    return html`
      ${staged.length > 0 ? this.renderGroup('staged', msg('Staged'), staged) : nothing}
      ${unstaged.length > 0 ? this.renderGroup('unstaged', msg('Unstaged'), unstaged) : nothing}
      ${untracked.length > 0 ? this.renderGroup('untracked', msg('Untracked'), untracked) : nothing}
    `;
  }

  private renderGroup(name: string, label: string, entries: StatusEntry[]) {
    return html`
      <div data-group="${name}">
        <div class="rp-group-label">
          ${label} <span class="rp-group-count">(${entries.length})</span>
        </div>
        ${entries.map(
          (entry) => html`
            <div
              class="rp-file ${this.selectedFilePath === entry.path ? 'selected' : ''}"
              title="${entry.path}"
              @click=${() => this.selectWorkingEntry(entry)}
            >
              <span class="st-badge ${this.badgeClass(entry.status)}">${this.statusLetter(entry.status)}</span>
              <span class="path">${entry.path}</span>
              ${this.partialStagedPaths.includes(entry.path)
                ? html`<span class="partial-marker" title=${msg('Partially staged')}>◐</span>`
                : nothing}
            </div>
          `
        )}
      </div>
    `;
  }

  private renderCommitList() {
    if (this.commitEntries.length === 0) {
      return html`<div class="rp-list-empty">${msg('No files in this commit')}</div>`;
    }
    return html`
      <div data-group="commit">
        ${this.commitEntries.map(
          (entry) => html`
            <div
              class="rp-file ${this.selectedFilePath === entry.path ? 'selected' : ''}"
              title="${entry.path}"
              @click=${() => this.selectCommitEntry(entry)}
            >
              <span class="st-badge ${this.badgeClass(entry.status)}">${this.statusLetter(entry.status)}</span>
              <span class="path">${entry.path}</span>
              <span class="stats">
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

  // ── Render: detail content ────────────────────────────────────────────────

  private renderDetailContent() {
    switch (this.view) {
      case 'diff':
        return html`
          <div class="rp-header">
            <div class="rp-header-left">
              <span class="rp-title">${this.title}</span>
              <span class="rp-path" title="${this.path}">${this.path}</span>
            </div>
            <button
              class="rp-close-btn"
              @click=${() => this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }))}
              title=${msg('Close diff (Esc)')}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <line x1="18" y1="6" x2="6" y2="18"></line>
                <line x1="6" y1="6" x2="18" y2="18"></line>
              </svg>
            </button>
          </div>
          <ui-diff-view
            class="rp-view-host"
            .repositoryPath=${this.repositoryPath}
            .file=${this.diffFile}
            .commitFile=${this.diffCommitFile}
            .hasPartialStaging=${this.hasPartialStaging}
          ></ui-diff-view>
        `;
      case 'blame':
        return html`
          <ui-blame-view
            class="rp-view-host"
            .repositoryPath=${this.repositoryPath}
            .filePath=${this.blameFilePath}
            .commitOid=${this.blameCommitOid}
          ></ui-blame-view>
        `;
      case 'fileHistory':
        return html`
          <ui-file-history
            class="rp-view-host"
            .repositoryPath=${this.repositoryPath}
            .filePath=${this.fileHistoryPath}
          ></ui-file-history>
        `;
      default:
        return html`<div class="rp-empty">${msg('Select a file to view its diff')}</div>`;
    }
  }

  // ── Render: commit header ─────────────────────────────────────────────────

  /**
   * Collapsible commit-details header — the metadata surface (message, refs,
   * notes) ui-commit-details owns. Shown in commit mode with a selected
   * commit; the bar carries the prototype's rp-head anatomy (subject, avatar
   * initials, author, date, oid chip, ref badges). Collapsing unmounts the
   * panel (its notes surface rebuilds on re-expand); the block is capped so
   * it never starves the file list + detail content below it.
   */
  private renderCommitHeader() {
    const commit = this.commit;
    if (!commit) return nothing;
    const shortOid = commit.shortId || commit.oid.slice(0, 7);
    const date = new Date(commit.timestamp * 1000).toLocaleString();
    // An explicit height (set by dragging the row handle) overrides the
    // auto cap; flex-shrink + a floor let it yield gracefully when the window
    // shrinks instead of overflowing the pane. Auto mode keeps the class CSS
    // untouched — byte-identical to the pre-resize behavior.
    const headerStyle =
      this.commitHeaderHeight > 0
        ? `height: ${this.commitHeaderHeight}px; max-height: none; flex-shrink: 1; min-height: 120px;`
        : '';
    return html`
      <div class="rp-commit-header" style=${headerStyle}>
        <div
          class="rp-commit-bar"
          role="button"
          tabindex="0"
          title=${this.commitHeaderCollapsed ? msg('Expand commit details') : msg('Collapse commit details')}
          @click=${this.toggleCommitHeader}
          @keydown=${(e: KeyboardEvent) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              this.toggleCommitHeader();
            }
          }}
        >
          <span class="rp-commit-caret">${this.commitHeaderCollapsed ? '▸' : '▾'}</span>
          <span class="rp-subject" title=${commit.summary}>${commit.summary}</span>
          <span class="rp-meta">
            <span class="avatar" title=${commit.author.name}>${initialsOf(commit.author.name)}</span>
            <span class="rp-author">${commit.author.name}</span>
            <span class="rp-date">${date}</span>
            <span class="oid-chip">${shortOid}</span>
            ${this.refs.map(
              (ref) => html`
                <span
                  class="ref-badge ${ref.refType === 'localBranch'
                    ? 'local'
                    : ref.refType === 'remoteBranch'
                      ? 'remote'
                      : 'tag'}"
                  >${ref.name}</span>
              `
            )}
          </span>
        </div>
        ${this.commitHeaderCollapsed
          ? nothing
          : html`
              <div class="rp-commit-details-host">
                <ui-commit-details
                  .repositoryPath=${this.repositoryPath}
                  .commit=${commit}
                  .refs=${this.refs}
                  .githubOwner=${this.githubOwner}
                  .githubRepo=${this.githubRepo}
                ></ui-commit-details>
              </div>
            `}
      </div>
    `;
  }

  private toggleCommitHeader(): void {
    this.commitHeaderCollapsed = !this.commitHeaderCollapsed;
  }

  /**
   * Hand the vertical drag to the shell, which owns the pointer machinery and
   * the persistence (same split as .rp-col-handle → dock-file-resize-start).
   * The pane measures its own header: the shell cannot see into this shadow
   * root, and the rendered height is the right start value whether the header
   * is auto-sized or already carries an explicit height.
   */
  private handleRowHandleMouseDown(e: MouseEvent): void {
    e.preventDefault();
    const header = this.shadowRoot?.querySelector<HTMLElement>('.rp-commit-header');
    this.dispatchEvent(
      new CustomEvent('dock-header-resize-start', {
        detail: { clientY: e.clientY, headerHeight: header?.offsetHeight ?? 0 },
        bubbles: true,
        composed: true,
      })
    );
  }

  /** Double-click forgets an explicit height: back to content-driven auto. */
  private handleRowHandleDoubleClick(): void {
    this.dispatchEvent(
      new CustomEvent('dock-header-reset', {
        bubbles: true,
        composed: true,
      })
    );
  }

  override render() {
    // Tower layout (G1): 'empty' is the always-visible pane's nothing-to-show
    // state (non-graph modes without a selection) — a prompt only. No file
    // column, no header, no fetch: the loaders below are keyed on
    // 'working'/'commit' and never run for 'empty'.
    if (this.mode === 'empty') {
      return html`<div class="rp-empty">${msg('Select a commit to see its details')}</div>`;
    }
    return html`
      ${this.mode === 'commit' && this.commit ? this.renderCommitHeader() : nothing}
      ${this.mode === 'commit' && this.commit && !this.commitHeaderCollapsed
        ? html`
            <div
              class="rp-row-handle"
              title=${msg('Resize commit details')}
              @mousedown=${this.handleRowHandleMouseDown}
              @dblclick=${this.handleRowHandleDoubleClick}
            ></div>
          `
        : nothing}
      <div class="rp-split">
        ${this.showFileList
          ? html`
              <div class="rp-files" style="width: ${this.fileColumnWidth}px">
                ${this.mode === 'commit' ? this.renderCommitList() : this.renderWorkingGroups()}
              </div>
              <div
                class="rp-col-handle"
                title=${msg('Resize file column')}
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
            `
          : nothing}
        <div class="rp-content">${this.renderDetailContent()}</div>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ui-right-pane': UiRightPane;
  }
}