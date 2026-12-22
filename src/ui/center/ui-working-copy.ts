/**
 * ui-working-copy (Tower UI rewrite, Task 6) — the center working-copy pane.
 *
 * Ports gn-working-copy-view's contract onto the prototype's anatomy
 * (docs/prototypes/2026-12-13-tower-replica.html workingCopyHtml): sticky
 * `.wc-group-label` groups (Staged Changes / Changes / Untracked) over
 * `.wc-file` rows with colored `.st-badge` chips and hover `.file-actions`
 * (Stage/Unstage + Discard), and the bottom `#wc-composer` (summary input,
 * description textarea, "on <branch>" hint, Commit with the prototype's
 * disabled gating: nothing staged OR no summary).
 *
 * The diff NO LONGER lives here. A row click announces `wc-file-selected`
 * (composed), which the shell routes to the detail dock (the far-right pane)
 * via openWorkingTreeDiff — so the working-tree diff renders full-width in
 * the dock instead of a cramped embedded column. The pane keeps `selectedFile`
 * only for row highlighting.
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
import { localized, msg, str } from '@lit/localize';
import {
  createCommit,
  discardChanges,
  getStatus,
  stageFiles,
  unstageFiles,
} from '../../services/git.service.ts';
import { showToast } from '../../services/notification.service.ts';
import { repositoryStore } from '../../stores/index.ts';
import { loggers } from '../../utils/logger.ts';
import { confirmDiscard } from '../../utils/discard-confirm.ts';
import { releaseRefOp, tryAcquireRefOp } from '../../utils/ref-lock.ts';
import { dragDropService } from '../../services/drag-drop.service.ts';
import type { FileStatus, StatusEntry } from '../../types/git.types.ts';
import type { CommandResult } from '../../types/api.types.ts';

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

/**
 * Optimistic stage/unstage flip (2026-12-16 perf fix): the mutation itself is
 * fast (single-digit ms), but the status scan that used to follow it blocked
 * the UI for hundreds of ms on large repos, so rows felt dead. The pane now
 * flips the row FIRST and reconciles the real status in the background. These
 * pure functions compute the flip, mirroring what the backend status scan
 * reports for the resulting index state:
 *
 * - an unstaged row moves to Staged; an untracked file becomes 'new' (a new
 *   file tracked in the index);
 * - a dual-state path (MM) collapses to ONE staged row — the worktree side
 *   merges into the index side;
 * - AD (staged add + worktree delete) drops both rows: the file is gone;
 * - unstage is the mirror: a staged-new row becomes 'untracked' (it falls out
 *   of the index), MM keeps only the worktree delta, AD keeps the deleted row;
 * - conflicted rows NEVER flip: the merge editor owns them, and pretending
 *   otherwise would show a conflict as resolved before the backend answered.
 */
function optimisticStageEntries(entries: StatusEntry[]): StatusEntry[] {
  const out: StatusEntry[] = [];
  for (const e of entries) {
    if (e.isConflicted) {
      out.push(e);
      continue;
    }
    if (e.isStaged) {
      const twin = entries.find(
        (o) => !o.isStaged && !o.isConflicted && o.path === e.path
      );
      if (twin) {
        // AD: staged add + worktree delete → the file is gone; drop both rows.
        if (e.status === 'new' && twin.status === 'deleted') continue;
        // MM: the worktree side merges into the index side (one row).
        out.push({ ...e, status: twin.status });
        continue;
      }
      out.push(e);
      continue;
    }
    const twin = entries.find(
      (o) => o.isStaged && !o.isConflicted && o.path === e.path
    );
    if (twin) {
      // MM (absorbed by the staged twin above) or AD (dropped above): the
      // unstaged row never survives a stage on its own.
      continue;
    }
    out.push({
      ...e,
      isStaged: true,
      status: e.status === 'untracked' ? 'new' : e.status,
    });
  }
  return out;
}

