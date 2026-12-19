/**
 * ui-worktree-list — the sidebar Worktrees section body.
 *
 * Pins the component's wiring: row rendering (branch / detached / state chips),
 * the embedded-list refresh convention (reload on a plain repository-refresh,
 * ignore the sidebar-panel marker and other-repo refreshes), clear-and-reload
 * on a repository tab switch, and that the two row actions delegate to the
 * existing flows — `openOrSwitchWorktreeTab` for opening and the guarded
 * `runRemoveWorktreeFlow` for removal. The removal flow's own invariants are
 * pinned in utils/__tests__/worktree-removal.test.ts; this suite only asserts
 * the component reaches them correctly.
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
import type { Worktree } from '../../../services/git.service.ts';
import type { Repository } from '../../../types/git.types.ts';
import { repositoryStore } from '../../../stores/repository.store.ts';
import { resetRefOpLocks } from '../../../utils/ref-lock.ts';
import '../ui-worktree-list.ts';
import type { UiWorktreeList } from '../ui-worktree-list.ts';

const REPO_PATH = '/test/repo';

function makeWorktree(overrides: Partial<Worktree>): Worktree {
  return {
    path: '/test/repo',
    headOid: 'abc1234567890',
    branch: 'main',
    isMain: true,
    isLocked: false,
    lockReason: null,
    isBare: false,
    isPrunable: false,
    ...overrides,
  };
}

function createMockRepo(path: string, name = 'test-repo'): Repository {
  return {
    path,
    name,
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

/** Worktrees returned per repo path (the path-change test needs distinct sets). */
let worktreesByPath = new Map<string, Worktree[]>();
const removeCalls: Array<{ worktreePath?: string; force?: boolean }> = [];
const confirmAnswers: boolean[] = [];

function countCalls(command: string): number {
  return invokeCalls.filter((c) => c.command === command).length;
}

function shadow(el: UiWorktreeList): ShadowRoot {
  return el.shadowRoot!;
}

async function settle(ms = 0): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function firePlainRefresh(repoPath?: string): Promise<void> {
  window.dispatchEvent(
    new CustomEvent('repository-refresh', {
      detail: repoPath ? { repoPath } : {},
    }),
  );
  await settle();
}

/**
 * Open the context menu on the row at `rowIndex` (the real gesture), then fire
 * the menu item's ctx-action — exactly what the primitive does on a click, so
 * the component's handleCtxAction sees the worktree the menu was opened for.
 */
async function triggerMenuAction(
  el: UiWorktreeList,
  rowIndex: number,
  action: string,
  arg: string,
): Promise<void> {
  const row = shadow(el).querySelectorAll('.wt-item')[rowIndex] as HTMLElement;
  row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  await settle();
  const menu = shadow(el).querySelector('ui-context-menu') as HTMLElement;
  menu.dispatchEvent(
    new CustomEvent('ctx-action', { detail: { action, arg }, bubbles: true, composed: true }),
  );
  await settle();
}

