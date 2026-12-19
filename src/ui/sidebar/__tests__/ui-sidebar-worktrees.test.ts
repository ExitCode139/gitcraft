/**
 * ui-sidebar — the Worktrees top-level section (§12 sidebar-sections wave).
 *
 * Pins the host-side contract the Worktrees section adds to the sidebar:
 * a `.sec-label` + toggle row + `.side-body` hosting ui-worktree-list, placed
 * as a peer of Branches / Tags / Remotes; default-expanded; the collapse
 * guardrail (body stays mounted); per-repo expansion memory under
 * 'gn-sidebar-tree-expanded'; the embedded list bound to the active repo; and
 * `worktrees-changed` forwarded from the list as a window repository-refresh
 * so the branch list's worktree badges stay in sync.
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
type MockInvoke = (command: string, args?: unknown) => Promise<unknown>;

let cbId = 0;
let mockInvoke: MockInvoke = () => Promise.resolve(null);

(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: unknown) => mockInvoke(command, args),
  transformCallback: () => cbId++,
};

// ── Imports (after Tauri mock) ─────────────────────────────────────────────
import { expect, fixture, html } from '@open-wc/testing';
import { repositoryStore } from '../../../stores/repository.store.ts';
import '../ui-sidebar.ts';
import type { UiSidebar } from '../ui-sidebar.ts';

const REPO_PATH = '/test/repo';

function setupDefaultMocks(): void {
  mockInvoke = async (command: string) => {
    switch (command) {
      case 'get_worktrees':
        return [
          {
            path: REPO_PATH,
            headOid: 'abc123',
            branch: 'main',
            isMain: true,
            isLocked: false,
            lockReason: null,
            isBare: false,
            isPrunable: false,
            isCurrent: true,
          },
        ];
      case 'get_branches':
        return [
          { name: 'main', shorthand: 'main', isHead: true, isRemote: false, upstream: null, targetOid: 'abc', isStale: false },
        ];
      case 'get_stashes':
        return [];
      case 'get_tags':
        return [];
      case 'get_remotes':
        return [];
      case 'get_status':
        return [];
      case 'get_branch_sort_mode':
      case 'get_tag_sort_mode':
        return 'name';
      default:
        return null;
    }
  };
}

function setupStore(): void {
  repositoryStore.getState().addRepository({
    path: REPO_PATH,
    name: 'test-repo',
    isValid: true,
    isBare: false,
    headRef: null,
    detachedHeadOid: null,
    state: 'clean',
    isShallow: false,
    isPartialClone: false,
    cloneFilter: null,
  });
}

async function renderPanel(): Promise<UiSidebar> {
  const el = await fixture<UiSidebar>(html`<ui-sidebar></ui-sidebar>`);
  await new Promise((r) => setTimeout(r, 50));
  await el.updateComplete;
  return el;
}

function sectionRow(el: UiSidebar, nodeId: string): HTMLElement {
  const row = el.shadowRoot!.querySelector(`.side-row[data-node='${nodeId}']`) as HTMLElement;
  expect(row, `section row ${nodeId}`).to.exist;
  return row;
}

function bodyOf(el: UiSidebar, nodeId: string): HTMLElement {
  const body = sectionRow(el, nodeId).nextElementSibling as HTMLElement;
  expect(body.classList.contains('side-body'), `${nodeId} body`).to.be.true;
  return body;
}

describe('ui-sidebar Worktrees section', () => {
  beforeEach(() => {
    localStorage.clear();
    repositoryStore.getState().reset();
    setupDefaultMocks();
    setupStore();
  });

  it('renders a Worktrees section hosting ui-worktree-list, after Remotes', async () => {
    const el = await renderPanel();

    // The section label exists.
    const labels = Array.from(el.shadowRoot!.querySelectorAll('.sec-label')).map((l) =>
      l.textContent?.trim(),
    );
    expect(labels.some((t) => t?.startsWith('Worktrees')), 'Worktrees label present').to.be.true;

    // Placed as a top-level peer: the Worktrees label comes after Remotes.
    expect(labels.indexOf('Remotes'), 'Remotes present').to.be.greaterThan(-1);
    const wtLabelIdx = labels.findIndex((t) => t?.startsWith('Worktrees'));
    const remoteIdx = labels.indexOf('Remotes');
    expect(wtLabelIdx, 'Worktrees after Remotes').to.be.greaterThan(remoteIdx);

    // The toggle row + body exist, and the body embeds the list.
    sectionRow(el, 'worktrees');
    const body = bodyOf(el, 'worktrees');
    expect(body.querySelector('ui-worktree-list'), 'embeds ui-worktree-list').to.exist;
  });

  it('binds the embedded list to the active repository path', async () => {
    const el = await renderPanel();
    const list = bodyOf(el, 'worktrees').querySelector('ui-worktree-list') as HTMLElement & {
      repositoryPath: string | null;
    };
    expect(list.repositoryPath).to.equal(REPO_PATH);
  });

  it('starts expanded by default (Tower shows it as a visible section)', async () => {
    const el = await renderPanel();
    expect(bodyOf(el, 'worktrees').classList.contains('collapsed')).to.be.false;
  });

  it('collapsing keeps the list mounted (guardrail 1)', async () => {
    const el = await renderPanel();
    const listBefore = bodyOf(el, 'worktrees').querySelector('ui-worktree-list');

    const toggleSection = (el as unknown as { toggleSection: (s: string) => void }).toggleSection.bind(el);
    toggleSection('worktrees');
    await el.updateComplete;

    expect(bodyOf(el, 'worktrees').classList.contains('collapsed')).to.be.true;
    // Same element, not a rebuild: the body is display:none, never unmounted.
    expect(bodyOf(el, 'worktrees').querySelector('ui-worktree-list')).to.equal(listBefore);
  });

  it('persists the worktrees expansion per repository', async () => {
    const el = await renderPanel();
    const toggleSection = (el as unknown as { toggleSection: (s: string) => void }).toggleSection.bind(el);

    // Default is expanded; collapse it and confirm the stored set drops it.
    toggleSection('worktrees');
    const stored = JSON.parse(localStorage.getItem('gn-sidebar-tree-expanded') ?? '{}');
    expect(stored[REPO_PATH]).to.not.include('worktrees');

    // A fresh mount for the SAME repo restores the collapsed state.
    const el2 = await renderPanel();
    expect(bodyOf(el2, 'worktrees').classList.contains('collapsed'), 'still collapsed').to.be.true;
  });

  it('forwards worktrees-changed from the list as a window repository-refresh', async () => {
    const el = await renderPanel();
    const list = bodyOf(el, 'worktrees').querySelector('ui-worktree-list') as HTMLElement;

    let refreshed = false;
    const listener = (): void => {
      refreshed = true;
    };
    window.addEventListener('repository-refresh', listener);
    try {
      list.dispatchEvent(
        new CustomEvent('worktrees-changed', {
          detail: { repositoryPath: REPO_PATH },
          bubbles: true,
          composed: true,
        }),
      );
    } finally {
      window.removeEventListener('repository-refresh', listener);
    }

    expect(refreshed, 'the host forwarded the change as a repository-refresh').to.be.true;
  });
});