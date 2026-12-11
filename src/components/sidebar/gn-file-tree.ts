/**
 * gn-file-tree — the Working Copy group (P1-S2).
 *
 * Tower behaviour: a tree of CHANGED files only (never the full repo tree),
 * grouped into Staged Changes / Changes / Untracked Files, with collapsible
 * directory nodes and a right-click context menu for stage/unstage/discard.
 *
 * Deliberately NOT coupled to gn-file-status (design §7): this component is
 * read-mostly — mutations re-read status itself and emit a window-level
 * `repository-refresh` tagged `source: 'sidebar-panel'` (guardrail 5) so the
 * rest of the app reloads. It subscribes to the watcher service DIRECTLY
 * (own debounced reload): the group is visible while gn-file-status may be
 * hidden (right panel collapsed), so it cannot lean on that panel's refresh
 * chain for external-editor updates.
 *
 * Destructive operations (discard) join the shared ref-lock like every other
 * working-tree mutation surface: claim BEFORE the confirm, release in finally.
 * The menu also OBSERVES the lock (RefLockController → ?disabled), routes
 * conflicted files to the merge editor instead of discarding/staging them
 * raw, and confirms through the shared utils/discard-confirm — the right
 * panel (gn-file-status) is the reference implementation of all three; this
 * surface had drifted and the two told different stories about the same git
 * operation.
 */
import { LitElement, html, css } from 'lit';
import type { TemplateResult } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { sharedStyles } from '../../styles/shared-styles.ts';
import * as gitService from '../../services/git.service.ts';
import * as watcherService from '../../services/watcher.service.ts';
import { showToast } from '../../services/notification.service.ts';
import {
  tryAcquireRefOp,
  releaseRefOp,
  RefLockController,
} from '../../utils/ref-lock.ts';
import { confirmDiscard } from '../../utils/discard-confirm.ts';
import type { StatusEntry } from '../../types/git.types.ts';

interface ContextMenuState {
  visible: boolean;
  x: number;
  y: number;
  file: StatusEntry | null;
}

interface FileNode {
  kind: 'file';
  path: string;
  entry: StatusEntry;
}

interface DirNode {
  kind: 'dir';
  /** Full directory prefix incl. trailing slash, e.g. 'src/a/'. */
  name: string;
  children: Array<FileNode | DirNode>;
}

/**
 * Build a directory hierarchy from flat paths. Directories with a single
 * child chain collapse into 'a/b' labels the way file explorers show them.
 */
function buildTree(entries: StatusEntry[]): DirNode {
  const root: DirNode = { kind: 'dir', name: '', children: [] };
  for (const entry of entries) {
    const parts = entry.path.split('/');
    let node = root;
    let prefix = '';
    for (let i = 0; i < parts.length - 1; i++) {
      prefix += parts[i] + '/';
      let next = node.children.find(
        (c): c is DirNode => c.kind === 'dir' && c.name === prefix
      );
      if (!next) {
        next = { kind: 'dir', name: prefix, children: [] };
        node.children.push(next);
      }
      node = next;
    }
    node.children.push({ kind: 'file', path: entry.path, entry });
  }
  return root;
}

function sortNodes(nodes: Array<FileNode | DirNode>): Array<FileNode | DirNode> {
  return [...nodes].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1;
    // Both same kind, but TS cannot narrow two independent variables at
    // once — pick the display label per branch instead.
    const an = a.kind === 'dir' ? a.name : a.path;
    const bn = b.kind === 'dir' ? b.name : b.path;
    return an.localeCompare(bn);
  });
}

