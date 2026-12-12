/**
 * Tests for gn-left-panel component
 *
 * Tests section rendering, expand/collapse, event forwarding,
 * stash/tag count tracking, store subscription, and event dispatching.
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

// ── Tests ──────────────────────────────────────────────────────────────────
describe('gn-left-panel', () => {
  beforeEach(() => {
    localStorage.clear();
    setupDefaultMocks();
    setupStore();
  });

  afterEach(() => {
    repositoryStore.getState().reset();
  });

  // ── Center mode switch (S4a/S4b-1) ─────────────────────────────────────
  describe('center mode switch', () => {
    it('clicking Working Copy dispatches mode-change with detail working-copy', async () => {
      const el = await renderPanel();
      let detail: unknown = null;
      el.addEventListener('mode-change', (e: Event) => {
        detail = (e as CustomEvent).detail;
      });

      const wcBtn = el.shadowRoot!.querySelector<HTMLElement>("[data-mode='working-copy']");
      expect(wcBtn).to.exist;
      wcBtn!.click();
      await el.updateComplete;

      expect(detail).to.equal('working-copy');
    });

    it('clicking History dispatches mode-change with detail graph', async () => {
      const el = await renderPanel();
      let detail: unknown = null;
      el.addEventListener('mode-change', (e: Event) => {
        detail = (e as CustomEvent).detail;
      });

      const graphBtn = el.shadowRoot!.querySelector<HTMLElement>("[data-mode='graph']");
      expect(graphBtn).to.exist;
      graphBtn!.click();
      await el.updateComplete;

      expect(detail).to.equal('graph');
    });

    it('marks the active button from the centerMode property', async () => {
      const el = await fixture<GnLeftPanel>(html`
        <gn-left-panel .centerMode=${'working-copy'}></gn-left-panel>
      `);
      await new Promise(r => setTimeout(r, 50));
      await el.updateComplete;

      const wcBtn = el.shadowRoot!.querySelector<HTMLElement>("[data-mode='working-copy']");
      const graphBtn = el.shadowRoot!.querySelector<HTMLElement>("[data-mode='graph']");
      expect(wcBtn!.classList.contains('active')).to.be.true;
      expect(graphBtn!.classList.contains('active')).to.be.false;
    });
  });

  // ── Rendering ──────────────────────────────────────────────────────────
  describe('rendering', () => {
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

    it('shows branches section when repository is open', async () => {
      const el = await renderPanel();

      const sectionHeaders = el.shadowRoot!.querySelectorAll('.section-header');
      const headerTexts = Array.from(sectionHeaders).map(h => h.textContent!.trim());
      expect(headerTexts.some(t => t.includes('Branches'))).to.be.true;
    });

    it('shows tags section header', async () => {
      const el = await renderPanel();

      const sectionHeaders = el.shadowRoot!.querySelectorAll('.section-header');
      const headerTexts = Array.from(sectionHeaders).map(h => h.textContent!.trim());
      expect(headerTexts.some(t => t.includes('Tags'))).to.be.true;
    });

    it('renders gn-branch-list component', async () => {
      const el = await renderPanel();

      const branchList = el.shadowRoot!.querySelector('gn-branch-list');
      expect(branchList).to.exist;
    });

    it('renders gn-stash-list component (hidden when no stashes)', async () => {
      const el = await renderPanel();

      const stashList = el.shadowRoot!.querySelector('gn-stash-list');
      expect(stashList).to.exist;
    });

    it('renders gn-tag-list component', async () => {
      const el = await renderPanel();

      const tagList = el.shadowRoot!.querySelector('gn-tag-list');
      expect(tagList).to.exist;
    });

    it('shows Git Flow section header', async () => {
      const el = await renderPanel();

      const sectionHeaders = el.shadowRoot!.querySelectorAll('.section-header');
      const headerTexts = Array.from(sectionHeaders).map(h => h.textContent!.trim());
      expect(headerTexts.some(t => t.includes('Git Flow'))).to.be.true;
    });

    it('renders gn-gitflow-panel component with the repository path', async () => {
      const el = await renderPanel();

      const gitflowPanel = el.shadowRoot!.querySelector('gn-gitflow-panel') as HTMLElement & { repositoryPath: string };
      expect(gitflowPanel).to.exist;
      expect(gitflowPanel.repositoryPath).to.equal(REPO_PATH);
    });
  });

  // ── Section expand/collapse ────────────────────────────────────────────
  describe('section expand/collapse', () => {
    it('branches section is expanded by default', async () => {
      const el = await renderPanel();
      const internal = el as unknown as { expandedSections: Set<string> };
      expect(internal.expandedSections.has('branches')).to.be.true;
    });

    it('worktrees section is collapsed by default so it does not compete with branches', async () => {
      const el = await renderPanel();
      const internal = el as unknown as { expandedSections: Set<string> };
      expect(internal.expandedSections.has('worktrees')).to.be.false;
    });

    it('stashes section is collapsed by default', async () => {
      const el = await renderPanel();
      const internal = el as unknown as { expandedSections: Set<string> };
      expect(internal.expandedSections.has('stashes')).to.be.false;
    });

    it('tags section is collapsed by default', async () => {
      const el = await renderPanel();
      const internal = el as unknown as { expandedSections: Set<string> };
      expect(internal.expandedSections.has('tags')).to.be.false;
    });

    it('expanding two secondary sections keeps both open (Tower multi-expand)', async () => {
      const el = await renderPanel();
      const toggleSection = (el as unknown as {
        toggleSection: (section: string) => void;
      }).toggleSection.bind(el);
      const internal = el as unknown as { expandedSections: Set<string> };

      toggleSection('worktrees');
      expect(internal.expandedSections.has('branches')).to.be.true;
      expect(internal.expandedSections.has('worktrees')).to.be.true;

      // Tower behaviour: a second section stays open alongside the first.
      toggleSection('stashes');
      expect(internal.expandedSections.has('branches')).to.be.true;
      expect(internal.expandedSections.has('worktrees')).to.be.true;
      expect(internal.expandedSections.has('stashes')).to.be.true;
    });

    it('persists the expanded sections per repository', async () => {
      const el = await renderPanel();
      const toggleSection = (el as unknown as {
        toggleSection: (section: string) => void;
      }).toggleSection.bind(el);

      toggleSection('tags');
      const stored = JSON.parse(localStorage.getItem('gn-sidebar-expanded') ?? '{}');
      expect(stored[REPO_PATH]).to.include('tags');

      // A fresh mount for the SAME repo restores the stored expansion.
      const el2 = await renderPanel();
      const internal2 = el2 as unknown as { expandedSections: Set<string> };
      expect(internal2.expandedSections.has('tags')).to.be.true;
    });

    it('a different repository starts from the default expansion, not repo A state', async () => {
      const el = await renderPanel();
      const toggleSection = (el as unknown as {
        toggleSection: (section: string) => void;
      }).toggleSection.bind(el);
      toggleSection('tags');

      // Switch the active repo: repo B has no stored entry.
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
      // repositoryStore.getActiveRepository() resolves to the most recent
      // repo; whichever it picks, repo B must NOT inherit repo A's 'tags'.
      expect(internal2.expandedSections.has('tags')).to.be.false;
    });

    it('corrupt stored JSON falls back to the default expansion', async () => {
      localStorage.setItem('gn-sidebar-expanded', '{oops');
      const el = await renderPanel();
      const internal = el as unknown as { expandedSections: Set<string> };
      // P1-S2 default: Working Copy + Branches open out of the box.
      expect(internal.expandedSections.has('working-copy')).to.be.true;
      expect(internal.expandedSections.has('branches')).to.be.true;
      expect(internal.expandedSections.size).to.equal(2);
    });

    it('toggles section on header click', async () => {
      const el = await renderPanel();

      // Click the branches header to collapse it (located by title — P1-S2
      // put Working Copy first, so positional indexing is no longer safe).
      const branchesHeader = Array.from(
        el.shadowRoot!.querySelectorAll('.section-header')
      ).find((h) => (h.querySelector('.title')?.textContent ?? '').trim() === 'Branches') as HTMLElement;
      expect(branchesHeader, 'branches header').to.exist;
      branchesHeader.click();
      await el.updateComplete;

      const internal = el as unknown as { expandedSections: Set<string> };
      expect(internal.expandedSections.has('branches')).to.be.false;

      // Click again to expand
      branchesHeader.click();
      await el.updateComplete;
      expect(internal.expandedSections.has('branches')).to.be.true;
    });

    it('toggleSection adds and removes from expanded set', async () => {
      const el = await renderPanel();
      const toggleSection = (el as unknown as {
        toggleSection: (section: string) => void;
      }).toggleSection.bind(el);

      const internal = el as unknown as { expandedSections: Set<string> };

      // Initially not expanded
      expect(internal.expandedSections.has('stashes')).to.be.false;

      // Toggle on
      toggleSection('stashes');
      expect(internal.expandedSections.has('stashes')).to.be.true;

      // Toggle off
      toggleSection('stashes');
      expect(internal.expandedSections.has('stashes')).to.be.false;
    });

    it('collapsed section has collapsed class', async () => {
      const el = await renderPanel();

      // Tags section should be collapsed by default (not in expandedSections)
      const sections = el.shadowRoot!.querySelectorAll('.section');
      const collapsedSections = Array.from(sections).filter(s => s.classList.contains('collapsed'));
      expect(collapsedSections.length).to.be.greaterThan(0);
    });
  });

  // ── P1-S2 sidebar groups (Working Copy / Remotes / Submodules) ─────────
  describe('P1-S2 sidebar groups', () => {
    function headerTexts(el: GnLeftPanel): string[] {
      return Array.from(el.shadowRoot!.querySelectorAll('.section-header')).map(
        (h) => (h.querySelector('.title')?.textContent ?? h.textContent ?? '').trim()
      );
    }

    it('renders a Working Copy section above Branches with gn-file-tree', async () => {
      const el = await renderPanel();
      const titles = headerTexts(el);
      expect(titles[0], 'Working Copy is the first section').to.equal('Working Copy');
      expect(titles).to.include('Branches');
      expect(titles.indexOf('Working Copy')).to.be.lessThan(titles.indexOf('Branches'));

      const fileTree = el.shadowRoot!.querySelector('gn-file-tree') as
        | HTMLElement & { repositoryPath: string }
        | null;
      expect(fileTree, 'gn-file-tree rendered').to.exist;
      expect(fileTree!.repositoryPath).to.equal(REPO_PATH);
    });

    it('renders a Remotes section with gn-remote-list', async () => {
      const el = await renderPanel();
      expect(headerTexts(el)).to.include('Remotes');
      const remoteList = el.shadowRoot!.querySelector('gn-remote-list') as
        | HTMLElement & { repositoryPath: string }
        | null;
      expect(remoteList, 'gn-remote-list rendered').to.exist;
      expect(remoteList!.repositoryPath).to.equal(REPO_PATH);
    });

    it('pins the group order: Working Copy → Branches → Tags → Stashes → Remotes → Submodules → Worktrees → Pull Requests → Git Flow', async () => {
      const el = await renderPanel();
      // Submodules may be hidden at count 0 but its HEADER must exist in the
      // pinned order (the body, not the section, is what hides).
      expect(headerTexts(el)).to.deep.equal([
        'Working Copy',
        'Branches',
        'Tags',
        'Stashes',
        'Remotes',
        'Submodules',
        'Worktrees',
        'Pull Requests',
        'Git Flow',
      ]);
    });

    it('orders components: gn-stash-list before gn-remote-list, gn-worktree-list before the PR section', async () => {
      const el = await renderPanel();
      const order = Array.from(
        el.shadowRoot!.querySelectorAll(
          'gn-file-tree, gn-branch-list, gn-tag-list, gn-stash-list, gn-remote-list, gn-submodule-list, gn-worktree-list, gn-pull-request-list, gn-gitflow-panel'
        )
      ).map((n) => n.tagName.toLowerCase());
      expect(order.indexOf('gn-stash-list')).to.be.lessThan(order.indexOf('gn-remote-list'));
      expect(order.indexOf('gn-worktree-list')).to.be.lessThan(
        order.indexOf('gn-pull-request-list')
      );
    });

    it('hides the Submodules body at count 0 and shows it at count > 0', async () => {
      // Default mocks return no submodules → count 0 → body hidden.
      const el = await renderPanel();
      const subList = el.shadowRoot!.querySelector('gn-submodule-list');
      expect(subList, 'gn-submodule-list rendered').to.exist;

      const submoduleSection = Array.from(
        el.shadowRoot!.querySelectorAll('.section')
      ).find((s) =>
        (s.querySelector('.title')?.textContent ?? '').trim() === 'Submodules'
      ) as HTMLElement;
      expect(submoduleSection, 'Submodules section rendered').to.exist;
      expect(
        submoduleSection.style.display,
        'whole group hidden at count 0'
      ).to.equal('none');

      // Count rises → the SAME section becomes visible (single template
      // position: the child must not be rebuilt).
      subList!.dispatchEvent(
        new CustomEvent('submodule-count-changed', { detail: { count: 2 } })
      );
      await el.updateComplete;
      const body1 = submoduleSection.querySelector('.section-content') as HTMLElement;
      expect(
        submoduleSection.style.display,
        'group visible at count > 0'
      ).to.not.equal('none');
      expect(body1, 'same template position').to.exist;
    });

    it('forwards manage-remotes and manage-submodules out (bubbles, composed)', async () => {
      const el = await renderPanel();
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
      expect(remotes, 'manage-remotes forwarded').to.be.true;
      expect(submodules, 'manage-submodules forwarded').to.be.true;
    });

    it('defaults to Working Copy + Branches expanded when no stored record', async () => {
      const el = await renderPanel();
      const internal = el as unknown as { expandedSections: Set<string> };
      expect(internal.expandedSections.has('working-copy')).to.be.true;
      expect(internal.expandedSections.has('branches')).to.be.true;
      expect(internal.expandedSections.size).to.equal(2);
    });
  });

  // ── Stash count tracking ───────────────────────────────────────────────
  describe('stash count tracking', () => {
    it('updates stash count on stash-count-changed event', async () => {
      const el = await renderPanel();
      const internal = el as unknown as { stashCount: number };

      const handleStashCountChanged = (el as unknown as {
        handleStashCountChanged: (e: CustomEvent<{ count: number }>) => void;
      }).handleStashCountChanged.bind(el);

      handleStashCountChanged(
        new CustomEvent('stash-count-changed', { detail: { count: 3 } })
      );

      expect(internal.stashCount).to.equal(3);
    });

    it('shows stash section when stash count > 0', async () => {
      const el = await renderPanel();
      const internal = el as unknown as { stashCount: number };
      internal.stashCount = 2;
      await el.updateComplete;

      const sectionHeaders = el.shadowRoot!.querySelectorAll('.section-header');
      const stashHeader = Array.from(sectionHeaders).find(h =>
        h.textContent!.includes('Stashes')
      );
      expect(stashHeader).to.exist;

      // Should show count badge
      const countBadge = stashHeader!.querySelector('.count');
      expect(countBadge).to.exist;
      expect(countBadge!.textContent!.trim()).to.equal('2');
    });
  });

  // ── Tag count tracking ─────────────────────────────────────────────────
  describe('tag count tracking', () => {
    it('updates tag count on tag-count-changed event', async () => {
      const el = await renderPanel();
      const internal = el as unknown as { tagCount: number };

      const handleTagCountChanged = (el as unknown as {
        handleTagCountChanged: (e: CustomEvent<{ count: number }>) => void;
      }).handleTagCountChanged.bind(el);

      handleTagCountChanged(
        new CustomEvent('tag-count-changed', { detail: { count: 5 } })
      );

      expect(internal.tagCount).to.equal(5);
    });

    it('shows tag count badge when tags exist', async () => {
      const el = await renderPanel();
      const internal = el as unknown as { tagCount: number };
      internal.tagCount = 7;
      await el.updateComplete;

      const sectionHeaders = el.shadowRoot!.querySelectorAll('.section-header');
      const tagHeader = Array.from(sectionHeaders).find(h =>
        h.textContent!.includes('Tags')
      );
      const countBadge = tagHeader!.querySelector('.count');
      expect(countBadge).to.exist;
      expect(countBadge!.textContent!.trim()).to.equal('7');
    });
  });

  // ── Event forwarding ──────────────────────────────────────────────────
  describe('event forwarding', () => {
    it('dispatches repository-changed on branch checkout', async () => {
      const el = await renderPanel();

      let repoChangedFired = false;
      el.addEventListener('repository-changed', () => { repoChangedFired = true; });

      const handleBranchCheckout = (el as unknown as {
        handleBranchCheckout: () => void;
      }).handleBranchCheckout.bind(el);

      handleBranchCheckout();
      expect(repoChangedFired).to.be.true;
    });

    it('dispatches repository-changed on branches changed', async () => {
      const el = await renderPanel();

      let repoChangedFired = false;
      el.addEventListener('repository-changed', () => { repoChangedFired = true; });

      const handleBranchesChanged = (el as unknown as {
        handleBranchesChanged: () => void;
      }).handleBranchesChanged.bind(el);

      handleBranchesChanged();
      expect(repoChangedFired).to.be.true;
    });

    it('dispatches repository-changed on stash applied', async () => {
      const el = await renderPanel();

      let repoChangedFired = false;
      el.addEventListener('repository-changed', () => { repoChangedFired = true; });

      const handleStashApplied = (el as unknown as {
        handleStashApplied: () => void;
      }).handleStashApplied.bind(el);

      handleStashApplied();
      expect(repoChangedFired).to.be.true;
    });

    it('dispatches repository-changed on stash created', async () => {
      const el = await renderPanel();

      let repoChangedFired = false;
      el.addEventListener('repository-changed', () => { repoChangedFired = true; });

      const handleStashCreated = (el as unknown as {
        handleStashCreated: () => void;
      }).handleStashCreated.bind(el);

      handleStashCreated();
      expect(repoChangedFired).to.be.true;
    });

    it('dispatches repository-changed on stash dropped', async () => {
      const el = await renderPanel();

      let repoChangedFired = false;
      el.addEventListener('repository-changed', () => { repoChangedFired = true; });

      const handleStashDropped = (el as unknown as {
        handleStashDropped: () => void;
      }).handleStashDropped.bind(el);

      handleStashDropped();
      expect(repoChangedFired).to.be.true;
    });

    it('dispatches repository-changed on tags changed', async () => {
      const el = await renderPanel();

      let repoChangedFired = false;
      el.addEventListener('repository-changed', () => { repoChangedFired = true; });

      const handleTagsChanged = (el as unknown as {
        handleTagsChanged: () => void;
      }).handleTagsChanged.bind(el);

      handleTagsChanged();
      expect(repoChangedFired).to.be.true;
    });

    it('dispatches repository-changed on tag checkout', async () => {
      const el = await renderPanel();

      let repoChangedFired = false;
      el.addEventListener('repository-changed', () => { repoChangedFired = true; });

      const handleTagCheckout = (el as unknown as {
        handleTagCheckout: () => void;
      }).handleTagCheckout.bind(el);

      handleTagCheckout();
      expect(repoChangedFired).to.be.true;
    });
  });

  // ── Create tag ─────────────────────────────────────────────────────────
  describe('create tag', () => {
    it('dispatches create-tag event', async () => {
      const el = await renderPanel();

      let createTagFired = false;
      el.addEventListener('create-tag', () => { createTagFired = true; });

      const handleCreateTag = (el as unknown as {
        handleCreateTag: (e: Event) => void;
      }).handleCreateTag.bind(el);

      // Create a fake event with stopPropagation
      const fakeEvent = new Event('click');
      handleCreateTag(fakeEvent);

      expect(createTagFired).to.be.true;
    });

    it('renders create tag button in tags header', async () => {
      const el = await renderPanel();

      const sectionAction = el.shadowRoot!.querySelector('.section-action');
      expect(sectionAction).to.exist;
    });
  });

  // ── Store subscription ─────────────────────────────────────────────────
  describe('store subscription', () => {
    it('updates repositoryPath from store', async () => {
      const el = await renderPanel();
      const internal = el as unknown as { repositoryPath: string | null };
      expect(internal.repositoryPath).to.equal(REPO_PATH);
    });

    it('shows placeholder after repository is removed from store', async () => {
      const el = await renderPanel();

      // Remove the repository
      repositoryStore.getState().reset();
      await new Promise(r => setTimeout(r, 50));
      await el.updateComplete;

      const internal = el as unknown as { repositoryPath: string | null };
      expect(internal.repositoryPath).to.be.null;
    });

    it('cleans up store subscription on disconnect', async () => {
      const el = await renderPanel();
      const internal = el as unknown as { unsubscribe?: () => void };
      expect(internal.unsubscribe).to.exist;

      // Disconnect
      el.disconnectedCallback();

      // Subscription should be cleaned up (we can't easily verify it was called,
      // but at least verify the method exists and doesn't throw)
    });
  });

  // ── Chevron rendering ──────────────────────────────────────────────────
  describe('chevron rendering', () => {
    it('renders expanded chevron for expanded sections', async () => {
      const el = await renderPanel();

      // Branches is expanded by default
      const expandedChevrons = el.shadowRoot!.querySelectorAll('.chevron.expanded');
      expect(expandedChevrons.length).to.be.greaterThan(0);
    });

    it('renders non-expanded chevron for collapsed sections', async () => {
      const el = await renderPanel();

      const allChevrons = el.shadowRoot!.querySelectorAll('.chevron');
      const collapsedChevrons = Array.from(allChevrons).filter(c => !c.classList.contains('expanded'));
      expect(collapsedChevrons.length).to.be.greaterThan(0);
    });
  });

  // The Stashes SECTION was `display: none` at count 0 — hidden in exactly the
  // state where a user goes looking for it: a dirty tree with nothing stashed
  // yet. That also made gn-stash-list's "Stash Changes" button and its "No
  // stashes" empty state unreachable, so stashing was keyboard-only for anyone
  // who had never stashed before.
  it('keeps the Stashes section reachable with no stashes', async () => {
    setupDefaultMocks();
    const el = await fixture<GnLeftPanel>(
      html`<gn-left-panel .repositoryPath=${REPO_PATH}></gn-left-panel>`
    );
    await el.updateComplete;

    expect((el as unknown as { stashCount: number }).stashCount).to.equal(0);

    const headers = Array.from(el.shadowRoot!.querySelectorAll('.section-header'));
    const stashHeader = headers.find((h) => /Stashes/.test(h.textContent ?? ''));
    expect(stashHeader, 'the Stashes header must exist').to.not.be.undefined;

    const section = stashHeader!.closest('section') as HTMLElement;
    expect(
      section.style.display,
      'the section must not be hidden when the repo has no stashes'
    ).to.not.equal('none');
  });

  it('shrinks collapsed branches section to header height and lets expanded refs section fill remaining space', async () => {
    const el = await fixture<GnLeftPanel>(html`
      <div style="height: 600px; display: flex; flex-direction: column;">
        <gn-left-panel></gn-left-panel>
      </div>
    `);
    const panel = (el.tagName.toLowerCase() === 'gn-left-panel'
      ? el
      : el.querySelector('gn-left-panel')) as GnLeftPanel;
    await new Promise(r => setTimeout(r, 50));
    await panel.updateComplete;

    const toggleSection = (panel as unknown as {
      toggleSection: (section: string) => void;
    }).toggleSection.bind(panel);

    // Collapse branches and expand pull-requests
    toggleSection('branches');
    toggleSection('pull-requests');
    await panel.updateComplete;

    const branchesSection = panel.shadowRoot!.querySelector('.branches-section') as HTMLElement;
    const branchesHeader = branchesSection.querySelector('.section-header') as HTMLElement;
    expect(branchesSection.classList.contains('collapsed')).to.be.true;
    expect(branchesSection.offsetHeight).to.be.at.most(branchesHeader.offsetHeight + 2);

    const prSection = Array.from(panel.shadowRoot!.querySelectorAll('.refs-section')).find(s =>
      s.querySelector('.section-header')?.textContent?.includes('Pull Requests')
    ) as HTMLElement;
    const computedPr = getComputedStyle(prSection);
    expect(computedPr.flexGrow).to.equal('1');
    expect(computedPr.maxHeight).to.equal('none');
  });
});
