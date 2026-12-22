/**
 * Describe Commit Dialog
 * Names a commit after the most recent tag reachable from it (git describe)
 */

import { LitElement, html, css, nothing } from 'lit';
import { customElement, property, state, query } from 'lit/decorators.js';
import { localized, msg, str } from '@lit/localize';
import { sharedStyles } from '../../styles/shared-styles.ts';
import { describeCommit } from '../../services/git.service.ts';
import { showToast } from '../../services/notification.service.ts';
import type { DescribeResult } from '../../types/api.types.ts';
import '../common/ui-modal.ts';
import type { UiModal } from '../common/ui-modal.ts';

@customElement('ui-describe-dialog')
@localized()
export class UiDescribeDialog extends LitElement {
  static styles = [
    sharedStyles,
    css`
      .body {
        display: flex;
        flex-direction: column;
        gap: var(--spacing-md);
        min-width: 440px;
        max-width: 560px;
      }

      .target {
        display: flex;
        align-items: baseline;
        gap: var(--spacing-sm);
        padding-bottom: var(--spacing-sm);
        border-bottom: 1px solid var(--border);
      }

      .target-oid {
        font-family: var(--font-mono);
        font-size: var(--font-size-sm);
        color: var(--accent);
        flex-shrink: 0;
      }

      .target-summary {
        font-size: var(--font-size-sm);
        color: var(--text-2);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .option {
        display: flex;
        align-items: center;
        gap: var(--spacing-sm);
        font-size: var(--font-size-sm);
        color: var(--text-2);
      }

      .option input {
        accent-color: var(--accent);
      }

      .result-line {
        display: flex;
        align-items: center;
        gap: var(--spacing-sm);
        padding: var(--spacing-md);
        background: var(--bg);
        border: 1px solid var(--border);
        border-radius: var(--radius-md);
      }

      .description {
        flex: 1;
        font-family: var(--font-mono);
        font-size: var(--font-size-md);
        color: var(--text);
        word-break: break-all;
        user-select: text;
      }

      .fields {
        display: grid;
        grid-template-columns: auto 1fr;
        gap: var(--spacing-xs) var(--spacing-md);
        align-items: center;
        font-size: var(--font-size-sm);
      }

      .field-label {
        color: var(--text-2);
      }

      .field-value {
        display: flex;
        align-items: center;
        gap: var(--spacing-xs);
        color: var(--text);
        user-select: text;
      }

      .field-value.mono {
        font-family: var(--font-mono);
      }

      .copy-btn {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 4px 8px;
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
        background: transparent;
        color: var(--text-2);
        font-size: var(--font-size-xs);
        cursor: pointer;
      }

      .copy-btn:hover {
        background: var(--bg-hover);
        color: var(--text);
      }

      .copy-btn.icon-only {
        padding: 2px 4px;
        border-color: transparent;
      }

      .loading {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: var(--spacing-sm);
        padding: var(--spacing-xl) 0;
        color: var(--text-2);
        font-size: var(--font-size-sm);
      }

      .spinner {
        width: 16px;
        height: 16px;
        border: 2px solid var(--border);
        border-top-color: var(--accent);
        border-radius: 50%;
        animation: spin 0.8s linear infinite;
      }

      @keyframes spin {
        to { transform: rotate(360deg); }
      }

      .empty-state {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: var(--spacing-sm);
        padding: var(--spacing-lg) var(--spacing-md);
        text-align: center;
      }

      .empty-state svg {
        color: var(--text-3);
      }

      .empty-title {
        font-size: var(--font-size-md);
        font-weight: var(--font-weight-medium);
        color: var(--text);
      }

      .empty-text {
        font-size: var(--font-size-sm);
        color: var(--text-2);
        line-height: 1.5;
      }

      .empty-hint {
        font-size: var(--font-size-xs);
        color: var(--text-3);
        line-height: 1.5;
      }

      .error-message {
        padding: var(--spacing-sm) var(--spacing-md);
        background: var(--red-bg);
        border: 1px solid var(--red);
        border-radius: var(--radius-sm);
        color: var(--red);
        font-size: var(--font-size-sm);
      }

      .btn {
        padding: 4px 9px;
        border-radius: 6px;
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        transition: all 100ms ease;
      }

      .btn-secondary {
        background: var(--bg-tertiary);
        color: var(--text);
        border: none;
      }

      .btn-secondary:hover:not(:disabled) {
        background: var(--bg-hover);
        color: var(--text);
      }

      .btn-secondary:disabled {
        opacity: 0.5;
        cursor: not-allowed;
      }

      .footer-actions {
        display: flex;
        gap: var(--spacing-sm);
      }
    `,
  ];

  @property({ type: String }) repositoryPath = '';

  /**
   * The repo captured at open(). `repositoryPath` is bound live to the ACTIVE
   * repository, so a tab switch while this dialog is up would otherwise make
   * the "Include lightweight tags" re-run describe a commit that does not
   * exist in the repo now in front of the user.
   */
  private pinnedRepoPath = '';
  private isOpen = false;

