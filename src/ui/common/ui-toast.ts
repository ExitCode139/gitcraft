/**
 * ui-toast (Tower UI rewrite, Task 9) — the tower toast primitive.
 *
 * Replaces gn-toast-container (deleted with this task). One-to-one with the
 * prototype's #toasts/.toast vocabulary (docs/prototypes/2026-12-13-tower-replica.html):
 *   #toasts  fixed right 16px, bottom 36px (clears the status bar), column, gap 8px
 *   .toast   padding 8px 14px, radius 8px, font 12.5px, bg --bg, 1px --border,
 *            --shadow, max-width 340px, tin .16s entrance
 *   kinds    border-left 3px: success --green / info --accent / warning --amber
 *            / error --red (the app adds error; the prototype shows success/info/warn)
 *
 * The prototype's toasts are text-only — the colored border IS the type cue —
 * so the old icon column is dropped. Everything functional carries over
 * verbatim: the uiStore subscription, per-toast auto-dismiss timers, the
 * action button with its firedActions double-click guard (the three
 * destructive actions — Force Push, Force Push Tag, Force Delete — live only
 * on toasts, and firing one twice meant two native confirms for one gesture),
 * the close button, the 200ms exit window the guard depends on, and the
 * aria-live region with role alert for errors.
 */

import { LitElement, html, css } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { localized, msg } from '@lit/localize';
import { sharedStyles } from '../../styles/shared-styles.ts';
import { uiStore, type Toast } from '../../stores/ui.store.ts';

@customElement('ui-toast')
@localized()
export class UiToast extends LitElement {
  static styles = [
    sharedStyles,
    css`
      :host {
        position: fixed;
        right: 16px;
        bottom: 36px;
        z-index: var(--z-toast, 9999);
        display: flex;
        flex-direction: column;
        gap: 8px;
        pointer-events: none;
      }

      .toast {
        display: flex;
        align-items: flex-start;
        gap: 8px;
        padding: 8px 14px;
        background: var(--bg);
        border: 1px solid var(--border);
        border-radius: 8px;
        box-shadow: var(--shadow);
        font-size: 12.5px;
        color: var(--text);
        max-width: 340px;
        pointer-events: auto;
        animation: tin 0.16s ease-out;
      }

      .toast.exiting {
        animation: tout 0.16s ease-in forwards;
      }

      @keyframes tin {
        from {
          opacity: 0;
          transform: translateY(6px);
        }
      }

      @keyframes tout {
        to {
          opacity: 0;
          transform: translateY(6px);
        }
      }

      .toast-content {
        flex: 1;
        min-width: 0;
      }

      .toast-message {
        word-wrap: break-word;
      }

      .toast-close {
        flex-shrink: 0;
        width: 18px;
        height: 18px;
        display: flex;
        align-items: center;
        justify-content: center;
        border: none;
        background: transparent;
        color: var(--text-3);
        cursor: pointer;
        border-radius: 5px;
        transition: background 100ms ease, color 100ms ease;
        padding: 0;
      }

      .toast-close:hover {
        background: var(--bg-hover);
        color: var(--text);
      }

      .toast-close svg {
        width: 12px;
        height: 12px;
      }

      .toast-action {
        margin-top: 6px;
      }

      .toast-action-btn {
        background: transparent;
        border: 1px solid var(--accent);
        color: var(--accent);
        padding: 2px 8px;
        border-radius: 5px;
        font-size: 11px;
        cursor: pointer;
        transition: background 100ms ease, color 100ms ease;
      }

      .toast-action-btn:hover {
        background: var(--accent);
        color: #fff;
      }

      /* Border colors by type — the prototype's only type cue. */
      .toast.info {
        border-left: 3px solid var(--accent);
      }

      .toast.success {
        border-left: 3px solid var(--green);
      }

      .toast.warning {
        border-left: 3px solid var(--amber);
      }

      .toast.error {
        border-left: 3px solid var(--red);
      }
    `,
  ];

