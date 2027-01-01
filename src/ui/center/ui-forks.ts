/**
 * ui-forks — the center-pane Forks mode (bulk fork sync, 2026-12-19).
 *
 * The account-level surface for "which of my GitHub forks are behind their
 * parents, and bring them up to date": listing the forks the authenticated
 * account owns, resolving each one's behind/ahead status against its parent,
 * and syncing them one at a time or all-behind-in-one-click through GitHub's
 * server-side `merge-upstream` (the web "Sync fork" endpoint). Nothing is
 * cloned, so every fork is syncable whether or not it exists on disk.
 *
 * A 409 from the sync endpoint (the fork branch diverged and conflicts) is a
 * first-class row state: GitCraft stops short of force-overwriting and offers
 * "Resolve on GitHub" instead. Status refresh runs with a small bounded pool
 * and resolves rows one at a time so the list fills in progressively; the sync
 * batch is strictly sequential and never aborts on one fork's failure.
 *
 * This mode needs no repository (it is account-level), but like every other
 * center mode it is reached from the sidebar's Workspace block and mounted by
 * the shell's center-mode-pane, so it inherits the "a repository is open"
 * precondition the sidebar itself has.
 */

import { LitElement, html, css, nothing } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { localized, msg, str } from '@lit/localize';
import { sharedStyles } from '../../styles/shared-styles.ts';
import { openExternalUrl } from '../../utils/external-link.ts';
import * as forkService from '../../services/fork.service.ts';
import type { ForkRow, SyncAllProgress, SyncAllSummary } from '../../services/fork.service.ts';

@customElement('ui-forks')
@localized()
export class UiForks extends LitElement {
  static styles = [
    sharedStyles,
    css`
      :host {
        display: block;
        height: 100%;
        overflow: hidden;
      }

      .forks {
        display: flex;
        flex-direction: column;
        gap: var(--spacing-md);
        height: 100%;
        padding: var(--spacing-md);
        box-sizing: border-box;
        overflow-y: auto;
      }

      .header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--spacing-md);
        flex: none;
      }

      .header-text {
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
      }

      .title {
        font-size: 15px;
        font-weight: var(--font-weight-semibold, 600);
        color: var(--text);
      }

      .subtitle {
        font-size: var(--font-size-xs);
        color: var(--text-2);
      }

      .header-actions {
        display: flex;
        align-items: center;
        gap: var(--spacing-sm, 8px);
        flex: none;
      }

      .progress,
      .summary {
        font-size: var(--font-size-xs);
        color: var(--text-2);
        white-space: nowrap;
      }

      .header button {
        padding: 7px 14px;
        border: 1px solid var(--border);
        border-radius: var(--radius-md);
        background: var(--bg);
        color: var(--text);
        font-family: inherit;
        font-size: 13px;
        cursor: pointer;
        white-space: nowrap;
      }

      .header button:hover:not(:disabled) {
        background: var(--bg-hover);
      }

      .header button:disabled {
        opacity: 0.5;
        cursor: not-allowed;
      }

      .header .primary {
        border-color: var(--accent);
        color: var(--accent);
      }

      .list {
        display: flex;
        flex-direction: column;
        gap: var(--spacing-xs, 4px);
        flex: none;
      }

      .row {
        display: flex;
        align-items: center;
        gap: var(--spacing-md);
        padding: 9px 12px;
        border: 1px solid var(--border);
        border-radius: var(--radius-md);
        background: var(--bg);
      }

      .row-main {
        display: flex;
        align-items: baseline;
        gap: var(--spacing-sm, 8px);
        min-width: 0;
        flex: 1;
      }

      .fork-name {
        padding: 0;
        border: none;
        background: none;
        color: var(--accent);
        font-family: inherit;
        font-size: 13px;
        font-weight: var(--font-weight-medium, 500);
        cursor: pointer;
        text-align: left;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .fork-name:hover {
        text-decoration: underline;
      }

      .parent {
        font-size: var(--font-size-xs);
        color: var(--text-2);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .status {
        flex: none;
        font-size: var(--font-size-xs);
        color: var(--text-2);
        white-space: nowrap;
      }

      .status.behind {
        color: var(--warning, #b58105);
        font-weight: var(--font-weight-medium, 500);
      }

      .status.error {
        color: var(--danger, #c0392b);
      }

      .row-actions {
        display: flex;
        align-items: center;
        gap: var(--spacing-sm, 8px);
        flex: none;
      }

      .row-actions .sync,
      .row-actions .resolve {
        padding: 5px 12px;
        border: 1px solid var(--border);
        border-radius: var(--radius-md);
        background: var(--bg);
        color: var(--text);
        font-family: inherit;
        font-size: 12px;
        cursor: pointer;
        white-space: nowrap;
      }

      .row-actions .sync:hover:not(:disabled),
      .row-actions .resolve:hover:not(:disabled) {
        background: var(--bg-hover);
      }

      .row-actions .sync:disabled {
        opacity: 0.5;
        cursor: not-allowed;
      }

      .outcome {
        font-size: var(--font-size-xs);
        white-space: nowrap;
      }

      .outcome.synced {
        color: var(--success, #1e7e34);
      }

      .outcome.error {
        color: var(--danger, #c0392b);
        max-width: 320px;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .syncing-text {
        font-size: var(--font-size-xs);
        color: var(--text-2);
        white-space: nowrap;
      }

      .state {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: var(--spacing-md);
        padding: 48px 24px;
        text-align: center;
        color: var(--text-2);
        font-size: 13px;
      }

      .state .retry,
      .state .connect {
        padding: 7px 14px;
        border: 1px solid var(--border);
        border-radius: var(--radius-md);
        background: var(--bg);
        color: var(--text);
        font-family: inherit;
        font-size: 13px;
        cursor: pointer;
      }

      .more-note {
        font-size: var(--font-size-xs);
        color: var(--text-2);
        flex: none;
      }
    `,
  ];

