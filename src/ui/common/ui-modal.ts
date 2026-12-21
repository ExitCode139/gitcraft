/**
 * ui-modal (Tower UI rewrite, Task 9) — the tower modal primitive.
 *
 * One-to-one with the prototype's #modal-root .overlay/.modal vocabulary
 * (docs/prototypes/2026-12-13-tower-replica.html):
 *   .overlay   fixed, inset 0, rgba(10,14,20,0.45), flex-centered
 *   .modal     radius 11px, bg --bg, 1px --border, --shadow
 *   .modal-head 13px 16px padding, border-bottom, weight 600
 *   .modal-body 15px 16px padding, flex column, gap 10px
 *   .modal-foot 12px 16px padding, border-top, flex end, gap 8px
 *
 * The prototype's flat 400px .modal maps to the app's dialog sizing: a 400px
 * floor (min-width) that stretches to the slotted content up to 90vw/90vh —
 * family A dialogs (checkpoints list, scan results) are wider than a bare
 * form, exactly as the old gn-modal allowed.
 *
 * Everything gn-modal's contract carries over VERBATIM, because the hosts
 * depend on it: open/modalTitle/showClose/backButton properties, close() +
 * the composed 'close' event, the overlay stack (Escape belongs to the
 * topmost overlay only), the Tab focus trap and focus save/restore through
 * deepActiveElement, and the rAF focus pass that stands down when the host
 * already focused something of its own. z-index stays --z-modal (200) so the
 * modal layer and the open-reflecting dialogs share one stacking order,
 * ordered by DOM exactly as before.
 */

import { LitElement, html, css, type PropertyValues } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { localized, msg } from '@lit/localize';
import { sharedStyles } from '../../styles/shared-styles.ts';
import { pushOverlay, removeOverlay, isTopOverlay } from '../../utils/overlay-stack.ts';
import { containsDeepActiveElement, deepActiveElement } from '../../utils/focus.ts';

@customElement('ui-modal')
@localized()
export class UiModal extends LitElement {
  static styles = [
    sharedStyles,
    css`
      :host {
        display: none;
        position: fixed;
        top: 0;
        left: 0;
        right: 0;
        bottom: 0;
        z-index: var(--z-modal, 200);
        -webkit-app-region: no-drag;
      }

      :host([open]) {
        display: flex;
        align-items: center;
        justify-content: center;
      }

      .overlay {
        position: absolute;
        top: 0;
        left: 0;
        right: 0;
        bottom: 0;
        background: rgba(10, 14, 20, 0.45);
      }

      .modal {
        position: relative;
        display: flex;
        flex-direction: column;
        min-width: 400px;
        max-height: 90vh;
        max-width: 90vw;
        background: var(--bg);
        border: 1px solid var(--border);
        border-radius: 11px;
        box-shadow: var(--shadow);
        overflow: hidden;
      }

      .modal-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 13px 16px;
        border-bottom: 1px solid var(--border);
      }

      .modal-title {
        flex: 1;
        margin: 0;
        font-size: 13px;
        font-weight: 600;
        color: var(--text);
      }

      .close-btn {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 24px;
        height: 24px;
        border: none;
        border-radius: 6px;
        background: transparent;
        color: var(--text-2);
        cursor: pointer;
        transition: background 100ms ease, color 100ms ease;
      }

      .close-btn:hover {
        background: var(--bg-hover);
        color: var(--text);
      }

      .close-btn svg {
        width: 14px;
        height: 14px;
      }

      .modal-body {
        flex: 1;
        overflow-y: auto;
        padding: 15px 16px;
        display: flex;
        flex-direction: column;
        gap: 10px;
      }

      .modal-foot {
        display: flex;
        align-items: center;
        justify-content: flex-end;
        gap: 8px;
        padding: 12px 16px;
        border-top: 1px solid var(--border);
      }
    `,
  ];

  @property({ type: Boolean, reflect: true }) open = false;
  @property({ type: String }) modalTitle = '';
  @property({ type: Boolean }) showClose = true;
  /**
   * When true, the header shows a back arrow (←) on the left instead of the
   * close (×) on the right. Used when the dialog was opened from another
   * screen (e.g. the profile manager) that it should return to. Still
   * dispatches `close`.
   */
  @property({ type: Boolean }) backButton = false;

  private previouslyFocused: HTMLElement | null = null;

  private handleOverlayClick(e: MouseEvent): void {
    if (e.target === e.currentTarget) {
      this.close();
    }
  }

