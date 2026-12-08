/**
 * gn-submodule-list — the Submodules group (P1-S2).
 *
 * Conditional group: it only exists in the sidebar when the repository
 * actually has submodules. The component owns the data load and reports the
 * count upward via `submodule-count-changed` so the host can hide the whole
 * group when the count is 0 (single-template-position rule — the host keeps
 * one template and toggles visibility, never remounts).
 *
 * Row interaction maps to the existing gn-submodule-dialog through the
 * `manage-submodules` event; no new git capabilities, no Rust changes.
 */
import { LitElement, html, css } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { sharedStyles } from '../../styles/shared-styles.ts';
import * as gitService from '../../services/git.service.ts';
// The service's own Submodule shape (headOid/branch/initialized) — the one
// get_submodules actually returns; the git.types variant is a UI convenience
// type with a different field set.
import type { Submodule } from '../../services/git/remotes.ts';

@customElement('gn-submodule-list')
export class GnSubmoduleList extends LitElement {
  static override styles = [
    sharedStyles,
    css`
      :host {
        display: block;
      }
      .submodule-row {
        display: flex;
        align-items: center;
        gap: var(--spacing-xs, 4px);
        padding: 4px var(--spacing-sm, 8px);
        font-size: var(--font-size-sm, 12px);
        cursor: pointer;
        user-select: none;
      }
      .submodule-row:hover {
        background: var(--color-surface-hover, rgba(255, 255, 255, 0.06));
      }
      .submodule-name {
        flex: 1;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .badge {
        flex: none;
        font-size: 10px;
        padding: 0 5px;
        border-radius: 3px;
        background: var(--color-surface-hover, rgba(255, 255, 255, 0.12));
        color: var(--color-text-secondary);
        text-transform: capitalize;
      }
      .badge.dirty,
      .badge.modified {
        background: var(--color-warning, #a80);
        color: #fff;
      }
      .badge.uninitialized {
        background: var(--color-surface-hover, rgba(255, 255, 255, 0.12));
      }
      .empty-hint {
        padding: var(--spacing-sm, 8px);
        font-size: var(--font-size-sm, 12px);
        color: var(--color-text-muted, #888);
      }
    `,
  ];

  @property({ attribute: 'repository-path' })
  repositoryPath: string | null = null;

  @state() private submodules: Submodule[] = [];

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
  }

  override willUpdate(changed: Map<string, unknown>): void {
    if (changed.has('repositoryPath') && this.repositoryPath) {
      void this.load();
    }
  }

  /**
   * Loads the submodule list and reports the count upward. Failures report
   * count=0 like an empty list does — the group hides either way, which is
   * the safe state for a group whose data could not be read.
   */
  async load(): Promise<void> {
    if (!this.repositoryPath) return;
    const result = await gitService.getSubmodules(this.repositoryPath);
    this.submodules = result.success ? (result.data ?? []) : [];
    this.dispatchEvent(
      new CustomEvent('submodule-count-changed', {
        detail: { count: this.submodules.length },
        bubbles: true,
        composed: true,
      })
    );
  }

  private handleRowClick(): void {
    this.dispatchEvent(
      new CustomEvent('manage-submodules', {
        bubbles: true,
        composed: true,
      })
    );
  }

  override render() {
    if (this.submodules.length === 0) {
      return html`<div class="empty-hint">No submodules</div>`;
    }
    return html`
      ${this.submodules.map(
        (sub) => html`
          <div class="submodule-row" @click=${this.handleRowClick}>
            <span class="submodule-name">${sub.name}</span>
            <span class="badge ${sub.status}">${sub.status}</span>
          </div>
        `
      )}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'gn-submodule-list': GnSubmoduleList;
  }
}