  @state() private loading = false;
  /** True while the per-fork status pool is resolving after the listing. */
  @state() private statusLoading = false;
  @state() private rows: ForkRow[] = [];
  @state() private hasMore = false;
  @state() private error: string | null = null;
  @state() private notConnected = false;
  @state() private syncing = false;
  @state() private progress: SyncAllProgress | null = null;
  @state() private summary: SyncAllSummary | null = null;

  firstUpdated(): void {
    void this.load();
  }

  /** How many listed forks have incoming parent commits. */
  private get behindCount(): number {
    return this.rows.filter((row) => forkService.forkNeedsSync(row)).length;
  }

  private async load(): Promise<void> {
    if (this.loading) return;
    this.loading = true;
    this.error = null;
    this.notConnected = false;
    this.summary = null;
    this.progress = null;
    try {
      const result = await forkService.listForks();
      if (!result.success) {
        const message = result.error?.message ?? msg('Failed to load forks');
        // The backend's no-credential answer rides the code (the four
        // CredentialNotConfigured emitters); everything else is a real error
        // with its own message. The connect affordance lives in the existing
        // integrations surface — this state only has to say so.
        if (result.error?.code === 'NO_CREDENTIAL') {
          this.notConnected = true;
        } else {
          this.error = message;
        }
        this.rows = [];
        this.hasMore = false;
        return;
      }
      const page = result.data;
      this.rows = (page?.forks ?? []).map((fork) => ({
        fork,
        status: null,
        statusError: null,
        sync: null,
        syncing: false,
      }));
      this.hasMore = page?.hasMore ?? false;
      // Resolve statuses progressively: rows fill in as the pool works.
      this.statusLoading = true;
      this.requestUpdate();
      await forkService.refreshStatuses(this.rows, () => this.requestUpdate());
      this.statusLoading = false;
    } finally {
      this.loading = false;
      this.statusLoading = false;
      this.requestUpdate();
    }
  }

  private async runSyncAll(): Promise<void> {
    if (this.syncing) return;
    const targets = this.rows.filter((row) => forkService.forkNeedsSync(row));
    if (targets.length === 0) return;
    this.syncing = true;
    this.summary = null;
    this.progress = { done: 0, total: targets.length, fork: targets[0].fork };
    try {
      this.summary = await forkService.syncAll(
        this.rows,
        (p) => {
          this.progress = p;
          this.requestUpdate();
        },
        () => this.requestUpdate(),
      );
    } finally {
      this.syncing = false;
      this.progress = null;
      this.requestUpdate();
    }
  }

  private async syncOne(row: ForkRow): Promise<void> {
    if (row.syncing) return;
    const branch = row.fork.defaultBranch;
    if (!branch) {
      forkService.applySyncOutcome(row, {
        state: 'error',
        message: msg('The fork has no default branch to sync.'),
      });
      this.requestUpdate();
      return;
    }
    row.syncing = true;
    this.requestUpdate();
    const outcome = await forkService.syncFork(row.fork, branch);
    forkService.applySyncOutcome(row, outcome);
    this.requestUpdate();
  }

  /** Ask the host to open the GitHub integration dialog so the user can
   *  connect — the same composed contract the PR list's connect button uses. */
  private handleConnect(): void {
    this.dispatchEvent(
      new CustomEvent('open-provider-connection', {
        detail: { provider: 'github' },
        bubbles: true,
        composed: true,
      }),
    );
  }

  /** The row's behind/ahead line, or its status-fetch error. */
  private statusText(row: ForkRow): string {
    if (row.statusError) return row.statusError;
    const s = row.status;
    if (!s) return this.statusLoading ? msg('Checking…') : '—';
    if (s.behindBy === 0 && s.aheadBy === 0) return msg('Up to date');
    if (s.behindBy > 0 && s.aheadBy > 0) {
      return msg(str`Diverged · ${s.aheadBy} ahead, ${s.behindBy} behind`);
    }
    if (s.behindBy > 0) return msg(str`${s.behindBy} behind ${row.fork.parentFullName}`);
    return msg(str`${s.aheadBy} ahead`);
  }