  private handleKeyDown = (e: KeyboardEvent): void => {
    // This listener lives on `document` for the element's whole lifetime, but
    // host dialogs keep their <ui-modal> mounted while closed. Without this
    // check every closed modal in the tree answered each Escape press by
    // dispatching `close`, firing host handlers for dialogs the user was not
    // looking at. The Tab trap below already guarded on `open`.
    if (!this.open) return;

    // Only the topmost overlay owns Escape. Every dialog listens on
    // `document`, so without this one keypress ran all of them — dismissing
    // the command palette opened over another dialog dismissed that dialog
    // too, discarding whatever the user had built there.
    if (!isTopOverlay(this)) return;

    if (e.key === 'Escape') {
      this.close();
    }

    // Focus trap: cycle Tab within the modal
    if (e.key === 'Tab' && this.open) {
      const dialog = this.shadowRoot?.querySelector('.modal') as HTMLElement;
      if (!dialog) return;

      const focusable = this.getFocusableElements(dialog);
      if (focusable.length === 0) return;

      const first = focusable[0];
      const last = focusable[focusable.length - 1];

      // deepActiveElement, not document.activeElement: every element in
      // `focusable` lives inside a shadow root (this one's, or a slotted
      // component's), while document.activeElement only ever names the
      // outermost custom element (<app-shell>). Comparing against it made
      // both arms permanently false, so the trap never engaged and Tab
      // walked out of the modal onto the live controls behind the backdrop.
      const active = deepActiveElement();

      if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };

  private getFocusableElements(container: HTMLElement): HTMLElement[] {
    const selector = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';
    const elements = Array.from(container.querySelectorAll(selector)) as HTMLElement[];
    // Also check slotted content
    const slots = container.querySelectorAll('slot');
    for (const slot of slots) {
      const assigned = slot.assignedElements({ flatten: true });
      for (const el of assigned) {
        if (el instanceof HTMLElement) {
          if (el.matches(selector)) elements.push(el);
          elements.push(...(Array.from(el.querySelectorAll(selector)) as HTMLElement[]));
        }
      }
    }
    return elements.filter(el => !el.hasAttribute('disabled') && getComputedStyle(el).display !== 'none');
  }

  connectedCallback(): void {
    super.connectedCallback();
    document.addEventListener('keydown', this.handleKeyDown);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    document.removeEventListener('keydown', this.handleKeyDown);
    removeOverlay(this);
  }

  updated(changedProperties: PropertyValues): void {
    if (changedProperties.has('open')) {
      if (this.open) { pushOverlay(this); } else { removeOverlay(this); }
      if (this.open) {
        // Save the currently focused element for restoration. Same shadow-DOM
        // hazard as the Tab trap: document.activeElement would store
        // <app-shell>, which carries no tabindex, so the restore below was a
        // no-op and focus dropped to <body> on close.
        this.previouslyFocused = deepActiveElement() as HTMLElement | null;
        // Focus the dialog after render
        requestAnimationFrame(() => {
          // Do not override a host that already focused something of its own.
          // getFocusableElements queries this shadow root BEFORE walking the
          // slot, so index 0 is our own header close button — and this rAF
          // lands after a host's microtask focus, so it was silently stealing
          // focus from every slotted field. ui-prompt-dialog focused its text
          // input and lost it every time: typing a branch rename went to the
          // global shortcut handler instead, where "s" ran Stage All Changes.
          if (containsDeepActiveElement(this)) return;

          const dialog = this.shadowRoot?.querySelector('.modal') as HTMLElement;
          if (dialog) {
            const focusable = this.getFocusableElements(dialog);
            if (focusable.length > 0) {
              focusable[0].focus();
            } else {
              dialog.focus();
            }
          }
        });
      } else {
        // Restore focus when closing
        const restore = this.previouslyFocused;
        this.previouslyFocused = null;
        if (restore?.isConnected) {
          restore.focus();
        }
      }
    }
  }

  public close(): void {
    this.open = false;
    this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
  }

  render() {
    return html`
      <div class="overlay" @click=${this.handleOverlayClick}></div>
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="ui-modal-title">
        <div class="modal-head">
          <h2 class="modal-title" id="ui-modal-title">${this.modalTitle}</h2>
          ${this.backButton
            ? html`
                <button class="close-btn" @click=${this.close} aria-label="${msg('Back')}" title="${msg('Back')}">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <polyline points="15 18 9 12 15 6"></polyline>
                  </svg>
                </button>
              `
            : ''}
          ${this.showClose && !this.backButton
            ? html`
                <button class="close-btn" @click=${this.close} aria-label="${msg('Close')}">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <line x1="18" y1="6" x2="6" y2="18"></line>
                    <line x1="6" y1="6" x2="18" y2="18"></line>
                  </svg>
                </button>
              `
            : ''}
        </div>
        <div class="modal-body">
          <slot></slot>
        </div>
        <div class="modal-foot">
          <slot name="footer"></slot>
        </div>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ui-modal': UiModal;
  }
}