/**
 * Output Panel Component
 * Displays git command output log with timestamp, command, and collapsible output
 */

import { LitElement, html, css, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { localized, msg, str } from '@lit/localize';
import { sharedStyles, buttonStyles } from '../../styles/shared-styles.ts';
import {
  type OutputLogEntry,
  getLogEntries,
  clearLogEntries,
  subscribeOutputLog,
} from '../../services/output-log.service.ts';
import * as gitService from '../../services/git.service.ts';
import { showToast } from '../../services/notification.service.ts';
import { dialogs } from '../../stores/dialog.store.ts';

// The log store lives in output-log.service.ts (populated by the IPC layer);
// re-export the store API here for existing consumers of this module.
export { logGitCommand, getLogEntries, clearLogEntries } from '../../services/output-log.service.ts';
export type { OutputLogEntry } from '../../services/output-log.service.ts';

function formatTimestamp(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

/** Compact duration: `84ms`, `1.2s`, `1m 05s`. */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
}

/**
 * Marker on a line GitCraft DERIVED rather than executed.
 *
 * Most operations run through libgit2, so no `git` process exists to quote.
 * The panel shows the equivalent command line so the user can see what git was
 * asked to do — but it must never read as though the CLI ran, hence the `≈`
 * and the legend at the foot of the panel.
 */
const SYNTHESIZED_MARK = '≈';

@customElement('ui-output-panel')
@localized()
export class UiOutputPanel extends LitElement {
  static styles = [
    sharedStyles,
    buttonStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        height: 100%;
        overflow: hidden;
      }

      .header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: var(--spacing-xs) var(--spacing-md);
        background: var(--bg-tertiary);
        border-bottom: 1px solid var(--border);
        flex-shrink: 0;
      }

      .header-title {
        font-size: var(--font-size-sm);
        font-weight: var(--font-weight-medium);
        color: var(--text);
      }

      .header-actions {
        display: flex;
        align-items: center;
        gap: var(--spacing-xs);
      }

      .filter-input {
        font-size: var(--font-size-xs);
        padding: 2px 8px;
        border-radius: var(--radius-sm);
        border: 1px solid var(--border);
        background: var(--bg);
        color: var(--text);
        width: 160px;
      }

      .terminal-btn,
      .clear-btn {
        font-size: var(--font-size-xs);
        padding: 2px 8px;
        border-radius: var(--radius-sm);
        color: var(--text-3);
      }

      .terminal-btn:hover,
      .clear-btn:hover {
        background: var(--bg-hover);
        color: var(--text);
      }

      .close-btn {
        font-size: var(--font-size-xs);
        padding: 2px 8px;
        border-radius: var(--radius-sm);
        color: var(--text-3);
      }

      .close-btn:hover {
        background: var(--bg-hover);
        color: var(--text);
      }

      .entries {
        flex: 1;
        overflow-y: auto;
        font-family: var(--font-family-mono);
        font-size: var(--font-size-xs);
      }

      .entry {
        border-bottom: 1px solid var(--border);
      }

      .entry-header {
        display: flex;
        align-items: center;
        gap: var(--spacing-sm);
        padding: var(--spacing-xs) var(--spacing-md);
        cursor: pointer;
      }

      .entry-header:hover {
        background: var(--bg-hover);
      }

      .expand-icon {
        width: 12px;
        height: 12px;
        flex-shrink: 0;
        color: var(--text-3);
        transition: transform var(--transition-fast);
      }

      .expand-icon.expanded {
        transform: rotate(90deg);
      }

      .status-dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        flex-shrink: 0;
      }

      .status-dot.success {
        background: var(--green);
      }

      .status-dot.failure {
        background: var(--red);
      }

      .entry-timestamp {
        color: var(--text-3);
        flex-shrink: 0;
      }

      .entry-command {
        flex: 1;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        color: var(--text);
      }

      .entry-command.success {
        color: var(--text);
      }

      .entry-command.failure {
        color: var(--red);
      }

      .entry-duration {
        flex-shrink: 0;
        color: var(--text-3);
        font-variant-numeric: tabular-nums;
      }

      /* The ≈ marker on a line derived from a libgit2 operation rather than one
         that really ran. Subdued so an executed command reads as the stronger
         statement it is. */
      .synth-mark {
        flex-shrink: 0;
        color: var(--text-3);
        cursor: help;
      }

      .entry-command.synthesized {
        color: var(--text-2);
      }

      /* The IPC command behind a synthesised line, so the entry is still
         traceable to the operation the app actually invoked. */
      .entry-ipc {
        flex-shrink: 0;
        color: var(--text-3);
        opacity: 0.8;
      }

      .entry-output {
        padding: var(--spacing-xs) var(--spacing-md) var(--spacing-sm);
        padding-left: calc(var(--spacing-md) + 12px + var(--spacing-sm) + 8px + var(--spacing-sm));
        white-space: pre-wrap;
        word-break: break-all;
        color: var(--text-2);
        background: var(--bg);
        border-top: 1px solid var(--border);
        max-height: 200px;
        overflow-y: auto;
      }

      /* A failing command's output is the reason the user opened the panel —
         give it the error colour and a rule so it is findable at a glance. */
      .entry-output.failure {
        color: var(--red);
        border-left: 2px solid var(--red);
      }

      /* Shown when an entry carries nothing but its exit status, so an
         expanded row is never an empty box the user cannot explain. */
      .entry-output.empty-output {
        color: var(--text-3);
        font-style: italic;
      }

      .legend {
        flex-shrink: 0;
        padding: var(--spacing-xs) var(--spacing-md);
        border-top: 1px solid var(--border);
        background: var(--bg-tertiary);
        color: var(--text-3);
        font-size: var(--font-size-xs);
      }

      .empty {
        display: flex;
        align-items: center;
        justify-content: center;
        padding: var(--spacing-lg);
        color: var(--text-3);
        font-size: var(--font-size-sm);
      }

      .entry-count {
        font-size: var(--font-size-xs);
        color: var(--text-3);
      }
    `,
  ];

  /** When set (by the app shell), renders a close button that emits `close` */
  @property({ type: Boolean }) closable = false;

  /**
   * When set, only entries for this repository (plus repo-independent
   * entries) are shown — required for multi-repo sessions. Unset shows all.
   */
  @property({ type: String }) repositoryPath = '';

  @state() private entries: ReadonlyArray<OutputLogEntry> = [];
  @state() private expandedEntries = new Set<number>();
  @state() private filterText = '';

  private get repoEntries(): OutputLogEntry[] {
    if (!this.repositoryPath) return [...this.entries];
    return this.entries.filter(
      (e) => !e.repoPath || e.repoPath === this.repositoryPath,
    );
  }

  private get visibleEntries(): OutputLogEntry[] {
    const base = this.repoEntries;
    const q = this.filterText.trim().toLowerCase();
    if (!q) return base;
    return base.filter(
      (e) =>
        e.command.toLowerCase().includes(q) ||
        (e.gitCommand && e.gitCommand.toLowerCase().includes(q)) ||
        (e.output && e.output.toLowerCase().includes(q)),
    );
  }

  willUpdate(changed: Map<string, unknown>): void {
    // Collapse all rows when switching repositories — a different repo shows a
    // different set of entries, so carrying expansion state (keyed by entry id)
    // across the switch would be meaningless.
    if (changed.has('repositoryPath')) {
      this.expandedEntries = new Set();
    }
  }

  private unsubscribeLog?: () => void;

  connectedCallback(): void {
    super.connectedCallback();
    this.entries = getLogEntries();
    this.unsubscribeLog = subscribeOutputLog(this.handleLogUpdate);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsubscribeLog?.();
    this.unsubscribeLog = undefined;
  }

  private handleLogUpdate = (): void => {
    this.entries = [...getLogEntries()];
    this.requestUpdate();
  };

  private handleClear(): void {
    // Scope the clear to this panel's repository so clearing repo A's output
    // doesn't wipe repo B's history. When unset (showing all), clears globally.
    clearLogEntries(this.repositoryPath || undefined);
    this.expandedEntries = new Set();
  }

  /** The built-in terminal is the default; the external app stays one click away. */
  private handleShowEmbeddedTerminal(): void {
    dialogs.open('terminalPanel');
  }

  private async handleOpenTerminal(): Promise<void> {
    if (!this.repositoryPath) return;
    const result = await gitService.openTerminal(this.repositoryPath);
    if (!result.success) {
      showToast(result.error?.message ?? msg('Failed to open terminal'), 'error');
    }
  }

  private toggleEntry(id: number): void {
    const next = new Set(this.expandedEntries);
    if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
    this.expandedEntries = next;
  }

  private renderEntry(entry: OutputLogEntry) {
    // Keyed by stable entry id — array positions shift when entries prepend
    const expanded = this.expandedEntries.has(entry.id);
    const statusClass = entry.success ? 'success' : 'failure';
    // The git line when there is one, otherwise the IPC name — a command with
    // no synthesis is still worth showing, it just says less.
    const line = entry.gitCommand ?? entry.command;
    const synthesized = entry.synthesized === true;
    const duration =
      entry.durationMs === undefined ? '' : formatDuration(entry.durationMs);
    const tooltip = synthesized
      ? `${line}\n\n${msg(str`Equivalent command — GitCraft performed this with libgit2 (IPC: ${entry.command})`)}`
      : line;

    return html`
      <div class="entry">
        <div
          class="entry-header"
          @click=${() => this.toggleEntry(entry.id)}
          title=${tooltip}
        >
          <svg class="expand-icon ${expanded ? 'expanded' : ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <polyline points="9 18 15 12 9 6"></polyline>
          </svg>
          <span class="status-dot ${statusClass}"></span>
          <span class="entry-timestamp">${formatTimestamp(entry.timestamp)}</span>
          ${synthesized
            ? html`<span
                class="synth-mark"
                aria-label=${msg('Equivalent command — performed with libgit2')}
                >${SYNTHESIZED_MARK}</span
              >`
            : nothing}
          <span class="entry-command ${statusClass} ${synthesized ? 'synthesized' : ''}"
            >${line}</span
          >
          ${synthesized && entry.gitCommand
            ? html`<span class="entry-ipc">${entry.command}</span>`
            : nothing}
          ${duration ? html`<span class="entry-duration">${duration}</span>` : nothing}
        </div>
        ${expanded
          ? entry.output
            ? html`<div class="entry-output ${statusClass}">${entry.output}</div>`
            : // An entry with no captured output still owes the user an
              // explanation of why the row is empty.
              html`<div class="entry-output empty-output">
                ${entry.success
                  ? msg('Completed with no output.')
                  : msg('Failed with no output.')}
              </div>`
          : nothing}
      </div>
    `;
  }

  render() {
    const visible = this.visibleEntries;
    const hasSynthesized = visible.some((e) => e.synthesized === true);
    return html`
      <div class="header">
        <span class="header-title">
          ${msg('Output')}
          ${visible.length > 0
            ? html`<span class="entry-count">(${visible.length})</span>`
            : nothing}
        </span>
        <div class="header-actions">
          <input
            class="filter-input"
            type="text"
            placeholder=${msg('Filter output...')}
            aria-label=${msg('Filter output')}
            .value=${this.filterText}
            @input=${(e: Event) => {
              this.filterText = (e.target as HTMLInputElement).value;
            }}
          />
          ${this.repositoryPath
            ? html`
                <button
                  class="terminal-btn embedded-terminal-btn"
                  title=${msg('Show the built-in terminal for this repository')}
                  @click=${this.handleShowEmbeddedTerminal}
                >
                  ${msg('Terminal')}
                </button>
                <button
                  class="terminal-btn open-terminal-btn"
                  title=${msg('Open the repository in your system terminal app')}
                  @click=${() => void this.handleOpenTerminal()}
                >
                  ${msg('External Terminal')}
                </button>
              `
            : nothing}
          ${this.repoEntries.length > 0
            ? html`
                <button class="clear-btn" @click=${this.handleClear}>
                  ${msg('Clear')}
                </button>
              `
            : nothing}
          ${this.closable
            ? html`
                <button
                  class="close-btn"
                  title=${msg('Close output panel')}
                  aria-label=${msg('Close output panel')}
                  @click=${() =>
                    this.dispatchEvent(
                      new CustomEvent('close', { bubbles: true, composed: true })
                    )}
                >
                  ✕
                </button>
              `
            : nothing}
        </div>
      </div>
      <div class="entries">
        ${visible.length === 0
          ? html`<div class="empty">${msg('No output yet')}</div>`
          : visible.map((entry) => this.renderEntry(entry))}
      </div>
      ${hasSynthesized
        ? html`<div class="legend">
            ${SYNTHESIZED_MARK} ${msg('GitCraft runs these operations with libgit2 — the line shown is the equivalent')} <code>git</code> ${msg('command, not one that was executed.')}
          </div>`
        : nothing}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ui-output-panel': UiOutputPanel;
  }
}