  /**
   * Bumped whenever the answer on screen stops being the one we are waiting
   * for — a new run, and every close. `describeCommit` is a round trip, so
   * without this a slow reply for the commit the dialog USED to show lands on
   * top of the commit it shows now: close it on A, reopen it on B, and A's
   * late reply repaints B's heading with A's tag. A reply whose generation has
   * been superseded is dropped instead.
   */
  private requestGeneration = 0;

  /** The pinned repo while open, else null — the host's tab-close sweep. */
  public get pinnedRepositoryPathIfOpen(): string | null {
    return this.isOpen ? this.pinnedRepoPath : null;
  }

  /**
   * Describe reads; it writes nothing. Dismissing it mid-request strands no
   * work, so the sweep is always free to take its dismissal branch.
   */
  public get operationInFlight(): boolean {
    return false;
  }

  /** Commitish being described. Empty means HEAD. */
  @state() private target = '';
  /** Commit subject, when the caller had one (the graph context menu does). */
  @state() private targetSummary = '';
  @state() private includeLightweight = false;
  @state() private result: DescribeResult | null = null;
  @state() private isLoading = false;
  @state() private error = '';
  /**
   * Nothing tags this commit. Kept apart from `error` because in a repository
   * that has not been tagged yet it is the ordinary answer for every commit,
   * and rendering it in red would read as a fault the user has to fix.
   */
  @state() private noTags = false;

  @query('ui-modal') private modal!: UiModal;

  /**
   * @param commitish - Commit to describe; omit for HEAD
   * @param summary - Commit subject to show alongside it, when known
   */
  public open(commitish?: string, summary?: string): void {
    // Re-entering from a second entry point (context menu, then palette) must
    // re-aim at the new commit rather than leaving the previous answer up
    // under a heading naming a different commit.
    this.reset();
    this.target = commitish ?? '';
    this.targetSummary = summary ?? '';
    this.isOpen = true;
    this.modal.open = true;
    void this.runDescribe();
  }

  public close(): void {
    this.markClosed();
    this.modal.open = false;
  }

  /** Closed by any route: drop whatever describe is still in flight for it. */
  private markClosed(): void {
    this.isOpen = false;
    this.requestGeneration++;
  }

  private reset(): void {
    this.target = '';
    this.targetSummary = '';
    this.includeLightweight = false;
    this.result = null;
    this.error = '';
    this.noTags = false;
    this.isLoading = false;
    this.pinnedRepoPath = this.repositoryPath;
  }

  private async runDescribe(): Promise<void> {
    const generation = ++this.requestGeneration;
    this.isLoading = true;
    this.error = '';
    this.noTags = false;
    this.result = null;

    const response = await describeCommit(this.pinnedRepoPath, {
      commitish: this.target || undefined,
      tags: this.includeLightweight,
      // --dirty is rejected outright when a commit-ish is given, and the
      // question here is about the commit, not the working tree.
      dirty: false,
    });

    // Superseded while we waited: this answer is about a commit, a tag mode or
    // a dialog session that is no longer on screen. Leave the current one be.
    if (generation !== this.requestGeneration) return;

    if (response.success && response.data) {
      this.result = response.data;
    } else if (response.error?.code === 'NO_TAGS_REACHABLE') {
      this.noTags = true;
    } else {
      this.error = response.error?.message ?? msg('Failed to describe this commit');
    }

    this.isLoading = false;
  }

  private handleLightweightToggle(e: Event): void {
    this.includeLightweight = (e.target as HTMLInputElement).checked;
    void this.runDescribe();
  }

