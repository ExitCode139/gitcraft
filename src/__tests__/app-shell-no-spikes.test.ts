/**
 * Regression pin: the app-shell must not mount temporary diagnostic spikes.
 *
 * The P2a Q2 drop probe (spike-dropzone-probe) was built for ONE manual test —
 * "does an OS file drop reach the page as HTML5, or does Tauri's window-level
 * drag-drop intercept it?" — and its own header ordered it removed before P2b.
 * It was never removed, and it shipped: a folder drag left its veil and panel
 * on screen permanently (nothing auto-hides a shown result), and users read it
 * as a mask that bricked the window. The Q2 question is now ANSWERED (the drop
 * arrives as a Tauri window drag-drop event carrying paths; window-drop.service
 * consumes it), so the probe has no remaining purpose. This test exists because
 * "remove before P2b" failed once as prose alone.
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
let cbId = 0;
(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: () => Promise.resolve(null),
  transformCallback: () => cbId++,
};

// ── Imports (after Tauri mock) ─────────────────────────────────────────────
import { expect, fixture, html } from '@open-wc/testing';
import type { AppShell } from '../ui/chrome/ui-shell.ts';
import '../ui/chrome/ui-shell.ts';

describe('app-shell carries no diagnostic spikes', () => {
  it('does not mount the Q2 drop probe (removed after its manual test)', async () => {
    const el = await fixture<AppShell>(html`<ui-shell></ui-shell>`);
    await el.updateComplete;

    // String comparisons, never elements: a failing chai assertion holding a
    // live DOM node hangs mocha's error formatter (circular refs).
    const light = el.innerHTML.includes('spike-dropzone-probe');
    const shadow = (el.shadowRoot?.innerHTML ?? '').includes('spike-dropzone-probe');
    expect(light, 'not in the light DOM').to.be.false;
    expect(shadow, 'not in the shadow DOM').to.be.false;
    expect(customElements.get('spike-dropzone-probe'), 'the element is not even defined').to.be.undefined;
  });
});