/**
 * gn-output-bar (P1-S1 Task 6): the persistent slim strip above the status
 * bar. One line — status dot + latest repo-filtered command + entry count +
 * expand arrow — that makes the output log discoverable without opening the
 * expanded panel. The panel itself stays the dialogStore-gated container;
 * the bar only ever emits 'toggle'.
 */

import { expect, fixture, html } from '@open-wc/testing';

(globalThis as unknown as {
  __TAURI_INTERNALS__: { invoke: (command: string, args?: unknown) => Promise<unknown> };
}).__TAURI_INTERNALS__ = {
  invoke: async () => null,
};

import '../gn-output-bar.ts';
import type { GnOutputBar } from '../gn-output-bar.ts';
import {
  logGitCommand,
  clearLogEntries,
} from '../../../services/output-log.service.ts';

describe('gn-output-bar', () => {
  beforeEach(() => {
    clearLogEntries();
  });

  it('shows the latest repo-filtered entry command and status dot', async () => {
    // Entries for TWO repos: the bar must only ever show repo one's lines.
    logGitCommand('checkout', '', true, { repoPath: '/repo/one', gitCommand: 'git checkout main' });
    logGitCommand('push', 'authentication failed', false, { repoPath: '/repo/one' });
    logGitCommand('fetch', '', true, { repoPath: '/repo/two' });

    const el = await fixture<GnOutputBar>(
      html`<gn-output-bar repositoryPath="/repo/one"></gn-output-bar>`
    );
    await el.updateComplete;

    const command = el.shadowRoot!.querySelector('.bar-command');
    expect(command, 'latest command rendered').to.exist;
    expect(command!.textContent).to.contain('push');
    // The other repo's command must not leak into this repo's bar.
    expect(el.shadowRoot!.textContent, 'repo two excluded').to.not.contain('fetch');
    // Latest entry failed → red dot.
    expect(el.shadowRoot!.querySelector('.bar-dot.failure'), 'failure dot').to.exist;
    // Count reflects the filtered set (2 entries for repo one).
    expect(el.shadowRoot!.querySelector('.bar-count')!.textContent).to.contain('2');
  });

  it('emits toggle on click; renders placeholder when log is empty', async () => {
    const el = await fixture<GnOutputBar>(
      html`<gn-output-bar repositoryPath="/repo/one"></gn-output-bar>`
    );
    await el.updateComplete;

    // Empty log → placeholder, not an empty strip.
    const placeholder = el.shadowRoot!.querySelector('.bar-placeholder');
    expect(placeholder, 'placeholder when empty').to.exist;
    expect(placeholder!.textContent).to.contain('Output');

    // Clicking the bar asks the shell to toggle the expanded panel.
    let toggled = false;
    el.addEventListener('toggle', () => {
      toggled = true;
    });
    el.shadowRoot!
      .querySelector('.bar')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
    expect(toggled, 'toggle event emitted').to.be.true;
  });
});