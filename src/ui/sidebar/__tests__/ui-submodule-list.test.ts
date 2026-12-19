/**
 * ui-submodule-list — the sidebar Submodules section body.
 *
 * Pins the component's wiring: row rendering (name / path / status chips), the
 * embedded-list refresh convention (reload on a plain repository-refresh,
 * ignore the sidebar-panel marker and other-repo refreshes), clear-and-reload
 * on a repository tab switch, and that a row click delegates to the Submodules
 * dialog via `manage-submodules` rather than reimplementing any guarded action.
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
import type { Submodule } from '../../../services/git.service.ts';
import '../ui-submodule-list.ts';
import type { UiSubmoduleList } from '../ui-submodule-list.ts';

const REPO_PATH = '/test/repo';

function makeSubmodule(overrides: Partial<Submodule>): Submodule {
  return {
    name: 'vendor/libfoo',
    path: 'vendor/libfoo',
    url: 'https://github.com/example/libfoo.git',
    headOid: 'abc123',
    branch: null,
    initialized: true,
    status: 'current',
    ...overrides,
  };
}

/** Submodules returned per repo path (the path-change test needs distinct sets). */
let submodulesByPath = new Map<string, Submodule[]>();

function countCalls(command: string): number {
  return invokeCalls.filter((c) => c.command === command).length;
}

function shadow(el: UiSubmoduleList): ShadowRoot {
  return el.shadowRoot!;
}

async function settle(ms = 0): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function firePlainRefresh(repoPath?: string): Promise<void> {
  window.dispatchEvent(
    new CustomEvent('repository-refresh', { detail: repoPath ? { repoPath } : {} }),
  );
  await settle();
}

describe('ui-submodule-list', () => {
  beforeEach(() => {
    invokeCalls.length = 0;
    submodulesByPath = new Map([
      [
        REPO_PATH,
        [
          makeSubmodule({ name: 'vendor/libfoo', path: 'vendor/libfoo', status: 'current' }),
          makeSubmodule({
            name: 'vendor/libbar',
            path: 'vendor/libbar',
            status: 'uninitialized',
            initialized: false,
          }),
        ],
      ],
    ]);
    mockInvoke = async (command: string, args?: unknown) => {
      if (command === 'get_submodules') {
        const a = (args ?? {}) as { path?: string };
        return submodulesByPath.get(a.path ?? '') ?? [];
      }
      return null;
    };
  });

  it('renders a row per submodule with name and path', async () => {
    const el = await fixture<UiSubmoduleList>(
      html`<ui-submodule-list .repositoryPath=${REPO_PATH}></ui-submodule-list>`,
    );
    await settle();

    const text = shadow(el).textContent ?? '';
    expect(text).to.contain('libfoo');
    expect(text).to.contain('libbar');
    expect(shadow(el).querySelectorAll('.sm-item').length).to.equal(2);
  });

  it('shows a status chip for non-current submodules and none for current', async () => {
    submodulesByPath = new Map([
      [
        REPO_PATH,
        [
          makeSubmodule({ name: 'a', path: 'a', status: 'current' }),
          makeSubmodule({ name: 'b', path: 'b', status: 'uninitialized', initialized: false }),
          makeSubmodule({ name: 'c', path: 'c', status: 'missing' }),
          makeSubmodule({ name: 'd', path: 'd', status: 'dirty' }),
        ],
      ],
    ]);
    const el = await fixture<UiSubmoduleList>(
      html`<ui-submodule-list .repositoryPath=${REPO_PATH}></ui-submodule-list>`,
    );
    await settle();

    const chips = Array.from(shadow(el).querySelectorAll('.sm-chip')).map((c) =>
      c.textContent?.trim(),
    );
    expect(chips, 'uninitialized renders a chip').to.include('not initialized');
    expect(chips, 'missing renders a chip').to.include('missing');
    expect(chips, 'dirty renders a chip').to.include('dirty');
    expect(chips, 'current renders no chip').to.have.length(3);
  });

  it('reloads on a plain repository-refresh', async () => {
    const el = await fixture<UiSubmoduleList>(
      html`<ui-submodule-list .repositoryPath=${REPO_PATH}></ui-submodule-list>`,
    );
    await settle();
    const before = countCalls('get_submodules');

    await firePlainRefresh(REPO_PATH);
    expect(countCalls('get_submodules')).to.be.greaterThan(before);
    void el;
  });

  it('ignores the sidebar-panel marker and refreshes aimed at another repo', async () => {
    await fixture(html`<ui-submodule-list .repositoryPath=${REPO_PATH}></ui-submodule-list>`);
    await settle();
    const before = countCalls('get_submodules');

    window.dispatchEvent(
      new CustomEvent('repository-refresh', {
        detail: { repoPath: REPO_PATH, source: 'sidebar-panel' },
      }),
    );
    window.dispatchEvent(
      new CustomEvent('repository-refresh', { detail: { repoPath: '/other/repo' } }),
    );
    await settle();

    expect(countCalls('get_submodules'), 'neither ignored refresh reloaded').to.equal(before);
  });

  it('clears and reloads when repositoryPath changes to another repo', async () => {
    submodulesByPath = new Map([
      [REPO_PATH, [makeSubmodule({ name: 'a', path: 'a' })]],
      ['/other/repo', [makeSubmodule({ name: 'other-sub', path: 'other-sub' })]],
    ]);
    const list = await fixture<UiSubmoduleList>(
      html`<ui-submodule-list .repositoryPath=${REPO_PATH}></ui-submodule-list>`,
    );
    await settle();
    expect(shadow(list).textContent ?? '').to.contain('a');

    list.repositoryPath = '/other/repo';
    await settle();

    const text = shadow(list).textContent ?? '';
    expect(text).to.contain('other-sub');
    const lastGet = invokeCalls.filter((c) => c.command === 'get_submodules').pop();
    expect((lastGet?.args as { path?: string })?.path).to.equal('/other/repo');
  });

  it('a row click delegates to the Submodules dialog via manage-submodules', async () => {
    const el = await fixture<UiSubmoduleList>(
      html`<ui-submodule-list .repositoryPath=${REPO_PATH}></ui-submodule-list>`,
    );
    await settle();

    let dispatched = false;
    let detail: { repositoryPath?: string } | undefined;
    const listener = (e: Event): void => {
      dispatched = true;
      detail = (e as CustomEvent<{ repositoryPath?: string }>).detail;
    };
    el.addEventListener('manage-submodules', listener);
    try {
      (shadow(el).querySelector('.sm-item') as HTMLElement).dispatchEvent(
        new MouseEvent('click', { bubbles: true, composed: true }),
      );
    } finally {
      el.removeEventListener('manage-submodules', listener);
    }

    expect(dispatched, 'manage-submodules fired').to.be.true;
    expect(detail?.repositoryPath, 'routed to the active repo').to.equal(REPO_PATH);
  });

  it('unsubscribes from repository-refresh on disconnect', async () => {
    const el = await fixture<UiSubmoduleList>(
      html`<ui-submodule-list .repositoryPath=${REPO_PATH}></ui-submodule-list>`,
    );
    await settle();
    el.remove();
    const after = countCalls('get_submodules');

    await firePlainRefresh(REPO_PATH);
    expect(countCalls('get_submodules'), 'a disconnected list no longer reloads').to.equal(after);
  });
});