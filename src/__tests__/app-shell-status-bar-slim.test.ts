/**
 * P1-S5c Task 10: the status bar slims down to repository facts. The
 * context dashboard (accounts, integrations, remote op buttons) leaves the
 * footer; accounts live in Settings → Profiles & Accounts, whose entry the
 * shell must keep routing to the profile manager dialog.
 *
 * What is pinned:
 * - with a repo active the footer renders the repo path but NO
 *   gn-context-dashboard;
 * - the Settings dialog's "Open Profiles & Accounts" button still opens the
 *   profile manager through the shell wiring (the dashboard's account
 *   surface is gone, this is the remaining route).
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
import { repositoryStore } from '../stores/index.ts';
import { dialogs } from '../stores/dialog.store.ts';
import type { Repository } from '../types/git.types.ts';

const REPO = '/repo/active';

/* eslint-disable @typescript-eslint/no-explicit-any */

function mockRepo(): Repository {
  return {
    path: REPO,
    name: 'active',
    isValid: true,
    isBare: false,
    headRef: 'main',
    detachedHeadOid: null,
    state: 'clean',
    isShallow: false,
    isPartialClone: false,
    cloneFilter: null,
  };
}

async function mountShell(): Promise<AppShell> {
  const el = await fixture<AppShell>(html`<ui-shell></ui-shell>`);
  (el as any).activeRepository = { repository: mockRepo() };
  await new Promise((r) => setTimeout(r, 50));
  await el.updateComplete;
  return el;
}

describe('app-shell status bar slimming (S5c Task 10)', () => {
  beforeEach(() => {
    localStorage.clear();
    dialogs.reset();
    repositoryStore.getState().reset();
  });

  afterEach(() => {
    dialogs.reset();
  });

  it('renders the repo path without the context dashboard', async () => {
    const el = await mountShell();
    // Tower rewrite Task 3: the footer is the ui-statusbar component now.
    const bar = el.shadowRoot!.querySelector('ui-statusbar');
    expect(bar === null, 'the status bar exists with a repo open').to.be.false;
    expect(
      bar!.shadowRoot!.querySelector('gn-context-dashboard') === null,
      'the dashboard left the status bar — accounts live in Settings now'
    ).to.be.true;
    expect(
      bar!.shadowRoot!.querySelector('.s-path')?.textContent,
      'the repo path stays'
    ).to.equal(REPO);
  });

  it('Settings → Profiles & Accounts still opens the profile manager', async () => {
    const el = await mountShell();
    dialogs.open('settings');
    await el.updateComplete;

    const settings = el.shadowRoot!.querySelector('ui-settings-dialog') as any;
    expect(settings === null, 'the settings dialog mounts').to.be.false;

    const buttons = Array.from(
      settings.shadowRoot!.querySelectorAll('button')
    ) as HTMLButtonElement[];
    const openBtn = buttons.find((b) =>
      b.textContent?.includes('Open Profiles & Accounts')
    );
    expect(openBtn, 'the Profiles & Accounts entry is rendered').to.exist;

    openBtn!.click();
    await el.updateComplete;
    expect(
      dialogs.isOpen('profileManager'),
      'the shell routes the settings entry to the profile manager'
    ).to.be.true;
  });
});
/* eslint-enable @typescript-eslint/no-explicit-any */