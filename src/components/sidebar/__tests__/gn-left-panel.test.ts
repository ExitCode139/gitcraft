/**
 * Tests for gn-left-panel — Tower-style navigation tree (P1-S5 Task 1).
 *
 * The panel is a tree, not a section wall: Workspace mode entries
 * (Working Copy / History / Stashes / Pull Requests), History-expandable
 * children (Local / Tags / Remote), a collapsed-by-default
 * "more" group (Worktrees / Submodules / Git Flow), an independent Remotes
 * section at the bottom (Tower Focus) and a bottom Settings node.
 *
 * Tower layout (G3): Tags stopped being a center-mode entry and is now an
 * expandable History child hosting its own tag list; the History header also
 * dispatches clear-ref-filter so clicking it resets any sidebar ref filter.
 *
 * Coverage transferred OUT of this file (recorded in the commit message):
 * gn-file-tree / gn-stash-list / gn-pull-request-list hosts move to the
 * center pane (Task 2); stash forwarding + PR lazy-load follow them.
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
import '../gn-left-panel.ts';
import type { GnLeftPanel } from '../gn-left-panel.ts';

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

async function renderPanel(): Promise<GnLeftPanel> {
  const el = await fixture<GnLeftPanel>(html`
    <gn-left-panel></gn-left-panel>
  `);
  await new Promise(r => setTimeout(r, 50));
  await el.updateComplete;
  return el;
}

function treeModes(el: GnLeftPanel): HTMLElement[] {
  return Array.from(el.shadowRoot!.querySelectorAll('.tree-mode'));
}

function nodeHeader(el: GnLeftPanel, nodeId: string): HTMLElement {
  const header = el.shadowRoot!.querySelector(`[data-node='${nodeId}']`) as HTMLElement;
  expect(header, `node header ${nodeId}`).to.exist;
  return header;
}

// ── Tests ──────────────────────────────────────────────────────────────────
describe('gn-left-panel tree', () => {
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
    // Tower layout (G3): Tags is no longer a mode entry — four modes, and
    // the Tags tree-node-header lives among the History children.
    it('renders the four mode entries in pinned order (Tags retired)', async () => {
      const el = await renderPanel();
      expect(treeModes(el).map(b => b.getAttribute('data-mode'))).to.deep.equal([
        'working-copy',
        'graph',
        'stashes',
        'pull-requests',
      ]);
      expect(
        el.shadowRoot!.querySelector('[data-mode=\'tags\']') === null,
        'no tags mode button'
      ).to.be.true;
      const tagsHeader = el.shadowRoot!.querySelector('[data-node=\'tags\']');
      expect(tagsHeader, 'Tags is a tree-node-header').to.exist;
      expect(
        tagsHeader!.classList.contains('tree-node-header'),
        'as a History child, not a mode entry'
      ).to.be.true;
    });

    it('clicking a mode entry dispatches mode-change with the mode as detail', async () => {
      const el = await renderPanel();
      const details: unknown[] = [];
      el.addEventListener('mode-change', (e: Event) => {
        details.push((e as CustomEvent).detail);
      });

      treeModes(el)[2].click();
      await el.updateComplete;
      treeModes(el)[0].click();
      await el.updateComplete;

      expect(details).to.deep.equal(['stashes', 'working-copy']);
    });

    it('marks the active entry from the centerMode property', async () => {
      const el = await fixture<GnLeftPanel>(html`
        <gn-left-panel .centerMode=${'stashes'}></gn-left-panel>
      `);
      await new Promise(r => setTimeout(r, 50));
      await el.updateComplete;

      const modes = treeModes(el);
      expect(modes[2].classList.contains('active')).to.be.true;
      expect(modes[0].classList.contains('active')).to.be.false;
      expect(modes[1].classList.contains('active')).to.be.false;
      expect(modes[3].classList.contains('active')).to.be.false;
    });

    it('the S4b segmented mode switch is gone', async () => {
      const el = await renderPanel();
      // Boolean form: asserting `.to.be.null` on a live DOM node makes the
      // failure message serialize the element (circular refs) and hangs the
      // browser — lesson learned the hard way in P1-S5 Task 1.
      expect(
        el.shadowRoot!.querySelector('.mode-switch') === null,
        'mode-switch gone'
      ).to.be.true;
    });
  });

  // ── Settings node ────────────────────────────────────────────────────────
  describe('settings node', () => {
    it('renders a Settings node at the bottom and dispatches open-settings', async () => {
      const el = await renderPanel();
      let fired = false;
      el.addEventListener('open-settings', () => { fired = true; });

      const settings = el.shadowRoot!.querySelector('.tree-settings') as HTMLElement;
      expect(settings, 'settings node').to.exist;
      settings.click();
      await el.updateComplete;
      expect(fired, 'open-settings dispatched').to.be.true;
    });
  });

  // ── History children ─────────────────────────────────────────────────────
  describe('history children', () => {
    it('history is expanded by default and shows Branches/Tags/Remotes child rows', async () => {
      const el = await renderPanel();
      const internal = el as unknown as { expandedSections: Set<string> };
      expect(internal.expandedSections.has('history')).to.be.true;
      expect(internal.expandedSections.size).to.equal(1);

      for (const id of ['branches', 'tags', 'remotes']) {
        expect(nodeHeader(el, id), `${id} row`).to.exist;
      }
    });

    it('clicking the history header collapses its children', async () => {
      const el = await renderPanel();
      nodeHeader(el, 'history').click();
      await el.updateComplete;

      const internal = el as unknown as { expandedSections: Set<string> };
      expect(internal.expandedSections.has('history')).to.be.false;
      expect(
        el.shadowRoot!.querySelector('[data-node=\'branches\']') === null,
        'branches row hidden with collapsed history'
      ).to.be.true;
    });

    it('collapsing a child hides its body without unmounting the list', async () => {
      const el = await renderPanel();
      // branches child expanded by default? No — default is ['history'] only,
      // so the branches BODY starts hidden but the list stays mounted
      // (single-template-position rule).
      const branchList = el.shadowRoot!.querySelector('gn-branch-list') as
        | HTMLElement & { repositoryPath: string }
        | null;
      expect(branchList, 'gn-branch-list mounted').to.exist;
      expect(branchList!.repositoryPath).to.equal(REPO_PATH);

      const branchesBody = nodeHeader(el, 'branches')
        .parentElement!.querySelector('.tree-body') as HTMLElement;
      expect(branchesBody.classList.contains('collapsed')).to.be.true;

      nodeHeader(el, 'branches').click();
      await el.updateComplete;
      const branchesBody2 = nodeHeader(el, 'branches')
        .parentElement!.querySelector('.tree-body') as HTMLElement;
      expect(branchesBody2.classList.contains('collapsed')).to.be.false;
      // Same element, not a rebuild:
      expect(el.shadowRoot!.querySelector('gn-branch-list')).to.equal(branchList);
    });

    it('renders no pinned current-branch row (the Local list is the single source)', async () => {
      repositoryStore.getState().setCurrentBranch({
        name: 'main',
        shorthand: 'main',
        isHead: true,
        isRemote: false,
        upstream: null,
        targetOid: 'abc',
        isStale: false,
      });
      const el = await renderPanel();
      expect(
        el.shadowRoot!.querySelector('.tree-branch-row') === null,
        'no pinned current-branch row even when the store knows the branch'
      ).to.be.true;
    });

    it('forwards branch events as repository-changed', async () => {
      const el = await renderPanel();
      let fired = 0;
      el.addEventListener('repository-changed', () => { fired++; });

      const handlers = el as unknown as {
        handleBranchCheckout: () => void;
        handleBranchesChanged: () => void;
      };
      handlers.handleBranchCheckout();
      handlers.handleBranchesChanged();
      expect(fired).to.equal(2);
    });

    // Tower layout (G3): Tags moved from a center-mode button into an
    // expandable History child that hosts its own tag list.
    it('Tags node expands to reveal the tag list', async () => {
      const el = await renderPanel();
      let mode: unknown = null;
      el.addEventListener('mode-change', ((e: CustomEvent) => { mode = e.detail; }) as EventListener);

      const tagsBody = (): HTMLElement =>
        nodeHeader(el, 'tags').parentElement!.querySelector('.tree-body') as HTMLElement;
      expect(tagsBody().classList.contains('collapsed'), 'Tags collapsed by default').to.be.true;

      nodeHeader(el, 'tags').click();
      await el.updateComplete;
      expect(tagsBody().classList.contains('collapsed'), 'expands on click').to.be.false;
      const tagList = el.shadowRoot!.querySelector('gn-tag-list');
      expect(tagList, 'the tag list lives in the Tags body').to.exist;
      expect(tagList!.closest('.tree-body')).to.equal(tagsBody());

      nodeHeader(el, 'tags').click();
      await el.updateComplete;
      expect(tagsBody().classList.contains('collapsed'), 'collapses again').to.be.true;
      expect(mode, 'the Tags header dispatches no mode-change').to.equal(null);
    });

    it('Tags section is collapsed by default (DEFAULT_SECTIONS stays [history])', async () => {
      const el = await renderPanel();
      const internal = el as unknown as { expandedSections: Set<string> };
      expect(internal.expandedSections.has('tags'), 'tags not in DEFAULT_SECTIONS').to.be.false;
      expect(internal.expandedSections.has('history'), 'history stays expanded').to.be.true;
    });

    // Regression (user-reported bug): the Tags header icon is a width/height-less
    // <svg class="icon">; the sizing rule only covered `.tree-mode .icon`, so the
    // header's icon fell back to the 300x150 SVG default and rendered as a giant
    // tag outline spilling over the whole sidebar. Pin the constrained size.
    it('sizes the Tags header icon to 14px, not the SVG default', async () => {
      const el = await renderPanel();
      const icon = nodeHeader(el, 'tags').querySelector('svg.icon') as SVGElement;
      expect(icon, 'the Tags header renders an icon').to.exist;
      expect(
        parseFloat(getComputedStyle(icon).width),
        'the icon is constrained like the other tree icons'
      ).to.equal(14);
    });

    // Tower layout (G3): clicking the History header also resets any sidebar
    // ref filter — the header is the "back to the full list" gesture.
    it('History header click dispatches clear-ref-filter', async () => {
      const el = await renderPanel();
      let fired = 0;
      el.addEventListener('clear-ref-filter', () => { fired++; });

      nodeHeader(el, 'history').click();
      await el.updateComplete;
      expect(fired, 'clear-ref-filter dispatched (bubbles + composed)').to.equal(1);
    });
  });

  // ── Local header actions ─────────────────────────────────────────────────
  describe('Local header actions', () => {
    function actionButton(el: GnLeftPanel, title: string): HTMLElement {
      const btn = Array.from(nodeHeader(el, 'branches').querySelectorAll('.section-action'))
        .find((b) => b.getAttribute('title') === title) as HTMLElement;
      expect(btn, `${title} action`).to.exist;
      return btn;
    }

    it('Local header carries filter/sort/create hover actions', async () => {
      const el = await renderPanel();
      for (const title of ['Filter branches', 'Sort branches', 'Create branch']) {
        actionButton(el, title);
      }
    });

    it('create action dispatches create-branch without toggling expansion', async () => {
      const el = await renderPanel();
      let fired = 0;
      el.addEventListener('create-branch', () => { fired++; });
      actionButton(el, 'Create branch').click();
      await el.updateComplete;
      expect(fired).to.equal(1);
      const internal = el as unknown as { expandedSections: Set<string> };
      expect(internal.expandedSections.has('branches'), 'expansion untouched').to.be.false;
    });

    it('filter action opens the embedded list filter bar and does not toggle expansion', async () => {
      const el = await renderPanel();
      nodeHeader(el, 'branches').click(); // expand Local
      await el.updateComplete;
      const internal = el as unknown as { expandedSections: Set<string> };
      expect(internal.expandedSections.has('branches')).to.be.true;

      actionButton(el, 'Filter branches').click();
      await el.updateComplete;
      const list = el.shadowRoot!.querySelector('gn-branch-list') as HTMLElement;
      expect(list.shadowRoot!.querySelector('.filter-bar'), 'filter bar opens').to.exist;
      expect(internal.expandedSections.has('branches'), 'expansion untouched').to.be.true;

      actionButton(el, 'Filter branches').click();
      await el.updateComplete;
      expect(list.shadowRoot!.querySelector('.filter-bar') === null, 'filter bar closes').to.be.true;
    });

    it('sort action opens the embedded list sort menu', async () => {
      const el = await renderPanel();
      nodeHeader(el, 'branches').click();
      await el.updateComplete;
      actionButton(el, 'Sort branches').click();
      await el.updateComplete;
      const list = el.shadowRoot!.querySelector('gn-branch-list') as HTMLElement;
      expect(list.shadowRoot!.querySelector('.sort-menu'), 'sort menu opens').to.exist;
    });

    it('filter action on a collapsed Local expands it first', async () => {
      const el = await renderPanel();
      actionButton(el, 'Filter branches').click();
      await el.updateComplete;
      const internal = el as unknown as { expandedSections: Set<string> };
      expect(internal.expandedSections.has('branches'), 'Local expanded').to.be.true;
      const list = el.shadowRoot!.querySelector('gn-branch-list') as HTMLElement;
      expect(list.shadowRoot!.querySelector('.filter-bar'), 'filter bar visible').to.exist;
    });
  });

  // ── More group ───────────────────────────────────────────────────────────
  describe('more group', () => {
    it('worktrees/submodules/gitflow are collapsed by default', async () => {
      const el = await renderPanel();
      const internal = el as unknown as { expandedSections: Set<string> };
      for (const id of ['worktrees', 'submodules', 'gitflow']) {
        expect(internal.expandedSections.has(id), `${id} default`).to.be.false;
        const body = nodeHeader(el, id).parentElement!.querySelector('.tree-body') as HTMLElement;
        expect(body.classList.contains('collapsed'), `${id} body collapsed`).to.be.true;
      }
    });

    it('hides the submodules body at count 0 even when expanded, shows it at count > 0 (single template position)', async () => {
      const el = await renderPanel();
      const internal = el as unknown as { expandedSections: Set<string> };
      internal.expandedSections = new Set(['worktrees', 'submodules', 'gitflow']);
      await el.updateComplete;

      const subList = el.shadowRoot!.querySelector('gn-submodule-list');
      expect(subList, 'gn-submodule-list mounted').to.exist;
      const subBody = nodeHeader(el, 'submodules')
        .parentElement!.querySelector('.tree-body') as HTMLElement;
      expect(subBody.style.display, 'hidden at count 0').to.equal('none');

      subList!.dispatchEvent(new CustomEvent('submodule-count-changed', { detail: { count: 2 } }));
      await el.updateComplete;
      const subBody2 = nodeHeader(el, 'submodules')
        .parentElement!.querySelector('.tree-body') as HTMLElement;
      expect(subBody2.style.display, 'visible at count > 0').to.not.equal('none');
      expect(subBody2, 'same template position').to.exist;
    });

    it('forwards manage-worktrees out (bubbles, composed)', async () => {
      const el = await renderPanel();
      let fired = false;
      el.addEventListener('manage-worktrees', () => { fired = true; });

      const handlers = el as unknown as {
        handleManageWorktrees: (e: Event) => void;
      };
      handlers.handleManageWorktrees(new Event('click'));
      expect(fired).to.be.true;
    });

    it('section headers read Local and Remote, with no duplicate group label', async () => {
      const el = await renderPanel();
      const header = nodeHeader(el, 'remotes');
      expect(header, 'remotes header exists').to.exist;
      // Boolean form on purpose: a failing `.to.be.null` with a DOM element as
      // the actual value hangs the test browser during chai serialization.
      expect(
        header.closest('.tree-children') === null,
        'not nested in any expandable group'
      ).to.be.true;

      expect(
        nodeHeader(el, 'branches').querySelector('.title')!.textContent!.trim()
      ).to.equal('Local');
      expect(
        header.querySelector('.title')!.textContent!.trim()
      ).to.equal('Remote');

      const labels = Array.from(el.shadowRoot!.querySelectorAll('.tree-group-label'));
      expect(
        labels.some((l) => l.textContent?.trim() === 'Remote'),
        'the section header itself is the Remote label — no duplicate div'
      ).to.be.false;
    });

    it('nests remote rows one level under the Remote section header', async () => {
      // Without the indent, `origin` sits at the same left edge as the
      // `Remote` header and reads as a sibling competing with it; the user
      // asked for the remote rows to tuck in one level (Tower hierarchy).
      const el = await renderPanel();
      const list = el.shadowRoot!.querySelector('gn-remote-list')!;
      const body = list.closest('.tree-body') as HTMLElement;
      expect(body, 'remote list lives in a tree-body').to.exist;
      expect(
        body.classList.contains('remote-body'),
        'the remote subtree body carries the indent class'
      ).to.be.true;
      expect(getComputedStyle(body).paddingLeft).to.equal('14px');
    });

    it('passes manage-remotes and manage-submodules through to the host', async () => {
      const el = await renderPanel();
      const internal = el as unknown as { expandedSections: Set<string> };
      // Remotes is an independent bottom section now (Tower Focus); it and the
      // submodules list mount regardless of group expansion.
      internal.expandedSections = new Set(['remotes', 'submodules']);
      await el.updateComplete;

      let remotes = false;
      let submodules = false;
      el.addEventListener('manage-remotes', () => { remotes = true; });
      el.addEventListener('manage-submodules', () => { submodules = true; });

      (el.shadowRoot!.querySelector('gn-remote-list') as HTMLElement).dispatchEvent(
        new CustomEvent('manage-remotes', { bubbles: true, composed: true })
      );
      (el.shadowRoot!.querySelector('gn-submodule-list') as HTMLElement).dispatchEvent(
        new CustomEvent('manage-submodules', { bubbles: true, composed: true })
      );
      expect(remotes).to.be.true;
      expect(submodules).to.be.true;
    });
  });

  // ── Expansion persistence ────────────────────────────────────────────────
  describe('expansion persistence', () => {
    // Tower layout (G3): 'tags' is a VALID expansion key again (the Tags tree
    // child reads it), so a stored tags key expands the child instead of
    // staying inert — no crash, list mounted, body visible.
    it('a stored tags key expands the Tags tree child (no longer stale)', async () => {
      localStorage.setItem(
        'gn-sidebar-tree-expanded',
        JSON.stringify({ [REPO_PATH]: ['history', 'tags'] })
      );
      const el = await renderPanel();
      const internal = el as unknown as { expandedSections: Set<string> };
      expect(internal.expandedSections.has('tags'), 'stored tags key restores').to.be.true;
      const tagsBody = nodeHeader(el, 'tags')
        .parentElement!.querySelector('.tree-body') as HTMLElement;
      expect(tagsBody.classList.contains('collapsed'), 'Tags body expanded').to.be.false;
      expect(el.shadowRoot!.querySelector('gn-tag-list'), 'tag list mounted').to.exist;
    });

    it('persists the expanded nodes per repository under gn-sidebar-tree-expanded', async () => {
      const el = await renderPanel();
      const toggleSection = (el as unknown as {
        toggleSection: (section: string) => void;
      }).toggleSection.bind(el);

      toggleSection('worktrees');
      const stored = JSON.parse(localStorage.getItem('gn-sidebar-tree-expanded') ?? '{}');
      expect(stored[REPO_PATH]).to.include('worktrees');

      // A fresh mount for the SAME repo restores the stored expansion.
      const el2 = await renderPanel();
      const internal2 = el2 as unknown as { expandedSections: Set<string> };
      expect(internal2.expandedSections.has('worktrees')).to.be.true;
      expect(internal2.expandedSections.has('history')).to.be.true;
    });

    it('a different repository starts from the default expansion, not repo A state', async () => {
      const el = await renderPanel();
      const toggleSection = (el as unknown as {
        toggleSection: (section: string) => void;
      }).toggleSection.bind(el);
      toggleSection('worktrees');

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
      const el2 = await renderPanel();
      const internal2 = el2 as unknown as { expandedSections: Set<string> };
      expect(internal2.expandedSections.has('worktrees')).to.be.false;
      expect(internal2.expandedSections.has('history')).to.be.true;
    });

    it('corrupt stored JSON falls back to the default expansion', async () => {
      localStorage.setItem('gn-sidebar-tree-expanded', '{oops');
      const el = await renderPanel();
      const internal = el as unknown as { expandedSections: Set<string> };
      expect(internal.expandedSections.has('history')).to.be.true;
      expect(internal.expandedSections.size).to.equal(1);
    });

    it('the legacy gn-sidebar-expanded key is ignored on read', async () => {
      localStorage.setItem(
        'gn-sidebar-expanded',
        JSON.stringify({ [REPO_PATH]: ['tags', 'stashes'] })
      );
      const el = await renderPanel();
      const internal = el as unknown as { expandedSections: Set<string> };
      expect(internal.expandedSections.has('tags')).to.be.false;
      expect(internal.expandedSections.has('history')).to.be.true;
    });

    it('toggleSection adds and removes from the expanded set', async () => {
      const el = await renderPanel();
      const toggleSection = (el as unknown as {
        toggleSection: (section: string) => void;
      }).toggleSection.bind(el);
      const internal = el as unknown as { expandedSections: Set<string> };

      expect(internal.expandedSections.has('worktrees')).to.be.false;
      toggleSection('worktrees');
      expect(internal.expandedSections.has('worktrees')).to.be.true;
      toggleSection('worktrees');
      expect(internal.expandedSections.has('worktrees')).to.be.false;
    });
  });

  // ── Store subscription ─────────────────────────────────────────────────
  describe('store subscription', () => {
    it('renders without errors', async () => {
      const el = await renderPanel();
      expect(el).to.exist;
      expect(el.tagName.toLowerCase()).to.equal('gn-left-panel');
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