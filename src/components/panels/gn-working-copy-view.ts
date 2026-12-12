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
import { createCommit, getStatus, stageFiles } from '../../services/git.service.ts';
import { repositoryStore } from '../../stores/index.ts';
import { loggers } from '../../utils/logger.ts';
import type { StatusEntry } from '../../types/git.types.ts';

const log = loggers.ui;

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

  private unsubscribe?: () => void;

  override connectedCallback(): void {
    super.connectedCallback();
    this.syncBranch();
    this.unsubscribe = repositoryStore.subscribe(() => this.syncBranch());
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }

  override firstUpdated(): void {
    void this.loadStatus();
  }

  override willUpdate(changed: Map<PropertyKey, unknown>): void {
    if (changed.has('repositoryPath')) {
      this.subject = '';
      this.entries = [];
      this.syncBranch();
      void this.loadStatus();
    }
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
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'gn-working-copy-view': GnWorkingCopyView;
  }
}