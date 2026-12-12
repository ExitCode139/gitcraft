/**
 * gn-working-copy-view — the center pane's working-copy mode (S4b).
 *
 * Tower-style: a composer bar on top (read-only branch, subject input,
 * Stage All / Commit) over the changed-file table (Task 7) with the diff
 * column to the right (Task 8). All git access goes through the existing
 * service functions — zero new backend commands.
 */
import { LitElement, html, css } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import {
  createCommit,
  getFileHunks,
  getStatus,
  stageFiles,
  unstageFiles,
} from '../../services/git.service.ts';
import { repositoryStore } from '../../stores/index.ts';
import { loggers } from '../../utils/logger.ts';
import type { FileHunks, FileStatus, StatusEntry } from '../../types/git.types.ts';
import './gn-diff-view.ts';

const log = loggers.ui;

/** S4b letter badges (Tower convention; conflicts get '!' in both places). */
const STATUS_LETTERS: Record<FileStatus, string> = {
  new: 'A',
  modified: 'M',
  deleted: 'D',
  renamed: 'R',
  copied: 'C',
  typechange: 'T',
  untracked: 'U',
  conflicted: '!',
  ignored: 'I',
};

@customElement('gn-working-copy-view')
export class GnWorkingCopyView extends LitElement {
  static override styles = css`
    :host {
      display: flex;
      flex-direction: column;
      flex: 1;
      min-height: 0;
      background: var(--color-bg-primary);
    }

    /* ── Composer bar ─────────────────────────────────────────────── */
    .wc-composer {
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding: 8px 12px;
      border-bottom: 1px solid var(--color-border);
      flex-shrink: 0;
    }

    .wc-branch-row {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: var(--font-size-xs);
      color: var(--color-text-secondary);
      min-width: 0;
    }

    .wc-branch-name {
      font-weight: var(--font-weight-semibold);
      color: var(--color-text-primary);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .wc-composer-row {
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .wc-subject {
      flex: 1;
      min-width: 0;
      padding: 5px 8px;
      border: 1px solid var(--color-border);
      border-radius: var(--radius-sm);
      background: var(--color-bg-secondary);
      color: var(--color-text-primary);
      font-size: var(--font-size-sm);
    }

    .wc-subject:focus-visible {
      outline: 2px solid var(--color-accent);
      outline-offset: -1px;
    }

    .wc-btn {
      padding: 5px 12px;
      border: 1px solid var(--color-border);
      border-radius: var(--radius-sm);
      background: var(--color-bg-secondary);
      color: var(--color-text-secondary);
      font-size: var(--font-size-xs);
      font-weight: var(--font-weight-medium);
      cursor: pointer;
      white-space: nowrap;
      transition: background 0.15s ease, color 0.15s ease;
    }

    .wc-btn:hover:not(:disabled) {
      background: var(--color-bg-hover);
      color: var(--color-text-primary);
    }

    .wc-btn:disabled {
      opacity: 0.5;
      cursor: default;
    }

    .wc-btn-primary {
      /* S4a: the single accent lives on the primary action. */
      background: var(--color-accent);
      border-color: var(--color-accent);
      color: #ffffff;
    }

    .wc-btn-primary:hover:not(:disabled) {
      background: var(--color-accent);
      color: #ffffff;
      filter: brightness(1.08);
    }

    /* ── File table (Task 7) ──────────────────────────────────────── */
    .wc-table {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
    }

    .wc-bulk-bar {
      display: flex;
      gap: 6px;
      padding: 6px 12px;
      border-bottom: 1px solid var(--color-border);
      position: sticky;
      top: 0;
      background: var(--color-bg-primary);
      z-index: 1;
    }

    .wc-group-header {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 4px 12px;
      font-size: var(--font-size-xs);
      font-weight: var(--font-weight-semibold);
      /* S4a: de-emphasized group header. */
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--color-text-secondary);
      background: var(--color-bg-tertiary);
      position: sticky;
      top: 0;
    }

    .wc-group-count {
      color: var(--color-text-muted);
      font-weight: 500;
    }

    .wc-file-row {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 3px 12px;
      font-size: var(--font-size-sm);
      color: var(--color-text-primary);
      cursor: pointer;
      min-width: 0;
    }

    .wc-file-row:hover {
      background: var(--color-bg-hover);
    }

    .wc-file-check {
      flex-shrink: 0;
      margin: 0;
      cursor: pointer;
    }

    .wc-status-letter {
      flex-shrink: 0;
      width: 16px;
      text-align: center;
      font-family: var(--font-mono);
      font-weight: 600;
      font-size: var(--font-size-xs);
      color: var(--color-text-secondary);
    }

    .wc-status-letter.new { color: #2e7d32; }
    .wc-status-letter.deleted { color: #c62828; }
    .wc-status-letter.renamed,
    .wc-status-letter.copied { color: #1565c0; }
    .wc-status-letter.conflicted { color: #c62828; }

    .wc-file-path {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      min-width: 0;
    }

    .wc-empty {
      display: flex;
      align-items: center;
      justify-content: center;
      flex: 1;
      color: var(--color-text-muted);
      font-size: var(--font-size-sm);
    }

    /* ── Main split: table + diff column (Task 8) ─────────────────── */
    .wc-main {
      flex: 1;
      display: flex;
      min-height: 0;
    }

    .wc-table-wrap {
      flex: 1 1 40%;
      min-width: 220px;
      min-height: 0;
      display: flex;
      flex-direction: column;
      border-right: 1px solid var(--color-border);
    }

    .wc-diff-column {
      flex: 1 1 60%;
      min-width: 0;
      min-height: 0;
      display: flex;
      flex-direction: column;
    }

    .wc-diff-column gn-diff-view {
      flex: 1;
      min-height: 0;
    }

    .wc-diff-header {
      padding: 4px 12px;
      font-family: var(--font-mono);
      font-size: var(--font-size-xs);
      color: var(--color-text-primary);
      border-bottom: 1px solid var(--color-border);
      background: var(--color-bg-tertiary);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      flex-shrink: 0;
    }

    .wc-diff-meta {
      padding: 2px 12px;
      font-size: var(--font-size-xs);
      color: var(--color-text-muted);
      border-bottom: 1px solid var(--color-border);
      flex-shrink: 0;
    }

    .wc-diff-placeholder {
      display: flex;
      align-items: center;
      justify-content: center;
      flex: 1;
      color: var(--color-text-muted);
      font-size: var(--font-size-sm);
    }

    .placeholder {
      display: flex;
      align-items: center;
      justify-content: center;
      flex: 1;
      color: var(--color-text-muted);
      font-size: var(--font-size-sm);
    }
  `;

