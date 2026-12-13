/**
 * gn-branch-list owner layout (sidebar Local/Remote split):
 *
 *  - The owner renders ONLY local branches in ONE flat list: no group
 *    headers, no prefix sub-groups, and remote branches live exclusively
 *    in the REMOTE block (gn-remote-list embedded view instances).
 *  - Search and sort keep working on the flat list.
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
import { dragDropService } from '../../../services/drag-drop.service.ts';
import type { GnBranchList } from '../gn-branch-list.ts';
import '../gn-branch-list.ts';

const REPO_PATH = '/test/repo-flat';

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
  { name: 'feature/x', shorthand: 'feature/x', isHead: false, isRemote: false, upstream: null, targetOid: 'a2', aheadBehind: null, isStale: false },
  { name: 'origin/a', shorthand: 'a', isHead: false, isRemote: true, upstream: null, targetOid: 'a3', aheadBehind: null, isStale: false },
  { name: 'origin/feature/b', shorthand: 'feature/b', isHead: false, isRemote: true, upstream: null, targetOid: 'a4', aheadBehind: null, isStale: false },
];

async function mount(): Promise<GnBranchList> {
  mockInvoke = (command: string) => {
    if (command === 'get_branches') return Promise.resolve(BRANCHES);
    if (command === 'get_remotes') return Promise.resolve([]);
    if (command === 'get_hidden_branches') return Promise.resolve([]);
    if (command === 'get_branch_sort_mode') return Promise.resolve('name');
    if (command === 'plugin:dialog|message') return Promise.resolve('Ok');
    return Promise.resolve(null);
  };
  const el = await fixture<GnBranchList>(
    html`<gn-branch-list .repositoryPath=${REPO_PATH}></gn-branch-list>`
  );
  await el.updateComplete;
  await new Promise((r) => setTimeout(r, 0));
  await el.updateComplete;
  return el;
}

function rowNames(el: GnBranchList): string[] {
  return Array.from(
    el.shadowRoot!.querySelectorAll('.branch-item .branch-name')
  ).map((n) => n.textContent!.trim());
}

describe('gn-branch-list owner layout (flat local)', () => {
  beforeEach(() => {
    invokeCalls.length = 0;
  });

  it('renders local branches in one flat list with no headers', async () => {
    const el = await mount();

    expect(rowNames(el)).to.deep.equal(['main', 'feature/x']);
    expect(
      el.shadowRoot!.querySelector('.subgroup-header') === null,
      'no prefix sub-groups'
    ).to.be.true;
    expect(
      el.shadowRoot!.querySelector('.group-header') === null,
      'no group headers'
    ).to.be.true;
    const lists = el.shadowRoot!.querySelectorAll('.branch-list');
    expect(lists.length).to.equal(1, 'exactly one branch list');
    expect(lists[0].querySelectorAll('.branch-item').length).to.equal(2);
  });

  it('never renders remote branches', async () => {
    const el = await mount();

    const names = rowNames(el);
    expect(
      !names.includes('a') && !names.includes('feature/b'),
      'remote branches belong to the REMOTE block only'
    ).to.be.true;
  });

  it('search still filters the flat list', async () => {
    const el = await mount();

    // Search lives behind the filter toggle button (existing UI behavior).
    const toggle = Array.from(
      el.shadowRoot!.querySelectorAll('.controls-btn')
    ).find((b) => b.getAttribute('aria-label') === 'Filter branches') as
      | HTMLButtonElement
      | undefined;
    expect(toggle, 'filter toggle present').to.exist;
    toggle!.click();
    await el.updateComplete;

    const input = el.shadowRoot!.querySelector('.filter-input') as
      | HTMLInputElement
      | null;
    expect(input, 'filter input present').to.exist;
    input!.value = 'main';
    input!.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    await el.updateComplete;

    expect(rowNames(el)).to.deep.equal(['main']);

    input!.value = '';
    input!.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    await el.updateComplete;
    expect(rowNames(el)).to.deep.equal(['main', 'feature/x']);
  });

  it('accepts a drag started in ANOTHER list instance', async () => {
    // Local and remote rows live in different gn-branch-list instances now;
    // a drag begun over a remote row must still highlight a local drop
    // target (dragDropService is global, instance state is not).
    const el = await mount();
    const remoteDrag: MockBranch = {
      name: 'origin/a',
      shorthand: 'a',
      isHead: false,
      isRemote: true,
      upstream: null,
      targetOid: 'x1',
      aheadBehind: null,
      isStale: false,
    };
    dragDropService.startDrag({ type: 'branch', data: remoteDrag });

    const target = Array.from(
      el.shadowRoot!.querySelectorAll('.branch-item')
    ).find((r) => r.textContent!.includes('feature/x'))!;
    const dt = new DataTransfer();
    target.dispatchEvent(new DragEvent('dragenter', { bubbles: true, composed: true, dataTransfer: dt }));
    target.dispatchEvent(new DragEvent('dragover', { bubbles: true, composed: true, dataTransfer: dt }));
    await el.updateComplete;

    expect(target.classList.contains('drop-target'), 'remote drag highlights a local row').to.be.true;
    dragDropService.endDrag();
  });
});