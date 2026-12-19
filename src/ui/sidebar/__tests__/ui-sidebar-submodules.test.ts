/**
 * ui-sidebar — the Submodules top-level section (§12 sidebar-sections wave).
 *
 * Pins the host-side contract: the section renders only when the repo actually
 * has submodules (hidden entirely otherwise — they are opt-in per repo), it is
 * a peer of the other ref sections placed after Worktrees, the embedded list is
 * bound to the active repo, and the expansion memory / collapse guardrails
 * apply like every other section.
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

/** Submodules returned for the active repo; [] exercises the hidden section. */
let submodulesForRepo: Array<{
  name: string;
  path: string;
  url: string | null;
  headOid: string | null;
  branch: string | null;
  initialized: boolean;
  status: string;
}> = [];

function setupDefaultMocks(): void {
  mockInvoke = async (command: string, _args?: unknown) => {
    switch (command) {
      case 'get_submodules':
        return submodulesForRepo;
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

function sectionRow(el: UiSidebar, nodeId: string): HTMLElement | null {
  return el.shadowRoot!.querySelector(`.side-row[data-node='${nodeId}']`) as HTMLElement | null;
}

function bodyOf(el: UiSidebar, nodeId: string): HTMLElement {
  const row = sectionRow(el, nodeId) as HTMLElement;
  expect(row, `section row ${nodeId}`).to.exist;
  const body = row.nextElementSibling as HTMLElement;
  expect(body.classList.contains('side-body'), `${nodeId} body`).to.be.true;
  return body;
}

describe('ui-sidebar Submodules section', () => {
  beforeEach(() => {
    localStorage.clear();
    repositoryStore.getState().reset();
    submodulesForRepo = [
      { name: 'vendor/libfoo', path: 'vendor/libfoo', url: 'https://example.com/libfoo.git', headOid: 'abc', branch: null, initialized: true, status: 'current' },
    ];
    setupDefaultMocks();
    setupStore();
  });

  it('renders the Submodules section when the repo has submodules', async () => {
    const el = await renderPanel();

    expect(sectionRow(el, 'submodules'), 'toggle row present').to.exist;
    const labels = Array.from(el.shadowRoot!.querySelectorAll('.sec-label')).map((l) =>
      l.textContent?.trim(),
    );
    expect(labels.some((t) => t?.startsWith('Submodules')), 'label present').to.be.true;

    // Placed after Worktrees (top-level peer).
    const wtIdx = labels.findIndex((t) => t?.startsWith('Worktrees'));
    const smIdx = labels.findIndex((t) => t?.startsWith('Submodules'));
    expect(smIdx, 'Submodules after Worktrees').to.be.greaterThan(wtIdx);

    expect(bodyOf(el, 'submodules').querySelector('ui-submodule-list'), 'embeds the list').to.exist;
  });

  it('hides the Submodules section entirely when the repo has none', async () => {
    submodulesForRepo = [];
    const el = await renderPanel();

    expect(sectionRow(el, 'submodules'), 'no toggle row for a submodule-less repo').to.be.null;
    const labels = Array.from(el.shadowRoot!.querySelectorAll('.sec-label')).map((l) =>
      l.textContent?.trim(),
    );
    expect(
      labels.some((t) => t?.startsWith('Submodules')),
      'no label for a submodule-less repo',
    ).to.be.false;
    // The other sections are untouched.
    expect(sectionRow(el, 'worktrees'), 'Worktrees still renders').to.exist;
  });

  it('binds the embedded list to the active repository path', async () => {
    const el = await renderPanel();
    const list = bodyOf(el, 'submodules').querySelector('ui-submodule-list') as HTMLElement & {
      repositoryPath: string | null;
    };
    expect(list.repositoryPath).to.equal(REPO_PATH);
  });

  it('starts expanded by default', async () => {
    const el = await renderPanel();
    expect(bodyOf(el, 'submodules').classList.contains('collapsed')).to.be.false;
  });

  it('collapsing keeps the list mounted (guardrail 1)', async () => {
    const el = await renderPanel();
    const listBefore = bodyOf(el, 'submodules').querySelector('ui-submodule-list');

    const toggleSection = (el as unknown as { toggleSection: (s: string) => void }).toggleSection.bind(el);
    toggleSection('submodules');
    await el.updateComplete;

    expect(bodyOf(el, 'submodules').classList.contains('collapsed')).to.be.true;
    expect(bodyOf(el, 'submodules').querySelector('ui-submodule-list')).to.equal(listBefore);
  });

  it('persists the submodules expansion per repository', async () => {
    const el = await renderPanel();
    const toggleSection = (el as unknown as { toggleSection: (s: string) => void }).toggleSection.bind(el);

    toggleSection('submodules');
    const stored = JSON.parse(localStorage.getItem('gn-sidebar-tree-expanded') ?? '{}');
    expect(stored[REPO_PATH]).to.not.include('submodules');

    const el2 = await renderPanel();
    expect(bodyOf(el2, 'submodules').classList.contains('collapsed'), 'still collapsed').to.be.true;
  });
});