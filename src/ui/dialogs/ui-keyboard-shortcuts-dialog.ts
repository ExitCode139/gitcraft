/* eslint-disable gitcraft/overlay-stack-membership -- P3-d K8: this dialog
   delegates Escape ownership to its nested <ui-modal>, which joins the overlay
   stack itself (push on open, remove on close/disconnect, topmost gate). The
   dialog's own document keydown listener only CAPTURES keys during rebind
   recording — it never dismisses on Escape — and shields ui-modal's handlers
   with stopImmediatePropagation while recording, so a stale stack check here
   would be dead code at best and a second close path at worst. */

/**
 * Keyboard Shortcuts Help Dialog
 * Shows all available keyboard shortcuts organized by category
 * Supports editing shortcuts by clicking on the key combination
 */

import { LitElement, html, css } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { localized, msg, str } from '@lit/localize';
import { sharedStyles } from '../../styles/shared-styles.ts';
import { keyboardService, type Shortcut, type ShortcutBinding } from '../../services/keyboard.service.ts';
import { showConfirm } from '../../services/dialog.service.ts';
import '../common/ui-toggle.ts';
import '../common/ui-modal.ts';

@customElement('ui-keyboard-shortcuts-dialog')
@localized()
export class UiKeyboardShortcutsDialog extends LitElement {
  static styles = [
    sharedStyles,
    css`
      /* P3-d K8: the dialog adopts <ui-modal> for its chrome (role=dialog,
         aria-modal, Tab trap, focus save/restore, overlay-stack). The host
         still owns the open/closed box contract the e2e suite asserts on
         ([open] must be visible): when open it is a viewport-sized fixed
         box, but pointer-events:none so it never swallows a click — the
         nested ui-modal restores pointer-events for itself (the property
         inherits, so without this the backdrop would be dead). */
      :host {
        display: none;
      }

      :host([open]) {
        display: block;
        position: fixed;
        top: 0;
        left: 0;
        right: 0;
        bottom: 0;
        z-index: var(--z-modal, 200);
        pointer-events: none;
      }

      :host([open]) ui-modal {
        pointer-events: auto;
      }

      /* P3-d K8: ui-modal renders the title bar and close button, so the
         dialog's own header styles are gone. Reset All moved to the top of
         the body (it was a header action before). */
      .body-actions {
        display: flex;
        justify-content: flex-end;
        padding-bottom: var(--spacing-sm);
      }

      .content {
        flex: 1;
        overflow-y: auto;
        padding: 15px 16px;
      }

      .category {
        margin-bottom: var(--spacing-lg);
      }

      .category:last-child {
        margin-bottom: 0;
      }

      .category-title {
        font-size: var(--font-size-xs);
        font-weight: var(--font-weight-semibold);
        color: var(--text-3);
        margin-bottom: var(--spacing-sm);
        padding: 0 var(--spacing-xs);
      }

      .shortcuts-list {
        display: flex;
        flex-direction: column;
        gap: 2px;
      }

      .shortcut-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: var(--spacing-sm) var(--spacing-md);
        border-radius: var(--radius-md);
        transition: background var(--transition-fast);
      }

      .shortcut-row:hover {
        background: var(--bg-hover);
      }

      .shortcut-description {
        font-size: var(--font-size-sm);
        color: var(--text);
      }

      .shortcut-keys {
        display: flex;
        align-items: center;
        gap: 4px;
      }

      .key {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-width: 24px;
        height: 24px;
        padding: 0 6px;
        font-family: var(--font-mono);
        font-size: var(--font-size-xs);
        font-weight: var(--font-weight-medium);
        color: var(--text);
        background: var(--bg-tertiary);
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
        box-shadow: 0 1px 0 var(--border);
      }

      .key-separator {
        font-size: var(--font-size-xs);
        color: var(--text-3);
      }

      /* The footer now lives in ui-modal's .modal-foot slot, which already
         draws the border-top and padding — only the layout stays here. */
      .footer {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--spacing-md);
        width: 100%;
        font-size: var(--font-size-xs);
        color: var(--text-3);
      }

      .vim-toggle {
        display: flex;
        align-items: center;
        gap: var(--spacing-sm);
      }

      .vim-toggle label {
        cursor: pointer;
      }

      /* Keep the switch's previous look: 36x20 with a tinted, bordered track. */
      ui-toggle {
        --ui-toggle-width: 36px;
        --ui-toggle-height: 20px;
        --ui-toggle-track-bg: var(--bg-tertiary);
        --ui-toggle-track-border: var(--border);
        --ui-toggle-knob-bg: #ffffff;
      }

      /* Editable shortcut styles */
      .shortcut-keys.editable {
        cursor: pointer;
        border-radius: var(--radius-sm);
        padding: 2px 4px;
        margin: -2px -4px;
        transition: background var(--transition-fast);
      }

      .shortcut-keys.editable:hover {
        background: var(--bg-hover);
      }

      /* P3-d K8: the rebind target is a real <button> now (keyboard
         reachable, announced by screen readers). Reset the UA chrome so it
         keeps the old inline look, and make focus visible — the old <div>
         could not be focused at all. */
      button.shortcut-keys.editable {
        background: none;
        border: none;
        font: inherit;
        color: inherit;
      }

      button.shortcut-keys.editable:focus-visible {
        outline: 2px solid var(--accent);
        outline-offset: 1px;
      }

      .shortcut-keys.recording {
        background: var(--accent);
        animation: pulse 1s infinite;
      }

      .shortcut-keys.recording .key {
        background: transparent;
        border-color: transparent;
        color: white;
        box-shadow: none;
      }

      @keyframes pulse {
        0%, 100% { opacity: 1; }
        50% { opacity: 0.7; }
      }

      .shortcut-row.customized .shortcut-description::after {
        content: '*';
        color: var(--accent);
        margin-left: 4px;
      }

      .reset-btn {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 20px;
        height: 20px;
        border: none;
        border-radius: var(--radius-sm);
        background: transparent;
        color: var(--text-3);
        cursor: pointer;
        opacity: 0;
        transition: all var(--transition-fast);
        margin-left: 8px;
      }

      .shortcut-row:hover .reset-btn,
      .reset-btn:focus-visible {
        opacity: 1;
      }

      .reset-btn:hover {
        background: var(--bg-hover);
        color: var(--text);
      }

      .reset-btn svg {
        width: 14px;
        height: 14px;
      }

      .reset-all-btn {
        font-size: var(--font-size-xs);
        color: var(--text-3);
        background: transparent;
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
        padding: 4px 8px;
        cursor: pointer;
        transition: all var(--transition-fast);
      }

      .reset-all-btn:hover {
        background: var(--bg-hover);
        color: var(--text);
      }

      .conflict-warning {
        color: var(--red);
        font-size: var(--font-size-xs);
        padding: var(--spacing-xs) var(--spacing-sm);
        background: var(--red-bg);
        border-radius: var(--radius-sm);
        margin-top: var(--spacing-xs);
      }
    `,
  ];

