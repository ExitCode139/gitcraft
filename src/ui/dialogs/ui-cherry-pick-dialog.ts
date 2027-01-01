/**
 * Cherry-Pick Dialog Component
 * Allows users to cherry-pick a commit with options
 */

import { LitElement, html, css, nothing } from 'lit';
import { customElement, state, property, query } from 'lit/decorators.js';
import { localized, msg } from '@lit/localize';
import { sharedStyles } from '../../styles/shared-styles.ts';
import { cherryPick } from '../../services/git.service.ts';
import '../common/ui-modal.ts';
import type { UiModal } from '../common/ui-modal.ts';
import type { Commit } from '../../types/git.types.ts';
import {
  tryAcquireRefOp,
  releaseRefOp,
  RefLockController,
} from '../../utils/ref-lock.ts';

@customElement('ui-cherry-pick-dialog')
@localized()
export class UiCherryPickDialog extends LitElement {
  static styles = [
    sharedStyles,
    css`
      .form {
        display: flex;
        flex-direction: column;
        gap: var(--spacing-md);
        min-width: 450px;
      }

      .commit-preview {
        padding: var(--spacing-md);
        background: var(--bg);
        border: 1px solid var(--border);
        border-radius: var(--radius-md);
      }

      .commit-header {
        display: flex;
        align-items: center;
        gap: var(--spacing-sm);
        margin-bottom: var(--spacing-sm);
      }

      .commit-sha {
        font-family: var(--font-mono);
        font-size: var(--font-size-sm);
        color: var(--accent);
        background: var(--accent-soft);
        padding: 2px 6px;
        border-radius: var(--radius-sm);
      }

      .commit-date {
        font-size: var(--font-size-xs);
        color: var(--text-3);
        margin-left: auto;
      }

      .commit-message {
        font-size: var(--font-size-md);
        color: var(--text);
        font-weight: var(--font-weight-medium);
        margin-bottom: var(--spacing-xs);
        word-break: break-word;
      }

      .commit-body {
        font-size: var(--font-size-sm);
        color: var(--text-2);
        white-space: pre-wrap;
        word-break: break-word;
        max-height: 100px;
        overflow-y: auto;
        margin-bottom: var(--spacing-sm);
      }

      .commit-author {
        font-size: var(--font-size-sm);
        color: var(--text-2);
      }

      .commit-author strong {
        color: var(--text);
      }

      .target-info {
        display: flex;
        align-items: center;
        gap: var(--spacing-sm);
        padding: var(--spacing-sm) var(--spacing-md);
        background: var(--bg-tertiary);
        border-radius: var(--radius-md);
        font-size: var(--font-size-sm);
      }

      .target-label {
        color: var(--text-2);
      }

      .target-branch {
        font-family: var(--font-mono);
        color: var(--green);
        font-weight: var(--font-weight-medium);
      }

      .options-section {
        display: flex;
        flex-direction: column;
        gap: var(--spacing-sm);
      }

      .options-header {
        font-size: var(--font-size-sm);
        font-weight: var(--font-weight-medium);
        color: var(--text-2);
      }

      .option-row {
        display: flex;
        align-items: flex-start;
        gap: var(--spacing-sm);
        padding: var(--spacing-xs) 0;
      }

      .option-row input[type="checkbox"] {
        margin-top: 2px;
        accent-color: var(--accent);
      }

      .option-label {
        display: flex;
        flex-direction: column;
        gap: 2px;
        cursor: pointer;
      }

      .option-label-main {
        font-size: var(--font-size-sm);
        color: var(--text);
      }

      .option-label-hint {
        font-size: var(--font-size-xs);
        color: var(--text-3);
      }

      .option-row.disabled {
        opacity: 0.5;
        pointer-events: none;
      }

      .error-message {
        padding: var(--spacing-sm) var(--spacing-md);
        background: var(--red-bg);
        border: 1px solid var(--red);
        border-radius: var(--radius-md);
        color: var(--red);
        font-size: var(--font-size-sm);
      }

      .btn {
        padding: var(--spacing-sm) var(--spacing-lg);
        border-radius: 6px;
        font-size: 12px;
        font-weight: var(--font-weight-medium);
        cursor: pointer;
        transition: all var(--transition-fast);
      }

      .btn-primary {
        background: var(--accent);
        color: #fff;
        border: none;
      }

      .btn-primary:hover:not(:disabled) {
        filter: brightness(1.08);
      }

      .btn-primary:disabled {
        opacity: 0.5;
        cursor: not-allowed;
      }

      .btn-secondary {
        background: transparent;
        color: var(--text-2);
        border: 1px solid var(--border);
      }

      .btn-secondary:hover {
        background: var(--bg-hover);
        color: var(--text);
      }

      .cherry-icon {
        display: inline-flex;
        align-items: center;
        gap: var(--spacing-xs);
      }
    `,
  ];

