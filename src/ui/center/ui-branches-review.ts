/**
 * ui-branches-review — the center-pane Branches Review mode (§12 wrap-up).
 *
 * A persistent branch-comparison review surface: pick a base and a compare
 * branch, see how they relate (ahead/behind, the commits unique to each side,
 * the changed files). It reuses the shared `getBranches` / `compareBranches`
 * services — the same logic the Compare Branches dialog runs — but lives in the
 * center pane instead of a modal, so the comparison is a standing review
 * surface rather than a one-shot dialog.
 *
 * On mount (and on a repository switch) it loads the branch list, defaults
 * base = HEAD and compare = the first other branch, and auto-compares once so
 * the mode opens straight onto a meaningful review. Changing a ref clears the
 * result; the Compare button re-runs it. A commit row dispatches the shell's
 * composed `show-commit` contract, so it routes into the graph like every other
 * commit drill-down.
 *
 * Read-only: comparison mutates nothing, so there is no ref lock and no
 * `*-changed` event. The Compare Branches dialog stays the quick/palette entry;
 * this is the separate persistent surface (no dialog changes, per the design).
 */

import { LitElement, html, css, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { localized, msg, str } from '@lit/localize';
import { sharedStyles } from '../../styles/shared-styles.ts';
import * as gitService from '../../services/git.service.ts';
import type { BranchComparison, CompareCommit, ChangedFile } from '../../services/git.service.ts';
import type { Branch } from '../../types/git.types.ts';

@customElement('ui-branches-review')
@localized()
export class UiBranchesReview extends LitElement {
  static styles = [
    sharedStyles,
    css`
      :host {
        display: block;
        height: 100%;
        overflow: hidden;
      }

      .review {
        display: flex;
        flex-direction: column;
        gap: var(--spacing-md);
        height: 100%;
        padding: var(--spacing-md);
        box-sizing: border-box;
        overflow-y: auto;
      }

      .controls {
        display: flex;
        align-items: flex-end;
        gap: var(--spacing-md);
        flex: none;
      }

      .field {
        display: flex;
        flex: 1;
        min-width: 0;
        flex-direction: column;
        gap: var(--spacing-xs);
      }

      .field label {
        font-size: var(--font-size-xs);
        font-weight: var(--font-weight-medium);
        color: var(--text-2);
      }

      .field select {
        padding: 7px 10px;
        border: 1px solid var(--border);
        border-radius: 7px;
        background: var(--bg-input);
        font-family: inherit;
        color: var(--text);
        font-size: 13px;
      }

      .field select:disabled {
        background: var(--bg-tertiary);
        cursor: not-allowed;
      }

      .swap-btn {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 34px;
        height: 34px;
        flex: none;
        border: 1px solid var(--border);
        border-radius: var(--radius-md);
        background: var(--bg);
        color: var(--text-2);
        cursor: pointer;
      }

      .swap-btn:hover:not(:disabled) {
        background: var(--bg-hover);
        color: var(--text);
      }

      .swap-btn:disabled {
        opacity: 0.5;
        cursor: not-allowed;
      }

      .swap-btn svg {
        width: 16px;
        height: 16px;
      }

      .compare-btn {
        flex: none;
        padding: 8px 16px;
        border: 1px solid var(--accent);
        border-radius: var(--radius-md);
        background: var(--accent);
        color: #fff;
        font-size: var(--font-size-sm);
        font-weight: var(--font-weight-medium);
        cursor: pointer;
      }

      .compare-btn:hover:not(:disabled) {
        filter: brightness(1.08);
      }

      .compare-btn:disabled {
        opacity: 0.5;
        cursor: not-allowed;
      }

      .error-message {
        flex: none;
        padding: var(--spacing-sm) var(--spacing-md);
        background: var(--red-bg);
        border: 1px solid var(--red);
        border-radius: var(--radius-md);
        color: var(--red);
        font-size: var(--font-size-sm);
      }

      .status {
        display: flex;
        align-items: center;
        justify-content: center;
        padding: var(--spacing-xl);
        color: var(--text-3);
        font-size: var(--font-size-sm);
        text-align: center;
      }

      .summary {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--spacing-lg);
        flex: none;
        padding: var(--spacing-md);
        border: 1px solid var(--border);
        border-radius: var(--radius-md);
        background: var(--bg-tertiary);
      }

      .stat {
        display: flex;
        flex-direction: column;
        gap: 2px;
      }

      .stat-label {
        font-size: var(--font-size-xs);
        color: var(--text-3);
      }

      .stat-value {
        font-size: var(--font-size-sm);
        font-weight: var(--font-weight-semibold);
        color: var(--text);
        font-family: var(--font-family-mono);
      }

      .additions {
        color: var(--green);
      }

      .deletions {
        color: var(--red);
      }

      .section-title {
        flex: none;
        font-size: var(--font-size-sm);
        font-weight: var(--font-weight-semibold);
        color: var(--text);
      }

      .list {
        display: flex;
        flex-direction: column;
        flex: none;
        border: 1px solid var(--border);
        border-radius: var(--radius-md);
        overflow: hidden;
      }

      .row {
        display: flex;
        align-items: center;
        gap: var(--spacing-sm);
        width: 100%;
        padding: var(--spacing-xs) var(--spacing-sm);
        border: none;
        border-bottom: 1px solid var(--border);
        background: transparent;
        color: var(--text);
        font-size: var(--font-size-xs);
        text-align: left;
      }

      .list > :last-child {
        border-bottom: none;
      }

      button.row {
        cursor: pointer;
        font-family: inherit;
      }

      button.row:hover {
        background: var(--bg-hover);
      }

      .oid {
        font-family: var(--font-family-mono);
        color: var(--accent);
        flex: none;
      }

      .row-text {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .row-meta {
        flex: none;
        color: var(--text-3);
        font-family: var(--font-family-mono);
      }

      .file-status {
        flex: none;
        width: 18px;
        text-align: center;
        font-family: var(--font-family-mono);
        font-weight: var(--font-weight-semibold);
        color: var(--text-2);
      }
    `,
  ];

  @property({ type: String }) repositoryPath = '';

  @state() private branches: Branch[] = [];
  @state() private baseRef = '';
  @state() private compareRef = '';
  @state() private loadingBranches = false;
  @state() private comparing = false;
  @state() private error = '';
  @state() private comparison: BranchComparison | null = null;

  /** The repository this instance has requested a branch load for (stale guard). */
  private requestedFor = '';
  /** Monotonic compare token; a result only lands if it is still current. */
  private compareGeneration = 0;

  firstUpdated(): void {
    this.maybeLoad();
  }

  updated(changed: Map<string, unknown>): void {
    // A repository switch (tab change) while this mode stays mounted. The
    // requestedFor guard collapses this and the firstUpdated call into one load.
    if (changed.has('repositoryPath')) {
      this.maybeLoad();
    }
  }

  /**
   * Load the branch list for the current repository, at most once per repo
   * path. Called from firstUpdated (initial mount) and updated (a repository
   * switch); a fresh repo resets the prior state before reloading.
   */
  private maybeLoad(): void {
    const repoPath = this.repositoryPath;
    if (!repoPath || repoPath === this.requestedFor) return;
    this.requestedFor = repoPath;
    this.branches = [];
    this.comparison = null;
    this.baseRef = '';
    this.compareRef = '';
    this.error = '';
    void this.loadBranches(repoPath);
  }

  private async loadBranches(repoPath: string): Promise<void> {
    this.loadingBranches = true;
    this.error = '';

    try {
      const result = await gitService.getBranches(repoPath);
      if (this.repositoryPath !== repoPath || this.requestedFor !== repoPath) return;
      if (result.success && result.data) {
        this.branches = result.data;
        const head = result.data.find((b) => b.isHead);
        // Same defaults as the Compare Branches dialog: base is the branch the
        // user is on ("how does that branch relate to mine"), compare is the
        // first other branch.
        if (!this.baseRef) {
          this.baseRef = head?.name ?? result.data[0]?.name ?? '';
        }
        if (!this.compareRef) {
          this.compareRef =
            result.data.find((b) => b.name !== this.baseRef)?.name ?? this.baseRef;
        }
        // Open straight onto a review: auto-compare once if the defaults
        // resolved to two different branches. Deliberately NOT gated on
        // canCompare — loadingBranches is still true here (it only clears in
        // the finally below) and runCompare does not need it false.
        if (
          this.baseRef &&
          this.compareRef &&
          this.baseRef !== this.compareRef &&
          !this.comparison
        ) {
          void this.runCompare();
        }
      } else {
        this.error = result.error?.message ?? msg('Failed to load branches');
      }
    } catch (err) {
      if (this.repositoryPath !== repoPath || this.requestedFor !== repoPath) return;
      this.error = err instanceof Error ? err.message : msg('Failed to load branches');
    } finally {
      if (this.repositoryPath === repoPath && this.requestedFor === repoPath) {
        this.loadingBranches = false;
      }
    }
  }

  private get canCompare(): boolean {
    return (
      !!this.baseRef &&
      !!this.compareRef &&
      this.baseRef !== this.compareRef &&
      !this.comparing &&
      !this.loadingBranches
    );
  }

  private async runCompare(): Promise<void> {
    if (this.comparing || !this.baseRef || !this.compareRef) return;
    const repoPath = this.repositoryPath;
    const generation = ++this.compareGeneration;
    this.comparing = true;
    this.error = '';
    this.comparison = null;

    try {
      const result = await gitService.compareBranches(repoPath, this.baseRef, this.compareRef, {
        includeCommits: true,
        includeFiles: true,
      });
      if (generation !== this.compareGeneration) return;
      if (result.success && result.data) {
        this.comparison = result.data;
      } else {
        this.error = result.error?.message ?? msg('Failed to compare refs');
      }
    } catch (err) {
      if (generation !== this.compareGeneration) return;
      this.error = err instanceof Error ? err.message : msg('Failed to compare refs');
    } finally {
      if (generation === this.compareGeneration) this.comparing = false;
    }
  }

  private handleBaseChange(e: Event): void {
    this.baseRef = (e.target as HTMLSelectElement).value;
    // The shown result belongs to the previous pair; leaving it up under a new
    // selection would read as a comparison of refs that were never compared.
    this.comparison = null;
    this.error = '';
  }

  private handleCompareChange(e: Event): void {
    this.compareRef = (e.target as HTMLSelectElement).value;
    this.comparison = null;
    this.error = '';
  }

  private handleSwap(): void {
    if (this.comparing) return;
    const base = this.baseRef;
    this.baseRef = this.compareRef;
    this.compareRef = base;
    this.comparison = null;
    this.error = '';
  }

  /** Reveal a commit in the graph. The shell's top-level `show-commit` listener
   *  owns the routing (and reports its own miss cases), so this only emits. */
  private handleShowCommit(oid: string): void {
    this.dispatchEvent(
      new CustomEvent('show-commit', {
        detail: { oid, repositoryPath: this.repositoryPath },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private renderCommitRow(commit: CompareCommit) {
    return html`
      <button
        class="row"
        type="button"
        title=${msg(str`Show ${commit.shortOid} in graph`)}
        @click=${() => this.handleShowCommit(commit.oid)}
      >
        <span class="oid">${commit.shortOid}</span>
        <span class="row-text">${commit.message.split('\n')[0]}</span>
        <span class="row-meta">${commit.authorName}</span>
      </button>
    `;
  }

  private renderFileRow(file: ChangedFile) {
    return html`
      <div class="row">
        <span class="file-status" title=${file.status}>${file.status.charAt(0).toUpperCase()}</span>
        <span class="row-text" title=${file.path}>
          ${file.oldPath && file.oldPath !== file.path ? `${file.oldPath} → ${file.path}` : file.path}
        </span>
        <span class="row-meta additions">+${file.additions}</span>
        <span class="row-meta deletions">-${file.deletions}</span>
      </div>
    `;
  }

  private renderResult() {
    const c = this.comparison;
    if (!c) return nothing;

    const commitsAhead = c.commitsAhead ?? [];
    const commitsBehind = c.commitsBehind ?? [];
    const files = c.filesChanged ?? [];
    const identical = c.ahead === 0 && c.behind === 0 && files.length === 0;

    return html`
      <div class="summary" data-testid="comparison-summary">
        <div class="stat">
          <span class="stat-label">${msg('Ahead')}</span>
          <span class="stat-value">${c.ahead}</span>
        </div>
        <div class="stat">
          <span class="stat-label">${msg('Behind')}</span>
          <span class="stat-value">${c.behind}</span>
        </div>
        <div class="stat">
          <span class="stat-label">${msg('Merge base')}</span>
          <span class="stat-value">${c.mergeBase.slice(0, 7)}</span>
        </div>
        <div class="stat">
          <span class="stat-label">${msg('Files changed')}</span>
          <span class="stat-value">${files.length}</span>
        </div>
        <div class="stat">
          <span class="stat-label">${msg('Lines')}</span>
          <span class="stat-value">
            <span class="additions">+${c.totalAdditions}</span>
            <span class="deletions">-${c.totalDeletions}</span>
          </span>
        </div>
      </div>

      ${identical
        ? html`<div class="status" data-testid="identical">
            ${msg(str`${c.compareRef} and ${c.baseRef} point at the same content — nothing to compare.`)}
          </div>`
        : nothing}

      ${commitsAhead.length > 0
        ? html`
            <div class="section-title">
              ${commitsAhead.length === 1
                ? msg(str`${commitsAhead.length} commit only on ${c.compareRef}`)
                : msg(str`${commitsAhead.length} commits only on ${c.compareRef}`)}
            </div>
            <div class="list" data-testid="commits-ahead">
              ${commitsAhead.map((commit) => this.renderCommitRow(commit))}
            </div>
          `
        : nothing}

      ${commitsBehind.length > 0
        ? html`
            <div class="section-title">
              ${commitsBehind.length === 1
                ? msg(str`${commitsBehind.length} commit only on ${c.baseRef}`)
                : msg(str`${commitsBehind.length} commits only on ${c.baseRef}`)}
            </div>
            <div class="list" data-testid="commits-behind">
              ${commitsBehind.map((commit) => this.renderCommitRow(commit))}
            </div>
          `
        : nothing}

      ${files.length > 0
        ? html`
            <div class="section-title">${msg('Changed files')}</div>
            <div class="list" data-testid="files-changed">
              ${files.map((file) => this.renderFileRow(file))}
            </div>
          `
        : nothing}
    `;
  }

  render() {
    const options = this.branches;
    return html`
      <div class="review">
        <div class="controls">
          <div class="field">
            <label for="branches-review-base">${msg('Base')}</label>
            <select
              id="branches-review-base"
              data-testid="base-select"
              @change=${this.handleBaseChange}
              ?disabled=${this.loadingBranches}
            >
              ${options.map(
                (b) => html`<option value=${b.name} ?selected=${b.name === this.baseRef}>${b.name}</option>`,
              )}
            </select>
          </div>
          <button
            class="swap-btn"
            type="button"
            data-testid="swap-btn"
            title=${msg('Swap base and compare')}
            aria-label=${msg('Swap base and compare')}
            @click=${this.handleSwap}
            ?disabled=${this.comparing || !this.baseRef || !this.compareRef}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
              <path d="M7 16l-4-4 4-4"></path>
              <path d="M3 12h18"></path>
              <path d="M17 8l4 4-4 4"></path>
            </svg>
          </button>
          <div class="field">
            <label for="branches-review-compare">${msg('Compare')}</label>
            <select
              id="branches-review-compare"
              data-testid="compare-select"
              @change=${this.handleCompareChange}
              ?disabled=${this.loadingBranches}
            >
              ${options.map(
                (b) => html`<option value=${b.name} ?selected=${b.name === this.compareRef}>${b.name}</option>`,
              )}
            </select>
          </div>
          <button
            class="compare-btn"
            type="button"
            data-testid="compare-btn"
            @click=${() => void this.runCompare()}
            ?disabled=${!this.canCompare}
          >
            ${this.comparing ? msg('Comparing…') : msg('Compare')}
          </button>
        </div>

        ${this.error ? html`<div class="error-message" data-testid="review-error">${this.error}</div>` : nothing}

        ${this.loadingBranches && options.length === 0
          ? html`<div class="status">${msg('Loading branches…')}</div>`
          : nothing}
        ${!this.loadingBranches && options.length === 0 && !this.error
          ? html`<div class="status">${msg('No branches to compare.')}</div>`
          : nothing}

        ${this.renderResult()}
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ui-branches-review': UiBranchesReview;
  }
}