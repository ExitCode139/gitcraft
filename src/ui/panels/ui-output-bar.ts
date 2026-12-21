/**
 * Output bar (P1-S1 Task 6) — the persistent slim strip above the status bar.
 *
 * The expanded output panel stays the dialogStore-gated container; this bar
 * is its always-visible summary: one line with the latest repo-filtered
 * command, its success/failure dot, the entry count and an expand arrow.
 * Clicking emits 'toggle' — the shell flips the SAME 'outputPanel' flag the
 * command palette uses, so both surfaces stay in sync and the repo-scoped
 * sweep keeps working untouched.
 *
 * Design deviation recorded in the S1 plan: the design doc asked to move
 * outputPanel OUT of dialogStore into a persistent container. What ships
 * instead is a persistent BAR with the flag demoted to an "expanded" switch:
 * the flag carries the repo-scoped sweep (last-tab close must not let the
 * panel spring open over the next repo) and the palette wiring; re-implementing
 * the sweep elsewhere costs more than it saves. The "always there" intent is
 * met by the bar.
 */

import { LitElement, html, css } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { localized, msg } from '@lit/localize';
import { sharedStyles } from '../../styles/shared-styles.ts';
import {
  type OutputLogEntry,
  getLogEntries,
  subscribeOutputLog,
} from '../../services/output-log.service.ts';

/** Same honesty mark the expanded panel uses for derived command lines. */
const SYNTHESIZED_MARK = '≈';

@customElement('ui-output-bar')
@localized()
export class UiOutputBar extends LitElement {
  static styles = [
    sharedStyles,
    css`
      :host {
        display: block;
        flex-shrink: 0;
      }

      .bar {
        display: flex;
        align-items: center;
        gap: var(--spacing-sm, 8px);
        height: 28px;
        padding: 0 var(--spacing-md, 12px);
        background: var(--bg-tertiary);
        border-top: 1px solid var(--border);
        font-size: var(--font-size-xs);
        color: var(--text-2);
        cursor: pointer;
        user-select: none;
      }

      .bar:hover {
        background: var(--bg-hover);
      }

      .bar-dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        flex-shrink: 0;
      }

      .bar-dot.success {
        background: var(--green, #34a853);
      }

      .bar-dot.failure {
        background: var(--red, #ea4335);
      }

      .bar-command {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-family: var(--font-family-mono);
        color: var(--text);
      }

      .bar-count {
        flex-shrink: 0;
        color: var(--text-3);
      }

      .bar-arrow {
        flex-shrink: 0;
        display: flex;
        align-items: center;
        color: var(--text-3);
      }

      .bar-arrow svg {
        width: 12px;
        height: 12px;
      }

      .bar-placeholder {
        color: var(--text-3);
      }
    `,
  ];

  /** Scope the summary to one repository (same filter as ui-output-panel). */
  @property() repositoryPath = '';

  @state() private entries: ReadonlyArray<OutputLogEntry> = [];

  private unsubscribeLog: (() => void) | null = null;

  connectedCallback(): void {
    super.connectedCallback();
    this.entries = getLogEntries();
    this.unsubscribeLog = subscribeOutputLog(this.handleLogUpdate);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsubscribeLog?.();
    this.unsubscribeLog = null;
  }

  private handleLogUpdate = (): void => {
    this.entries = [...getLogEntries()];
  };

  /** Entries for this repo plus repo-independent ones — newest first. */
  private get filtered(): ReadonlyArray<OutputLogEntry> {
    if (!this.repositoryPath) return this.entries;
    return this.entries.filter(
      (e) => !e.repoPath || e.repoPath === this.repositoryPath
    );
  }

  render() {
    const filtered = this.filtered;
    const latest = filtered[0];

    if (!latest) {
      return html`
        <div
          class="bar"
          role="button"
          tabindex="0"
          title=${msg('Output')}
          @click=${this.handleToggle}
          @keydown=${(e: KeyboardEvent) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              this.handleToggle();
            }
          }}
        >
          <span class="bar-placeholder">${msg('Output')}</span>
          <span class="bar-arrow" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <polyline points="18 15 12 9 6 15"></polyline>
            </svg>
          </span>
        </div>
      `;
    }

    const commandLine = latest.gitCommand ?? latest.command;
    return html`
      <div
        class="bar"
        role="button"
        tabindex="0"
        title=${msg('Toggle Output Panel')}
        @click=${this.handleToggle}
        @keydown=${(e: KeyboardEvent) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            this.handleToggle();
          }
        }}
      >
        <span
          class="bar-dot ${latest.success ? 'success' : 'failure'}"
          aria-label=${latest.success ? msg('succeeded') : msg('failed')}
        ></span>
        <span class="bar-command"
          >${latest.synthesized ? SYNTHESIZED_MARK : ''}${commandLine}</span
        >
        <span class="bar-count">${filtered.length}</span>
        <span class="bar-arrow" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <polyline points="18 15 12 9 6 15"></polyline>
          </svg>
        </span>
      </div>
    `;
  }

  private handleToggle(): void {
    this.dispatchEvent(
      new CustomEvent('toggle', { bubbles: true, composed: true })
    );
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ui-output-bar': UiOutputBar;
  }
}