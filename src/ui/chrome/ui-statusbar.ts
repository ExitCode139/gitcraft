/**
 * Tower statusbar (Tower UI rewrite, Task 3).
 *
 * Replaces the shell's inline footer.status-bar. Anatomy and styling are 1:1
 * with the approved prototype's #statusbar
 * (docs/prototypes/2026-12-13-tower-replica.html): a 25px footer carrying the
 * branch first (.s-branch), the ahead/behind counts, the uncommitted count,
 * then a spacer and the repository path.
 */
import { LitElement, html, css, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { localized, msg, str } from '@lit/localize';
import { sharedStyles } from '../../styles/shared-styles.ts';

@customElement('ui-statusbar')
@localized()
export class UiStatusbar extends LitElement {
  static styles = [sharedStyles, css`
    :host {
      display: block;
      flex-shrink: 0;
    }

    .statusbar {
      display: flex;
      align-items: center;
      gap: 12px;
      height: 25px;
      padding: 0 12px;
      font-size: 11.5px;
      color: var(--text-3);
      background: var(--bg-toolbar);
      border-top: 1px solid var(--border);
    }

    .s-branch {
      display: flex;
      align-items: center;
      gap: 5px;
      color: var(--text-2);
    }

    .spacer {
      flex: 1;
    }

    .s-path {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .s-counts {
      display: flex;
      align-items: center;
      gap: 4px;
    }
  `];

  /** The active repository's folder; empty renders nothing but the bar. */
  @property() repositoryPath = '';

  /** The active branch, or null for a detached/unborn HEAD. */
  @property() headRef: string | null = null;

  /** Uncommitted (staged + unstaged) entries in the working tree. */
  @property({ type: Number }) dirtyCount = 0;

  @property({ type: Number }) aheadCount = 0;

  @property({ type: Number }) behindCount = 0;

  render() {
    const ab = this.aheadCount > 0 || this.behindCount > 0;
    return html`
      <footer class="statusbar">
        <span class="s-branch" title=${msg('Current branch')}>
          <svg
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            aria-hidden="true"
          >
            <line x1="6" y1="3" x2="6" y2="15"></line>
            <circle cx="18" cy="6" r="3"></circle>
            <circle cx="6" cy="18" r="3"></circle>
            <path d="M18 9a9 9 0 0 1-9 9"></path>
          </svg>
          ${this.headRef ?? 'HEAD'}
        </span>
        ${ab
          ? html`<span class="s-counts" title=${msg('Divergence from upstream')}>
              ${this.aheadCount > 0
                ? html`<span class="s-ahead">↑${this.aheadCount}</span>`
                : nothing}
              ${this.behindCount > 0
                ? html`<span class="s-behind">↓${this.behindCount}</span>`
                : nothing}
            </span>`
          : nothing}
        ${this.dirtyCount > 0
          ? html`<span class="s-counts" title=${msg('Uncommitted changes')}
              >${msg(str`${this.dirtyCount} uncommitted`)}</span
            >`
          : nothing}
        <span class="spacer"></span>
        <span class="s-path" title=${this.repositoryPath}>${this.repositoryPath}</span>
      </footer>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ui-statusbar': UiStatusbar;
  }
}
