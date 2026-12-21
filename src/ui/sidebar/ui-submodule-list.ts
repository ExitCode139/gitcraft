/**
 * ui-submodule-list — the sidebar Submodules section body.
 *
 * Lists every submodule of the active repository with its checkout status, and
 * delegates management to the existing Submodules dialog. Unlike the Worktrees
 * section (which exposes direct open/remove actions), submodule operations —
 * init / update / add — carry network-policy guards and multi-step flows that
 * `ui-submodule-dialog` owns and tests; re-implementing any of that here would
 * duplicate guarded logic. So the section's job is visibility (status at a
 * glance, which the dialog hides behind a click) plus a fast entry point: a row
 * click dispatches `manage-submodules`, the event the shell already routes to
 * the dialog.
 *
 * The section itself is hidden entirely when the repo has no submodules — that
 * call lives in the sidebar host (it reads the count to decide whether to
 * render this section at all), because submodules are opt-in per repo and a
 * permanently-empty section in the 250px column is noise.
 *
 * Sidebar guardrails carried from the host:
 * 1. The body stays mounted when the section is collapsed.
 * 2. A repository tab switch rebinds `repositoryPath`; the list clears and
 *    reloads so repo-A submodules never linger onto repo B.
 * 3. Follows the embedded-list refresh convention: reloads on a plain
 *    repository-refresh, ignores the `sidebar-panel` marker and other-repo
 *    refreshes.
 */

import { LitElement, html, css, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { localized, msg, str } from '@lit/localize';
import { sharedStyles } from '../../styles/shared-styles.ts';
import { getSubmodules, type Submodule, type SubmoduleStatus } from '../../services/git.service.ts';

@customElement('ui-submodule-list')
@localized()
export class UiSubmoduleList extends LitElement {
  /** The active repository whose submodules are listed. */
  @property({ attribute: false }) repositoryPath: string | null = null;

  @state() private submodules: Submodule[] = [];
  @state() private loading = false;
  @state() private error = '';

  private readonly handleRepositoryRefresh = (e: Event): void => {
    const detail = (e as CustomEvent<{ repoPath?: string; source?: string }>).detail;
    if (detail?.source === 'sidebar-panel') return;
    if (detail?.repoPath && detail.repoPath !== this.repositoryPath) return;
    void this.loadSubmodules();
  };

  override connectedCallback(): void {
    super.connectedCallback();
    // Registered before the first load: a repository-refresh raised during the
    // initial IPC round trip must not be dropped on the floor.
    window.addEventListener('repository-refresh', this.handleRepositoryRefresh);
    void this.loadSubmodules();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener('repository-refresh', this.handleRepositoryRefresh);
  }

  override updated(changed: Map<string, unknown>): void {
    // A repository tab switch rebinds repositoryPath: clear so no repo-A row
    // flashes onto repo B, then reload.
    if (changed.has('repositoryPath')) {
      this.submodules = [];
      this.error = '';
      void this.loadSubmodules();
    }
  }

  private async loadSubmodules(): Promise<void> {
    const repoPath = this.repositoryPath;
    if (!repoPath) {
      this.submodules = [];
      return;
    }
    this.loading = true;
    try {
      const result = await getSubmodules(repoPath);
      // Guard against a late response from a repo the user already switched
      // away from: only commit the list if the binding still matches.
      if (this.repositoryPath !== repoPath) return;
      if (result.success && result.data) {
        this.submodules = result.data;
        this.error = '';
      } else {
        this.error = result.error?.message || msg('Failed to load submodules');
      }
    } finally {
      this.loading = false;
    }
  }

  /** A row click hands management to the Submodules dialog (the shell routes
   *  `manage-submodules` to it). The dialog is the single guarded surface for
   *  init / update / remove, so nothing is reimplemented here. */
  private handleRowClick(): void {
    this.dispatchEvent(
      new CustomEvent('manage-submodules', {
        detail: { repositoryPath: this.repositoryPath },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private renderStatusChip(status: SubmoduleStatus) {
    if (status === 'current') return nothing;
    const label = status === 'uninitialized' ? msg('not initialized') : status;
    return html`<span class="sm-chip ${status}" title=${msg(str`Submodule status: ${status}`)}>${label}</span>`;
  }

  private renderRow(submodule: Submodule) {
    return html`
      <div
        class="sm-item"
        title=${msg(str`${submodule.path} — manage in the Submodules dialog`)}
        @click=${this.handleRowClick}
      >
        <span class="sm-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M12 2v6"></path>
            <circle cx="12" cy="10" r="2"></circle>
            <path d="M12 12v4a4 4 0 0 0 4 4h2"></path>
            <circle cx="20" cy="20" r="2"></circle>
          </svg>
        </span>
        <span class="sm-info">
          <span class="sm-name">${submodule.name}</span>
          <span class="sm-path">${submodule.path}</span>
        </span>
        ${this.renderStatusChip(submodule.status)}
      </div>
    `;
  }

  static override styles = [
    sharedStyles,
    css`
      :host {
        display: block;
      }

      .sm-list {
        display: flex;
        flex-direction: column;
      }

      .sm-item {
        display: flex;
        align-items: center;
        gap: 6px;
        min-height: 26px;
        padding: 2px 10px;
        cursor: pointer;
        font-size: var(--font-size-sm);
        content-visibility: auto;
        contain-intrinsic-size: auto 26px;
      }

      .sm-item:hover {
        background: var(--color-bg-hover);
      }

      .sm-icon {
        display: inline-flex;
        align-items: center;
        flex-shrink: 0;
        color: var(--color-text-muted);
      }

      .sm-icon svg {
        width: 14px;
        height: 14px;
      }

      .sm-info {
        display: flex;
        flex-direction: column;
        min-width: 0;
        flex: 1;
      }

      .sm-name {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        color: var(--color-text-primary);
      }

      .sm-path {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: var(--font-size-xs);
        color: var(--color-text-muted);
      }

      .sm-chip {
        flex-shrink: 0;
        padding: 1px 6px;
        border-radius: 8px;
        font-size: var(--font-size-xs);
        line-height: 1.4;
        background: var(--color-bg-hover);
        color: var(--color-text-muted);
      }

      .sm-chip.uninitialized {
        background: color-mix(in srgb, var(--color-warning) 18%, transparent);
        color: var(--color-warning);
      }

      .sm-chip.missing {
        background: color-mix(in srgb, var(--color-error) 18%, transparent);
        color: var(--color-error);
      }

      .sm-chip.dirty,
      .sm-chip.modified {
        background: color-mix(in srgb, var(--color-accent) 16%, transparent);
        color: var(--color-accent);
      }

      .empty {
        padding: 6px 10px;
        font-size: var(--font-size-sm);
        color: var(--color-text-muted);
      }

      .error {
        padding: 6px 10px;
        font-size: var(--font-size-sm);
        color: var(--color-error);
      }
    `,
  ];

  protected override render() {
    if (this.error && this.submodules.length === 0) {
      return html`<div class="error">${this.error}</div>`;
    }
    // The host hides the whole section when the repo has no submodules, so an
    // empty list here is a transient state (e.g. mid-reload), not the norm.
    if (this.submodules.length === 0) {
      return html`<div class="empty">${msg('No submodules')}</div>`;
    }
    return html`
      <div class="sm-list">
        ${this.submodules.map((s) => this.renderRow(s))}
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ui-submodule-list': UiSubmoduleList;
  }
}