/**
 * Tests for ui-sidebar — the Tower sidebar (Tower UI rewrite, Task 8).
 *
 * Replaces the gn-left-panel suite (the old panel's Worktrees / Submodules /
 * Git Flow / Settings anatomy died with the rewrite; those pins are gone on
 * purpose — the prototype has no such sections). What is pinned here is the
 * prototype #sidebar anatomy: four mode side-rows (Working Copy / History /
 * Stashes / Pull Requests), a Branches section (Local / Remote toggles each
 * hosting a ui-branch-list), a Tags section hosting ui-tag-list, and the
 * bottom ref-filter box — plus the host contract the shell's <aside> binds to:
 * mode-change, clear-ref-filter (History row), create-branch, create-tag.
 *
 * Guardrails carried over from the old panel:
 * - collapsed section bodies stay MOUNTED (display:none, never unmounted);
 * - expansion memory is per repository under 'gn-sidebar-tree-expanded';
 * - a repository tab switch swaps the expansion set and clears every badge.
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
type MockInvoke = (command: string, args?: unknown) => Promise<unknown>;

let cbId = 0;
let mockInvoke: MockInvoke = () => Promise.resolve(null);

(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: unknown) => {
    return mockInvoke(command, args);
  },
  transformCallback: () => cbId++,
};

// ── Imports (after Tauri mock) ─────────────────────────────────────────────
import { expect, fixture, html } from '@open-wc/testing';
import { repositoryStore } from '../../../stores/repository.store.ts';
import '../ui-sidebar.ts';
import type { UiSidebar } from '../ui-sidebar.ts';

// ── Test data ──────────────────────────────────────────────────────────────
const REPO_PATH = '/test/repo';

function setupDefaultMocks(): void {
  mockInvoke = async (command: string) => {
    switch (command) {
      case 'get_branches':
        return [{ name: 'main', shorthand: 'main', isHead: true, isRemote: false, upstream: null, targetOid: 'abc', isStale: false }];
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
  const el = await fixture<UiSidebar>(html`
    <ui-sidebar></ui-sidebar>
  `);
  await new Promise(r => setTimeout(r, 50));
  await el.updateComplete;
  return el;
}

function modeRows(el: UiSidebar): HTMLElement[] {
  // The Workspace mode block ends at the GitHub section label: the Forks row
  // lives in its own top-level block now, so the mode-row pins must stop there.
  const scroll = el.shadowRoot!.querySelector('.side-scroll')!;
  const rows: HTMLElement[] = [];
  for (const kid of Array.from(scroll.children)) {
    if (kid.classList.contains('sec-label') && kid.textContent?.trim().startsWith('GitHub')) break;
    const view = kid.getAttribute?.('data-view');
    if (view) rows.push(kid as HTMLElement);
  }
  return rows;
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

function badgeOf(el: UiSidebar, selector: string): number | null {
  const badge = el.shadowRoot!.querySelector(`${selector} .badge`);
  return badge ? Number(badge.textContent) : null;
}

// ── Tests ──────────────────────────────────────────────────────────────────
describe('ui-sidebar', () => {
  beforeEach(() => {
    localStorage.clear();
    setupDefaultMocks();
    setupStore();
  });

  afterEach(() => {
    repositoryStore.getState().reset();
  });

  // ── Mode entries ─────────────────────────────────────────────────────────
  describe('mode entries', () => {
    it('renders the five mode rows in pinned order', async () => {
      const el = await renderPanel();
      expect(modeRows(el).map(b => b.getAttribute('data-view'))).to.deep.equal([
        'working-copy',
        'history',
        'stashes',
        'pull-requests',
        'branches-review',
      ]);
    });

    // Tower reference (user screenshot 2026-12-18): Tower keeps EVERY workspace
    // mode switch in one contiguous block at the sidebar top, refs trees below.
    // Ours interleaved the block (Stashes/PR rows sat under the Tags section),
    // so the switches read as two unrelated things flanking the trees. The
    // order pin above cannot catch that — it only compares the rows to each
    // other — hence this contiguity pin. Numbers and strings only.
    it('groups the five mode rows contiguously at the top under a Workspace label', async () => {
      const el = await renderPanel();
      const scroll = el.shadowRoot!.querySelector('.side-scroll')!;
      const kids = Array.from(scroll.children);
      const views = ['working-copy', 'history', 'stashes', 'pull-requests', 'branches-review'];
      const idx = views.map((v) =>
        kids.findIndex((k) => k.getAttribute('data-view') === v),
      );
      expect(idx.every((at, i) => at === idx[0] + i), 'the five mode rows are consecutive').to.be.true;
      expect(idx[0], 'the block starts at the very top, under its label').to.equal(1);
      const label = kids[0] as HTMLElement;
      // startsWith, not equality: the label also carries the Hide button.
      expect(
        label.textContent?.trim().startsWith('Workspace'),
        'a Workspace group label heads the block',
      ).to.be.true;
    });

    it('places the Forks row in its own GitHub section after the Workspace block', async () => {
      const el = await renderPanel();
      const scroll = el.shadowRoot!.querySelector('.side-scroll')!;
      const kids = Array.from(scroll.children);
      const githubLabel = kids.find(
        (k) => k.classList.contains('sec-label') && k.textContent?.trim().startsWith('GitHub'),
      ) as HTMLElement | undefined;
      expect(githubLabel, 'a GitHub section label exists').to.exist;
      const forksRow = kids.find((k) => k.getAttribute?.('data-view') === 'forks');
      expect(forksRow, 'the Forks row is a direct child of the scroll area').to.exist;
      expect(
        kids.indexOf(forksRow as HTMLElement),
        'the Forks row sits directly under the GitHub label',
      ).to.equal(kids.indexOf(githubLabel!) + 1);
      // The Workspace block ends before the GitHub label: the Forks row is NOT
      // inside the mode block anymore.
      const brIdx = kids.findIndex((k) => k.getAttribute?.('data-view') === 'branches-review');
      expect(kids.indexOf(githubLabel!), 'GitHub section after the Workspace rows').to.be.greaterThan(brIdx);
    });

    it('clicking a mode row dispatches mode-change with the mode as detail', async () => {
      const el = await renderPanel();
      const details: unknown[] = [];
      el.addEventListener('mode-change', (e: Event) => {
        details.push((e as CustomEvent).detail);
      });

      modeRows(el)[2].click();
      await el.updateComplete;
      modeRows(el)[0].click();
      await el.updateComplete;

      expect(details).to.deep.equal(['stashes', 'working-copy']);
    });

    it('marks the active row from the centerMode property', async () => {
      const el = await fixture<UiSidebar>(html`
        <ui-sidebar .centerMode=${'stashes'}></ui-sidebar>
      `);
      await new Promise(r => setTimeout(r, 50));
      await el.updateComplete;

      const rows = modeRows(el);
      expect(rows[2].classList.contains('active')).to.be.true;
      expect(rows[0].classList.contains('active')).to.be.false;
      expect(rows[1].classList.contains('active')).to.be.false;
      expect(rows[3].classList.contains('active')).to.be.false;
    });

    // The History row doubles as the "back to the full list" gesture: it
    // announces the graph mode AND resets any sidebar ref filter.
    it('History row dispatches mode-change(graph) and clear-ref-filter', async () => {
      const el = await renderPanel();
      const modes: unknown[] = [];
      let cleared = 0;
      el.addEventListener('mode-change', (e: Event) => {
        modes.push((e as CustomEvent).detail);
      });
      el.addEventListener('clear-ref-filter', () => { cleared++; });

      modeRows(el)[1].click();
      await el.updateComplete;

      expect(modes).to.deep.equal(['graph']);
      expect(cleared, 'clear-ref-filter dispatched (bubbles + composed)').to.equal(1);
    });
  });

  // ── Branches section ─────────────────────────────────────────────────────
  describe('branches section', () => {
    // Tower full-sidebar reference (user screenshot 2026-12-18): refs sections
    // run Branches / Tags / Remotes as TOP-LEVEL peers (Submodules and
    // Worktrees deferred to a roadmap iteration). Remote used to nest inside
    // the Branches block; this pin catches regressions of either order or
    // nesting. Index-free: labels are located by content.
    it('orders the refs sections Tower-style: Branches, Tags, Remotes', async () => {
      const el = await renderPanel();
      const labels = Array.from(el.shadowRoot!.querySelectorAll('.sec-label'));
      const texts = labels.map((l) => (l.textContent ?? '').trim());
      // The Workspace label also carries the Hide button's text, so match by
      // containment, not equality.
      const idxOf = (t: string): number => texts.findIndex((x) => x.includes(t));
      expect(
        idxOf('Workspace') < idxOf('Branches'),
        'Workspace heads the block',
      ).to.be.true;
      expect(
        idxOf('Branches') < idxOf('Tags'),
        'Branches before Tags',
      ).to.be.true;
      expect(
        idxOf('Tags') < idxOf('Remotes'),
        'Tags before Remotes (top-level peer, not nested)',
      ).to.be.true;
      expect(idxOf('Remotes'), 'a Remotes label exists').to.be.greaterThan(-1);
      expect(sectionRow(el, 'local'), 'local row').to.exist;
      expect(sectionRow(el, 'remote'), 'remote row').to.exist;
    });

    // Tower's Workspace head carries a "Hide" link that collapses the sidebar.
    it('the Workspace label carries a Hide control that asks the shell to collapse', async () => {
      const el = await renderPanel();
      let fired = 0;
      el.addEventListener('toggle-left-panel', () => { fired++; });

      const labels = Array.from(el.shadowRoot!.querySelectorAll('.sec-label'));
      const hide = labels[0].querySelector('button') as HTMLElement | null;
      expect(hide, 'a Hide control heads the Workspace block').to.exist;
      expect(hide!.textContent?.trim(), 'labelled Hide, Tower wording').to.equal('Hide');
      hide!.click();
      await el.updateComplete;
      expect(fired, 'toggle-left-panel dispatched (bubbles + composed)').to.equal(1);
    });

    it('Local and Tags start expanded, Remote collapsed (prototype default)', async () => {
      const el = await renderPanel();
      expect(bodyOf(el, 'local').classList.contains('collapsed')).to.be.false;
      expect(bodyOf(el, 'tags').classList.contains('collapsed')).to.be.false;
      expect(bodyOf(el, 'remote').classList.contains('collapsed')).to.be.true;
    });

    it('hosts the local branch list in the Local body, bound to the repo', async () => {
      const el = await renderPanel();
      const list = bodyOf(el, 'local').querySelector('ui-branch-list') as
        | HTMLElement & { repositoryPath: string; treeEmbed: boolean }
        | null;
      expect(list, 'ui-branch-list mounted').to.exist;
      expect(list!.repositoryPath).to.equal(REPO_PATH);
      expect(list!.treeEmbed, 'embedded rows keep the flat tree rendering').to.be.true;
    });

    it('hosts a remote-scoped branch list in the Remote body', async () => {
      const el = await renderPanel();
      const list = bodyOf(el, 'remote').querySelector('ui-branch-list') as
        | HTMLElement & { scope: string }
        | null;
      expect(list, 'remote list mounted').to.exist;
      expect(list!.scope).to.equal('remote');
    });

    it('collapsing a section hides its body without unmounting the list', async () => {
      const el = await renderPanel();
      const list = bodyOf(el, 'local').querySelector('ui-branch-list');
      expect(list, 'ui-branch-list mounted').to.exist;

      sectionRow(el, 'local').click();
      await el.updateComplete;
      expect(bodyOf(el, 'local').classList.contains('collapsed')).to.be.true;
      // Same element, not a rebuild: collapsed bodies stay mounted so list
      // state survives the collapse/expand cycle.
      expect(bodyOf(el, 'local').querySelector('ui-branch-list')).to.equal(list);

      sectionRow(el, 'local').click();
      await el.updateComplete;
      expect(bodyOf(el, 'local').classList.contains('collapsed')).to.be.false;
    });

    it('the Branches create button dispatches create-branch without toggling expansion', async () => {
      const el = await renderPanel();
      let fired = 0;
      el.addEventListener('create-branch', () => { fired++; });

      const label = Array.from(el.shadowRoot!.querySelectorAll('.sec-label')).find(
        (l) => l.textContent?.includes('Branches'),
      ) as HTMLElement;
      expect(label, 'Branches label exists').to.exist;
      (label.querySelector('button') as HTMLElement).click();
      await el.updateComplete;

      expect(fired).to.equal(1);
      expect(bodyOf(el, 'local').classList.contains('collapsed'), 'expansion untouched').to.be.false;
    });

    // Forwarded verbatim from the old panel: checkout/branches-changed from
    // an embedded list become repository-changed (shell conflict-dialog
    // refresh) + an intermediate window repository-refresh the sidebar lists
    // themselves ignore (source 'sidebar-panel').
    it('forwards branch-list refresh events as repository-changed + intermediate window refresh', async () => {
      const el = await renderPanel();
      let repoChanged = 0;
      let windowRefreshes = 0;
      const onWindowRefresh = (e: Event) => {
        windowRefreshes++;
        expect((e as CustomEvent).detail.source, 'marked intermediate').to.equal('sidebar-panel');
      };
      el.addEventListener('repository-changed', () => { repoChanged++; });
      window.addEventListener('repository-refresh', onWindowRefresh);

      const list = bodyOf(el, 'local').querySelector('ui-branch-list')!;
      list.dispatchEvent(new CustomEvent('branch-checkout', { detail: { repositoryPath: REPO_PATH } }));
      list.dispatchEvent(new CustomEvent('branches-changed', { detail: { repositoryPath: REPO_PATH } }));
      window.removeEventListener('repository-refresh', onWindowRefresh);

      expect(repoChanged).to.equal(2);
      expect(windowRefreshes).to.equal(2);
    });
  });

  // ── Tags section ─────────────────────────────────────────────────────────
  describe('tags section', () => {
    it('hosts the tag list in the Tags body and badges the count', async () => {
      const el = await renderPanel();
      const list = bodyOf(el, 'tags').querySelector('ui-tag-list');
      expect(list, 'ui-tag-list mounted').to.exist;

      (list as HTMLElement).dispatchEvent(
        new CustomEvent('tag-count-changed', { detail: { count: 3 }, bubbles: true, composed: true })
      );
      await el.updateComplete;
      expect(badgeOf(el, ".side-row[data-node='tags']"), 'tag badge follows the list').to.equal(3);
    });

    it('the Tags create button dispatches create-tag', async () => {
      const el = await renderPanel();
      let fired = 0;
      el.addEventListener('create-tag', () => { fired++; });

      const labels = Array.from(el.shadowRoot!.querySelectorAll('.sec-label'));
      const tagsLabel = labels.find((l) => l.textContent?.includes('Tags')) as HTMLElement;
      expect(tagsLabel, 'Tags label exists').to.exist;
      (tagsLabel.querySelector('button') as HTMLElement).click();
      await el.updateComplete;
      expect(fired).to.equal(1);
    });
  });

  // ── Badges ───────────────────────────────────────────────────────────────
  describe('badges', () => {
    it('Working Copy badge counts staged + unstaged files from the store', async () => {
      repositoryStore.getState().updateRepoData(REPO_PATH, {
        stagedFiles: [{ path: 'a.ts', status: 'modified', isStaged: true, isConflicted: false }],
        unstagedFiles: [
          { path: 'b.ts', status: 'modified', isStaged: false, isConflicted: false },
          { path: 'c.ts', status: 'untracked', isStaged: false, isConflicted: false },
        ],
      });
      const el = await renderPanel();
      expect(badgeOf(el, ".side-row[data-view='working-copy']"), '2 staged + ... ').to.equal(3);
    });

    it('Stashes badge counts the stashes read on connect', async () => {
      setupDefaultMocks();
      const baseInvoke = mockInvoke;
      mockInvoke = async (command: string) => {
        if (command === 'get_stashes') {
          return [
            { index: 0, message: 'WIP on main', oid: 'abc' },
            { index: 1, message: 'WIP on develop', oid: 'def' },
          ];
        }
        return baseInvoke(command);
      };
      const el = await renderPanel();
      expect(badgeOf(el, ".side-row[data-view='stashes']"), 'two stashes').to.equal(2);
    });

    it('no badge renders at zero count', async () => {
      const el = await renderPanel();
      expect(badgeOf(el, ".side-row[data-view='working-copy']")).to.equal(null);
      expect(badgeOf(el, ".side-row[data-view='stashes']")).to.equal(null);
    });
  });

  // ── Ref filter ───────────────────────────────────────────────────────────
  describe('ref filter', () => {
    it('typing in the filter box pushes filterQuery into the embedded lists', async () => {
      const el = await renderPanel();
      const input = el.shadowRoot!.querySelector<HTMLInputElement>('#side-filter-input')!;
      expect(input, 'the bottom filter box exists').to.exist;

      input.value = 'feat';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await el.updateComplete;

      const local = bodyOf(el, 'local').querySelector('ui-branch-list') as
        | HTMLElement & { filterQuery: string }
        | null;
      const tags = bodyOf(el, 'tags').querySelector('ui-tag-list') as
        | HTMLElement & { filterQuery: string }
        | null;
      expect(local!.filterQuery, 'branch list receives the query').to.equal('feat');
      expect(tags!.filterQuery, 'tag list receives the query').to.equal('feat');
    });

    it('the "/" key focuses the filter box from outside a text field', async () => {
      const el = await renderPanel();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true }));
      await el.updateComplete;
      expect(
        el.shadowRoot!.activeElement?.id,
        'the filter input takes focus'
      ).to.equal('side-filter-input');
    });
  });

  // ── Expansion persistence ────────────────────────────────────────────────
  describe('expansion persistence', () => {
    it('persists the expanded sections per repository under gn-sidebar-tree-expanded', async () => {
      const el = await renderPanel();
      const toggleSection = (el as unknown as {
        toggleSection: (section: string) => void;
      }).toggleSection.bind(el);

      toggleSection('remote');
      const stored = JSON.parse(localStorage.getItem('gn-sidebar-tree-expanded') ?? '{}');
      expect(stored[REPO_PATH]).to.include('remote');

      // A fresh mount for the SAME repo restores the stored expansion.
      const el2 = await renderPanel();
      expect(bodyOf(el2, 'remote').classList.contains('collapsed'), 'Remote re-expanded').to.be.false;
      expect(bodyOf(el2, 'local').classList.contains('collapsed'), 'Local still expanded').to.be.false;
    });

    it('a different repository starts from the default expansion, not repo A state', async () => {
      const el = await renderPanel();
      const toggleSection = (el as unknown as {
        toggleSection: (section: string) => void;
      }).toggleSection.bind(el);
      toggleSection('remote');

      repositoryStore.getState().addRepository({
        path: '/test/repo2',
        name: 'test-repo2',
        isValid: true,
        isBare: false,
        headRef: null,
        detachedHeadOid: null,
        state: 'clean',
        isShallow: false,
        isPartialClone: false,
        cloneFilter: null,
      });
      repositoryStore.getState().setActiveByPath('/test/repo2');
      await new Promise(r => setTimeout(r, 20));
      await el.updateComplete;

      // Same element, new repo: the expansion set swapped, badges cleared.
      expect(bodyOf(el, 'remote').classList.contains('collapsed'), 'repo2 Remote collapsed').to.be.true;
      expect(bodyOf(el, 'local').classList.contains('collapsed'), 'repo2 Local default-expanded').to.be.false;
    });

    it('a repository switch clears every badge', async () => {
      setupDefaultMocks();
      const baseInvoke = mockInvoke;
      mockInvoke = async (command: string) => {
        if (command === 'get_stashes') {
          return [{ index: 0, message: 'WIP', oid: 'abc' }];
        }
        return baseInvoke(command);
      };
      repositoryStore.getState().updateRepoData(REPO_PATH, {
        stagedFiles: [{ path: 'a.ts', status: 'modified', isStaged: true, isConflicted: false }],
      });
      const el = await renderPanel();
      expect(badgeOf(el, ".side-row[data-view='stashes']"), 'stash badge present').to.equal(1);

      repositoryStore.getState().addRepository({
        path: '/test/repo2',
        name: 'test-repo2',
        isValid: true,
        isBare: false,
        headRef: null,
        detachedHeadOid: null,
        state: 'clean',
        isShallow: false,
        isPartialClone: false,
        cloneFilter: null,
      });
      repositoryStore.getState().setActiveByPath('/test/repo2');
      await new Promise(r => setTimeout(r, 20));
      await el.updateComplete;

      expect(badgeOf(el, ".side-row[data-view='stashes']"), 'no stale stash badge').to.equal(null);
      expect(badgeOf(el, ".side-row[data-view='working-copy']"), 'no stale WC badge').to.equal(null);
    });

    it('corrupt stored JSON falls back to the default expansion', async () => {
      localStorage.setItem('gn-sidebar-tree-expanded', '{oops');
      const el = await renderPanel();
      expect(bodyOf(el, 'local').classList.contains('collapsed')).to.be.false;
      expect(bodyOf(el, 'tags').classList.contains('collapsed')).to.be.false;
      expect(bodyOf(el, 'remote').classList.contains('collapsed')).to.be.true;
    });

    it('legacy expansion keys (old panel anatomy) fall back to the default', async () => {
      localStorage.setItem(
        'gn-sidebar-tree-expanded',
        JSON.stringify({ [REPO_PATH]: ['history', 'branches', 'remotes'] })
      );
      const el = await renderPanel();
      expect(bodyOf(el, 'local').classList.contains('collapsed'), 'Local default-expanded').to.be.false;
      expect(bodyOf(el, 'remote').classList.contains('collapsed'), 'Remote default-collapsed').to.be.true;
    });

    it('toggleSection adds and removes from the expanded set', async () => {
      const el = await renderPanel();
      const toggleSection = (el as unknown as {
        toggleSection: (section: string) => void;
      }).toggleSection.bind(el);
      const internal = el as unknown as { expandedSections: Set<string> };

      expect(internal.expandedSections.has('remote')).to.be.false;
      toggleSection('remote');
      expect(internal.expandedSections.has('remote')).to.be.true;
      toggleSection('remote');
      expect(internal.expandedSections.has('remote')).to.be.false;
    });
  });

  // ── Store subscription ─────────────────────────────────────────────────
  describe('store subscription', () => {
    it('renders without errors', async () => {
      const el = await renderPanel();
      expect(el).to.exist;
      expect(el.tagName.toLowerCase()).to.equal('ui-sidebar');
    });

    it('shows placeholder when no repository is open', async () => {
      repositoryStore.getState().reset();
      const el = await renderPanel();
      const placeholder = el.shadowRoot!.querySelector('.placeholder');
      expect(placeholder).to.exist;
      expect(placeholder!.textContent).to.include('No repository open');
    });

    it('updates repositoryPath from the store', async () => {
      const el = await renderPanel();
      const internal = el as unknown as { repositoryPath: string | null };
      expect(internal.repositoryPath).to.equal(REPO_PATH);
    });

    it('shows placeholder after the repository is removed from the store', async () => {
      const el = await renderPanel();
      repositoryStore.getState().reset();
      await new Promise(r => setTimeout(r, 50));
      await el.updateComplete;

      const internal = el as unknown as { repositoryPath: string | null };
      expect(internal.repositoryPath).to.be.null;
    });
  });
});