  @property({ type: String }) repositoryPath: string | null = null;

  @state() private subject = '';
  @state() private entries: StatusEntry[] = [];
  @state() private committing = false;
  @state() private branchName: string | null = null;
  /** Checkbox selection, by path (S4b Task 7). */
  @state() private selectedPaths = new Set<string>();
  /** Row chosen for the diff column (Task 8). */
  @state() private selectedFile: StatusEntry | null = null;
  @state() private fileHunks: FileHunks | null = null;

  private unsubscribe?: () => void;
  /** Bound so the window listener can be removed symmetrically. */
  private readonly handleStatusRefresh = (): void => {
    void this.loadStatus();
  };

  override connectedCallback(): void {
    super.connectedCallback();
    this.syncBranch();
    this.unsubscribe = repositoryStore.subscribe(() => this.syncBranch());
    // S4b-5: the shell's narrow refresh channel (debounced status re-read).
    // Committing in the working-copy view reloads on its own; this keeps the
    // table honest when OTHER surfaces (file-status panel, AI staging, the
    // watcher's burst debounce) stage or discard files.
    window.addEventListener('status-refresh', this.handleStatusRefresh);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    window.removeEventListener('status-refresh', this.handleStatusRefresh);
  }

  override firstUpdated(): void {
    void this.loadStatus();
  }

  override willUpdate(changed: Map<PropertyKey, unknown>): void {
    if (changed.has('repositoryPath')) {
      this.subject = '';
      this.entries = [];
      this.selectedPaths = new Set();
      this.selectedFile = null;
      this.fileHunks = null;
      this.syncBranch();
      void this.loadStatus();
    }
    if (changed.has('selectedFile')) {
      void this.loadFileHunks();
    }
  }

  private async loadFileHunks(): Promise<void> {
    const file = this.selectedFile;
    if (!file || !this.repositoryPath) {
      this.fileHunks = null;
      return;
    }
    // Path-pin: a repo switch or re-selection mid-flight must not land
    // hunks for the previous file.
    const repoPath = this.repositoryPath;
    const path = file.path;
    const staged = file.isStaged;
    const result = await getFileHunks(repoPath, path, staged);
    if (
      this.repositoryPath !== repoPath ||
      this.selectedFile?.path !== path ||
      this.selectedFile?.isStaged !== staged
    ) {
      return;
    }
    this.fileHunks = result.success && result.data ? result.data : null;
  }

  private syncBranch(): void {
    if (!this.repositoryPath) {
      this.branchName = null;
      return;
    }
    const repo = repositoryStore
      .getState()
      .openRepositories.find((r) => r.repository.path === this.repositoryPath);
    this.branchName = repo?.currentBranch?.name ?? null;
  }