  private async copy(text: string, label: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      showToast(msg(str`${label} copied to clipboard`), 'success');
    } catch {
      showToast(msg(str`Failed to copy ${label.toLowerCase()} to clipboard`), 'error');
    }
  }

  /**
   * The empty state's way out: tagging the commit is what makes describe able
   * to name it. The host closes this dialog and opens the create-tag one on
   * the same commit, so the user is not left re-finding the commit by hand.
   */
  private handleCreateTag(): void {
    const target = this.target;
    // The pinned repo travels with the target. `target` is an oid in THIS
    // repository, and the host's create-tag dialog is bound live to the active
    // tab — so after a tab switch the host would otherwise tag a commit that
    // only exists here onto whichever repository happens to be in front.
    const repositoryPath = this.pinnedRepoPath;
    this.close();
    this.dispatchEvent(
      new CustomEvent('describe-create-tag', {
        detail: { target, repositoryPath },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private renderTargetHeader() {
    const oid = this.target ? this.target.substring(0, 7) : 'HEAD';
    return html`
      <div class="target">
        <span class="target-oid">${oid}</span>
        ${this.targetSummary
          ? html`<span class="target-summary" title=${this.targetSummary}>${this.targetSummary}</span>`
          : nothing}
      </div>
    `;
  }

  private renderResult(result: DescribeResult) {
    const distance = result.commitsAhead ?? 0;
    return html`
      <div class="result-line">
        <span class="description">${result.description}</span>
        <button class="copy-btn" @click=${() => void this.copy(result.description, msg('Description'))}>
          ${this.copyIcon()}
          ${msg('Copy')}
        </button>
      </div>
      <div class="fields">
        <span class="field-label">${msg('Tag')}</span>
        <span class="field-value mono">
          ${result.tag ?? '—'}
          ${result.tag
            ? html`
                <button
                  class="copy-btn icon-only"
                  title=${msg('Copy tag')}
                  @click=${() => void this.copy(result.tag as string, msg('Tag'))}
                >
                  ${this.copyIcon()}
                </button>
              `
            : nothing}
        </span>

        <span class="field-label">${msg('Commits since tag')}</span>
        <span class="field-value">
          ${distance === 0
            ? msg('On the tag exactly')
            : distance === 1
              ? msg(str`${distance} commit`)
              : msg(str`${distance} commits`)}
        </span>

        <span class="field-label">${msg('Commit')}</span>
        <span class="field-value mono">
          ${result.commitHash ?? '—'}
          ${result.commitHash
            ? html`
                <button
                  class="copy-btn icon-only"
                  title=${msg('Copy commit hash')}
                  @click=${() => void this.copy(result.commitHash as string, msg('Commit hash'))}
                >
                  ${this.copyIcon()}
                </button>
              `
            : nothing}
        </span>

        ${result.isDirty
          ? html`
              <span class="field-label">${msg('Working tree')}</span>
              <span class="field-value">${msg('Has uncommitted changes')}</span>
            `
          : nothing}
      </div>
    `;
  }

  private renderNoTags() {
    return html`
      <div class="empty-state">
        <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
          <path d="M20.59 13.41l-7.17 7.17a2 2 0 01-2.83 0L2 12V2h10l8.59 8.59a2 2 0 010 2.82z"></path>
          <line x1="7" y1="7" x2="7.01" y2="7"></line>
        </svg>
        <span class="empty-title">${msg('No tags reachable from this commit')}</span>
        <span class="empty-text">
          ${msg('Describe names a commit after the most recent tag below it in history. Nothing on or before this commit is tagged yet.')}
        </span>
        ${!this.includeLightweight
          ? html`
              <span class="empty-hint">
                ${msg('Only annotated tags are matched — turn on “Include lightweight tags” to match those too.')}
              </span>
            `
          : nothing}
        <button class="btn btn-secondary" @click=${this.handleCreateTag}>${msg('Create a tag here')}</button>
      </div>
    `;
  }

  private copyIcon() {
    return html`
      <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor">
        <path d="M0 6.75C0 5.784.784 5 1.75 5h1.5a.75.75 0 010 1.5h-1.5a.25.25 0 00-.25.25v7.5c0 .138.112.25.25.25h7.5a.25.25 0 00.25-.25v-1.5a.75.75 0 011.5 0v1.5A1.75 1.75 0 019.25 16h-7.5A1.75 1.75 0 010 14.25v-7.5z"/>
        <path d="M5 1.75C5 .784 5.784 0 6.75 0h7.5C15.216 0 16 .784 16 1.75v7.5A1.75 1.75 0 0114.25 11h-7.5A1.75 1.75 0 015 9.25v-7.5zm1.75-.25a.25.25 0 00-.25.25v7.5c0 .138.112.25.25.25h7.5a.25.25 0 00.25-.25v-7.5a.25.25 0 00-.25-.25h-7.5z"/>
      </svg>
    `;
  }

  render() {
    return html`
      <ui-modal modalTitle=${msg('Describe Commit')} @close=${() => { this.markClosed(); }}>
        <div class="body">
          ${this.renderTargetHeader()}

          <label class="option">
            <input
              type="checkbox"
              .checked=${this.includeLightweight}
              ?disabled=${this.isLoading}
              @change=${this.handleLightweightToggle}
            />
            ${msg('Include lightweight tags')}
          </label>

          ${this.isLoading
            ? html`
                <div class="loading">
                  <div class="spinner"></div>
                  ${msg('Describing commit…')}
                </div>
              `
            : nothing}

          ${!this.isLoading && this.error
            ? html`
                <div class="error-message">${this.error}</div>
                <button class="btn btn-secondary" @click=${() => void this.runDescribe()}>${msg('Try again')}</button>
              `
            : nothing}

          ${!this.isLoading && this.noTags ? this.renderNoTags() : nothing}

          ${!this.isLoading && this.result ? this.renderResult(this.result) : nothing}
        </div>

        <div slot="footer" class="footer-actions">
          <button class="btn btn-secondary" @click=${this.close}>${msg('Close')}</button>
        </div>
      </ui-modal>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ui-describe-dialog': UiDescribeDialog;
  }
}
