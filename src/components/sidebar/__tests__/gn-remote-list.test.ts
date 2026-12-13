/**
 * gn-remote-list (P1-S2 Task 3): the Remotes group — lists remotes with
 * Fetch / Prune / Manage Remotes… in a right-click menu. All capabilities
 * reuse existing services (gitService.fetch / pruneRemoteTrackingBranches);
 * zero new git features, zero Rust changes.
 */

type MockInvoke = (command: string, args?: unknown) => Promise<unknown>;

let invokeHistory: Array<{ command: string; args?: unknown }> = [];
let mockInvoke: MockInvoke = () => Promise.resolve(null);

(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: unknown) => {
    invokeHistory.push({ command, args });
    return mockInvoke(command, args);
  },
  transformCallback: () => 1,
};

import { expect, fixture, html } from '@open-wc/testing';
import '../gn-remote-list.ts';
import type { GnRemoteList } from '../gn-remote-list.ts';
import type { Remote } from '../../../types/git.types.ts';

const REPO = '/test/repo';

const REMOTES: Remote[] = [
  { name: 'origin', url: 'https://example.com/origin.git', pushUrl: null },
  { name: 'upstream', url: 'https://example.com/upstream.git', pushUrl: null },
];

function setupDefaultMocks(): void {
  mockInvoke = async (command: string) => {
    switch (command) {
      case 'get_remotes':
        return REMOTES;
      case 'get_fetch_remote':
        return 'origin';
      case 'fetch':
      case 'prune_remote_tracking_branches':
        return { pruned: 0 };
      default:
        return null;
    }
  };
}

async function renderList(): Promise<GnRemoteList> {
  const el = await fixture<GnRemoteList>(
    html`<gn-remote-list .repositoryPath=${REPO}></gn-remote-list>`
  );
  await el.updateComplete;
  await new Promise((r) => setTimeout(r, 50));
  await el.updateComplete;
  return el;
}

function rowsOf(el: GnRemoteList): HTMLElement[] {
  return Array.from(el.shadowRoot!.querySelectorAll('.remote-row-header'));
}

describe('gn-remote-list', () => {
  beforeEach(() => {
    invokeHistory = [];
    setupDefaultMocks();
  });

  afterEach(() => {
    window.dispatchEvent(new CustomEvent('repository-refresh', { detail: {} }));
  });

  it('lists remotes with name and url', async () => {
    const el = await renderList();
    const rows = rowsOf(el);
    expect(rows.length).to.equal(2);
    expect(rows[0].textContent).to.contain('origin');
    expect(rows[0].textContent).to.contain('https://example.com/origin.git');
    expect(rows[1].textContent).to.contain('upstream');
  });

  it('shows a "No remotes" placeholder when there are none', async () => {
    mockInvoke = async (command: string) =>
      command === 'get_remotes' ? [] : null;
    const el = await renderList();
    expect(rowsOf(el).length).to.equal(0);
    expect(el.shadowRoot!.textContent).to.contain('No remotes');
  });

  it('shows an error placeholder when get_remotes fails', async () => {
    mockInvoke = async (command: string) => {
      if (command === 'get_remotes') throw { code: 'X', message: 'boom' };
      return null;
    };
    const el = await renderList();
    const hint = el.shadowRoot!.querySelector('.error-hint');
    expect(hint, 'error placeholder rendered').to.exist;
    expect(hint!.textContent).to.contain('boom');
  });

  it('right-click offers Fetch / Prune / Manage Remotes…', async () => {
    const el = await renderList();
    rowsOf(el)[0].dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, composed: true })
    );
    await el.updateComplete;

    const labels = Array.from(
      el.shadowRoot!.querySelectorAll('.context-menu-item')
    ).map((m) => m.textContent!.trim());
    expect(labels).to.include('Fetch');
    expect(labels).to.include('Prune');
    expect(labels).to.include('Manage Remotes…');
  });

  it('Fetch invokes the fetch command scoped to the clicked remote', async () => {
    const el = await renderList();
    rowsOf(el)[0].dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, composed: true })
    );
    await el.updateComplete;

    const fetchItem = Array.from(
      el.shadowRoot!.querySelectorAll('.context-menu-item')
    ).find((m) => m.textContent!.trim() === 'Fetch') as HTMLElement;
    expect(fetchItem, 'Fetch item').to.exist;

    let refreshSource: string | null = null;
    const onRefresh = (e: Event) => {
      refreshSource = (e as CustomEvent).detail?.source ?? null;
    };
    window.addEventListener('repository-refresh', onRefresh);

    fetchItem.click();
    await new Promise((r) => setTimeout(r, 80));
    await el.updateComplete;
    window.removeEventListener('repository-refresh', onRefresh);

    const fetchCalls = invokeHistory.filter((h) => h.command === 'fetch');
    expect(fetchCalls.length, 'fetch invoked').to.equal(1);
    const args = fetchCalls[0].args as { path?: string; remote?: string };
    expect(args.path).to.equal(REPO);
    expect(args.remote).to.equal('origin');
    // Guardrail 5: refresh carries the sidebar source tag (no loop).
    expect(refreshSource).to.equal('sidebar-panel');
  });

  it('Prune invokes prune_remote_tracking_branches for the clicked remote', async () => {
    const el = await renderList();
    rowsOf(el)[0].dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, composed: true })
    );
    await el.updateComplete;

    const pruneItem = Array.from(
      el.shadowRoot!.querySelectorAll('.context-menu-item')
    ).find((m) => m.textContent!.trim() === 'Prune') as HTMLElement;
    expect(pruneItem, 'Prune item').to.exist;
    pruneItem.click();
    await new Promise((r) => setTimeout(r, 80));
    await el.updateComplete;

    const pruneCalls = invokeHistory.filter(
      (h) => h.command === 'prune_remote_tracking_branches'
    );
    expect(pruneCalls.length, 'prune invoked').to.equal(1);
  });

  it('Manage Remotes… dispatches manage-remotes (bubbles, composed)', async () => {
    const el = await renderList();
    let dispatched = false;
    el.addEventListener('manage-remotes', () => {
      dispatched = true;
    });

    rowsOf(el)[0].dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, composed: true })
    );
    await el.updateComplete;

    const manageItem = Array.from(
      el.shadowRoot!.querySelectorAll('.context-menu-item')
    ).find((m) => m.textContent!.includes('Manage Remotes')) as HTMLElement;
    expect(manageItem, 'Manage item').to.exist;
    manageItem.click();
    await el.updateComplete;

    expect(dispatched, 'manage-remotes dispatched').to.be.true;
  });
});