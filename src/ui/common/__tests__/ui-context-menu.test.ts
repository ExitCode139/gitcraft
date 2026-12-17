/**
 * ui-context-menu contract tests (Tower UI rewrite, Task 9).
 *
 * Pins the primitive's behavior against the prototype vocabulary
 * (docs/prototypes/2026-12-13-tower-replica.html #ctx-menu):
 *  - show(x, y, items) renders items and reflects [open]
 *  - item click hides the menu BEFORE dispatching ctx-action {action, arg}
 *  - 'sep' renders a divider, not a button
 *  - disabled items never dispatch
 *  - an outside click hides; Escape hides
 *  - the menu clamps into the viewport instead of overflowing it
 */

import { expect, fixture, html, aTimeout } from '@open-wc/testing';
import '../ui-context-menu.ts';
import type { UiContextMenu, UiContextMenuItemSpec } from '../ui-context-menu.ts';
import { pushOverlay, removeOverlay } from '../../../utils/overlay-stack.ts';

async function mount(): Promise<UiContextMenu> {
  const el = await fixture<UiContextMenu>(html`<ui-context-menu></ui-context-menu>`);
  return el;
}

function itemButtons(el: UiContextMenu): HTMLButtonElement[] {
  return Array.from(el.shadowRoot!.querySelectorAll('button.menu-item'));
}

