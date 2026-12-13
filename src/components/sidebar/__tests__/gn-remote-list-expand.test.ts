/**
 * gn-remote-list expansion (sidebar Local/Remote split):
 *
 *  - Every remote row lists its branches INLINE when expanded, and remotes
 *    start EXPANDED ("尽量都展开") so a click on origin reveals its list
 *    instead of doing nothing.
 *  - Expansion state and branch counts are per repo path: collapsing origin
 *    in one tab never collapses it in another.
 *  - The inline list is a gn-branch-list VIEW instance fed from
 *    repositoryStore (the owner's mirror), so expanding costs zero scans and
 *    store updates flow through without rebinding.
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
import type { GnRemoteList } from '../gn-remote-list.ts';
import '../gn-remote-list.ts';
import { repositoryStore } from '../../../stores/repository.store.ts';

const REPO_A = '/test/repo-expand-a';
const REPO_B = '/test/repo-expand-b';

const REMOTES = [
  { name: 'origin', url: 'https://github.com/microsoft/vscode.git' },
  { name: 'upstream', url: 'https://github.com/microsoft/vscode-upstream.git' },
];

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

function remoteBranch(name: string): MockBranch {
  return {
    name,
    shorthand: name.split('/').slice(1).join('/'),
    isHead: false,
    isRemote: true,
    upstream: null,
    targetOid: 'oid',
    aheadBehind: null,
    isStale: false,
  };
}

const BRANCHES_A: MockBranch[] = [
  remoteBranch('origin/a'),
  remoteBranch('origin/feature/b'),
  remoteBranch('upstream/c'),
];

function seedStore(path: string, branches: MockBranch[]): void {
  repositoryStore.setState({
    openRepositories: [
      {
        repository: { path, name: path.split('/').pop(), remote: null },
        branches,
        currentBranch: null,
        remotes: REMOTES,
        status: [],
      },
    ] as never,
    activeIndex: 0,
  });
}

async function settle(el: GnRemoteList): Promise<void> {
  await el.updateComplete;
  await new Promise((r) => setTimeout(r, 0));
  await el.updateComplete;
  await Promise.all(
    Array.from(el.shadowRoot!.querySelectorAll('gn-branch-list')).map((inner) =>
      (inner as unknown as { updateComplete: Promise<unknown> }).updateComplete
    )
  );
}

async function mount(path: string): Promise<GnRemoteList> {
  mockInvoke = (command: string) => {
    if (command === 'get_remotes') return Promise.resolve(REMOTES);
    if (command === 'get_hidden_branches') return Promise.resolve([]);
    if (command === 'get_branch_sort_mode') return Promise.resolve('name');
    if (command === 'plugin:dialog|message') return Promise.resolve('Ok');
    return Promise.resolve(null);
  };
  const el = await fixture<GnRemoteList>(
    html`<gn-remote-list .repositoryPath=${path}></gn-remote-list>`
  );
  await settle(el);
  return el;
}

function embeddedFor(el: GnRemoteList, remoteName: string): Element | null {
  return Array.from(el.shadowRoot!.querySelectorAll('gn-branch-list')).find(
    (inner) => (inner as unknown as { remoteName: string }).remoteName === remoteName
  ) ?? null;
}

function innerRows(inner: Element): string[] {
  return Array.from(
    (inner.shadowRoot as ShadowRoot).querySelectorAll('.branch-item .branch-name')
  ).map((n) => n.textContent!.trim());
}

describe('gn-remote-list expansion', () => {
  beforeEach(() => {
    invokeCalls.length = 0;
    seedStore(REPO_A, BRANCHES_A);
  });

  afterEach(() => {
    repositoryStore.setState({ openRepositories: [] as never, activeIndex: -1 });
  });

  it('remote rows show counts and embedded flat lists by default', async () => {
    const el = await mount(REPO_A);

    const rows = el.shadowRoot!.querySelectorAll('.remote-row');
    expect(rows.length).to.equal(2);
    expect(rows[0].querySelector('.remote-count')!.textContent!.trim()).to.equal('2');

    const origin = embeddedFor(el, 'origin');
    expect(origin !== null, 'origin starts expanded').to.be.true;
    expect(innerRows(origin!)).to.deep.equal(['a', 'feature/b']);
    expect(
      (origin!.shadowRoot as ShadowRoot).querySelector('.subgroup-header') === null,
      'no second-level prefix groups'
    ).to.be.true;
  });

  it('left click collapses and re-expands a remote', async () => {
    const el = await mount(REPO_A);

    el.shadowRoot!.querySelector('.remote-row-header')!.dispatchEvent(
      new MouseEvent('click', { bubbles: true, composed: true })
    );
    await settle(el);
    expect(embeddedFor(el, 'origin') === null, 'collapse unmounts the list').to.be.true;

    el.shadowRoot!.querySelector('.remote-row-header')!.dispatchEvent(
      new MouseEvent('click', { bubbles: true, composed: true })
    );
    await settle(el);
    expect(embeddedFor(el, 'origin') !== null, 're-expand remounts it').to.be.true;
  });

  it('collapse state is per repo path', async () => {
    const el = await mount(REPO_A);
    el.shadowRoot!.querySelector('.remote-row-header')!.dispatchEvent(
      new MouseEvent('click', { bubbles: true, composed: true })
    );
    await settle(el);

    seedStore(REPO_B, BRANCHES_A);
    (el as unknown as { repositoryPath: string }).repositoryPath = REPO_B;
    await settle(el);

    expect(
      embeddedFor(el, 'origin') !== null,
      'origin expanded again in repo B despite being collapsed in repo A'
    ).to.be.true;
  });

  it('count and list follow repositoryStore updates without rebinding', async () => {
    const el = await mount(REPO_A);
    expect(el.shadowRoot!.querySelector('.remote-count')!.textContent!.trim()).to.equal('2');

    seedStore(REPO_A, [...BRANCHES_A, remoteBranch('origin/feature/b2')]);
    await settle(el);

    expect(el.shadowRoot!.querySelector('.remote-count')!.textContent!.trim()).to.equal('3');
    expect(innerRows(embeddedFor(el, 'origin')!)).to.deep.equal([
      'a',
      'feature/b',
      'feature/b2',
    ]);
  });

  it('filtering one embedded list does not affect the other', async () => {
    const el = await mount(REPO_A);
    const origin = embeddedFor(el, 'origin')!;
    const upstream = embeddedFor(el, 'upstream')!;
    expect(innerRows(upstream)).to.deep.equal(['c']);

    const input = origin.shadowRoot!.querySelector('.filter-input') as HTMLInputElement;
    input.value = 'zzz-no-match';
    input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    await settle(el);

    expect(innerRows(origin).length === 0, 'filter applies to the embedded list').to.be.true;
    expect(innerRows(upstream)).to.deep.equal(['c'], 'sibling list untouched');
  });
});