  private async loadStatus(): Promise<void> {
    if (!this.repositoryPath) return;
    // Path-pin: a repo switch mid-flight must not land stale entries.
    const repoPath = this.repositoryPath;
    const result = await getStatus(repoPath);
    if (this.repositoryPath !== repoPath) return;
    this.entries = result.success && result.data ? result.data : [];
  }

  /** Unstaged, non-conflicted entries — what Stage All operates on. */
  private get stageableEntries(): StatusEntry[] {
    return this.entries.filter((e) => !e.isStaged && !e.isConflicted);
  }

  private handleSubjectInput(e: Event): void {
    this.subject = (e.target as HTMLInputElement).value;
  }

  private handleSubjectKeydown(e: KeyboardEvent): void {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void this.handleCommit();
    }
  }

  private async handleStageAll(): Promise<void> {
    if (!this.repositoryPath) return;
    const paths = this.stageableEntries.map((e) => e.path);
    if (paths.length === 0) return;
    const result = await stageFiles(this.repositoryPath, { paths });
    if (!result.success) {
      log.warn('wc: stage_files failed', result.error?.message);
    }
    await this.loadStatus();
  }

  // ── Task 7: file table selection + bulk actions ─────────────────────────

  private get stagedEntries(): StatusEntry[] {
    return this.entries.filter((e) => e.isStaged);
  }

  private get changesEntries(): StatusEntry[] {
    return this.entries.filter((e) => !e.isStaged && e.status !== 'untracked');
  }

  private get untrackedEntries(): StatusEntry[] {
    return this.entries.filter((e) => !e.isStaged && e.status === 'untracked');
  }

  private toggleSelected(path: string): void {
    const next = new Set(this.selectedPaths);
    if (next.has(path)) {
      next.delete(path);
    } else {
      next.add(path);
    }
    this.selectedPaths = next;
  }

  /** Row click announces the file for the diff column (Task 8 consumes). */
  private handleRowClick(e: MouseEvent, entry: StatusEntry): void {
    // Checkbox interactions manage selection only — they must not also
    // re-target the diff column.
    if ((e.target as HTMLElement | null)?.closest('.wc-file-check')) return;
    this.selectedFile = entry;
    this.dispatchEvent(
      new CustomEvent('wc-file-selected', {
        detail: entry,
        bubbles: true,
        composed: true,
      })
    );
  }

  /**
   * Bulk Stage operates on the checked rows, minus conflicted entries
   * (Review Focus #4: staging a conflict is the merge editor's job) and
   * minus already-staged rows (a no-op).
   */
  private async handleBulkStage(): Promise<void> {
    if (!this.repositoryPath) return;
    const paths = this.entries
      .filter(
        (e) => this.selectedPaths.has(e.path) && !e.isStaged && !e.isConflicted
      )
      .map((e) => e.path);
    if (paths.length === 0) return;
    const result = await stageFiles(this.repositoryPath, { paths });
    if (!result.success) {
      log.warn('wc: bulk stage failed', result.error?.message);
    }
    await this.loadStatus();
  }

  private async handleBulkUnstage(): Promise<void> {
    if (!this.repositoryPath) return;
    const paths = this.entries
      .filter((e) => this.selectedPaths.has(e.path) && e.isStaged)
      .map((e) => e.path);
    if (paths.length === 0) return;
    const result = await unstageFiles(this.repositoryPath, { paths });
    if (!result.success) {
      log.warn('wc: bulk unstage failed', result.error?.message);
    }
    await this.loadStatus();
  }

  private async handleCommit(): Promise<void> {
    const message = this.subject.trim();
    if (!message || !this.repositoryPath || this.committing) return;
    const repoPath = this.repositoryPath;
    this.committing = true;
    try {
      const result = await createCommit(repoPath, { message });
      if (this.repositoryPath !== repoPath) return; // repo switched mid-flight
      if (result.success) {
        this.subject = '';
        // The graph and the side panels refresh through their existing
        // listeners on these two window channels — no new wiring.
        window.dispatchEvent(new CustomEvent('wc-committed'));
        window.dispatchEvent(new CustomEvent('status-refresh'));
      } else {
        log.warn('wc: create_commit failed', result.error?.message);
      }
    } finally {
      this.committing = false;
    }
    await this.loadStatus();
  }

  private renderFileGroup(
    group: string,
    label: string,
    entries: StatusEntry[]
  ) {
    if (entries.length === 0) return '';
    return html`
      <div class="wc-group">
        <div class="wc-group-header" data-group="${group}">
          <span class="wc-group-label">${label}</span>
          <span class="wc-group-count">${entries.length}</span>
        </div>
        ${entries.map(
          (e) => html`
            <div
              class="wc-file-row ${e.isConflicted ? 'conflicted' : ''} ${this.selectedFile?.path === e.path ? 'selected' : ''}"
              data-path="${e.path}"
              @click=${(ev: MouseEvent) => this.handleRowClick(ev, e)}
            >
              <input
                type="checkbox"
                class="wc-file-check"
                .checked=${this.selectedPaths.has(e.path)}
                aria-label="Select ${e.path}"
                @click=${(ev: Event) => ev.stopPropagation()}
                @change=${() => this.toggleSelected(e.path)}
              />
              <span class="wc-status-letter ${e.status}">
                ${STATUS_LETTERS[e.status] ?? '?'}
              </span>
              <span class="wc-file-path" title="${e.path}">${e.path}</span>
            </div>
          `
        )}
      </div>
    `;
  }

  private renderFileTable() {
    const staged = this.stagedEntries;
    const changes = this.changesEntries;
    const untracked = this.untrackedEntries;
    if (staged.length + changes.length + untracked.length === 0) {
      return html`<div class="wc-empty">No changes</div>`;
    }
    return html`
      <div class="wc-table">
        ${this.selectedPaths.size > 0
          ? html`
              <div class="wc-bulk-bar">
                <button
                  class="wc-btn wc-bulk-stage-btn"
                  title="Stage the selected files"
                  @click=${this.handleBulkStage}
                >
                  Stage
                </button>
                <button
                  class="wc-btn wc-bulk-unstage-btn"
                  title="Unstage the selected files"
                  @click=${this.handleBulkUnstage}
                >
                  Unstage
                </button>
              </div>
            `
          : ''}
        ${this.renderFileGroup('staged', 'STAGED', staged)}
        ${this.renderFileGroup('changes', 'CHANGES', changes)}
        ${this.renderFileGroup('untracked', 'UNTRACKED', untracked)}
      </div>
    `;
  }

  /** S4b Task 8: "2 chunks, 5 insertions, 0 deletions" — 0 takes plural. */
  private metaLine(): string {
    const hunks = this.fileHunks;
    if (!hunks) return '';
    const chunks = hunks.hunks.length;
    const ins = hunks.totalAdditions;
    const del = hunks.totalDeletions;
    return `${chunks} ${chunks === 1 ? 'chunk' : 'chunks'}, ${ins} ${
      ins === 1 ? 'insertion' : 'insertions'
    }, ${del} ${del === 1 ? 'deletion' : 'deletions'}`;
  }

  private renderDiffColumn() {
    const file = this.selectedFile;
    if (!file) {
      return html`
        <div class="wc-diff-column">
          <div class="wc-diff-placeholder">Select a file to view its diff</div>
        </div>
      `;
    }
    return html`
      <div class="wc-diff-column">
        <div class="wc-diff-header" title="${file.path}">${file.path}</div>
        <div class="wc-diff-meta">${this.metaLine()}</div>
        <gn-diff-view
          .repositoryPath=${this.repositoryPath ?? ''}
          .file=${file}
          .hasPartialStaging=${false}
        ></gn-diff-view>
      </div>
    `;
  }

  override render() {
    if (!this.repositoryPath) {
      return html`<div class="placeholder">No repository open</div>`;
    }

    const canCommit = this.subject.trim().length > 0 && !this.committing;
    const canStageAll = this.stageableEntries.length > 0 && !this.committing;

    return html`
      <div class="wc-composer">
        <div class="wc-branch-row">
          <span
            >Committing to
            <span class="wc-branch-name">${this.branchName ?? 'unknown branch'}</span></span
          >
        </div>
        <div class="wc-composer-row">
          <input
            class="wc-subject"
            type="text"
            placeholder="Subject (summary)"
            .value=${this.subject}
            ?disabled=${this.committing}
            @input=${this.handleSubjectInput}
            @keydown=${this.handleSubjectKeydown}
          />
          <button
            class="wc-btn wc-stage-all-btn"
            ?disabled=${!canStageAll}
            title="Stage all unstaged changes"
            @click=${this.handleStageAll}
          >
            Stage All
          </button>
          <button
            class="wc-btn wc-btn-primary wc-commit-btn"
            ?disabled=${!canCommit}
            title="Commit staged changes"
            @click=${this.handleCommit}
          >
            ${this.committing ? 'Committing…' : 'Commit'}
          </button>
        </div>
      </div>

      <div class="wc-main">
        <div class="wc-table-wrap">${this.renderFileTable()}</div>
        ${this.renderDiffColumn()}
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'gn-working-copy-view': GnWorkingCopyView;
  }
}