  @property({ type: String }) repositoryPath = '';

  /**
   * Observe the shared working-tree lock, not just claim it.
   *
   * The handlers below already refuse when another surface holds the lock, but
   * the action buttons were bound to this dialog's own flag alone — so while a
   * checkout, reset or gc ran elsewhere they stayed lit and did nothing except
   * raise a refusal toast.
   */
  private lock = new RefLockController(this, () => this.pinnedRepoPath || this.repositoryPath);
  @property({ type: String }) currentBranch = '';

  @query('ui-modal') private modal!: UiModal;

  @state() private commit: Commit | null = null;
  @state() private noCommit = false;
  @state() private mainline = 1;
  @state() private isExecuting = false;
  @state() private error = '';
  @state() private isOpen = false;
  /** Repo captured at open. This is a long-lived dialog (open → review →
   * a separate later click to execute); the reactive `repositoryPath`
   * prop rebinds the instant the user Ctrl+Tabs to another repo, so every
   * internal op must use THIS pinned value, not the live prop. */
  private pinnedRepoPath = '';
  /** Target branch captured at open — the reactive `currentBranch` prop
   * also rebinds on a tab switch, so the "Cherry-pick onto" LABEL must show
   * the pinned branch, or it would advertise the wrong target the operation
   * won't actually use. */
  @state() private pinnedCurrentBranch = '';

  public open(commit: Commit): void {
    // A cherry-pick already running owns this component; reset() would clear
    // isExecuting and re-enable the button for a second concurrent run against
    // the same repo.
    if (this.isExecuting) return;
    this.reset();
    this.commit = commit;
    this.pinnedRepoPath = this.repositoryPath;
    this.pinnedCurrentBranch = this.currentBranch;
    this.isOpen = true;
  }

  public close(): void {
    this.isOpen = false;
  }

  /** The repo this dialog is pinned to while open, or null when closed.
   * The host uses it to close the dialog if that repo's tab is closed. */
  public get pinnedRepositoryPathIfOpen(): string | null {
    return this.isOpen ? this.pinnedRepoPath : null;
  }

  /**
   * True while the cherry-pick is running. `handleModalClose()` re-asserts the
   * modal open on this; the host's tab-close sweep must consult it too, because
   * `close()` is a bare `isOpen = false` that bypasses that guard.
   */
  public get operationInFlight(): boolean {
    return this.isExecuting;
  }

  private reset(): void {
    this.commit = null;
    this.noCommit = false;
    this.mainline = 1;
    this.isExecuting = false;
    this.error = '';
    this.isOpen = false;
  }

  private get isMergeCommit(): boolean {
    return (this.commit?.parentIds.length ?? 0) > 1;
  }

  private handleNoCommitChange(e: Event): void {
    const input = e.target as HTMLInputElement;
    this.noCommit = input.checked;
  }

  private handleMainlineChange(e: Event): void {
    const select = e.target as HTMLSelectElement;
    this.mainline = Number(select.value);
  }

  private async handleCherryPick(): Promise<void> {
    if (!this.commit) return;

    // The repo pinned at open — NOT the live prop, which rebinds on a
    // tab switch while this dialog sits open.
    const repoPath = this.pinnedRepoPath;
    // `isExecuting` only stops a second click on THIS button. The sidebar
    // lists and the graph menu gate on the shared working-tree lock, so
    // without claiming it a concurrent checkout stayed enabled.
    if (!tryAcquireRefOp(repoPath)) {
      this.error = msg('Another operation is already running in this repository.');
      return;
    }

    this.isExecuting = true;
    this.error = '';

    try {
      const result = await cherryPick({
        path: repoPath,
        commitOid: this.commit.oid,
        noCommit: this.noCommit || undefined,
        // A merge commit needs an explicit mainline parent (like
        // `git cherry-pick -m`); the backend refuses otherwise.
        mainline: this.isMergeCommit ? this.mainline : undefined,
      });

      if (result.success) {
        this.dispatchEvent(new CustomEvent('cherry-pick-complete', {
          detail: {
            commit: result.data,
            sourceCommit: this.commit,
            noCommit: this.noCommit,
            // Same pinning as the conflict sibling: the refresh must target
            // the repo the cherry-pick ran on, not whichever tab is active
            // by the time it completes.
            repositoryPath: repoPath,
          },
          bubbles: true,
          composed: true,
        }));
        this.close();
      } else {
        // Check if it's a conflict — match the structured code like every
        // other entry point; the message match is the legacy git2-prose
        // fallback (R-D6-2) for refusals that carry no code.
        if (
          result.error?.code === 'CHERRY_PICK_CONFLICT' ||
          result.error?.message?.toLowerCase().includes('conflict')
        ) {
          this.dispatchEvent(new CustomEvent('cherry-pick-conflict', {
            detail: {
              sourceCommit: this.commit,
              error: result.error,
              repositoryPath: repoPath,
            },
            bubbles: true,
            composed: true,
          }));
          this.close();
        } else {
          this.error = result.error?.message ?? msg('Failed to cherry-pick commit');
        }
      }
    } catch (err) {
      this.error = err instanceof Error ? err.message : msg('Unknown error occurred');
    } finally {
      this.isExecuting = false;
      releaseRefOp(repoPath);
    }
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (e.key === 'Enter' && !e.shiftKey && this.commit && !this.isExecuting) {
      e.preventDefault();
      this.handleCherryPick();
    }
  }

