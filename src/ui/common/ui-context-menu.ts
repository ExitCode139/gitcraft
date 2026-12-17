/**
 * ui-context-menu (Tower UI rewrite, Task 9) — the tower context-menu primitive.
 *
 * One-to-one with the prototype's #ctx-menu vocabulary
 * (docs/prototypes/2026-12-13-tower-replica.html):
 *   #ctx-menu  fixed, z-index above the modal scrim, min-width 210px, bg --bg,
 *              1px --border, radius 8px, --menu-shadow, padding 4px
 *   .menu-item 6px 10px padding, radius 5px, hover --bg-hover
 *   .menu-sep  1px --border, margin 4px 6px
 *   showCtx()  clamps to the viewport; item click hides first, then acts;
 *              an outside click hides.
 *
 * Task 9 ruling: this ships as the shared primitive + unit tests ONLY. The
 * inline context menus already rebuilt in Tasks 4–8 (shell commit/refs,
 * branch/stash/tag lists, diff/blame/file-history) keep their local markup
 * until a recorded follow-up migrates them — migrating them here would bloat
 * the family-A commit and churn tested surfaces mid-rewrite.
 *
 * Two deliberate supersessions of the prototype, both toward the app's
 * existing menu behavior:
 * 1. Clamping measures the rendered menu instead of the prototype's
 *    items×32 heuristic, so long labels and wrapped items clamp exactly.
 * 2. Escape hides the menu (the prototype only handles outside clicks).
 */

import { LitElement, html, css } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { sharedStyles } from '../../styles/shared-styles.ts';
import { pushOverlay, removeOverlay, isTopOverlay } from '../../utils/overlay-stack.ts';

/** One clickable entry. `'sep'` renders a divider, exactly like the prototype. */
export interface UiContextMenuItem {
  label: string;
  action: string;
  arg?: string;
  disabled?: boolean;
}
export type UiContextMenuItemSpec = UiContextMenuItem | 'sep';

@customElement('ui-context-menu')
export class UiContextMenu extends LitElement {
  static styles = [
    sharedStyles,
    css`
      :host {
        display: none;
        position: fixed;
        z-index: var(--z-dropdown, 100);
        min-width: 210px;
        background: var(--bg);
        border: 1px solid var(--border);
        border-radius: 8px;
        box-shadow: var(--menu-shadow);
        padding: 4px;
      }

      :host([open]) {
        display: block;
      }

      .menu-item {
        display: flex;
        align-items: center;
        gap: 8px;
        width: 100%;
        padding: 6px 10px;
        border: none;
        border-radius: 5px;
        background: none;
        color: var(--text);
        font-size: 12.5px;
        font-family: inherit;
        text-align: left;
        cursor: pointer;
        transition: background 100ms ease;
      }

      .menu-item:hover:not(:disabled) {
        background: var(--bg-hover);
      }

      .menu-item:disabled {
        opacity: 0.5;
        cursor: not-allowed;
      }

      .menu-sep {
        height: 1px;
        background: var(--border);
        margin: 4px 6px;
      }
    `,
  ];

  /** Reflected so `:host([open])` drives display, like the prototype's .show. */
  @property({ type: Boolean, reflect: true }) open = false;
  @state() private items: UiContextMenuItemSpec[] = [];

  /** The raw pointer position, kept so clamping can re-derive after resize-free moves. */
  private rawX = 0;
  private rawY = 0;

  connectedCallback(): void {
    super.connectedCallback();
    if (!this.hasAttribute('role')) {
      this.setAttribute('role', 'menu');
    }
    // Arrow-key focus cycling rides on the HOST, not the document: a keydown
    // only reaches here when it originates inside this menu's shadow (a focused
    // .menu-item bubbling out), which is exactly when the inline menus'
    // container-level @keydown fired. With focus elsewhere the event never
    // crosses this host, so arrows stay with whatever owns them.
    this.addEventListener('keydown', this.handleHostKeyDown);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    // Withdraw overlay ownership on disconnect too, so a removed menu can't
    // leave a stale entry sitting on top of the stack and swallowing Escape.
    removeOverlay(this);
    this.removeEventListener('keydown', this.handleHostKeyDown);
    this.detachDismissListeners();
  }