@customElement('gn-file-tree')
export class GnFileTree extends LitElement {
  static override styles = [
    sharedStyles,
    css`
      :host {
        display: block;
      }
      .group {
        margin-bottom: var(--spacing-sm, 8px);
      }
      .group-header {
        display: flex;
        align-items: center;
        gap: var(--spacing-xs, 4px);
        padding: var(--spacing-xs, 4px) var(--spacing-sm, 8px);
        font-size: var(--font-size-sm, 12px);
        font-weight: 600;
        color: var(--color-text-secondary);
        text-transform: uppercase;
        letter-spacing: 0.03em;
        user-select: none;
      }
      .group-count {
        font-weight: 400;
        color: var(--color-text-muted, #888);
      }
      .dir-row,
      .file-row {
        display: flex;
        align-items: center;
        gap: var(--spacing-xs, 4px);
        padding: 2px var(--spacing-sm, 8px);
        font-size: var(--font-size-sm, 12px);
        cursor: pointer;
        user-select: none;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .dir-row:hover,
      .file-row:hover {
        background: var(--color-surface-hover, rgba(255, 255, 255, 0.06));
      }
      .dir-row .caret {
        display: inline-block;
        width: 10px;
        flex: none;
        color: var(--color-text-muted, #888);
      }
      .file-name {
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .status-letter {
        flex: none;
        width: 14px;
        text-align: center;
        font-family: var(--font-mono, monospace);
        font-size: 11px;
        color: var(--color-text-secondary);
      }
      .status-letter.staged {
        color: var(--color-success, #4a4);
      }
      .badge-conflict {
        flex: none;
        font-size: 10px;
        padding: 0 4px;
        border-radius: 3px;
        background: var(--color-danger, #c44);
        color: #fff;
      }
      .empty-hint {
        padding: 2px var(--spacing-sm, 8px) 6px 22px;
        font-size: var(--font-size-sm, 12px);
        color: var(--color-text-muted, #888);
      }
      .error-hint {
        padding: var(--spacing-sm, 8px);
        font-size: var(--font-size-sm, 12px);
        color: var(--color-danger, #c44);
      }
      .context-menu {
        position: fixed;
        z-index: 1000;
        min-width: 160px;
        padding: 4px;
        border-radius: 6px;
        border: 1px solid var(--color-border);
        background: var(--color-surface-raised, #2b2b2e);
        box-shadow: 0 6px 20px rgba(0, 0, 0, 0.4);
      }
      .context-menu-item {
        display: block;
        width: 100%;
        padding: 6px 10px;
        border: none;
        border-radius: 4px;
        background: transparent;
        color: var(--color-text-primary);
        font-size: var(--font-size-sm, 12px);
        text-align: left;
        cursor: pointer;
      }
      .context-menu-item:hover {
        background: var(--color-surface-hover, rgba(255, 255, 255, 0.08));
      }
      .context-menu-item.danger {
        color: var(--color-danger, #e55);
      }
      /* Same disabled vocabulary as the right panel's menu. */
      .context-menu-item[disabled] {
        opacity: 0.5;
        cursor: default;
      }
      .context-menu-item[disabled]:hover {
        background: transparent;
      }
    `,
  ];

  @property({ attribute: 'repository-path' })
  repositoryPath: string | null = null;

  @state() private entries: StatusEntry[] = [];
  @state() private loadError: string | null = null;
  @state() private collapsedDirs = new Set<string>();
  @state() private contextMenu: ContextMenuState = {
    visible: false,
    x: 0,
    y: 0,
    file: null,
  };
  private busy = false;
  // Observes the shared working-tree lock so the Discard item greys out for
  // the whole duration of a pull/checkout/reset, exactly like the right
  // panel's menu. Claiming-only left a clickable item whose click died on
  // the lock with a refusal toast — the dead control ref-lock exists to
  // remove.
  private lock = new RefLockController(
    this,
    () => this.repositoryPath ?? undefined
  );

  // Watcher-driven refresh: files edited OUTSIDE GitCraft (VSCode & co.)
  // arrive as watcher events that no other surface re-reads for this group —
  // gn-file-status only refreshes its OWN panel, the dock only its list.
  // Same shape and debounce as gn-file-status so a save burst collapses to
  // one get_status.
  private static readonly WATCHER_REFRESH_DEBOUNCE_MS = 300;
  private unsubscribeWatcher: (() => void) | null = null;
  private watcherRefreshTimeout: ReturnType<typeof setTimeout> | null = null;
  // Dirty/clean generations (S5b pattern, right panel): clean === dirty means
  // "a load completed after the last dirty signal", so a debounced watcher
  // reload that fires after an explicit load already observed the same
  // generation is redundant — a sidebar stage costs ONE status walk, not two.
  // "Known-stale" starts at the event itself, not at the debounce fire.
  private treeDirtySeq = 1;
  private treeCleanSeq = 0;

  private handleWatcherEvent = (event: watcherService.FileChangeEvent): void => {
    if (event.repoPath !== this.repositoryPath) return;
    if (
      event.eventType !== 'workdir-changed' &&
      event.eventType !== 'index-changed'
    ) {
      return;
    }
    this.treeDirtySeq++;
    if (this.watcherRefreshTimeout) {
      clearTimeout(this.watcherRefreshTimeout);
    }
    this.watcherRefreshTimeout = setTimeout(() => {
      this.watcherRefreshTimeout = null;
      if (this.treeCleanSeq === this.treeDirtySeq) return;
      void this.load();
    }, GnFileTree.WATCHER_REFRESH_DEBOUNCE_MS);
  };

