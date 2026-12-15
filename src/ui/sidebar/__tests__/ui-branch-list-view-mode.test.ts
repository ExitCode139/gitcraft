/**
 * ui-branch-list VIEW MODE (sidebar Local/Remote split):
 *
 *  - With `remoteName` + `branches` props the instance renders ONE remote's
 *    branches as a flat list and NEVER fetches: the data belongs to the owner
 *    instance (repositoryStore mirror), so a 6k-remote repo costs zero extra
 *    scans when a remote row is expanded.
 *  - Mutations inside a view instance reload through the existing
 *    `repository-refresh` window event (the owner reloads once), never via a
 *    second get_branches.
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
type MockInvoke = (command: string, args?: unknown) => Promise<unknown>;

let cbId = 0;
let mockInvoke: MockInvoke = () => Promise.resolve(null);
const invokeCalls: Array<{ command: string; args?: unknown }> = [];

(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: unknown) => {
    invokeCalls.push({ command, args });
    return mockInvoke(command, args);
  },
  transformCallback: () => cbId++,
};

// ── Imports (after Tauri mock) ─────────────────────────────────────────────
import { expect, fixture, html } from '@open-wc/testing';
import type { UiBranchList } from '../ui-branch-list.ts';
import '../ui-branch-list.ts';

const REPO_PATH = '/test/repo-view-mode';

interface MockBranch {
  name: string;
  shorthand: string;
  isHead: boolean;
  isRemote: boolean;
  upstream: string | null;
  targetOid: string;
  aheadBehind: null;
  isStale: boolean;
}

const BRANCHES: MockBranch[] = [
  { name: 'main', shorthand: 'main', isHead: true, isRemote: false, upstream: null, targetOid: 'a1', aheadBehind: null, isStale: false },
  { name: 'origin/a', shorthand: 'a', isHead: false, isRemote: true, upstream: null, targetOid: 'a2', aheadBehind: null, isStale: false },
  { name: 'origin/feature/b', shorthand: 'feature/b', isHead: false, isRemote: true, upstream: null, targetOid: 'a3', aheadBehind: null, isStale: false },
  { name: 'upstream/c', shorthand: 'c', isHead: false, isRemote: true, upstream: null, targetOid: 'a4', aheadBehind: null, isStale: false },
];

async function mountView(remoteName: string): Promise<UiBranchList> {
  mockInvoke = (command: string) => {
    if (command === 'get_branches') return Promise.resolve(BRANCHES);
    if (command === 'get_remotes') return Promise.resolve([]);
    if (command === 'get_hidden_branches') return Promise.resolve([]);
    if (command === 'get_branch_sort_mode') return Promise.resolve('name');
    if (command === 'checkout_with_autostash') {
      return Promise.resolve({ success: true, data: { success: true, stashed: false } });
    }
    if (command === 'plugin:dialog|message') return Promise.resolve('Ok');
    return Promise.resolve(null);
  };
  const el = await fixture<UiBranchList>(
    html`<ui-branch-list
      .repositoryPath=${REPO_PATH}
      .branches=${BRANCHES}
      .remoteName=${remoteName}
    ></ui-branch-list>`
  );
  await el.updateComplete;
  await new Promise((r) => setTimeout(r, 0));
  await el.updateComplete;
  return el;
}

function rowNames(el: UiBranchList): string[] {
  return Array.from(el.shadowRoot!.querySelectorAll('.branch-item .branch-name')).map(
    (n) => n.textContent!.trim()
  );
}

describe('ui-branch-list view mode (one remote, flat)', () => {
  beforeEach(() => {
    invokeCalls.length = 0;
  });

  it('renders only the requested remote\'s branches, flat', async () => {
    const el = await mountView('origin');

    expect(rowNames(el)).to.deep.equal(['a', 'feature/b']);
    expect(
      el.shadowRoot!.querySelector('.subgroup-header') === null,
      'view mode must not nest prefix subgroups'
    ).to.be.true;
    expect(
      el.shadowRoot!.querySelector('.group-header') === null,
      'view mode must not render group headers'
    ).to.be.true;
  });

  it('never invokes get_branches', async () => {
    await mountView('origin');

    const fetch = invokeCalls.find((c) => c.command === 'get_branches');
    expect(fetch === undefined, 'view mode must not fetch branches itself').to.be.true;
  });

  it('checkout dispatches repository-refresh and does not re-fetch', async () => {
    const el = await mountView('origin');
    const refreshes: Array<{ repoPath?: string; source?: string }> = [];
    const onRefresh = (e: Event): void => {
      refreshes.push((e as CustomEvent).detail ?? {});
    };
    window.addEventListener('repository-refresh', onRefresh);

    const rows = Array.from(el.shadowRoot!.querySelectorAll('.branch-item'));
    const target = rows.find((r) => r.textContent!.includes('feature/b'))!;
    target.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;
    window.removeEventListener('repository-refresh', onRefresh);

    expect(
      invokeCalls.some((c) => c.command === 'checkout_with_autostash'),
      'double click checks out the remote branch'
    ).to.be.true;
    expect(refreshes.length).to.be.greaterThan(0);
    expect(
      refreshes[0].repoPath === REPO_PATH && refreshes[0].source === undefined,
      'view mode reloads the OWNER via repository-refresh without a source tag'
    ).to.be.true;
    expect(
      invokeCalls.filter((c) => c.command === 'get_branches').length === 0,
      'no second get_branches from the view instance'
    ).to.be.true;
  });

  it('hosts no cleanup dialog and ignores open-branch-cleanup', async () => {
    // Every expanded remote embeds a view instance; if each rendered its own
    // cleanup dialog, the palette's single open-branch-cleanup event would
    // fan out into N+1 stacked modals.
    const el = await mountView('origin');
    expect(
      el.shadowRoot!.querySelector('ui-branch-cleanup-dialog') === null,
      'view mode renders no cleanup dialog'
    ).to.be.true;

    window.dispatchEvent(new CustomEvent('open-branch-cleanup'));
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;
    expect(
      el.shadowRoot!.querySelector('ui-branch-cleanup-dialog') === null,
      'the external open event opens nothing in a view instance'
    ).to.be.true;
  });

  it('collapse/remount cycles never fetch and never ask the owner', async () => {
    // gn-remote-list unmounts the embedded list on collapse and remounts it
    // on expand; the mount gate (viewInteractive) must keep that cycle free
    // of scans — otherwise every click re-triggers an owner get_branches.
    const el = await mountView('origin');
    const refreshes: unknown[] = [];
    const onRefresh = (): void => { refreshes.push(1); };
    window.addEventListener('repository-refresh', onRefresh);
    invokeCalls.length = 0;

    el.remove();
    document.body.append(el);
    await el.updateComplete;
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;
    window.removeEventListener('repository-refresh', onRefresh);

    expect(
      invokeCalls.filter((c) => c.command === 'get_branches').length === 0,
      'remounting a view instance never fetches'
    ).to.be.true;
    expect(refreshes.length === 0, 'remounting never asks the owner to rescan').to.be.true;
    expect(rowNames(el)).to.deep.equal(['a', 'feature/b']);
  });

  it('ignores untagged repository-refresh without fetching', async () => {
    const el = await mountView('origin');
    invokeCalls.length = 0;

    window.dispatchEvent(
      new CustomEvent('repository-refresh', { detail: { repoPath: REPO_PATH } })
    );
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;

    expect(
      invokeCalls.length === 0,
      'the view reacts only to its branches prop, never by fetching'
    ).to.be.true;
  });
});