describe('ui-context-menu', () => {
  it('starts closed and renders nothing', async () => {
    const el = await mount();
    expect(el.hasAttribute('open'), 'closed by default').to.be.false;
    expect(itemButtons(el), 'no items before show()').to.have.length(0);
  });

  it('show() renders every item spec and opens', async () => {
    const el = await mount();
    const items: UiContextMenuItemSpec[] = [
      { label: 'Fetch', action: 'fetch' },
      { label: 'Pull', action: 'pull', arg: 'origin/main' },
      'sep',
      { label: 'Delete', action: 'delete', disabled: true },
    ];
    el.show(100, 200, items);
    await el.updateComplete;

    expect(el.hasAttribute('open'), 'show() opens').to.be.true;
    expect(el.style.left, 'positioned at x').to.equal('100px');
    expect(el.style.top, 'positioned at y').to.equal('200px');
    const buttons = itemButtons(el);
    expect(buttons, 'seps are not buttons').to.have.length(3);
    expect(buttons.map((b) => b.textContent!.trim())).to.deep.equal(['Fetch', 'Pull', 'Delete']);
    expect(el.shadowRoot!.querySelectorAll('.menu-sep'), 'one divider').to.have.length(1);
    expect(buttons[2].disabled, 'disabled item renders disabled').to.be.true;
  });

  it('item click hides the menu before dispatching ctx-action', async () => {
    const el = await mount();
    el.show(50, 50, [{ label: 'Fetch', action: 'fetch' }]);
    await el.updateComplete;

    let openWhenFired: boolean | null = null;
    el.addEventListener('ctx-action', () => {
      openWhenFired = el.open;
    });

    itemButtons(el)[0].click();
    await el.updateComplete;

    expect(el.open, 'menu hidden after click').to.be.false;
    expect(el.hasAttribute('open'), 'open attribute removed').to.be.false;
    expect(openWhenFired, 'the menu was already hidden when the action fired').to.be.false;
  });

  it('ctx-action carries action and arg', async () => {
    const el = await mount();
    el.show(50, 50, [{ label: 'Checkout', action: 'checkout', arg: 'feature/x' }]);
    await el.updateComplete;

    let detail: { action: string; arg: string } | null = null;
    el.addEventListener('ctx-action', (e) => {
      detail = (e as CustomEvent).detail;
    });

    itemButtons(el)[0].click();
    await el.updateComplete;

    expect(detail).to.deep.equal({ action: 'checkout', arg: 'feature/x' });
  });

  it('a click without an arg dispatches an empty-string arg', async () => {
    const el = await mount();
    el.show(50, 50, [{ label: 'Fetch', action: 'fetch' }]);
    await el.updateComplete;

    let detail: { action: string; arg: string } | null = null;
    el.addEventListener('ctx-action', (e) => {
      detail = (e as CustomEvent).detail;
    });

    itemButtons(el)[0].click();
    await el.updateComplete;

    expect(detail).to.deep.equal({ action: 'fetch', arg: '' });
  });

  it('disabled items never dispatch', async () => {
    const el = await mount();
    el.show(50, 50, [{ label: 'Delete', action: 'delete', disabled: true }]);
    await el.updateComplete;

    let fired = false;
    el.addEventListener('ctx-action', () => {
      fired = true;
    });

    // Disabled buttons swallow their own click; call the guard path directly
    // to pin the contract even if the browser would not deliver the event.
    const button = itemButtons(el)[0];
    expect(button.disabled, 'guard precondition').to.be.true;
    button.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
    await el.updateComplete;

    expect(fired, 'no ctx-action for disabled items').to.be.false;
  });

  it('an outside click hides the menu', async () => {
    const el = await mount();
    el.show(50, 50, [{ label: 'Fetch', action: 'fetch' }]);
    await el.updateComplete;

    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
    await el.updateComplete;

    expect(el.open, 'outside click hides').to.be.false;
  });

  it('Escape hides the menu', async () => {
    const el = await mount();
    el.show(50, 50, [{ label: 'Fetch', action: 'fetch' }]);
    await el.updateComplete;

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await el.updateComplete;

    expect(el.open, 'Escape hides').to.be.false;
  });

  it('ignores Escape while another overlay is stacked on top', async () => {
    const el = await mount();
    el.show(50, 50, [{ label: 'Fetch', action: 'fetch' }]);
    await el.updateComplete;

    // A dialog opens over the menu and claims Escape ownership.
    const topOverlay = {};
    pushOverlay(topOverlay);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await el.updateComplete;
    expect(el.open, 'a lower overlay does not dismiss the menu').to.be.true;

    // With the dialog gone the menu is topmost again — and since it was never
    // dismissed, the next Escape closes it (and tears it off the stack).
    removeOverlay(topOverlay);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await el.updateComplete;
    expect(el.open, 'topmost again: Escape closes the menu').to.be.false;
  });

  it('ArrowDown/ArrowUp cycle focus between enabled items, wrapping at the ends', async () => {
    const el = await mount();
    el.show(50, 50, [
      { label: 'One', action: 'one' },
      { label: 'Two', action: 'two', disabled: true },
      { label: 'Three', action: 'three' },
    ]);
    await el.updateComplete;

    const buttons = itemButtons(el);
    // Keyboard events are composed, so a key pressed on a focused .menu-item
    // bubbles out of the shadow root to the host listener — mirror that here.
    const press = (key: string): void => {
      const active = el.shadowRoot!.activeElement as HTMLElement;
      active.dispatchEvent(
        new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, composed: true })
      );
    };

    buttons[0].focus();
    press('ArrowDown'); // One -> Three (the disabled Two is skipped)
    expect(el.shadowRoot!.activeElement, 'skips disabled items').to.equal(buttons[2]);

    press('ArrowDown'); // Three -> One (wrap forward)
    expect(el.shadowRoot!.activeElement, 'wraps forward').to.equal(buttons[0]);

    press('ArrowUp'); // One -> Three (wrap backward)
    expect(el.shadowRoot!.activeElement, 'wraps backward').to.equal(buttons[2]);
  });

  it('does not steal Arrow keys when focus is outside the menu', async () => {
    const el = await mount();
    el.show(50, 50, [{ label: 'One', action: 'one' }]);
    await el.updateComplete;

    // Focus something OUTSIDE the menu; a keydown there never crosses the menu
    // host, so the cycle must not engage.
    const outside = document.createElement('button');
    document.body.appendChild(outside);
    outside.focus();
    outside.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, composed: true })
    );
    expect(el.shadowRoot!.activeElement, 'no item stolen into the menu').to.not.equal(
      el.shadowRoot!.querySelector('.menu-item')
    );
    outside.remove();
  });

  it('re-showing replaces the items', async () => {
    const el = await mount();
    el.show(50, 50, [{ label: 'One', action: 'one' }]);
    await el.updateComplete;
    el.show(60, 60, [{ label: 'Two', action: 'two' }]);
    await el.updateComplete;

    expect(itemButtons(el)).to.have.length(1);
    expect(itemButtons(el)[0].textContent!.trim()).to.equal('Two');
    expect(el.open, 'still open').to.be.true;
  });

  it('clamps into the viewport near the right/bottom edge', async () => {
    const el = await mount();
    const many: UiContextMenuItemSpec[] = Array.from({ length: 12 }, (_, i) => ({
      label: `Item ${i}`,
      action: `item-${i}`,
    }));
    // Ask for a position the menu cannot fit into; clamping must pull it back.
    el.show(window.innerWidth - 4, window.innerHeight - 4, many);
    await el.updateComplete;
    await aTimeout(10); // the clamp runs in a .then after updateComplete

    const rect = el.getBoundingClientRect();
    expect(rect.right, 'does not overflow right').to.be.at.most(window.innerWidth);
    expect(rect.bottom, 'does not overflow bottom').to.be.at.most(window.innerHeight);
    expect(rect.left, 'stays inside the left margin').to.be.at.least(0);
    expect(rect.top, 'stays inside the top margin').to.be.at.least(0);
  });

  it('setItems() replaces the items without moving or closing the menu', async () => {
    const el = await mount();
    el.show(50, 50, [{ label: 'One', action: 'one' }]);
    await el.updateComplete;
    await aTimeout(10); // let the clamp settle so the position is comparable
    const leftBefore = el.style.left;
    const topBefore = el.style.top;

    el.setItems([
      { label: 'One', action: 'one', disabled: true },
      { label: 'Two', action: 'two' },
    ]);
    await el.updateComplete;

    expect(el.open, 'stays open').to.be.true;
    expect(el.style.left, 'position untouched').to.equal(leftBefore);
    expect(el.style.top, 'position untouched').to.equal(topBefore);
    const buttons = itemButtons(el);
    expect(buttons).to.have.length(2);
    expect(buttons[0].hasAttribute('disabled'), 'fresh disabled binding').to.be.true;
    expect(buttons[1].hasAttribute('disabled'), 'fresh enabled binding').to.be.false;
  });
});