  private onDocClick = (): void => {
    if (this.contextMenu.visible) {
      this.contextMenu = { ...this.contextMenu, visible: false };
    }
  };

  connectedCallback(): void {
    super.connectedCallback();
    document.addEventListener('click', this.onDocClick);
    this.unsubscribeWatcher = watcherService.onFileChange(this.handleWatcherEvent);
    void this.load();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    document.removeEventListener('click', this.onDocClick);
    this.unsubscribeWatcher?.();
    this.unsubscribeWatcher = null;
    if (this.watcherRefreshTimeout) {
      clearTimeout(this.watcherRefreshTimeout);
      this.watcherRefreshTimeout = null;
    }
  }

  override willUpdate(changed: Map<string, unknown>): void {
    if (changed.has('repositoryPath') && this.repositoryPath) {
      void this.load();
    }
  }

  private async load(): Promise<void> {
    const repoPath = this.repositoryPath;
    if (!repoPath) return;
    // The generation this walk observes; only a SUCCESS marks it clean, so a
    // failed load leaves the debounce free to retry (S5b contract).
    const dirtyAtStart = this.treeDirtySeq;
    const result = await gitService.getStatus(repoPath);
    // A tab switch (or teardown) during the IPC round trip must not land the
    // old repo's status into the tree now showing the new one.
    if (repoPath !== this.repositoryPath) return;
    if (result.success) {
      this.entries = result.data ?? [];
      this.loadError = null;
      this.treeCleanSeq = dirtyAtStart;
    } else {
      this.entries = [];
      this.loadError = result.error?.message ?? 'Failed to load working copy';
    }
  }

  private announceRefresh(): void {
    if (!this.repositoryPath) return;
    window.dispatchEvent(
      new CustomEvent('repository-refresh', {
        detail: { source: 'sidebar-panel', repoPath: this.repositoryPath },
      })
    );
  }

  private toggleDir(name: string): void {
    const next = new Set(this.collapsedDirs);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    this.collapsedDirs = next;
  }

  private isDirVisible(dir: string): boolean {
    // A dir is hidden if it or any ancestor is collapsed. Keys are stored
    // without the trailing slash ('src/a'), so compare on that shape.
    const parts = dir.replace(/\/$/, '').split('/');
    for (let i = 1; i <= parts.length; i++) {
      if (this.collapsedDirs.has(parts.slice(0, i).join('/'))) return false;
    }
    return true;
  }

  private classify(entries: StatusEntry[]): {
    staged: StatusEntry[];
    changes: StatusEntry[];
    untracked: StatusEntry[];
  } {
    const staged: StatusEntry[] = [];
    const changes: StatusEntry[] = [];
    const untracked: StatusEntry[] = [];
    for (const e of entries) {
      if (e.isStaged && !e.isConflicted) staged.push(e);
      else if (!e.isStaged && e.status === 'untracked') untracked.push(e);
      else changes.push(e);
    }
    return { staged, changes, untracked };
  }

  private handleFileClick(entry: StatusEntry): void {
    this.dispatchEvent(
      new CustomEvent('file-selected', {
        detail: { file: entry },
        bubbles: true,
        composed: true,
      })
    );
  }

  private handleContextMenu(e: MouseEvent, entry: StatusEntry): void {
    e.preventDefault();
    e.stopPropagation();
    this.contextMenu = {
      visible: true,
      x: e.clientX,
      y: e.clientY,
      file: entry,
    };
  }