describe('ui-worktree-list', () => {
  beforeEach(() => {
    invokeCalls.length = 0;
    removeCalls.length = 0;
    confirmAnswers.length = 0;
    worktreesByPath = new Map([
      [
        REPO_PATH,
        [
          makeWorktree({ path: '/test/repo', branch: 'main', isMain: true, isCurrent: true }),
          makeWorktree({ path: '/test/wt-feature', branch: 'feature-1', isMain: false }),
        ],
      ],
    ]);
    resetRefOpLocks();
    repositoryStore.getState().reset();
    mockInvoke = async (command: string, args?: unknown) => {
      switch (command) {
        case 'get_worktrees': {
          const a = (args ?? {}) as { path?: string };
          return worktreesByPath.get(a.path ?? '') ?? [];
        }
        case 'remove_worktree': {
          const a = (args ?? {}) as { worktreePath?: string; force?: boolean };
          removeCalls.push({ worktreePath: a.worktreePath, force: a.force });
          // Mutate the backing data so the post-removal reload reflects it.
          for (const [path, list] of worktreesByPath) {
            worktreesByPath.set(
              path,
              list.filter((w) => w.path !== a.worktreePath),
            );
          }
          return null;
        }
        case 'plugin:dialog|confirm':
        case 'plugin:dialog|message':
          return confirmAnswers.shift() ? 'Ok' : 'Cancel';
        case 'open_repository':
          return createMockRepo('/test/wt-feature');
        case 'get_branches':
          return [];
        default:
          return null;
      }
    };
  });

  it('renders a row per worktree with branch name and folder', async () => {
    const el = await fixture<UiWorktreeList>(
      html`<ui-worktree-list .repositoryPath=${REPO_PATH}></ui-worktree-list>`,
    );
    await settle();

    const text = shadow(el).textContent ?? '';
    expect(text).to.contain('main');
    expect(text).to.contain('feature-1');
    // Secondary line is the folder name, not the full path.
    expect(text).to.contain('wt-feature');
    expect(shadow(el).querySelectorAll('.wt-item').length).to.equal(2);
  });

  it('shows a short sha for a detached worktree', async () => {
    worktreesByPath = new Map([
      [REPO_PATH, [makeWorktree({ branch: null, headOid: 'abcdef1234567890', isMain: true, isCurrent: true })]],
    ]);
    const el = await fixture<UiWorktreeList>(
      html`<ui-worktree-list .repositoryPath=${REPO_PATH}></ui-worktree-list>`,
    );
    await settle();

    expect(shadow(el).textContent ?? '').to.contain('detached @ abcdef1');
  });

  it('marks prunable and locked worktrees with chips', async () => {
    worktreesByPath = new Map([
      [
        REPO_PATH,
        [
          makeWorktree({ path: '/test/repo', branch: 'main', isMain: true, isCurrent: true }),
          makeWorktree({ path: '/test/wt-locked', branch: 'locked-b', isLocked: true, lockReason: 'busy' }),
          makeWorktree({ path: '/test/wt-gone', branch: 'gone-b', isPrunable: true }),
        ],
      ],
    ]);
    const el = await fixture<UiWorktreeList>(
      html`<ui-worktree-list .repositoryPath=${REPO_PATH}></ui-worktree-list>`,
    );
    await settle();

    const chips = Array.from(shadow(el).querySelectorAll('.wt-chip')).map((c) => c.textContent?.trim());
    expect(chips).to.include('locked');
    expect(chips).to.include('prunable');
  });

  it('reloads on a plain repository-refresh', async () => {
    const el = await fixture<UiWorktreeList>(
      html`<ui-worktree-list .repositoryPath=${REPO_PATH}></ui-worktree-list>`,
    );
    await settle();
    const before = countCalls('get_worktrees');

    await firePlainRefresh(REPO_PATH);
    expect(countCalls('get_worktrees')).to.be.greaterThan(before);
    void el;
  });

  it('ignores the sidebar-panel marker and refreshes aimed at another repo', async () => {
    await fixture(html`<ui-worktree-list .repositoryPath=${REPO_PATH}></ui-worktree-list>`);
    await settle();
    const before = countCalls('get_worktrees');

    window.dispatchEvent(
      new CustomEvent('repository-refresh', {
        detail: { repoPath: REPO_PATH, source: 'sidebar-panel' },
      }),
    );
    window.dispatchEvent(
      new CustomEvent('repository-refresh', { detail: { repoPath: '/other/repo' } }),
    );
    await settle();

    expect(countCalls('get_worktrees'), 'neither ignored refresh reloaded').to.equal(before);
  });

  it('clears and reloads when repositoryPath changes to another repo', async () => {
    worktreesByPath = new Map([
      [REPO_PATH, [makeWorktree({ path: '/test/repo', branch: 'main', isMain: true, isCurrent: true })]],
      ['/other/repo', [makeWorktree({ path: '/other/repo', branch: 'other-main', isMain: true, isCurrent: true })]],
    ]);
    const el = await fixture<UiWorktreeList>(
      html`<ui-worktree-list .repositoryPath=${REPO_PATH}></ui-worktree-list>`,
    );
    await settle();
    expect(shadow(el).textContent ?? '').to.contain('main');

    el.repositoryPath = '/other/repo';
    await settle();

    const text = shadow(el).textContent ?? '';
    expect(text).to.contain('other-main');
    expect(text).to.not.contain('feature-1');
    const lastGet = invokeCalls.filter((c) => c.command === 'get_worktrees').pop();
    expect((lastGet?.args as { path?: string })?.path).to.equal('/other/repo');
  });

  it('opens the context menu on right-click', async () => {
    const el = await fixture<UiWorktreeList>(
      html`<ui-worktree-list .repositoryPath=${REPO_PATH}></ui-worktree-list>`,
    );
    await settle();
    const row = shadow(el).querySelector('.wt-item') as HTMLElement;

    row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    await settle();

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((el as any).contextMenu.visible).to.be.true;
    expect(shadow(el).querySelector('ui-context-menu')).to.exist;
  });

  it('open action opens the worktree in a tab', async () => {
    const el = await fixture<UiWorktreeList>(
      html`<ui-worktree-list .repositoryPath=${REPO_PATH}></ui-worktree-list>`,
    );
    await settle();

    await triggerMenuAction(el, 1, 'open', '/test/wt-feature');

    expect(countCalls('open_repository'), 'opened the linked worktree').to.be.greaterThan(0);
  });

  it('remove action runs the guarded flow and drops the row', async () => {
    const el = await fixture<UiWorktreeList>(
      html`<ui-worktree-list .repositoryPath=${REPO_PATH}></ui-worktree-list>`,
    );
    await settle();
    confirmAnswers.push(true); // accept the removal confirm

    await triggerMenuAction(el, 1, 'remove', '/test/wt-feature');

    expect(removeCalls.map((c) => c.worktreePath)).to.deep.equal(['/test/wt-feature']);
    expect(shadow(el).textContent ?? '', 'the removed row is gone').to.not.contain('feature-1');
  });

  it('remove leaves the row alone when the confirm is declined', async () => {
    const el = await fixture<UiWorktreeList>(
      html`<ui-worktree-list .repositoryPath=${REPO_PATH}></ui-worktree-list>`,
    );
    await settle();
    confirmAnswers.push(false); // decline

    await triggerMenuAction(el, 1, 'remove', '/test/wt-feature');

    expect(removeCalls, 'no native remove for a declined confirm').to.have.length(0);
    expect(shadow(el).textContent ?? '').to.contain('feature-1');
  });

  it('disables Remove for the main and the current worktree', async () => {
    const el = await fixture<UiWorktreeList>(
      html`<ui-worktree-list .repositoryPath=${REPO_PATH}></ui-worktree-list>`,
    );
    await settle();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const main = ((el as any).worktrees as Worktree[])[0];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const linked = ((el as any).worktrees as Worktree[])[1];

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const items = (el as any).buildMenuItems(main) as Array<{ label: string; disabled?: boolean } | 'sep'>;
    const mainRemove = items.find((i) => i !== 'sep' && i.label === 'Remove') as { disabled?: boolean };
    expect(mainRemove.disabled, 'main worktree Remove is disabled').to.be.true;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const items2 = (el as any).buildMenuItems(linked) as Array<{ label: string; disabled?: boolean } | 'sep'>;
    const linkedRemove = items2.find((i) => i !== 'sep' && i.label === 'Remove') as { disabled?: boolean };
    expect(linkedRemove.disabled, 'a removable worktree is enabled').to.not.be.true;
  });

  it('unsubscribes from repository-refresh on disconnect', async () => {
    const el = await fixture<UiWorktreeList>(
      html`<ui-worktree-list .repositoryPath=${REPO_PATH}></ui-worktree-list>`,
    );
    await settle();
    el.remove();
    const after = countCalls('get_worktrees');

    await firePlainRefresh(REPO_PATH);
    expect(countCalls('get_worktrees'), 'a disconnected list no longer reloads').to.equal(after);
  });
});