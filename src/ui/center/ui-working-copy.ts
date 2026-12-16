/**
 * ui-working-copy (Tower UI rewrite, Task 6) — the center working-copy pane.
 *
 * Ports gn-working-copy-view's contract onto the prototype's anatomy
 * (docs/prototypes/2026-12-13-tower-replica.html workingCopyHtml): sticky
 * `.wc-group-label` groups (Staged Changes / Changes / Untracked) over
 * `.wc-file` rows with colored `.st-badge` chips and hover `.file-actions`
 * (Stage/Unstage + Discard), the embedded diff column, and the bottom
 * `#wc-composer` (summary input, description textarea, "on <branch>" hint,
 * Commit with the prototype's disabled gating: nothing staged OR no summary).
 *
 * The right pane keeps its own diff surface for commit mode, so this view
 * still owns an embedded diff column: a row click targets the embedded
 * ui-diff-view column and announces `wc-file-selected`.
 *
 * Shell contract (pinned by app-shell-right-panel-retirement.test.ts):
 * public async stageAll()/unstageAll() — the `s`/`u` shortcuts and the
 * palette entries call them directly after switching to this mode; the
 * window `stage-all`/`unstage-all` broadcast channel is DEAD and must not
 * come back. Both methods re-read the working tree FIRST (the rendered list
 * can be stale after a watcher burst or a repo switch) and act on the fresh
 * list: stage excludes conflicted paths (the merge editor's job), unstage
 * includes them (a conflicted path's staged side still has a real index
 * entry to undo).
 *
 * After a successful commit the view clears the composer and fires the two
 * window refresh channels (`wc-committed`, `status-refresh`) the shell and
 * the graph already listen for; it listens for `status-refresh` too, so the
 * table stays honest when OTHER surfaces stage/discard. No other window
 * event is ever dispatched from here (the dock's guardrail).
 */