  /**
   * Optimistic stage/unstage (S5c): rewrite the flat entries list to what the
   * git write is ABOUT to produce, so the row regroups on the same frame as
   * the menu click. Same rules as the right panel's optimisticallyMove
   * (spec D1/D2) but against `entries` only — the tree has no store mirror,
   * no dirty generations and no status-changed consumer (spec D6), so this
   * touches nothing else.
   *
   *  - stage: isStaged→true, 'untracked'→'new'; unstage: the inverse.
   *  - renamed and conflicted entries never flip — their post-write shape is
   *    not predictable from the click, so they stay put and ride the
   *    reconcile load().
   *  - a partially staged path merges into its existing target entry (no
   *    duplicate row); the retained entry takes the flipped status.
   *  - added copies are inserted in path order, never appended.
   */
  private optimisticallyFlip(paths: string[], toStaged: boolean): void {
    if (paths.length === 0) return;
    const wanted = new Set(paths);
    const next: StatusEntry[] = [];
    const added: StatusEntry[] = [];
    for (const e of this.entries) {
      if (
        wanted.has(e.path) &&
        e.isStaged !== toStaged &&
        e.status !== 'renamed' &&
        !e.isConflicted
      ) {
        const flipped: StatusEntry = {
          ...e,
          isStaged: toStaged,
          status: toStaged
            ? e.status === 'untracked'
              ? 'new'
              : e.status
            : e.status === 'new'
              ? 'untracked'
              : e.status,
        };
        // Search the FULL list, not `next` so far: the backend emits a path's
        // staged entry before its unstaged one, so in the unstage direction
        // the target-side entry has not been pushed yet — searching the
        // partial output would miss it and add a duplicate row. The retained
        // object is the same reference pushed into `next` on its own
        // iteration, so the in-place overwrite lands in both orderings.
        const retained = this.entries.find(
          (o) => o.path === e.path && o.isStaged === toStaged
        );
        if (retained) {
          // Merge overwrite (D2) — unless the target is a rename: renamed
          // never re-labels (D1), so it keeps its R and absorbs the source
          // (review Minor #2).
          if (retained.status !== 'renamed') retained.status = flipped.status;
        } else {
          added.push(flipped);
        }
        continue;
      }
      next.push(e);
    }
    if (added.length > 0) {
      for (const add of added) {
        let i = 0;
        while (i < next.length && next[i].path < add.path) i++;
        next.splice(i, 0, add);
      }
    }
    this.entries = next;
  }

  private async runMutation(
    fn: () => Promise<{ success: boolean; error?: { message?: string } }>,
    failureLabel: string,
    flip?: () => void
  ): Promise<void> {
    if (this.busy || !this.repositoryPath) return;
    const repoPath = this.repositoryPath;
    this.busy = true;
    try {
      // The optimistic move happens BEFORE the IPC ships so the row regroups
      // on the same frame as the click (S5c).
      flip?.();
      const result = await fn();
      if (result.success) {
        await this.load();
        this.announceRefresh();
      } else {
        showToast(result.error?.message ?? `Failed to ${failureLabel}`, 'error');
        // Undo the optimistic flip against server truth (spec D6) — only when
        // a flip was actually applied, and only if the repo this gesture
        // started on is still showing (a switch during the IPC already
        // reloaded the new repo; review Minor #3).
        if (flip && this.repositoryPath === repoPath) await this.load();
      }
    } finally {
      this.busy = false;
    }
  }

  private async handleStage(): Promise<void> {
    const file = this.contextMenu.file;
    this.contextMenu = { ...this.contextMenu, visible: false };
    if (!file || !this.repositoryPath) return;
    // Staging a conflicted file would put git's conflict-marker text into the
    // index and clear the conflict entries — route to the merge editor, the
    // same guard the right panel's context menu runs.
    if (file.isConflicted) {
      this.redirectConflictedToMergeEditor(file);
      return;
    }
    await this.runMutation(
      () => gitService.stageFiles(this.repositoryPath!, { paths: [file.path] }),
      'stage changes',
      () => this.optimisticallyFlip([file.path], true)
    );
  }

  private async handleUnstage(): Promise<void> {
    const file = this.contextMenu.file;
    this.contextMenu = { ...this.contextMenu, visible: false };
    if (!file || !this.repositoryPath) return;
    await this.runMutation(
      () => gitService.unstageFiles(this.repositoryPath!, { paths: [file.path] }),
      'unstage changes',
      () => this.optimisticallyFlip([file.path], false)
    );
  }

  private async handleDiscard(): Promise<void> {
    const file = this.contextMenu.file;
    this.contextMenu = { ...this.contextMenu, visible: false };
    if (!file || !this.repositoryPath) return;
    // A conflicted path has no stage-0 index entry: the backend either
    // silently no-ops or DELETES the merged working file. Route to the merge
    // editor (or an abort there) instead, like the right panel's menu.
    if (file.isConflicted) {
      this.redirectConflictedToMergeEditor(file);
      return;
    }
    const repoPath = this.repositoryPath;
    if (this.busy) {
      showToast('Another operation is already running in this repository.', 'warning');
      return;
    }
    // Claimed before the confirm, like every sibling destructive surface.
    if (!tryAcquireRefOp(repoPath)) {
      showToast('Another operation is already running in this repository.', 'warning');
      return;
    }
    this.busy = true;
    try {
      // The shared confirm: honours "Confirm Before Discard" and names the
      // permanent deletion when an untracked file is involved — the right
      // panel's copy, so both surfaces tell the same story.
      if (!(await confirmDiscard([file]))) return;
      const result = await gitService.discardChanges(repoPath, [file.path]);
      if (result.success) {
        await this.load();
        this.announceRefresh();
      } else {
        showToast(result.error?.message ?? 'Failed to discard changes', 'error');
      }
    } finally {
      this.busy = false;
      releaseRefOp(repoPath);
    }
  }