  @property({ type: Boolean, reflect: true }) open = false;
  @property({ type: Boolean }) vimMode = false;

  /** ID of shortcut currently being edited */
  @state() private editingId: string | null = null;
  /** Recorded binding during edit mode */
  @state() private recordedBinding: ShortcutBinding | null = null;
  /** Error message for binding conflicts */
  @state() private conflictError: string | null = null;
  /** Tracks settings changes to force re-render */
  @state() private settingsVersion = 0;

  private settingsUnsubscribe?: () => void;

  // P3-d K8: overlay-stack ownership (pushOverlay/removeOverlay) now belongs
  // to the nested <ui-modal>, which registers itself when its bound `open`
  // flips. The dialog must NOT also register — two owners on one stack would
  // let a single Escape dismiss both this dialog and whatever is underneath.

  connectedCallback(): void {
    super.connectedCallback();
    document.addEventListener('keydown', this.handleKeyDown);
    // Subscribe to settings changes
    this.settingsUnsubscribe = keyboardService.addSettingsChangeListener(() => {
      this.settingsVersion++;
    });
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    // Never leave the service disabled: being torn down mid-capture would
    // otherwise kill every shortcut in the app with no way back.
    if (this.editingId) {
      keyboardService.setEnabled(true);
    }
    // The nested <ui-modal> removes ITS overlay registration in its own
    // disconnectedCallback; the dialog is no longer a stack owner.
    document.removeEventListener('keydown', this.handleKeyDown);
    this.settingsUnsubscribe?.();
  }

