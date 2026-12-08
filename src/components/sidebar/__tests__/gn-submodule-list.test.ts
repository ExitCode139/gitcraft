/**
 * gn-submodule-list (P1-S2 Task 4): the Submodules group — conditional on
 * the repository actually having submodules. When get_submodules returns
 * empty (or fails), the component reports count=0 so the host hides the
 * whole group instead of rendering a hollow header. Row interaction maps
 * to the existing gn-submodule-dialog via the manage-submodules event;
 * no new git capabilities.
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
import '../gn-submodule-list.ts';
import type { GnSubmoduleList } from '../gn-submodule-list.ts';
import type { Submodule } from '../../../types/git.types.ts';

const REPO = '/test/repo';

const SUBMODULES: Submodule[] = [
  {
    name: 'libs/vendor-a',
    path: 'libs/vendor-a',
    url: 'https://example.com/a.git',
    headId: 'abc123',
    status: 'clean',
  },
  {
    name: 'tools/vendor-b',
    path: 'tools/vendor-b',
    url: 'https://example.com/b.git',
    headId: null,
    status: 'uninitialized',
  },
];

function setupDefaultMocks(): void {
  mockInvoke = async (command: string) =>
    command === 'get_submodules' ? SUBMODULES : null;
}

async function renderList(): Promise<GnSubmoduleList> {
  const el = await fixture<GnSubmoduleList>(
    html`<gn-submodule-list .repositoryPath=${REPO}></gn-submodule-list>`
  );
  await el.updateComplete;
  await new Promise((r) => setTimeout(r, 50));
  await el.updateComplete;
  return el;
}

describe('gn-submodule-list', () => {
  beforeEach(() => {
    invokeHistory = [];
    setupDefaultMocks();
  });

  it('renders submodule rows with status badges', async () => {
    const el = await renderList();
    const rows = Array.from(el.shadowRoot!.querySelectorAll('.submodule-row'));
    expect(rows.length).to.equal(2);
    expect(rows[0].textContent).to.contain('vendor-a');
    expect(rows[1].textContent).to.contain('vendor-b');
    expect(rows[1].querySelector('.badge'), 'status badge').to.exist;
  });

  it('emits submodule-count-changed with the loaded count', async () => {
    const el = await renderList();
    let lastCount = -1;
    el.addEventListener('submodule-count-changed', (e) => {
      lastCount = (e as CustomEvent).detail.count;
    });
    // Force a reload so the event fires for this listener.
    const internal = el as unknown as { load: () => Promise<void> };
    await internal.load();
    await el.updateComplete;
    expect(lastCount).to.equal(2);
  });

  it('reports count=0 when the repository has no submodules', async () => {
    mockInvoke = async () => [];
    const el = await renderList();
    let lastCount = -1;
    el.addEventListener('submodule-count-changed', (e) => {
      lastCount = (e as CustomEvent).detail.count;
    });
    const internal = el as unknown as { load: () => Promise<void> };
    await internal.load();
    await el.updateComplete;
    expect(lastCount).to.equal(0);
    expect(
      el.shadowRoot!.querySelector('.empty-hint'),
      'empty placeholder rendered'
    ).to.exist;
  });

  it('reports count=0 when get_submodules fails (group hides, no crash)', async () => {
    mockInvoke = async (command: string) => {
      if (command === 'get_submodules') throw { code: 'X', message: 'boom' };
      return null;
    };
    const el = await renderList();
    let lastCount = -1;
    el.addEventListener('submodule-count-changed', (e) => {
      lastCount = (e as CustomEvent).detail.count;
    });
    const internal = el as unknown as { load: () => Promise<void> };
    await internal.load();
    await el.updateComplete;
    expect(lastCount).to.equal(0);
  });

  it('row click dispatches manage-submodules (bubbles, composed)', async () => {
    const el = await renderList();
    let dispatched = false;
    el.addEventListener('manage-submodules', () => {
      dispatched = true;
    });
    const row = el.shadowRoot!.querySelector('.submodule-row') as HTMLElement;
    expect(row, 'row rendered').to.exist;
    row.click();
    await el.updateComplete;
    expect(dispatched, 'manage-submodules dispatched').to.be.true;
  });
});