  /**
   * Conflicted files are resolved in the merge editor, never staged or
   * discarded raw. Same event the right panel dispatches; app-shell listens
   * for it on itself.
   */
  private redirectConflictedToMergeEditor(file: StatusEntry): void {
    this.dispatchEvent(
      new CustomEvent('open-conflict-dialog', {
        detail: { filePath: file.path },
        bubbles: true,
        composed: true,
      })
    );
  }

  private renderNodes(
    nodes: Array<FileNode | DirNode>
  ): Array<TemplateResult | null> {
    return sortNodes(nodes).map((node) => {
      if (node.kind === 'dir') {
        if (!this.isDirVisible(node.name)) return null;
        const collapsed = this.collapsedDirs.has(node.name.replace(/\/$/, ''));
        const leafName = node.name.replace(/\/$/, '').split('/').pop();
        return html`
          <div
            class="dir-row"
            style="padding-left:${this.indentFor(node.name)}px"
            @click=${() => this.toggleDir(node.name.replace(/\/$/, ''))}
          >
            <span class="caret">${collapsed ? '▸' : '▾'}</span>
            <span class="file-name">${leafName}/</span>
          </div>
          ${collapsed ? '' : this.renderNodes(node.children)}
        `;
      }
      const entry = node.entry;
      return html`
        <div
          class="file-row"
          @click=${() => this.handleFileClick(entry)}
          @contextmenu=${(e: MouseEvent) => this.handleContextMenu(e, entry)}
        >
          <span class="status-letter ${entry.isStaged && !entry.isConflicted ? 'staged' : ''}">
            ${this.statusLetter(entry)}
          </span>
          <span class="file-name">${node.path.split('/').pop()}</span>
          ${entry.isConflicted
            ? html`<span class="badge-conflict">C</span>`
            : ''}
        </div>
      `;
    });
  }

  private indentFor(dir: string): number {
    const depth = dir.split('/').filter(Boolean).length - 1;
    return 10 + depth * 12;
  }

  private statusLetter(entry: StatusEntry): string {
    if (entry.isConflicted) return 'C';
    if (entry.isStaged) return 'M';
    switch (entry.status) {
      case 'untracked':
        return 'U';
      case 'modified':
        return 'M';
      case 'new':
        return 'A';
      case 'deleted':
        return 'D';
      case 'renamed':
        return 'R';
      default:
        return 'M';
    }
  }

  private renderGroup(title: string, entries: StatusEntry[]) {
    return html`
      <div class="group">
        <div class="group-header">
          ${title}
          <span class="group-count">(${entries.length})</span>
        </div>
        ${entries.length === 0
          ? html`<div class="empty-hint">No changes</div>`
          : this.renderNodes(buildTree(entries).children)}
      </div>
    `;
  }

  override render() {
    if (this.loadError) {
      return html`<div class="error-hint">${this.loadError}</div>`;
    }
    const { staged, changes, untracked } = this.classify(this.entries);
    return html`
      ${this.renderGroup('Staged Changes', staged)}
      ${this.renderGroup('Changes', changes)}
      ${this.renderGroup('Untracked Files', untracked)}
      ${this.contextMenu.visible && this.contextMenu.file
        ? html`
            <div
              class="context-menu"
              style="left:${this.contextMenu.x}px; top:${this.contextMenu.y}px"
              @click=${(e: MouseEvent) => e.stopPropagation()}
            >
              ${this.contextMenu.file.isStaged
                ? html`<button class="context-menu-item" @click=${this.handleUnstage}>Unstage</button>`
                : html`<button class="context-menu-item" @click=${this.handleStage}>Stage</button>`}
              <button
                class="context-menu-item danger"
                ?disabled=${this.lock.busy}
                @click=${this.handleDiscard}
              >
                Discard Changes…
              </button>
            </div>
          `
        : ''}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'gn-file-tree': GnFileTree;
  }
}