  @state() private toasts: Toast[] = [];
  @state() private exitingToasts: Set<string> = new Set();

  private unsubscribe?: () => void;
  private timeouts: Map<string, number> = new Map();
  /** Toast ids whose action has already run; see handleAction. */
  private firedActions: Set<string> = new Set();

  connectedCallback(): void {
    super.connectedCallback();
    this.unsubscribe = uiStore.subscribe((state) => {
      const newToasts = state.toasts;

      // Set up auto-dismiss timers for new toasts
      newToasts.forEach((toast) => {
        if (!this.timeouts.has(toast.id)) {
          const duration = toast.duration ?? 5000;
          if (duration > 0) {
            const timeoutId = window.setTimeout(() => {
              this.dismissToast(toast.id);
            }, duration);
            this.timeouts.set(toast.id, timeoutId);
          }
        }
      });

      // Clean up timers for removed toasts
      this.timeouts.forEach((timeoutId, toastId) => {
        if (!newToasts.find((t) => t.id === toastId)) {
          window.clearTimeout(timeoutId);
          this.timeouts.delete(toastId);
        }
      });

      this.toasts = newToasts;
    });
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsubscribe?.();

    // Clear all timeouts
    this.timeouts.forEach((timeoutId) => {
      window.clearTimeout(timeoutId);
    });
    this.timeouts.clear();
  }

  private dismissToast(id: string): void {
    // Add to exiting set for animation
    this.exitingToasts = new Set([...this.exitingToasts, id]);
    this.requestUpdate();

    // Remove after animation
    setTimeout(() => {
      uiStore.getState().removeToast(id);
      this.exitingToasts.delete(id);
      this.firedActions.delete(id);
      this.requestUpdate();
    }, 200);
  }

  private handleClose(id: string): void {
    // Clear the auto-dismiss timer
    const timeoutId = this.timeouts.get(id);
    if (timeoutId) {
      window.clearTimeout(timeoutId);
      this.timeouts.delete(id);
    }
    this.dismissToast(id);
  }

  private handleAction(toast: Toast): void {
    // Dismissal is animated: dismissToast only marks the toast `.exiting` and
    // removes it from the store 200ms later, and `.exiting` drives a slideOut
    // animation without pointer-events: none. So the action button stays
    // rendered and clickable after the first click, and a double-click fired
    // the action twice — which for the destructive ones (Force Push, Force Push
    // Tag, Force Delete) meant two native confirms for one gesture, the second
    // operating on something the first had already deleted or moved.
    //
    // Guarded here rather than in each handler so it covers every toast action,
    // including any added later.
    if (this.firedActions.has(toast.id)) return;
    this.firedActions.add(toast.id);
    if (toast.action?.callback) {
      toast.action.callback();
    }
    this.handleClose(toast.id);
  }

  render() {
    return html`
      <div aria-live="polite" aria-atomic="false">
      ${this.toasts.map(
        (toast) => html`
          <div
            class="toast ${toast.type} ${this.exitingToasts.has(toast.id) ? 'exiting' : ''}"
            role="${toast.type === 'error' ? 'alert' : 'status'}"
          >
            <div class="toast-content">
              <span class="toast-message">${toast.message}</span>
              ${toast.action ? html`
                <div class="toast-action">
                  <button
                    class="toast-action-btn"
                    @click=${() => this.handleAction(toast)}
                  >
                    ${toast.action.label}
                  </button>
                </div>
              ` : ''}
            </div>
            <button
              class="toast-close"
              @click=${() => this.handleClose(toast.id)}
              title=${msg('Dismiss')}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <line x1="18" y1="6" x2="6" y2="18"></line>
                <line x1="6" y1="6" x2="18" y2="18"></line>
              </svg>
            </button>
          </div>
        `
      )}
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ui-toast': UiToast;
  }
}