  private handleModalClose(): void {
    // Cancel is disabled while the cherry-pick runs; Escape, the overlay and
    // the × must honour the same rule. ui-modal.close() sets open=false BEFORE
    // dispatching, so without re-asserting it the operation kept running with
    // no visible surface and reported failure into a hidden dialog.
    if (this.isExecuting) {
      this.modal.open = true;
      return;
    }

    this.close();
  }

  private formatDate(timestamp: number): string {
    return new Date(timestamp * 1000).toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  render() {
    if (!this.commit) {
      return html`<ui-modal modalTitle=${msg('Cherry-Pick')} ?open=${false}></ui-modal>`;
    }

    return html`
      <ui-modal
        modalTitle=${msg('Cherry-Pick Commit')}
        ?open=${this.isOpen}
        @close=${this.handleModalClose}
      >
        <div class="form" @keydown=${this.handleKeyDown}>
          <!-- Commit Preview -->
          <div class="commit-preview">
            <div class="commit-header">
              <span class="commit-sha">${this.commit.shortId}</span>
              <span class="commit-date">${this.formatDate(this.commit.timestamp)}</span>
            </div>
            <div class="commit-message">${this.commit.summary}</div>
            ${this.commit.body ? html`
              <div class="commit-body">${this.commit.body}</div>
            ` : nothing}
            <div class="commit-author">
              ${msg('by')} <strong>${this.commit.author.name}</strong>
              &lt;${this.commit.author.email}&gt;
            </div>
          </div>

          <!-- Target Info -->
          <div class="target-info">
            <span class="target-label">${msg('Cherry-pick onto:')}</span>
            <span class="target-branch">${this.pinnedCurrentBranch || msg('current branch')}</span>
          </div>

          <!-- Options -->
          <div class="options-section">
            <div class="options-header">${msg('Options')}</div>

            ${this.isMergeCommit ? html`
              <div class="option-row">
                <label class="option-label" for="mainline-select">
                  <span class="option-label-main">${msg('Mainline parent')}</span>
                  <span class="option-label-hint">
                    ${msg("This is a merge commit — choose which parent's changes to keep as the baseline (like")} <code>git cherry-pick -m</code>).
                  </span>
                </label>
                <select
                  id="mainline-select"
                  class="mainline-select"
                  .value=${String(this.mainline)}
                  @change=${this.handleMainlineChange}
                  ?disabled=${this.isExecuting}
                >
                  ${this.commit!.parentIds.map((parentId, i) => html`
                    <option value=${i + 1}>
                      ${msg('Parent')} ${i + 1}${i === 0 ? msg(' (mainline)') : ''} — ${parentId.substring(0, 7)}
                    </option>
                  `)}
                </select>
              </div>
            ` : nothing}

            <div class="option-row">
              <input
                type="checkbox"
                id="no-commit"
                .checked=${this.noCommit}
                @change=${this.handleNoCommitChange}
                ?disabled=${this.isExecuting}
              />
              <label class="option-label" for="no-commit">
                <span class="option-label-main">${msg('Stage changes only (no commit)')}</span>
                <span class="option-label-hint">${msg('Apply changes to working directory without committing')}</span>
              </label>
            </div>
          </div>

          ${this.error
            ? html`<div class="error-message">${this.error}</div>`
            : nothing}
        </div>

        <div slot="footer">
          <button
            class="btn btn-secondary"
            @click=${this.close}
            ?disabled=${this.isExecuting}
          >
            ${msg('Cancel')}
          </button>
          <button
            class="btn btn-primary"
            @click=${this.handleCherryPick}
            ?disabled=${this.isExecuting || this.lock.busy}
          >
            ${this.isExecuting ? msg('Cherry-picking...') : msg('Cherry-Pick')}
          </button>
        </div>
      </ui-modal>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ui-cherry-pick-dialog': UiCherryPickDialog;
  }
}