  private statusClass(row: ForkRow): string {
    if (row.statusError) return 'status error';
    const s = row.status;
    if (s && s.behindBy > 0) return 'status behind';
    return 'status';
  }

  render() {
    return html`
      <div class="forks">
        <div class="header">
          <div class="header-text">
            <span class="title">${msg('Forks')}</span>
            <span class="subtitle" data-testid="forks-count">
              ${this.loading
                ? msg('Loading forks…')
                : this.rows.length === 0
                  ? ''
                  : this.behindCount > 0
                    ? msg(str`${this.behindCount} of ${this.rows.length} forks behind`)
                    : msg('All forks up to date')}
            </span>
          </div>
          <div class="header-actions">
            ${this.progress
              ? html`<span class="progress" data-testid="sync-progress">
                  ${msg(str`Syncing ${this.progress.done} of ${this.progress.total} — ${this.progress.fork.fullName}`)}
                </span>`
              : nothing}
            ${this.summary
              ? html`<span class="summary" data-testid="sync-summary">
                  ${msg(str`${this.summary.synced} synced · ${this.summary.upToDate} up to date · ${this.summary.conflicts} conflicts · ${this.summary.errors} errors`)}
                </span>`
              : nothing}
            <button
              class="primary"
              data-testid="sync-all-btn"
              ?disabled=${this.syncing || this.behindCount === 0}
              @click=${() => void this.runSyncAll()}
            >
              ${this.behindCount > 0 ? msg(str`Sync All (${this.behindCount})`) : msg('Sync All')}
            </button>
            <button data-testid="refresh-btn" ?disabled=${this.loading} @click=${() => void this.load()}>
              ${msg('Refresh')}
            </button>
          </div>
        </div>

        ${this.notConnected
          ? html`<div class="state" data-testid="not-connected">
              <span>
                ${msg('GitHub is not connected. Connect your GitHub account to list and sync your forks.')}
              </span>
              <button class="connect" data-testid="connect-github-btn" @click=${this.handleConnect}>
                ${msg('Connect GitHub…')}
              </button>
            </div>`
          : this.error
            ? html`<div class="state" data-testid="forks-error">
                <span>${this.error}</span>
                <button class="retry" data-testid="retry-btn" @click=${() => void this.load()}>
                  ${msg('Retry')}
                </button>
              </div>`
            : this.rows.length === 0 && !this.loading
              ? html`<div class="state" data-testid="empty">
                  ${msg("No forks found — you don't own any forks on GitHub.")}
                </div>`
              : html`
                  <div class="list" data-testid="forks-list">
                    ${this.rows.map((row) => this.renderRow(row))}
                  </div>
                  ${this.hasMore
                    ? html`<span class="more-note" data-testid="more-note">
                        ${msg('The listing walked its page cap — more forks may exist beyond these.')}
                      </span>`
                    : nothing}
                `}
      </div>
    `;
  }

  private renderRow(row: ForkRow) {
    const needsSync = forkService.forkNeedsSync(row);
    return html`
      <div class="row" data-testid="fork-row">
        <div class="row-main">
          <button
            class="fork-name"
            data-testid="fork-name"
            title=${row.fork.htmlUrl}
            @click=${() => void openExternalUrl(row.fork.htmlUrl)}
          >
            ${row.fork.fullName}
          </button>
          <span class="parent">← ${row.fork.parentFullName}</span>
        </div>
        <span class=${this.statusClass(row)} data-testid="fork-status">
          ${this.statusText(row)}
        </span>
        <div class="row-actions">
          ${row.syncing
            ? html`<span class="syncing-text">${msg('Syncing…')}</span>`
            : nothing}
          ${row.sync?.state === 'synced'
            ? html`<span class="outcome synced" data-testid="sync-outcome">${msg('Synced')}</span>`
            : nothing}
          ${row.sync?.state === 'conflict'
            ? html`<button
                class="resolve"
                data-testid="resolve-btn"
                title=${row.sync.message}
                @click=${() => void openExternalUrl(row.fork.htmlUrl)}
              >
                ${msg('Resolve on GitHub')}
              </button>`
            : nothing}
          ${row.sync?.state === 'error'
            ? html`<span
                class="outcome error"
                data-testid="sync-error"
                title=${row.sync.message}
                >${row.sync.message}</span
              >`
            : nothing}
          ${needsSync && !row.syncing
            ? html`<button
                class="sync"
                data-testid="sync-btn"
                @click=${() => void this.syncOne(row)}
              >
                ${msg('Sync')}
              </button>`
            : nothing}
        </div>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ui-forks': UiForks;
  }
}