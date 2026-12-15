/**
 * Task 11 RED suite — the welcome screen on tower language.
 *
 * Pins the two surfaces the brief names (repo list + drop overlay) plus the
 * token-swap contract: the ported component must speak the tower palette
 * (no legacy --color-* tokens survive in its styles).
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
const invokeCallArgs: Array<{ command: string; args: Record<string, unknown> }> = [];
const mockResponses: Record<string, (args: Record<string, unknown>) => unknown> = {};

let cbId = 0;
(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: Record<string, unknown>) => {
    invokeCallArgs.push({ command, args: args || {} });
    const handler = mockResponses[command];
    try {
      return Promise.resolve(handler ? handler(args || {}) : null);
    } catch (err) {
      return Promise.reject(err);
    }
  },
  transformCallback: () => cbId++,
};

// ── Imports (after Tauri mock) ─────────────────────────────────────────────
import { expect, fixture, html } from '@open-wc/testing';
import '../welcome/ui-welcome.ts';
import type { UiWelcome } from '../welcome/ui-welcome.ts';
import { repositoryStore } from '../../stores/index.ts';

describe('ui-welcome tower surface', () => {
  let el: UiWelcome;

  beforeEach(() => {
    invokeCallArgs.length = 0;
    for (const key of Object.keys(mockResponses)) {
      delete mockResponses[key];
    }
    repositoryStore.getState().reset();
  });

  afterEach(() => {
    repositoryStore.getState().reset();
  });

  it('renders the recent-repository list from the store', async () => {
    // Most recent first ⇒ rendered order is alpha, beta.
    repositoryStore.getState().addRecentRepository('/repos/beta', 'beta');
    repositoryStore.getState().addRecentRepository('/repos/alpha', 'alpha');

    el = await fixture<UiWelcome>(html`<ui-welcome></ui-welcome>`);
    await el.updateComplete;

    const rows = [...el.shadowRoot!.querySelectorAll('.recent-item')];
    expect(rows.length).to.equal(2);
    expect(rows[0].querySelector('.recent-name')!.textContent).to.equal('alpha');
    expect(rows[1].querySelector('.recent-path')!.textContent).to.equal('/repos/beta');
    // The remove control stays a real descendant of its own row.
    expect(rows[0].querySelector('.recent-remove')).to.not.equal(null);
  });

  it('shows the empty recent state when no repository was opened yet', async () => {
    el = await fixture<UiWelcome>(html`<ui-welcome></ui-welcome>`);
    await el.updateComplete;

    expect(el.shadowRoot!.querySelector('.recent-item')).to.equal(null);
    expect(el.shadowRoot!.querySelector('.empty-recent')!.textContent)
      .to.contain('No recent repositories');
  });

  it('renders the drop overlay in tower language when a folder is dragged in', async () => {
    el = await fixture<UiWelcome>(html`<ui-welcome></ui-welcome>`);
    expect(el.shadowRoot!.querySelector('.drop-overlay')).to.equal(null);

    el.dragActive = true;
    await el.updateComplete;

    const overlay = el.shadowRoot!.querySelector('.drop-overlay');
    expect(overlay).to.not.equal(null);
    expect(overlay!.getAttribute('role')).to.equal('status');
    expect(overlay!.querySelector('.drop-overlay-title')!.textContent)
      .to.contain('Drop a folder to open it');
  });

  it('carries the tower palette — no legacy --color-* tokens in its styles', async () => {
    el = await fixture<UiWelcome>(html`<ui-welcome></ui-welcome>`);
    const styles = (el.constructor as unknown as { styles: Array<{ cssText: string }> }).styles;
    const cssText = styles.map((s) => s.cssText).join('\n');
    expect(cssText).to.not.contain('--color-');
    // Positive signal: the ported styles consume the tower tokens.
    expect(cssText).to.contain('var(--accent)');
  });
});