import { LitElement, html, css, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import {
  createCommit,
  discardChanges,
  getFileHunks,
  getStatus,
  stageFiles,
  unstageFiles,
} from '../../services/git.service.ts';
import { showToast } from '../../services/notification.service.ts';
import { repositoryStore } from '../../stores/index.ts';
import { loggers } from '../../utils/logger.ts';
import { confirmDiscard } from '../../utils/discard-confirm.ts';
import { releaseRefOp, tryAcquireRefOp } from '../../utils/ref-lock.ts';
import type { FileHunks, FileStatus, StatusEntry } from '../../types/git.types.ts';
import '../right/ui-diff-view.ts';

const log = loggers.ui;

/** Tower letter badges (the old view's map, verbatim; conflicts get '!'). */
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

@customElement('ui-working-copy')
export class UiWorkingCopy extends LitElement {
  static override styles = css`
    :host {
      display: flex;
      flex: 1;
      min-height: 0;
      flex-direction: column;
      background: var(--bg);
      color: var(--text);
    }

    /* ── Main split: file list (left) + embedded diff (right) ──────── */
    .wc-main {
      display: flex;
      flex: 1;
      min-height: 0;
    }

    .wc-table-wrap {
      display: flex;
      flex: 0 0 40%;
      flex-direction: column;
      min-width: 260px;
      min-height: 0;
    }

    .view-body {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
    }

    .wc-group-label {
      position: sticky;
      top: 0;
      z-index: 4;
      display: flex;
      align-items: center;
      gap: 7px;
      padding: 5px 12px;
      font-size: 11px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--text-3);
      background: var(--bg);
      border-bottom: 1px solid var(--border);
    }

    .wc-group-label button {
      margin-left: auto;
      border: none;
      background: none;
      color: var(--text-3);
      font-family: inherit;
      font-size: 11px;
      text-transform: none;
      letter-spacing: 0;
      padding: 2px 6px;
      border-radius: 5px;
      cursor: pointer;
    }

    .wc-group-label button:hover {
      background: var(--bg-hover);
      color: var(--text);
    }

    .side-empty {
      padding: 8px 12px;
      color: var(--text-3);
      font-size: 12px;
    }

    .error {
      padding: 8px 12px;
      color: var(--red);
      font-size: 12px;
    }

    .wc-file {
      display: flex;
      align-items: center;
      gap: 8px;
      width: 100%;
      text-align: left;
      padding: 3px 12px;
      min-height: 26px;
      border: none;
      background: none;
      font: inherit;
      font-size: 12px;
      color: inherit;
      cursor: pointer;
    }

    .wc-file:hover {
      background: var(--bg-hover);
    }

    .wc-file.selected {
      background: var(--bg-selected);
    }

    .wc-file .path {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-size: 12px;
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

    .wc-file .file-actions {
      display: none;
      gap: 4px;
    }

    .wc-file:hover .file-actions,
    .wc-file:focus-within .file-actions {
      display: flex;
    }

    .wc-file .file-actions button {
      padding: 2px 7px;
      border-radius: 5px;
      border: none;
      font-family: inherit;
      font-size: 11px;
      background: var(--bg-tertiary);
      color: var(--text-2);
      cursor: pointer;
    }

    .wc-file .file-actions button:hover {
      color: var(--text);
    }

    .wc-file .file-actions button.danger:hover {
      color: var(--red);
    }

    /* ── Embedded diff column ──────────────────────────────────────── */
    .wc-diff-column {
      flex: 1;
      min-width: 0;
      min-height: 0;
      display: flex;
      flex-direction: column;
      border-left: 1px solid var(--border);
    }

    .wc-diff-placeholder {
      padding: 18px 12px;
      color: var(--text-3);
      font-size: 12.5px;
      text-align: center;
    }

    .wc-diff-header {
      flex-shrink: 0;
      padding: 6px 12px;
      font-weight: 600;
      font-size: 12.5px;
      border-bottom: 1px solid var(--border);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .wc-diff-meta {
      flex-shrink: 0;
      padding: 3px 12px;
      font-size: 11px;
      color: var(--text-3);
      font-family: var(--font-mono, monospace);
      border-bottom: 1px solid var(--border);
    }

    ui-diff-view {
      flex: 1;
      min-height: 0;
    }

    /* ── Composer (bottom, full width — the prototype's placement) ── */
    .wc-composer {
      flex-shrink: 0;
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding: 8px 12px 10px;
      border-top: 1px solid var(--border);
      background: var(--bg);
    }

    .wc-composer .summary,
    .wc-composer .desc {
      width: 100%;
      box-sizing: border-box;
      border: 1px solid var(--border);
      border-radius: 6px;
      background: var(--bg-input);
      color: var(--text);
      padding: 5px 8px;
      font: inherit;
      font-size: 12.5px;
    }

    .wc-composer .desc {
      min-height: 42px;
      resize: vertical;
      font-size: 12px;
    }

    .wc-composer .summary:focus,
    .wc-composer .desc:focus {
      outline: 1px solid var(--accent);
      border-color: var(--accent);
    }

    .composer-actions {
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .wc-branch {
      font-size: 11px;
      color: var(--text-3);
    }

    .spacer {
      flex: 1;
    }

    .commit-btn {
      padding: 6px 16px;
      border-radius: 7px;
      border: none;
      background: var(--accent);
      color: #fff;
      font-family: inherit;
      font-weight: 600;
      font-size: 12.5px;
      cursor: pointer;
    }

    .commit-btn:hover:not(:disabled) {
      filter: brightness(1.08);
    }

    .commit-btn:disabled {
      opacity: 0.4;
      cursor: default;
    }
  `;

  @property() repositoryPath: string | null = null;

  @state() private entries: StatusEntry[] = [];
  @state() private selectedFile: StatusEntry | null = null;
  @state() private fileHunks: FileHunks | null = null;
  @state() private subject = '';
  @state() private desc = '';
  @state() private branchName: string | null = null;
  @state() private committing = false;
  @state() private discarding = false;
  @state() private error: string | null = null;

  private unsubStore: (() => void) | null = null;

  // ── Grouping ──────────────────────────────────────────────────────────────

  private get stagedEntries(): StatusEntry[] {
    return this.entries.filter((e) => e.isStaged);
  }

  private get changesEntries(): StatusEntry[] {
    return this.entries.filter((e) => !e.isStaged && e.status !== 'untracked');
  }

  private get untrackedEntries(): StatusEntry[] {
    return this.entries.filter((e) => !e.isStaged && e.status === 'untracked');
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────────

  override connectedCallback(): void {
    super.connectedCallback();
    // Stay honest when OTHER surfaces stage/discard (dock, file tree, menus).
    window.addEventListener('status-refresh', this.onStatusRefresh);
    this.unsubStore = repositoryStore.subscribe(() => this.syncBranch());
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener('status-refresh', this.onStatusRefresh);
    this.unsubStore?.();
    this.unsubStore = null;
  }

  protected override willUpdate(changed: Map<PropertyKey, unknown>): void {
    if (changed.has('repositoryPath')) {
      // Repo switch: never show the previous repo's files or draft mid-load.
      this.entries = [];
      this.selectedFile = null;
      this.fileHunks = null;
      this.subject = '';
      this.desc = '';
      this.syncBranch();
      // firstUpdated() owns the initial load (properties assigned before
      // connect would otherwise double-fetch).
      if (this.hasUpdated) void this.loadStatus();
    }
  }

  protected override firstUpdated(): void {
    this.syncBranch();
    if (this.repositoryPath) void this.loadStatus();
  }

  protected override updated(changed: Map<PropertyKey, unknown>): void {
    if (changed.has('selectedFile')) {
      void this.loadFileHunks();
    }
  }

  private onStatusRefresh = (): void => {
    void this.loadStatus();
  };

  // ── Data ──────────────────────────────────────────────────────────────────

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
    // The old gn-file-status surfaced get_status failures inline (.error) —
    // a silent empty list reads as a clean working tree. Same feedback
    // contract as the stage/unstage toasts below.
    this.error = result.success ? null : (result.error?.message ?? 'Failed to load status');
    this.entries = result.success && result.data ? result.data : [];
    // Re-point the diff target at the fresh entry: staging a file flips its
    // isStaged, and the diff column must follow the index side. A file that
    // LEFT the status entirely (resolved and committed, or discarded
    // externally) must CLOSE the embedded diff — keeping the stale selection
    // would leave the diff column, or its conflict redirect, claiming a file
    // that is no longer in the working tree. A FAILED load keeps the
    // selection: a transient get_status error must not destroy the user's
    // open diff.
    const sel = this.selectedFile;
    if (sel && result.success) {
      const fresh = this.entries.find((e) => e.path === sel.path);
      if (!fresh) this.selectedFile = null;
      else if (fresh !== sel) this.selectedFile = fresh;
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

  // ── Stage / unstage (the shell's direct-call contract) ────────────────────

  /**
   * Stage every non-conflicted unstaged file (changes AND untracked — the
   * group-level "Stage all" button and the `s` shortcut share this path).
   * Re-reads the working tree FIRST: the table can be stale after a watcher
   * burst or a repo switch, and "stage all" must act on the CURRENT list.
   * Conflicted paths are dropped with a warning — a conflicted path has no
   * stage-0 index entry; staging raw is the merge editor's forbidden move.
   */
  async stageAll(): Promise<void> {
    const repoPath = this.repositoryPath;
    if (!repoPath) return;
    await this.loadStatus();
    const conflicted = this.entries.filter((e) => !e.isStaged && e.isConflicted);
    if (conflicted.length > 0) {
      showToast(
        `${conflicted.length} conflicted file${conflicted.length === 1 ? '' : 's'} skipped — resolve ${conflicted.length === 1 ? 'it' : 'them'} in the merge editor first`,
        'warning'
      );
    }
    const paths = this.entries
      .filter((e) => !e.isStaged && !e.isConflicted)
      .map((e) => e.path);
    if (paths.length === 0) return;
    const result = await stageFiles(repoPath, { paths });
    if (!result.success) {
      // The old gn-file-status surfaced stage failures as an error toast (and
      // re-read the status); log-only was a rewrite regression — the user gets
      // no feedback that "Stage all" silently did nothing. Same contract as
      // the discard path below.
      log.warn('wc: stage-all failed', result.error?.message);
      showToast(result.error?.message ?? 'Failed to stage files', 'error');
    }
    await this.loadStatus();
  }

  /**
   * Unstage every staged file. The whole staged set is sent, conflicted
   * entries included (unstaging never destroys work the way discarding
   * does, and a conflicted path's staged side still has a real index entry
   * to undo).
   */
  async unstageAll(): Promise<void> {
    const repoPath = this.repositoryPath;
    if (!repoPath) return;
    await this.loadStatus();
    const paths = this.entries.filter((e) => e.isStaged).map((e) => e.path);
    if (paths.length === 0) return;
    const result = await unstageFiles(repoPath, { paths });
    if (!result.success) {
      // Same contract as stageAll above: an unstage failure is a user-facing
      // error, not a log line.
      log.warn('wc: unstage-all failed', result.error?.message);
      showToast(result.error?.message ?? 'Failed to unstage files', 'error');
    }
    await this.loadStatus();
  }

  // ── Row actions (hover file-actions) ──────────────────────────────────────

  private handleRowClick(entry: StatusEntry): void {
    this.selectedFile = entry;
    this.dispatchEvent(
      new CustomEvent('wc-file-selected', {
        detail: entry,
        bubbles: true,
        composed: true,
      })
    );
  }

  private async handleRowStage(entry: StatusEntry): Promise<void> {
    const repoPath = this.repositoryPath;
    if (!repoPath) return;
    const result = await stageFiles(repoPath, { paths: [entry.path] });
    if (!result.success) {
      // The old gn-file-status surfaced row stage failures as an error toast;
      // log-only was a rewrite regression (same contract as stageAll above).
      log.warn('wc: row stage failed', result.error?.message);
      showToast(result.error?.message ?? 'Failed to stage file', 'error');
    }
    await this.loadStatus();
  }

  private async handleRowUnstage(entry: StatusEntry): Promise<void> {
    const repoPath = this.repositoryPath;
    if (!repoPath) return;
    const result = await unstageFiles(repoPath, { paths: [entry.path] });
    if (!result.success) {
      // Same contract as row stage above: an unstage failure is user-facing.
      log.warn('wc: row unstage failed', result.error?.message);
      showToast(result.error?.message ?? 'Failed to unstage file', 'error');
    }
    await this.loadStatus();
  }

  /**
   * Discard follows the retired file-status recipe exactly: repoPath is captured
   * BEFORE the confirm await (the confirm is an IPC round trip during which
   * the user can switch repositories), and the shared working-tree lock is
   * claimed BEFORE the confirm so a double-click cannot stack two
   * "permanently delete" prompts into one discard. Conflicted rows never
   * offer Discard at all (their row renders no actions).
   */
  private async handleRowDiscard(entry: StatusEntry): Promise<void> {
    const repoPath = this.repositoryPath;
    if (!repoPath) return;
    if (this.discarding) {
      showToast('Another operation is already running in this repository.', 'warning');
      return;
    }
    if (!tryAcquireRefOp(repoPath)) {
      showToast('Another operation is already running in this repository.', 'warning');
      return;
    }
    this.discarding = true;
    try {
      if (!(await confirmDiscard([entry]))) return;
      const result = await discardChanges(repoPath, [entry.path]);
      if (result.success) {
        await this.loadStatus();
      } else {
        showToast(result.error?.message ?? 'Failed to discard changes', 'error');
      }
    } finally {
      this.discarding = false;
      releaseRefOp(repoPath);
    }
  }

  // ── Composer ──────────────────────────────────────────────────────────────

  private handleSummaryInput = (e: Event): void => {
    this.subject = (e.target as HTMLInputElement).value;
  };

  private handleDescInput = (e: Event): void => {
    this.desc = (e.target as HTMLTextAreaElement).value;
  };

  /** Enter (no Shift) in the summary commits — the old view's gesture. */
  private handleSummaryKeydown = (e: KeyboardEvent): void => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void this.handleCommit();
    }
  };

  /** Cmd/Ctrl+Enter in the description commits (plain Enter adds a line). */
  private handleDescKeydown = (e: KeyboardEvent): void => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void this.handleCommit();
    }
  };

  private async handleCommit(): Promise<void> {
    const summary = this.subject.trim();
    if (!summary || !this.repositoryPath || this.committing) return;
    const body = this.desc.trim();
    const message = body ? `${summary}\n\n${body}` : summary;
    const repoPath = this.repositoryPath;
    this.committing = true;
    try {
      const result = await createCommit(repoPath, { message });
      if (this.repositoryPath !== repoPath) return; // repo switched mid-flight
      if (result.success) {
        this.subject = '';
        this.desc = '';
        // The graph and the side panels refresh through their existing
        // listeners on these two window channels — no new wiring.
        window.dispatchEvent(new CustomEvent('wc-committed'));
        window.dispatchEvent(new CustomEvent('status-refresh'));
      } else {
        // Parity with the old right-panel composer: a failed commit must not
        // be silent — the message stays in the form so the user can retry, and
        // the toast is the only feedback (same rule as the stage/unstage toasts).
        showToast(result.error?.message ?? 'Failed to commit', 'error');
        log.warn('wc: create_commit failed', result.error?.message);
      }
    } finally {
      this.committing = false;
    }
    await this.loadStatus();
  }

  // ── Render ────────────────────────────────────────────────────────────────

  private renderRow(entry: StatusEntry): ReturnType<LitElement['render']> {
    const letter = STATUS_LETTERS[entry.status] ?? '?';
    // '!' is not a legal CSS identifier — the conflicted chip gets a word.
    const badgeClass = letter === '!' ? 'conflicted' : letter.toLowerCase();
    const selected = this.selectedFile?.path === entry.path;
    return html`
      <button
        class="wc-file ${selected ? 'selected' : ''}"
        data-path=${entry.path}
        title=${entry.path}
        @click=${() => this.handleRowClick(entry)}
      >
        <span class="st-badge ${badgeClass}">${letter}</span>
        <span class="path">${entry.path}</span>
        <span class="file-actions">
          ${entry.isConflicted
            ? nothing
            : entry.isStaged
              ? html`<button
                  data-action="unstage"
                  @click=${(e: MouseEvent) => {
                    e.stopPropagation();
                    void this.handleRowUnstage(entry);
                  }}
                  >Unstage</button
                >`
              : html`
                  <button
                    data-action="stage"
                    @click=${(e: MouseEvent) => {
                      e.stopPropagation();
                      void this.handleRowStage(entry);
                    }}
                    >Stage</button
                  >
                  <button
                    class="danger"
                    data-action="discard"
                    @click=${(e: MouseEvent) => {
                      e.stopPropagation();
                      void this.handleRowDiscard(entry);
                    }}
                    >Discard</button
                  >
                `}
        </span>
      </button>
    `;
  }

  private renderGroup(
    group: string,
    label: string,
    entries: StatusEntry[],
    allButton: 'stage' | 'unstage' | null
  ): ReturnType<LitElement['render']> {
    return html`
      <div class="wc-group-label" data-group=${group}>
        ${label} (<span class="wc-group-count">${entries.length}</span>)
        ${entries.length > 0 && allButton === 'unstage'
          ? html`<button class="wc-unstage-all-btn" @click=${() => void this.unstageAll()}>
              Unstage all
            </button>`
          : entries.length > 0 && allButton === 'stage'
            ? html`<button class="wc-stage-all-btn" @click=${() => void this.stageAll()}>
                Stage all
              </button>`
            : nothing}
      </div>
      ${entries.length === 0 && allButton === 'unstage'
        ? html`<div class="side-empty">Nothing staged</div>`
        : nothing}
      ${entries.map((entry) => this.renderRow(entry))}
    `;
  }

  /** "2 chunks, 5 insertions, 0 deletions" — 0 takes plural. */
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

  private renderDiffColumn(): ReturnType<LitElement['render']> {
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
        <div class="wc-diff-header" title=${file.path}>${file.path}</div>
        <div class="wc-diff-meta">${this.metaLine()}</div>
        <ui-diff-view
          .repositoryPath=${this.repositoryPath ?? ''}
          .file=${file}
          .hasPartialStaging=${false}
          @status-changed=${() => {
            // Parity with the dock's @status-changed binding (ui-shell.ts:7119):
            // staging/unstaging a hunk from this embedded diff must refresh the
            // groups — the old right-panel diff reloaded the file-status list,
            // and without this the embedded surface left them stale.
            void this.loadStatus();
          }}
        ></ui-diff-view>
      </div>
    `;
  }

  private renderComposer(): ReturnType<LitElement['render']> {
    // The prototype's gating: nothing staged OR no summary → Commit disabled.
    const canCommit =
      this.subject.trim().length > 0 &&
      this.stagedEntries.length > 0 &&
      !this.committing;
    return html`
      <div class="wc-composer" id="wc-composer">
        <input
          class="summary wc-summary"
          type="text"
          placeholder="Commit summary"
          .value=${this.subject}
          ?disabled=${this.committing}
          @input=${this.handleSummaryInput}
          @keydown=${this.handleSummaryKeydown}
        />
        <textarea
          class="desc wc-desc"
          placeholder="Description (optional)"
          .value=${this.desc}
          ?disabled=${this.committing}
          @input=${this.handleDescInput}
          @keydown=${this.handleDescKeydown}
        ></textarea>
        <div class="composer-actions">
          <span class="wc-branch">on ${this.branchName ?? 'unknown branch'}</span>
          <span class="spacer"></span>
          <button
            class="commit-btn wc-commit-btn"
            ?disabled=${!canCommit}
            @click=${() => void this.handleCommit()}
          >
            ${this.committing ? 'Committing…' : 'Commit'}
          </button>
        </div>
      </div>
    `;
  }

  override render(): ReturnType<LitElement['render']> {
    const untracked = this.untrackedEntries;
    return html`
      <div class="wc-main">
        <div class="wc-table-wrap">
          <div class="view-body">
            ${this.error
              ? html`<div class="error" role="alert">${this.error}</div>`
              : html`
                  ${this.renderGroup('staged', 'Staged Changes', this.stagedEntries, 'unstage')}
                  ${this.renderGroup('changes', 'Changes', this.changesEntries, 'stage')}
                  ${untracked.length > 0
                    ? this.renderGroup('untracked', 'Untracked', untracked, null)
                    : nothing}
                `}
          </div>
        </div>
        ${this.renderDiffColumn()}
      </div>
      ${this.renderComposer()}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ui-working-copy': UiWorkingCopy;
  }
}