  /**
   * Show the menu at (x, y) with the given items, clamped into the viewport.
   * Re-showing while open (a second right-click) simply replaces the items.
   */
  public show(x: number, y: number, items: UiContextMenuItemSpec[]): void {
    this.rawX = x;
    this.rawY = y;
    this.items = items;
    this.style.left = `${x}px`;
    this.style.top = `${y}px`;
    this.open = true;
    // Claim Escape while open: the menu is an overlay, and without joining the
    // stack a dialog opened over it would dismiss both on one keypress.
    pushOverlay(this);
    this.attachDismissListeners();
    // Measure once the menu is actually displayed, then clamp. The prototype
    // estimated (items×32 + 20); measuring clamps exactly.
    void this.updateComplete.then(() => this.clampToViewport());
  }

  public hide(): void {
    if (!this.open) return;
    this.open = false;
    removeOverlay(this);
    this.detachDismissListeners();
  }

  /**
   * Replace the item list, keeping position and open state. The items are a
   * snapshot taken at show(); a host whose items bind to state the primitive
   * cannot observe (the shared working-tree lock, for example) re-derives
   * them when that state changes, so an open menu disables/revives in step
   * instead of staying frozen at its show-time bindings.
   */
  public setItems(items: UiContextMenuItemSpec[]): void {
    this.items = items;
  }

  private clampToViewport(): void {
    const rect = this.getBoundingClientRect();
    const margin = 8;
    const left = Math.max(
      margin,
      Math.min(this.rawX, window.innerWidth - rect.width - margin)
    );
    const top = Math.max(
      margin,
      Math.min(this.rawY, window.innerHeight - rect.height - margin)
    );
    this.style.left = `${left}px`;
    this.style.top = `${top}px`;
  }

  private attachDismissListeners(): void {
    document.addEventListener('click', this.handleDocumentClick, true);
    document.addEventListener('keydown', this.handleDocumentKeyDown, true);
  }

  private detachDismissListeners(): void {
    document.removeEventListener('click', this.handleDocumentClick, true);
    document.removeEventListener('keydown', this.handleDocumentKeyDown, true);
  }

  private handleDocumentClick = (e: MouseEvent): void => {
    // Clicks on the menu's own items retarget to the host at the document
    // level (composed bubbling), so `e.target === this` covers inside clicks;
    // their handler hides the menu explicitly anyway.
    if (e.target !== this) {
      this.hide();
    }
  };

  private handleDocumentKeyDown = (e: KeyboardEvent): void => {
    // Only the topmost overlay owns Escape. A dialog opened over this menu
    // keeps the menu open when the key belongs to it — otherwise one keypress
    // would dismiss both.
    if (e.key === 'Escape' && this.open && isTopOverlay(this)) {
      e.preventDefault();
      this.hide();
    }
  };

  /**
   * ArrowUp/ArrowDown move focus between the enabled items, wrapping at the
   * ends — the same cycle the sidebar lists' inline menus implemented. Only
   * fires when focus is inside this menu (the listener is on the host, and a
   * keydown reaches it only by bubbling out of a focused .menu-item), so
   * arrows pressed anywhere else keep their normal meaning.
   */
  private handleHostKeyDown = (e: KeyboardEvent): void => {
    if (!this.open) return;
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const items = Array.from(
      this.shadowRoot!.querySelectorAll<HTMLButtonElement>('.menu-item:not([disabled])')
    );
    if (items.length === 0) return;
    const currentIndex = items.indexOf(this.shadowRoot!.activeElement as HTMLButtonElement);
    e.preventDefault();
    const next =
      e.key === 'ArrowDown'
        ? currentIndex < items.length - 1
          ? currentIndex + 1
          : 0
        : currentIndex > 0
          ? currentIndex - 1
          : items.length - 1;
    items[next]?.focus();
  };

  private handleItemClick(item: UiContextMenuItem): void {
    if (item.disabled) return;
    // The prototype hides FIRST, then runs the action — a destructive action
    // that opens a native confirm must not sit behind the menu it came from.
    this.hide();
    this.dispatchEvent(
      new CustomEvent('ctx-action', {
        detail: { action: item.action, arg: item.arg ?? '' },
        bubbles: true,
        composed: true,
      })
    );
  }

  render() {
    return html`${this.items.map((item) =>
      item === 'sep'
        ? html`<div class="menu-sep" role="separator"></div>`
        : html`
            <button
              class="menu-item"
              role="menuitem"
              ?disabled=${item.disabled ?? false}
              data-action=${item.action}
              data-arg=${item.arg ?? ''}
              @click=${() => this.handleItemClick(item)}
            >
              ${item.label}
            </button>
          `
    )}`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ui-context-menu': UiContextMenu;
  }
}