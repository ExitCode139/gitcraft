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
import { join } from '@tauri-apps/api/path';
import {
  createCommit,
  discardChanges,
  getFileHunks,
  getStatus,
  openInConfiguredEditor,
  revealInFileManager,
  stageFiles,
  unstageFiles,
} from '../../services/git.service.ts';
import { showToast } from '../../services/notification.service.ts';
import { repositoryStore } from '../../stores/index.ts';
import { loggers } from '../../utils/logger.ts';
import { confirmDiscard } from '../../utils/discard-confirm.ts';
import { isRefOpRunning, releaseRefOp, tryAcquireRefOp } from '../../utils/ref-lock.ts';
import { isTopOverlay } from '../../utils/overlay-stack.ts';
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

    /* ── Per-row actions (S5b Task 7) ────────────────────────────── */
    .wc-row-menu-btn {
      flex-shrink: 0;
      padding: 0 4px;
      border: none;
      background: none;
      border-radius: var(--radius-sm);
      color: var(--color-text-secondary);
      font-size: var(--font-size-sm);
      line-height: 1;
      cursor: pointer;
      /* Tower-style: the ⋮ appears with the row, not on every row at once. */
      opacity: 0;
    }

    .wc-file-row:hover .wc-row-menu-btn,
    .wc-row-menu-btn:focus-visible {
      opacity: 1;
    }

    .wc-row-menu {
      position: fixed;
      z-index: var(--z-dropdown, 100);
      /* Right edge anchored on the ⋮ button; the menu grows leftwards. */
      transform: translateX(-100%);
      min-width: 180px;
      padding: var(--spacing-xs) 0;
      background: var(--color-bg-secondary);
      border: 1px solid var(--color-border);
      border-radius: var(--radius-md);
      box-shadow: var(--shadow-lg);
      display: flex;
      flex-direction: column;
    }

    .wc-menu-item {
      display: flex;
      align-items: center;
      gap: var(--spacing-sm);
      width: 100%;
      padding: var(--spacing-xs) var(--spacing-md);
      border: none;
      background: none;
      color: var(--color-text-primary);
      font-size: var(--font-size-sm);
      text-align: left;
      cursor: pointer;
    }

    .wc-menu-item:hover:not(:disabled) {
      background: var(--color-bg-hover);
    }

    .wc-menu-item.danger {
      color: var(--color-error);
    }

    .wc-menu-item:disabled {
      opacity: 0.5;
      cursor: default;
    }

    .wc-menu-item:disabled:hover {
      background: none;
    }

    .wc-menu-divider {
      height: 1px;
      background: var(--color-border);
      margin: var(--spacing-xs) 0;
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
  /**
   * Open row-action menu (S5b Task 7), anchored below its ⋮ button in
   * viewport coordinates. Keyed by path: only one row's menu is open.
   */
  @state() private rowMenu: { path: string; x: number; y: number } | null = null;
  /** Discard in flight — mirrors the gn-file-status double-click guard. */
  @state() private discarding = false;

  private unsubscribe?: () => void;
  /** Bound so the window listener can be removed symmetrically. */
  private readonly handleStatusRefresh = (): void => {
    void this.loadStatus();
  };
  /** Bound so the document listeners can be removed symmetrically (S5b Task 7). */
  private readonly handleDocumentClickForMenu = (): void => {
    this.rowMenu = null;
  };
  private readonly handleDocumentKeydownForMenu = (e: KeyboardEvent): void => {
    // The row menu must not eat an Escape aimed at a dialog opened over it:
    // every global keydown listener fires on the same keypress (the
    // gn-file-status context-menu recipe).
    if (!isTopOverlay(this)) return;
    if (e.key === 'Escape') {
      this.rowMenu = null;
    }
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
    // S5b Task 7: the row menu closes on any click/Esc outside it — the ⋮
    // button stops propagation of its own click, so toggling still works.
    document.addEventListener('click', this.handleDocumentClickForMenu);
    document.addEventListener('keydown', this.handleDocumentKeydownForMenu);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    window.removeEventListener('status-refresh', this.handleStatusRefresh);
    document.removeEventListener('click', this.handleDocumentClickForMenu);
    document.removeEventListener('keydown', this.handleDocumentKeydownForMenu);
  }

  override firstUpdated(): void {
    void this.loadStatus();
  }

  override updated(): void {
    // Clamp runs on direct DOM writes: a reactive state change here would
    // schedule another render and loop (same recipe as gn-branch-list's
    // clampContextMenuToViewport).
    if (this.rowMenu) this.clampRowMenuToViewport();
  }

  /**
   * Keep the open row menu inside the window. The menu is position:fixed at
   * the ⋮ button's raw rect.right/rect.bottom; rows near the viewport bottom
   * (or right edge) would drop the menu off-screen — unreachable by mouse.
   * Clamp the rendered box into the window with a small safety margin.
   * translateX(-100%) makes the rendered RIGHT edge equal style.left, so the
   * horizontal delta is written as style.left + dx (writing r.left + dx would
   * shift the box dx − width, sliding it a whole menu-width away from its
   * anchor); the vertical axis has no transform, so style.top + dy is exact.
   */
  private clampRowMenuToViewport(): void {
    const menu = this.renderRoot.querySelector('.wc-row-menu') as HTMLElement | null;
    if (!menu) return;
    const margin = 8;
    const r = menu.getBoundingClientRect();
    const dx =
      Math.max(0, margin - r.left) -
      Math.max(0, r.right - (window.innerWidth - margin));
    const dy =
      Math.max(0, margin - r.top) -
      Math.max(0, r.bottom - (window.innerHeight - margin));
    if (dx !== 0 || dy !== 0) {
      menu.style.left = `${r.right + dx}px`;
      menu.style.top = `${r.top + dy}px`;
    }
  }

  override willUpdate(changed: Map<PropertyKey, unknown>): void {
    if (changed.has('repositoryPath')) {
      this.subject = '';
      this.entries = [];
      this.selectedPaths = new Set();
      this.selectedFile = null;
      this.fileHunks = null;
      // The open row menu anchors to a row of the PREVIOUS repo — drop it.
      this.rowMenu = null;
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

  // ── S5b Task 8: shell-routed "stage/unstage all" ─────────────────────────
  //
  // The shell's `s`/`u` shortcuts and the palette's Stage/Unstage All entries
  // used to broadcast `stage-all`/`unstage-all` on the window for gn-file-status
  // inside the right panel. With that panel retired the shell calls these
  // methods directly instead (after switching the center pane to this view),
  // so the window channel is dead and must not come back.

  /**
   * Stage every non-conflicted unstaged file. Re-reads the working tree
   * FIRST: the table can be stale after a watcher burst or a repo switch, and
   * "stage all" must act on the CURRENT list (the old gn-file-status recipe
   * demanded a fresh list for the same reason). Conflicted paths are dropped
   * with the same warning the panel gave — a conflicted path has no stage-0
   * index entry; staging raw is the merge editor's forbidden move
   * (Review Focus #4, gn-file-status stageablePaths).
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
      log.warn('wc: stage-all failed', result.error?.message);
    }
    await this.loadStatus();
  }

  /**
   * Unstage every staged file. Mirrors the old unstageFileSet: the whole
   * staged set is sent, conflicted entries included (unstaging never destroys
   * work the way discarding does, and a conflicted path's staged side still
   * has a real index entry to undo).
   */
  async unstageAll(): Promise<void> {
    const repoPath = this.repositoryPath;
    if (!repoPath) return;
    await this.loadStatus();
    const paths = this.entries.filter((e) => e.isStaged).map((e) => e.path);
    if (paths.length === 0) return;
    const result = await unstageFiles(repoPath, { paths });
    if (!result.success) {
      log.warn('wc: unstage-all failed', result.error?.message);
    }
    await this.loadStatus();
  }

  // ── S5b Task 7: per-row actions (⋮ menu) ────────────────────────────────

  private handleRowMenuClick(e: MouseEvent, entry: StatusEntry): void {
    // The ⋮ gesture must not also select the row for the diff column, and
    // must not reach the document listener that closes the menu.
    e.stopPropagation();
    if (this.rowMenu?.path === entry.path) {
      this.rowMenu = null;
      return;
    }
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    this.rowMenu = { path: entry.path, x: rect.right, y: rect.bottom };
  }

  private async handleRowStage(entry: StatusEntry): Promise<void> {
    const repoPath = this.repositoryPath;
    this.rowMenu = null;
    if (!repoPath) return;
    const result = await stageFiles(repoPath, { paths: [entry.path] });
    if (!result.success) {
      log.warn('wc: row stage failed', result.error?.message);
    }
    await this.loadStatus();
  }

  private async handleRowUnstage(entry: StatusEntry): Promise<void> {
    const repoPath = this.repositoryPath;
    this.rowMenu = null;
    if (!repoPath) return;
    const result = await unstageFiles(repoPath, { paths: [entry.path] });
    if (!result.success) {
      log.warn('wc: row unstage failed', result.error?.message);
    }
    await this.loadStatus();
  }

  /**
   * Discard follows the gn-file-status recipe exactly: repoPath is captured
   * BEFORE the confirm await (the confirm is an IPC round trip during which
   * the user can switch repositories), and the shared working-tree lock is
   * claimed BEFORE the confirm so a double-click cannot stack two
   * "permanently delete" prompts into one discard. The shared confirmDiscard
   * tells the same tracked-vs-untracked story every other surface does.
   *
   * Conflicted rows never reach here — their menu offers no Discard at all
   * (a conflicted path has no stage-0 index entry; discarding would no-op or
   * delete the merged working file while the index stays conflicted).
   */
  private async handleRowDiscard(entry: StatusEntry): Promise<void> {
    const repoPath = this.repositoryPath;
    this.rowMenu = null;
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

  private async handleRowOpenInEditor(entry: StatusEntry): Promise<void> {
    const repoPath = this.repositoryPath;
    this.rowMenu = null;
    if (!repoPath) return;
    try {
      const result = await openInConfiguredEditor(repoPath, entry.path);
      if (!result.success || (result.data && !result.data.success)) {
        showToast(result.error?.message ?? 'Failed to open file in editor', 'error');
      }
    } catch (err) {
      log.warn('wc: open in editor failed', err);
      showToast('Failed to open file in editor', 'error');
    }
  }

  private async handleRowReveal(entry: StatusEntry): Promise<void> {
    const repoPath = this.repositoryPath;
    this.rowMenu = null;
    if (!repoPath) return;
    try {
      const fullPath = await join(repoPath, entry.path);
      const result = await revealInFileManager(fullPath);
      if (!result.success) {
        showToast(result.error?.message ?? 'Failed to reveal file in file manager', 'error');
      }
    } catch (err) {
      log.warn('wc: reveal failed', err);
      showToast('Failed to reveal file in file manager', 'error');
    }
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
              <button
                class="wc-row-menu-btn"
                aria-label="Row actions for ${e.path}"
                aria-haspopup="menu"
                title="Row actions"
                @click=${(ev: MouseEvent) => this.handleRowMenuClick(ev, e)}
              >
                ⋮
              </button>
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

  /**
   * S5b Task 7: the open row's action menu. Fixed-position, right edge
   * anchored on the ⋮ button. Item set per row state (ruling 2):
   * staged → Unstage; unstaged non-conflicted → Stage + Discard;
   * conflicted → neither (resolution belongs to the merge editor).
   * Open/Reveal are always offered.
   */
  private renderRowMenu() {
    const menu = this.rowMenu;
    if (!menu) return '';
    const entry = this.entries.find((e) => e.path === menu.path);
    if (!entry) return '';
    const isStaged = entry.isStaged;
    const conflicted = entry.isConflicted;
    const revealLabel = navigator.userAgent.includes('Win')
      ? 'Reveal in Explorer'
      : navigator.userAgent.includes('Linux')
        ? 'Reveal in File Manager'
        : 'Reveal in Finder';
    return html`
      <div
        class="wc-row-menu"
        role="menu"
        aria-label="Row actions"
        style="left: ${menu.x}px; top: ${menu.y}px"
      >
        ${!isStaged && !conflicted
          ? html`
              <button
                class="wc-menu-item wc-menu-stage"
                role="menuitem"
                @click=${() => this.handleRowStage(entry)}
              >
                Stage
              </button>
            `
          : ''}
        ${isStaged
          ? html`
              <button
                class="wc-menu-item wc-menu-unstage"
                role="menuitem"
                @click=${() => this.handleRowUnstage(entry)}
              >
                Unstage
              </button>
            `
          : ''}
        ${!isStaged && !conflicted
          ? html`
              <button
                class="wc-menu-item danger wc-menu-discard"
                role="menuitem"
                ?disabled=${this.discarding || isRefOpRunning(this.repositoryPath ?? undefined)}
                @click=${() => this.handleRowDiscard(entry)}
              >
                Discard changes
              </button>
            `
          : ''}
        <div class="wc-menu-divider" role="separator"></div>
        <button
          class="wc-menu-item wc-menu-open"
          role="menuitem"
          @click=${() => this.handleRowOpenInEditor(entry)}
        >
          Open in Editor
        </button>
        <button
          class="wc-menu-item wc-menu-reveal"
          role="menuitem"
          @click=${() => this.handleRowReveal(entry)}
        >
          ${revealLabel}
        </button>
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

      ${this.renderRowMenu()}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'gn-working-copy-view': GnWorkingCopyView;
  }
}