  private handleKeyDown = (e: KeyboardEvent): void => {
    // P3-d K8: RECORDING MODE ONLY. In normal mode this dialog no longer owns
    // Escape — the nested <ui-modal> closes itself (topmost-overlay gated),
    // so a stale `isTopOverlay(this)` check here would be both dead and, worse,
    // a SECOND close path racing the modal's.
    //
    // During capture this dialog owns the keyboard, and it must be able to
    // keep ui-modal's Escape-close and Tab-trap from firing underneath the
    // recording. This listener registers in connectedCallback; ui-modal's
    // registers when the dialog first renders it — parent before child — so
    // on the shared `document` node this handler runs FIRST, and
    // stopImmediatePropagation keeps the modal's handlers from running at all.
    // (Plain stopPropagation cannot: listeners on the same node all fire.)
    // keyboardService is already disabled for the capture, so silencing it
    // here too changes nothing.
    if (this.editingId && this.open) {
      e.preventDefault();
      e.stopImmediatePropagation();

      // Cancel on Escape
      if (e.key === 'Escape') {
        this.cancelEditing();
        return;
      }

      // Ignore modifier-only keypresses
      if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) {
        return;
      }

      // Record the binding
      const binding: ShortcutBinding = {
        key: e.key,
        ctrl: e.ctrlKey || e.metaKey,
        shift: e.shiftKey,
        alt: e.altKey,
      };

      // Try to rebind
      const success = keyboardService.rebind(this.editingId, binding);
      if (success) {
        keyboardService.setEnabled(true);
        this.editingId = null;
        this.recordedBinding = null;
        this.conflictError = null;
      } else {
        this.conflictError = msg('This key combination is already in use');
        // Show the attempted binding briefly
        this.recordedBinding = binding;
        setTimeout(() => {
          if (this.conflictError) {
            this.conflictError = null;
            this.recordedBinding = null;
          }
        }, 2000);
      }
      return;
    }
  };

  private startEditing(id: string): void {
    // Silence the shortcut service for the duration of the capture. Its
    // document listener is registered at MODULE EVALUATION, so it always runs
    // before this dialog's (registered in connectedCallback) — and
    // stopPropagation cannot suppress a listener on the same node. So the key
    // being recorded was first EXECUTED: pressing "s" to rebind something
    // staged the entire working tree, Ctrl+Shift+S stashed including
    // untracked files, Ctrl+Shift+U pushed. It also ate the "Esc to cancel"
    // this dialog advertises, closing the whole dialog instead.
    keyboardService.setEnabled(false);
    this.editingId = id;
    this.recordedBinding = null;
    this.conflictError = null;
  }

  private cancelEditing(): void {
    keyboardService.setEnabled(true);
    this.editingId = null;
    this.recordedBinding = null;
    this.conflictError = null;
  }

  private resetBinding(id: string): void {
    keyboardService.resetBinding(id);
  }

  private async resetAllBindings(): Promise<void> {
    const confirmed = await showConfirm(
      msg('Reset Keyboard Shortcuts'),
      msg('Reset all keyboard shortcuts to their default bindings?')
    );
    if (confirmed) {
      keyboardService.resetAllBindings();
    }
  }

  /**
   * P3-d K8: ui-modal's close paths (its × button, backdrop click, Escape)
   * all land here. Recording MUST be cancelled — the recording branch of
   * handleKeyDown is gated on editingId alone and this element's document
   * listener stays live forever, so dismissing mid-recording without it left
   * editingId set and every subsequent keystroke anywhere in the app silently
   * rebound a shortcut.
   *
   * NO re-dispatch of 'close': ui-modal's own 'close' is composed and bubbles
   * to this host, so the shell's @close listener already hears it. Dispatching
   * again here fired the listener twice per dismissal.
   */
  private handleModalClose(): void {
    this.cancelEditing();
    this.open = false;
  }

  private toggleVimMode(): void {
    this.vimMode = !this.vimMode;
    this.dispatchEvent(
      new CustomEvent('vim-mode-change', {
        detail: { enabled: this.vimMode },
        bubbles: true,
        composed: true,
      })
    );
  }

  private formatKeyCombo(shortcut: Shortcut): string[] {
    const isMac = navigator.platform.toLowerCase().includes('mac');
    const keys: string[] = [];

    if (shortcut.ctrl || shortcut.meta) {
      keys.push(isMac ? '⌘' : 'Ctrl');
    }
    if (shortcut.shift) keys.push(isMac ? '⇧' : 'Shift');
    if (shortcut.alt) keys.push(isMac ? '⌥' : 'Alt');

    // Format special keys (initialize with uppercase key as fallback)
    let keyDisplay: string = shortcut.key.toUpperCase();
    switch (shortcut.key.toLowerCase()) {
      case 'arrowup': keyDisplay = '↑'; break;
      case 'arrowdown': keyDisplay = '↓'; break;
      case 'arrowleft': keyDisplay = '←'; break;
      case 'arrowright': keyDisplay = '→'; break;
      case 'enter': keyDisplay = '↵'; break;
      case 'escape': keyDisplay = 'Esc'; break;
      case ' ': keyDisplay = 'Space'; break;
    }
    keys.push(keyDisplay);

    return keys;
  }

  private renderShortcut(shortcut: Shortcut) {
    const keys = this.formatKeyCombo(shortcut);
    return html`
      <div class="shortcut-row">
        <span class="shortcut-description">${shortcut.description()}</span>
        <div class="shortcut-keys">
          ${keys.map((key, i) => html`
            <span class="key">${key}</span>
            ${i < keys.length - 1 ? html`<span class="key-separator"></span>` : ''}
          `)}
        </div>
      </div>
    `;
  }

  private renderEditableShortcut(item: {
    id: string;
    binding: ShortcutBinding;
    defaultBinding: ShortcutBinding;
    description: () => string;
    category: string;
    isCustomized: boolean;
  }) {
    const isEditing = this.editingId === item.id;
    const displayBinding = isEditing && this.recordedBinding ? this.recordedBinding : item.binding;
    const keys = this.formatKeyComboFromBinding(displayBinding);

    return html`
      <div class="shortcut-row ${item.isCustomized ? 'customized' : ''}">
        <span class="shortcut-description">${item.description()}</span>
        <div class="shortcut-actions" style="display: flex; align-items: center;">
          <button
            type="button"
            class="shortcut-keys editable ${isEditing ? 'recording' : ''}"
            @click=${() => this.startEditing(item.id)}
            title=${msg('Click or press Enter to change shortcut')}
            aria-label=${msg(str`Change shortcut for ${item.description()}`)}
          >
            ${isEditing ? html`
              <span class="key recording-hint">${msg('Press a key... (Esc to cancel)')}</span>
            ` : keys.map((key, i) => html`
              <span class="key">${key}</span>
              ${i < keys.length - 1 ? html`<span class="key-separator"></span>` : ''}
            `)}
          </button>
          ${item.isCustomized ? html`
            <button
              class="reset-btn"
              @click=${(e: Event) => { e.stopPropagation(); this.resetBinding(item.id); }}
              title=${msg('Reset to default')}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"></path>
                <path d="M3 3v5h5"></path>
              </svg>
            </button>
          ` : ''}
        </div>
      </div>
      ${isEditing && this.conflictError ? html`
        <div class="conflict-warning">${this.conflictError}</div>
      ` : ''}
    `;
  }

  private formatKeyComboFromBinding(binding: ShortcutBinding): string[] {
    const isMac = navigator.platform.toLowerCase().includes('mac');
    const keys: string[] = [];

    if (binding.ctrl) {
      keys.push(isMac ? '⌘' : 'Ctrl');
    }
    if (binding.shift) keys.push(isMac ? '⇧' : 'Shift');
    if (binding.alt) keys.push(isMac ? '⌥' : 'Alt');

    // Format special keys (initialize with uppercase key as fallback)
    let keyDisplay: string = binding.key.toUpperCase();
    switch (binding.key.toLowerCase()) {
      case 'arrowup': keyDisplay = '↑'; break;
      case 'arrowdown': keyDisplay = '↓'; break;
      case 'arrowleft': keyDisplay = '←'; break;
      case 'arrowright': keyDisplay = '→'; break;
      case 'enter': keyDisplay = '↵'; break;
      case 'escape': keyDisplay = 'Esc'; break;
      case ' ': keyDisplay = 'Space'; break;
    }
    keys.push(keyDisplay);

    return keys;
  }

  render() {
    // Use settingsVersion to force re-render on settings changes
    void this.settingsVersion;

    // Get all bindings for editing
    const allBindings = keyboardService.getAllBindings();
    const hasCustomBindings = allBindings.some(b => b.isCustomized);

    // Group by category
    const byCategory = new Map<string, typeof allBindings>();
    for (const item of allBindings) {
      const existing = byCategory.get(item.category) ?? [];
      existing.push(item);
      byCategory.set(item.category, existing);
    }
    const categories = Array.from(byCategory.entries());

    return html`
      <ui-modal .open=${this.open} .modalTitle=${msg('Keyboard Shortcuts')} @close=${this.handleModalClose}>
        ${hasCustomBindings ? html`
          <div class="body-actions">
            <button class="reset-all-btn" @click=${this.resetAllBindings}>
              ${msg('Reset All')}
            </button>
          </div>
        ` : ''}


        <div class="content">
          ${categories.map(([category, items]) => html`
            <div class="category">
              <div class="category-title">${category}</div>
              <div class="shortcuts-list">
                ${items.map(item => this.renderEditableShortcut(item))}
              </div>
            </div>
          `)}

          ${this.vimMode ? html`
            <div class="category">
              <div class="category-title">${msg('Vim Mode (not customizable)')}</div>
              <div class="shortcuts-list">
                <div class="shortcut-row">
                  <span class="shortcut-description">${msg('Previous commit')}</span>
                  <div class="shortcut-keys"><span class="key">K</span></div>
                </div>
                <div class="shortcut-row">
                  <span class="shortcut-description">${msg('Next commit')}</span>
                  <div class="shortcut-keys"><span class="key">J</span></div>
                </div>
                <div class="shortcut-row">
                  <span class="shortcut-description">${msg('First commit')}</span>
                  <div class="shortcut-keys">
                    <span class="key">G</span><span class="key">G</span>
                  </div>
                </div>
                <div class="shortcut-row">
                  <span class="shortcut-description">${msg('Last commit')}</span>
                  <div class="shortcut-keys">
                    <span class="key">Shift</span><span class="key">G</span>
                  </div>
                </div>
                <div class="shortcut-row">
                  <span class="shortcut-description">${msg('Search')}</span>
                  <div class="shortcut-keys"><span class="key">/</span></div>
                </div>
                <div class="shortcut-row">
                  <span class="shortcut-description">${msg('Open selection')}</span>
                  <div class="shortcut-keys"><span class="key">o</span></div>
                </div>
              </div>
            </div>
          ` : ''}

          <!-- P3-d K9: keys that work INSIDE a view. They never appear in the
          customizable binding list, so documenting them here is the whole point
          of the section. Verified against ui-diff-view local keydown handler
          and ui-commit-list Ctrl+C copy-sha. -->
          <div class="category">
            <div class="category-title">${msg('Within views')}</div>
            <div class="shortcuts-list">
              <div class="shortcut-row">
                <span class="shortcut-description">${msg('Next hunk (diff)')}</span>
                <div class="shortcut-keys">
                  <span class="key">]</span><span class="key-separator"></span>
                  <span class="key">Alt</span><span class="key">↓</span>
                </div>
              </div>
              <div class="shortcut-row">
                <span class="shortcut-description">${msg('Previous hunk (diff)')}</span>
                <div class="shortcut-keys">
                  <span class="key">[</span><span class="key-separator"></span>
                  <span class="key">Alt</span><span class="key">↑</span>
                </div>
              </div>
              <div class="shortcut-row">
                <span class="shortcut-description">${msg('Stage current hunk (diff)')}</span>
                <div class="shortcut-keys"><span class="key">s</span></div>
              </div>
              <div class="shortcut-row">
                <span class="shortcut-description">${msg('Unstage current hunk (diff)')}</span>
                <div class="shortcut-keys"><span class="key">u</span></div>
              </div>
              <div class="shortcut-row">
                <span class="shortcut-description">${msg('Copy commit SHA (commit list)')}</span>
                <div class="shortcut-keys">
                  <span class="key">Ctrl</span><span class="key">C</span>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div slot="footer" class="footer">
          <span>${msg('Select a shortcut to edit • Press ')}<span class="key">Esc</span>${msg(' to cancel')}</span>
          <div class="vim-toggle">
            <label @click=${this.toggleVimMode}>${msg('Vim-style navigation')}</label>
            <ui-toggle
              .label=${msg('Vim-style navigation')}
              .checked=${this.vimMode}
              @change=${this.toggleVimMode}
            ></ui-toggle>
          </div>
        </div>
      </ui-modal>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ui-keyboard-shortcuts-dialog': UiKeyboardShortcutsDialog;
  }
}