/** Mirror of optimisticStageEntries (see its doc for the flip rules). */
function optimisticUnstageEntries(entries: StatusEntry[]): StatusEntry[] {
  const out: StatusEntry[] = [];
  for (const e of entries) {
    if (e.isConflicted) {
      out.push(e);
      continue;
    }
    if (e.isStaged) {
      const twin = entries.find(
        (o) => !o.isStaged && !o.isConflicted && o.path === e.path
      );
      if (twin) {
        // MM/AD: drop the staged row; the worktree side stays as the single
        // row (AD's deleted row represents the file's remaining state).
        continue;
      }
      // Single-side staged: flip to the unstaged side. A staged-new path
      // falls out of the index entirely → untracked.
      out.push({
        ...e,
        isStaged: false,
        status: e.status === 'new' ? 'untracked' : e.status,
      });
      continue;
    }
    out.push(e);
  }
  return out;
}

@customElement('ui-working-copy')
@localized()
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
      /* Full width: the diff now lives in the shell's detail dock (the far
         right pane), so the table no longer shares the split with an embedded
         diff column. */
      flex: 1;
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
      font-weight: var(--font-weight-medium);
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

    .wc-file.dragging {
      opacity: 0.5;
    }

    /* P2b slice 3: the Staged group lights up while a file drag hovers it
       (token colors only — dark theme is the default, design §6.1). */
    .wc-group.drop-target > .wc-group-label {
      color: var(--accent);
      border-bottom-color: var(--accent);
    }

    .wc-group.drop-target {
      outline: 1px dashed var(--accent);
      outline-offset: -1px;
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
  @state() private subject = '';
  @state() private desc = '';
  @state() private branchName: string | null = null;
  @state() private committing = false;
  @state() private discarding = false;
  @state() private error: string | null = null;
  /** P2b slice 3: the Staged group is lit while a file drag hovers it. */
  @state() private dropTargetActive = false;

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
    this.error = result.success ? null : (result.error?.message ?? msg('Failed to load status'));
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

  // ── Stage / unstage (the shell's direct-call contract) ────────────────────

  /**
   * Flip first, mutate, reconcile in the background (rules in
   * optimisticStageEntries). `mutate` is the IPC call; a rejected mutation
   * reverts the flip and surfaces the error (the toast contract every
   * stage/unstage path already had). The background reconcile is NEVER
   * awaited: the flip already told the story, and the re-read corrects any
   * divergence from git's view (rename collapsing, conflict markers, external
   * edits) a moment later.
   */
  private async applyOptimistic(
    flip: (entries: StatusEntry[]) => StatusEntry[],
    mutate: () => Promise<CommandResult<void>>,
    failureMessage: string
  ): Promise<void> {
    const before = this.entries;
    this.entries = flip(before);
    const result = await mutate();
    if (!result.success) {
      this.entries = before;
      log.warn('wc: optimistic stage/unstage failed', result.error?.message);
      showToast(result.error?.message ?? failureMessage, 'error');
      return;
    }
    void this.loadStatus();
  }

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
        conflicted.length === 1
          ? msg(str`${conflicted.length} conflicted file skipped — resolve ${conflicted.length === 1 ? msg('it') : msg('them')} in the merge editor first`)
          : msg(str`${conflicted.length} conflicted files skipped — resolve ${conflicted.length === 1 ? msg('it') : msg('them')} in the merge editor first`),
        'warning'
      );
    }
    const paths = this.entries
      .filter((e) => !e.isStaged && !e.isConflicted)
      .map((e) => e.path);
    if (paths.length === 0) return;
    await this.applyOptimistic(
      optimisticStageEntries,
      () => stageFiles(repoPath, { paths }),
      msg('Failed to stage files')
    );
  }

  /**
   * Unstage every staged file. The whole staged set is sent, conflicted
   * entries included (unstaging never destroys work the way discarding
   * does, and a conflicted path's staged side still has a real index entry
   * to undo). The optimistic flip leaves conflicted rows untouched.
   */
  async unstageAll(): Promise<void> {
    const repoPath = this.repositoryPath;
    if (!repoPath) return;
    await this.loadStatus();
    const paths = this.entries.filter((e) => e.isStaged).map((e) => e.path);
    if (paths.length === 0) return;
    await this.applyOptimistic(
      optimisticUnstageEntries,
      () => unstageFiles(repoPath, { paths }),
      msg('Failed to unstage files')
    );
  }

  // ── P3-b: keyboard staging (selection-aware s/u) ──────────────────────────

  /** The flat row list in RENDER order (Staged, Changes, Untracked). */
  private flatRows(): StatusEntry[] {
    return [...this.stagedEntries, ...this.changesEntries, ...this.untrackedEntries];
  }

  /**
   * Local keyboard handler on the list container (data-keyboard-nav — the
   * service carve-out keeps s/u and the arrows local while focus is inside).
   * Arrows move the selection AND focus (S5B-R2: focus keeps later s/u on
   * this path, and Enter/Space on the focused button still opens the diff
   * natively). s/u delegate to handleStageKey.
   */
  private handleListKeydown(e: KeyboardEvent): void {
    const rows = this.flatRows();
    if (rows.length === 0) return;

    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const current = this.selectedFile
        ? rows.findIndex((r) => r.path === this.selectedFile!.path)
        : -1;
      const delta = e.key === 'ArrowDown' ? 1 : -1;
      const next =
        current < 0
          ? (e.key === 'ArrowDown' ? 0 : rows.length - 1)
          : Math.min(rows.length - 1, Math.max(0, current + delta));
      const entry = rows[next];
      if (!entry) return;
      this.selectedFile = entry;
      // Focus + scroll AFTER the re-render: the selected class paints with
      // it, and the focused button stays inside the carve-out surface.
      void this.updateComplete.then(() => {
        const rowEl = this.shadowRoot?.querySelector<HTMLElement>(
          `.wc-file[data-path='${entry.path}']`,
        );
        rowEl?.focus();
        rowEl?.scrollIntoView({ block: 'nearest' });
      });
      return;
    }

    if (e.key === 's' || e.key === 'u') {
      e.preventDefault();
      void this.handleStageKey(e.key);
    }
  }

  /**
   * s/u with a selection acts on the SELECTED row (S5B-R1). A selection that
   * went stale falls back to the all-files semantics (S5B-R4); a row already
   * in the target state (staged + s, unstaged + u) is a no-op; a conflicted
   * selection + s is refused with a warning (S5B-R3, symmetric to stageAll's
   * conflict exclusion). The optimistic path and feedback channels are the
   * stageAll ones — zero new surfaces.
   */
  private async handleStageKey(key: 's' | 'u'): Promise<void> {
    const repoPath = this.repositoryPath;
    if (!repoPath) return;
    await this.loadStatus();

    const selected = this.selectedFile;
    if (selected) {
      if (key === 's') {
        const fresh = this.entries.find((x) => x.path === selected.path && !x.isStaged);
        if (fresh) {
          if (fresh.isConflicted) {
            showToast(
              msg(str`"${fresh.path}" is conflicted — resolve it in the merge editor first`),
              'warning',
            );
            return;
          }
          await this.applyOptimistic(
            optimisticStageEntries,
            () => stageFiles(repoPath, { paths: [fresh.path] }),
            msg('Failed to stage files'),
          );
          return;
        }
        // Stale or already staged: s on a staged selection is a no-op (the
        // row IS the target state); a vanished selection falls through.
        if (this.entries.some((x) => x.path === selected.path && x.isStaged)) return;
      } else {
        const fresh = this.entries.find((x) => x.path === selected.path && x.isStaged);
        if (fresh) {
          await this.applyOptimistic(
            optimisticUnstageEntries,
            () => unstageFiles(repoPath, { paths: [fresh.path] }),
            msg('Failed to unstage files'),
          );
          return;
        }
        // Unstaged selection + u is a no-op; a vanished selection falls through.
        if (this.entries.some((x) => x.path === selected.path)) return;
      }
    }

    // No selection, or the selection went stale: the all-files semantics.
    if (key === 's') {
      await this.stageAll();
    } else {
      await this.unstageAll();
    }
  }

  // ── File drag → stage (P2b slice 3) ───────────────────────────────────────

  /**
   * Drag source: a Changes/Untracked row announces {type:'file', data:{path}}
   * (S3-R1). Staged rows are not sources (no reverse direction — design L33),
   * and conflicted rows are excluded symmetrically with their missing Stage
   * button (S3-R4: the merge editor owns them). The payload contract mirrors
   * makeDraggable's (application/json + effectAllowed 'move'); the component
   * self-wires rather than using the helper, matching slices 1/2's pattern.
   */
  private handleFileDragStart(e: DragEvent, entry: StatusEntry): void {
    const item = { type: 'file' as const, data: { path: entry.path } };
    if (e.dataTransfer) {
      e.dataTransfer.setData('application/json', dragDropService.createDragData(item));
      e.dataTransfer.effectAllowed = 'move';
    }
    dragDropService.startDrag(item);
    (e.currentTarget as HTMLElement).classList.add('dragging');
  }

  private handleFileDragEnd(e: DragEvent): void {
    dragDropService.endDrag();
    (e.currentTarget as HTMLElement).classList.remove('dragging');
  }

  /**
   * Drop-zone guard (S3-R7): only THIS pane's file sessions land here. The
   * guard reads the service session, not dataTransfer — getData() is empty
   * during dragover by spec. Branch/commit sessions (the sidebar's drag-merge,
   * the commit list's cherry-pick/reorder) passing over the pane stay
   * forbidden, silently. Only the Staged group is a drop zone; the other
   * groups never preventDefault (the browser's native no-drop look).
   */
  private handleGroupDragOver(e: DragEvent, group: string): void {
    if (group !== 'staged') return;
    const current = dragDropService.getCurrentDrag();
    if (!current || current.type !== 'file') return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    this.dropTargetActive = true;
  }

  private handleGroupDragLeave(e: DragEvent): void {
    const zone = e.currentTarget as HTMLElement;
    const to = e.relatedTarget as Node | null;
    if (to && zone.contains(to)) return; // moved onto a child, still inside
    this.dropTargetActive = false;
  }

  /**
   * Drop execution (S3-R6): parse the wire payload first (the drop is the one
   * phase where getData() works), require a file item, then run the SAME
   * optimistic path as the row's Stage button — flip, mutate, reconcile in
   * the background, revert + toast on failure. The drag session and the
   * indicator always clear (finally).
   */
  private async handleGroupDrop(e: DragEvent, group: string): Promise<void> {
    e.preventDefault();
    try {
      if (group !== 'staged') return;
      const repoPath = this.repositoryPath;
      if (!repoPath) return;
      const raw = e.dataTransfer?.getData('application/json');
      if (!raw) return;
      const item = dragDropService.parseDragData(raw);
      if (!item || item.type !== 'file') return;
      const path = (item.data as { path?: string } | null)?.path;
      if (!path) return;
      await this.applyOptimistic(
        optimisticStageEntries,
        () => stageFiles(repoPath, { paths: [path] }),
        msg('Failed to stage file'),
      );
    } finally {
      dragDropService.endDrag();
      this.dropTargetActive = false;
    }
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
    // Optimistic flip + background reconcile (see applyOptimistic): the row
    // moves to Staged immediately; the mutation and the status re-read happen
    // after, and a failure reverts the flip.
    await this.applyOptimistic(
      optimisticStageEntries,
      () => stageFiles(repoPath, { paths: [entry.path] }),
      msg('Failed to stage file')
    );
  }

  private async handleRowUnstage(entry: StatusEntry): Promise<void> {
    const repoPath = this.repositoryPath;
    if (!repoPath) return;
    await this.applyOptimistic(
      optimisticUnstageEntries,
      () => unstageFiles(repoPath, { paths: [entry.path] }),
      msg('Failed to unstage file')
    );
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
      showToast(msg('Another operation is already running in this repository.'), 'warning');
      return;
    }
    if (!tryAcquireRefOp(repoPath)) {
      showToast(msg('Another operation is already running in this repository.'), 'warning');
      return;
    }
    this.discarding = true;
    try {
      if (!(await confirmDiscard([entry]))) return;
      const result = await discardChanges(repoPath, [entry.path]);
      if (result.success) {
        await this.loadStatus();
      } else {
        showToast(result.error?.message ?? msg('Failed to discard changes'), 'error');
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
        showToast(result.error?.message ?? msg('Failed to commit'), 'error');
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
    // Drag source: unstaged, non-conflicted rows only (S3-R4). Conflicted
    // rows render no Stage button; staged rows have no reverse direction.
    const draggable = !entry.isStaged && !entry.isConflicted;
    return html`
      <button
        class="wc-file ${selected ? 'selected' : ''}"
        data-path=${entry.path}
        title=${entry.path}
        .draggable=${draggable}
        @dragstart=${(e: DragEvent) => this.handleFileDragStart(e, entry)}
        @dragend=${this.handleFileDragEnd}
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
                  >${msg('Unstage')}</button
                >`
              : html`
                  <button
                    data-action="stage"
                    @click=${(e: MouseEvent) => {
                      e.stopPropagation();
                      void this.handleRowStage(entry);
                    }}
                    >${msg('Stage')}</button
                  >
                  <button
                    class="danger"
                    data-action="discard"
                    @click=${(e: MouseEvent) => {
                      e.stopPropagation();
                      void this.handleRowDiscard(entry);
                    }}
                    >${msg('Discard')}</button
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
    // P2b slice 3: the group wrapper is the drop-zone surface (S3-R2) — the
    // label, its rows, and the empty state all accept a file drop when this
    // is the Staged group. data-group stays on BOTH the wrapper and the label
    // (e2e specs and the count helper query `.wc-group-label[data-group]`).
    const isDropZone = group === 'staged';
    return html`
      <div
        class="wc-group ${isDropZone && this.dropTargetActive ? 'drop-target' : ''}"
        data-group=${group}
        @dragover=${(e: DragEvent) => this.handleGroupDragOver(e, group)}
        @dragleave=${(e: DragEvent) => this.handleGroupDragLeave(e)}
        @drop=${(e: DragEvent) => void this.handleGroupDrop(e, group)}
      >
        <div class="wc-group-label" data-group=${group}>
          ${label} (<span class="wc-group-count">${entries.length}</span>)
          ${entries.length > 0 && allButton === 'unstage'
            ? html`<button class="wc-unstage-all-btn" @click=${() => void this.unstageAll()}>
                ${msg('Unstage all')}
              </button>`
            : entries.length > 0 && allButton === 'stage'
              ? html`<button class="wc-stage-all-btn" @click=${() => void this.stageAll()}>
                  ${msg('Stage all')}
                </button>`
              : nothing}
        </div>
        ${entries.length === 0 && allButton === 'unstage'
          ? html`<div class="side-empty">${msg('Nothing staged')}</div>`
          : nothing}
        ${entries.map((entry) => this.renderRow(entry))}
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
          placeholder=${msg('Commit summary')}
          .value=${this.subject}
          ?disabled=${this.committing}
          @input=${this.handleSummaryInput}
          @keydown=${this.handleSummaryKeydown}
        />
        <textarea
          class="desc wc-desc"
          placeholder=${msg('Description (optional)')}
          .value=${this.desc}
          ?disabled=${this.committing}
          @input=${this.handleDescInput}
          @keydown=${this.handleDescKeydown}
        ></textarea>
        <div class="composer-actions">
          <span class="wc-branch">${msg(str`on ${this.branchName ?? msg('unknown branch')}`)}</span>
          <span class="spacer"></span>
          <button
            class="commit-btn wc-commit-btn"
            ?disabled=${!canCommit}
            @click=${() => void this.handleCommit()}
          >
            ${this.committing ? msg('Committing…') : msg('Commit')}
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
          <div
            class="view-body"
            data-keyboard-nav
            @keydown=${this.handleListKeydown}
          >
            ${this.error
              ? html`<div class="error" role="alert">${this.error}</div>`
              : html`
                  ${this.renderGroup('staged', msg('Staged Changes'), this.stagedEntries, 'unstage')}
                  ${this.renderGroup('changes', msg('Changes'), this.changesEntries, 'stage')}
                  ${untracked.length > 0
                    ? this.renderGroup('untracked', msg('Untracked'), untracked, null)
                    : nothing}
                `}
          </div>
        </div>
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