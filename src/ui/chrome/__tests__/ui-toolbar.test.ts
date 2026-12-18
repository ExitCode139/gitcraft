/**
 * Tower toolbar (Tower UI rewrite, Task 3).
 *
 * Replaces gn-toolbar + gn-search-bar. Anatomy is the prototype's #toolbar
 * (docs/prototypes/2026-12-13-tower-replica.html): Back/Forward placeholders
 * (wired to the nav stack in Task 4), the repo-chip, the search box, the
 * Fetch/Pull/Push trio and the icon buttons. The repository TAB strip
 * collapses into the repo-chip dropdown (user ruling 5), carrying the tabs'
 * badges and close actions with it.
 *
 * Pins ported from gn-toolbar.test.ts / gn-search-bar.test.ts: remote-button
 * availability and lock states, ahead/behind counts, duplicate-name
 * disambiguation, switch/close through the dropdown, search debounce,
 * host-driven open/clone/init, and "never dispatches repository-refresh".
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
let cbId = 0;
(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: () => Promise.resolve(null),
  transformCallback: () => cbId++,
};
(globalThis as Record<string, unknown>).__TAURI_EVENT_PLUGIN_INTERNALS__ = {
  convertCallback: () => 0,
  unregisterListener: () => {},
};

// ── Imports (after Tauri mock) ─────────────────────────────────────────────
import { expect, waitUntil } from '@open-wc/testing';
import type { UiToolbar } from '../ui-toolbar.ts';
import '../ui-toolbar.ts';
import { repositoryStore, uiStore } from '../../../stores/index.ts';
import { resetRefOpLocks, releasePush, tryAcquirePush, tryAcquireRefOp, releaseRefOp } from '../../../utils/ref-lock.ts';
import type { Repository, Branch, Remote } from '../../../types/git.types.ts';

function mockRepo(path: string, name: string): Repository {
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

function mockBranch(aheadBehind?: { ahead: number; behind: number }): Branch {
  return {
    name: 'main',
    shorthand: 'main',
    isHead: true,
    isRemote: false,
    upstream: 'origin/main',
    targetOid: 'abc123',
    aheadBehind,
    isStale: false,
  };
}

const originRemote: Remote = {
  name: 'origin',
  url: 'https://example.com/test/repo.git',
  pushUrl: null,
};

function create(): UiToolbar {
  return document.createElement('ui-toolbar') as UiToolbar;
}

function events(el: UiToolbar, name: string): Array<Record<string, unknown>> {
  const seen: Array<Record<string, unknown>> = [];
  el.addEventListener(name, ((e: CustomEvent) => {
    seen.push((e.detail ?? {}) as Record<string, unknown>);
  }) as EventListener);
  return seen;
}

function chip(el: UiToolbar): HTMLButtonElement {
  return el.shadowRoot!.querySelector<HTMLButtonElement>('.repo-chip')!;
}

function dropRows(el: UiToolbar): HTMLButtonElement[] {
  return Array.from(el.shadowRoot!.querySelectorAll('.repo-drop .repo-row'));
}

function dropActions(el: UiToolbar): HTMLButtonElement[] {
  return Array.from(el.shadowRoot!.querySelectorAll<HTMLButtonElement>('.repo-drop .drop-action'));
}

/** Open a repo with a remote configured and the given divergence. */
function seedRemoteRepo(path: string, name: string, ab?: { ahead: number; behind: number }): void {
  repositoryStore.getState().addRepository(mockRepo(path, name));
  repositoryStore.getState().updateRepoData(path, {
    remotes: [originRemote],
    currentBranch: mockBranch(ab),
  });
}

describe('ui-toolbar', () => {
  beforeEach(() => {
    repositoryStore.getState().reset();
    uiStore.setState({ toasts: [] });
    resetRefOpLocks();
  });

  afterEach(() => {
    repositoryStore.getState().reset();
    resetRefOpLocks();
    document.querySelectorAll('ui-toolbar').forEach((n) => n.remove());
  });

  it('renders the prototype anatomy: nav buttons, chip, search, remotes, icons', async () => {
    const el = create();
    document.body.appendChild(el);
    await el.updateComplete;

    const root = el.shadowRoot!;
    expect(root.querySelector('.tb-btn[data-nav="back"]'), 'back button').to.exist;
    expect(
      (root.querySelector('.tb-btn[data-nav="back"]') as HTMLButtonElement).disabled,
      'back disabled while the nav stack is empty',
    ).to.be.true;
    expect(root.querySelector('.tb-btn[data-nav="forward"]'), 'forward button').to.exist;
    expect(chip(el), 'repo chip').to.exist;
    expect(root.querySelector('.search-box input'), 'search box').to.exist;
    for (const op of ['fetch', 'pull', 'push']) {
      expect(root.querySelector(`.tb-btn[data-remote="${op}"]`), op).to.exist;
    }
    for (const icon of ['settings', 'palette', 'profiles', 'accounts']) {
      expect(root.querySelector(`.icon-btn[data-icon="${icon}"]`), icon).to.exist;
    }
  });

  it('nav buttons enable with the stack flags and announce nav-back/nav-forward', async () => {
    const el = create();
    document.body.appendChild(el);
    el.canGoBack = true;
    el.canGoForward = true;
    await el.updateComplete;

    const back = el.shadowRoot!.querySelector('.tb-btn[data-nav="back"]') as HTMLButtonElement;
    const forward = el.shadowRoot!.querySelector(
      '.tb-btn[data-nav="forward"]',
    ) as HTMLButtonElement;
    expect(back.disabled, 'back enabled').to.be.false;
    expect(forward.disabled, 'forward enabled').to.be.false;

    const seen: string[] = [];
    el.addEventListener('nav-back', () => seen.push('back'));
    el.addEventListener('nav-forward', () => seen.push('forward'));
    back.click();
    forward.click();
    expect(seen, 'both directions announced').to.deep.equal(['back', 'forward']);
  });

  it('disables the remote buttons with an explanation when no repository is open', async () => {
    const el = create();
    document.body.appendChild(el);
    await el.updateComplete;

    for (const op of ['fetch', 'pull', 'push']) {
      const btn = el.shadowRoot!.querySelector<HTMLButtonElement>(
        `.tb-btn[data-remote="${op}"]`,
      )!;
      expect(btn.disabled, `${op} disabled`).to.be.true;
      expect(btn.title, `${op} explains`).to.contain('open a repository');
    }
    expect(chip(el).textContent, 'chip invites opening one').to.contain('Open Repository');
  });

  it('greys the remotes out only once a repository is KNOWN to have no remote', async () => {
    repositoryStore.getState().addRepository(mockRepo('/repo/noremote', 'noremote'));
    repositoryStore.getState().updateRepoData('/repo/noremote', { remotes: [] });
    const el = create();
    document.body.appendChild(el);
    await el.updateComplete;

    const fetchBtn = el.shadowRoot!.querySelector<HTMLButtonElement>(
      '.tb-btn[data-remote="fetch"]',
    )!;
    expect(fetchBtn.disabled, 'known-no-remote disables').to.be.true;
    expect(fetchBtn.title).to.contain('no remote configured');

    // A freshly opened tab (remotes not read yet) keeps them available.
    repositoryStore.getState().reset();
    repositoryStore.getState().addRepository(mockRepo('/repo/fresh', 'fresh'));
    await el.updateComplete;
    expect(
      el.shadowRoot!.querySelector<HTMLButtonElement>('.tb-btn[data-remote="fetch"]')!.disabled,
      'not-read-yet stays available',
    ).to.be.false;
  });

  it('shows the behind count on Pull and dims it when there is nothing to do', async () => {
    seedRemoteRepo('/repo/behind', 'behind', { ahead: 0, behind: 3 });
    const el = create();
    document.body.appendChild(el);
    await el.updateComplete;

    const pull = el.shadowRoot!.querySelector<HTMLButtonElement>(
      '.tb-btn[data-remote="pull"]',
    )!;
    expect(pull.textContent, 'behind count on Pull').to.contain('3');
    expect(pull.classList.contains('idle'), 'behind > 0 is not idle').to.be.false;

    // In sync: dimmed (not disabled).
    repositoryStore.getState().reset();
    seedRemoteRepo('/repo/sync', 'sync', { ahead: 0, behind: 0 });
    await el.updateComplete;
    const pull2 = el.shadowRoot!.querySelector<HTMLButtonElement>(
      '.tb-btn[data-remote="pull"]',
    )!;
    expect(pull2.disabled, 'in sync still clickable').to.be.false;
    expect(pull2.classList.contains('idle'), 'in sync dims').to.be.true;
  });

  it('dispatches the matching remote event on click', async () => {
    seedRemoteRepo('/repo/active', 'active');
    const el = create();
    document.body.appendChild(el);
    await el.updateComplete;
    const seenFetch = events(el, 'remote-fetch');
    const seenPull = events(el, 'remote-pull');
    const seenPush = events(el, 'remote-push');

    el.shadowRoot!.querySelector<HTMLButtonElement>('.tb-btn[data-remote="fetch"]')!.click();
    el.shadowRoot!.querySelector<HTMLButtonElement>('.tb-btn[data-remote="pull"]')!.click();
    el.shadowRoot!.querySelector<HTMLButtonElement>('.tb-btn[data-remote="push"]')!.click();

    expect(seenFetch, 'fetch dispatched').to.have.lengthOf(1);
    expect(seenPull, 'pull dispatched').to.have.lengthOf(1);
    expect(seenPush, 'push dispatched').to.have.lengthOf(1);
  });

  it('warns instead of failing silently when a remote click lands with no remote', async () => {
    repositoryStore.getState().addRepository(mockRepo('/repo/none', 'none'));
    repositoryStore.getState().updateRepoData('/repo/none', { remotes: [] });
    const el = create();
    document.body.appendChild(el);
    await el.updateComplete;

    // The race window: the button was enabled at render, the remote vanished.
    const btn = el.shadowRoot!.querySelector<HTMLButtonElement>(
      '.tb-btn[data-remote="fetch"]',
    )!;
    (btn as HTMLButtonElement & { disabled: boolean }).disabled = false;
    btn.click();

    const warnings = uiStore.getState().toasts.filter((t) => t.type === 'warning');
    expect(warnings, 'a refusal toast').to.have.lengthOf(1);
    expect(warnings[0].message).to.contain('No remote configured');
  });

  it('disables Pull while the working-tree lock is held, the others not', async () => {
    seedRemoteRepo('/repo/locked', 'locked');
    const el = create();
    document.body.appendChild(el);
    await el.updateComplete;

    // The runner takes the working-tree lock for pull only (fetch touches no
    // tree; push has its own slot) — the buttons must mirror that, not grey
    // out controls the runner would still accept.
    tryAcquireRefOp('/repo/locked');
    await el.updateComplete;
    const state = (op: string): boolean =>
      el.shadowRoot!.querySelector<HTMLButtonElement>(`.tb-btn[data-remote="${op}"]`)!.disabled;
    expect(state('pull'), 'pull disabled while the tree is locked').to.be.true;
    expect(state('fetch'), 'fetch untouched by the tree lock').to.be.false;
    expect(state('push'), 'push untouched by the tree lock').to.be.false;

    releaseRefOp('/repo/locked');
    await el.updateComplete;
    expect(state('pull'), 're-enabled after release').to.be.false;
  });

  it('disables Push while the push slot is held, the others not', async () => {
    seedRemoteRepo('/repo/pushing', 'pushing');
    const el = create();
    document.body.appendChild(el);
    await el.updateComplete;

    // The per-repo push slot, which is what makes Push and Force Push
    // mutually exclusive across the force-push confirm.
    tryAcquirePush('/repo/pushing');
    await el.updateComplete;
    const state = (op: string): boolean =>
      el.shadowRoot!.querySelector<HTMLButtonElement>(`.tb-btn[data-remote="${op}"]`)!.disabled;
    expect(state('push'), 'push disabled while its slot is held').to.be.true;
    expect(state('fetch'), 'fetch unaffected').to.be.false;

    releasePush('/repo/pushing');
    await el.updateComplete;
    expect(state('push'), 're-enabled after release').to.be.false;
  });

  it('the chip opens the dropdown: open repos with path, badges and active mark', async () => {
    repositoryStore.getState().addRepository(mockRepo('/repo/one', 'one'));
    seedRemoteRepo('/repo/two', 'two', { ahead: 1, behind: 2 });
    const el = create();
    document.body.appendChild(el);
    await el.updateComplete;

    chip(el).click();
    await el.updateComplete;

    const rows = dropRows(el);
    expect(rows, 'both repos listed').to.have.lengthOf(2);
    expect(rows[0].textContent).to.contain('one');
    expect(rows[0].textContent).to.contain('/repo/one');
    expect(rows[1].textContent, 'behind badge').to.contain('2');
    // 'two' was added last, so the store made it the active tab.
    expect(
      rows[1].classList.contains('active') || rows[1].getAttribute('aria-current') === 'true',
      'active repo marked',
    ).to.be.true;
    expect(
      rows[0].classList.contains('active') || rows[0].getAttribute('aria-current') === 'true',
      'the other is not',
    ).to.be.false;
  });

  it('disambiguates duplicate repo names with the parent directory', async () => {
    repositoryStore.getState().addRepository(mockRepo('C:\\work\\client-a\\api', 'api'));
    repositoryStore.getState().addRepository(mockRepo('C:\\work\\client-b\\api', 'api'));
    const el = create();
    document.body.appendChild(el);
    await el.updateComplete;

    chip(el).click();
    await el.updateComplete;
    const rows = dropRows(el);
    expect(rows[0].textContent, 'first api names its parent').to.contain('client-a');
    expect(rows[1].textContent, 'second api names its parent').to.contain('client-b');
  });

  it('clicking a repo in the dropdown switches to it and closes', async () => {
    repositoryStore.getState().addRepository(mockRepo('/repo/one', 'one'));
    repositoryStore.getState().addRepository(mockRepo('/repo/two', 'two'));
    const el = create();
    document.body.appendChild(el);
    await el.updateComplete;
    const seen = events(el, 'switch-repo');

    chip(el).click();
    await el.updateComplete;
    // 'two' is the active tab (added last); pick the other one.
    dropRows(el)[0].click();
    await el.updateComplete;

    expect(seen, 'switch-repo carries the path').to.deep.equal([{ path: '/repo/one' }]);
    expect(el.shadowRoot!.querySelector('.repo-drop'), 'dropdown closes').to.be.null;
  });

  // User ruling (2026-12-18): the chip used to sit right after the nav
  // buttons, so the `<`/`>` view-history buttons read as tab operations. The
  // chip moves to the RIGHT edge; search/remotes/icons take the left slot.
  // Numbers and strings only — a failing element-subject assertion hangs
  // chai's formatter (see the light-dismiss tests).
  it('puts the repo chip at the right edge with the search box on the left', async () => {
    repositoryStore.getState().addRepository(mockRepo('/repo/one', 'one'));
    const el = create();
    document.body.appendChild(el);
    await el.updateComplete;
    try {
      const bar = el.shadowRoot!.querySelector('.toolbar')!;
      const cls = Array.from(bar.children).map((c) => c.className.split(' ')[0]);
      const chipAt = cls.indexOf('chip-wrap');
      expect(chipAt, 'chip is the last cluster').to.equal(cls.length - 1);
      expect(cls[cls.length - 2], 'the spacer pushes it to the right').to.equal('tb-spacer');
      expect(cls.indexOf('search-box') < chipAt, 'search sits left of the chip').to.be.true;
      expect(cls.indexOf('search-box') > cls.indexOf('tb-sep'), 'search follows the nav separator').to.be.true;
    } finally {
      el.remove();
    }
  });

  it('anchors the dropdown to the right edge so it cannot leave the window', async () => {
    repositoryStore.getState().addRepository(mockRepo('/repo/one', 'one'));
    const el = create();
    document.body.appendChild(el);
    await el.updateComplete;
    try {
      chip(el).click();
      await el.updateComplete;
      const drop = el.shadowRoot!.querySelector('.repo-drop') as HTMLElement;
      const style = getComputedStyle(drop);
      expect(style.right, 'right-aligned to the chip').to.equal('0px');
      // getComputedStyle().left returns the USED value, not `auto`; a negative
      // left means the menu extends leftward from the right anchor.
      expect(parseFloat(style.left) < 0, 'menu extends leftward').to.be.true;
    } finally {
      el.remove();
    }
  });

  // User-reported (post-P3-d manual test): the dropdown only closed on the
  // chip, Escape, or a row — clicking anywhere else in the window left it
  // hanging over the app. The codebase's dropdowns all carry a document-level
  // light-dismiss; this one never had it.
  it('a click outside the toolbar closes the dropdown', async () => {
    repositoryStore.getState().addRepository(mockRepo('/repo/one', 'one'));
    repositoryStore.getState().addRepository(mockRepo('/repo/two', 'two'));
    const el = create();
    document.body.appendChild(el);
    await el.updateComplete;
    try {
      chip(el).click();
      await el.updateComplete;
      // Boolean comparisons, never elements: a FAILING assertion whose subject
      // is a DOM node hangs chai's error formatter (circular refs) — the same
      // trap the spike-probe regression test avoids.
      const openFirst = el.shadowRoot!.querySelector('.repo-drop') !== null;
      expect(openFirst, 'open first').to.be.true;

      // A click anywhere else in the window (the sidebar, the graph…) dismisses.
      document.body.dispatchEvent(
        new MouseEvent('click', { bubbles: true, composed: true }),
      );
      await el.updateComplete;
      const closed = el.shadowRoot!.querySelector('.repo-drop') === null;
      expect(closed, 'closed by an outside click').to.be.true;
    } finally {
      el.remove();
    }
  });

  it('a click inside the toolbar keeps the dropdown open', async () => {
    repositoryStore.getState().addRepository(mockRepo('/repo/one', 'one'));
    repositoryStore.getState().addRepository(mockRepo('/repo/two', 'two'));
    const el = create();
    document.body.appendChild(el);
    await el.updateComplete;
    try {
      chip(el).click();
      await el.updateComplete;

      // The shadow-DOM hazard: a click on a descendant retargets to the host
      // on `document`, so the dismissal test must use composedPath — a plain
      // contains() check would close the menu on its OWN controls.
      const inside = el.shadowRoot!.querySelector('.repo-drop') as HTMLElement;
      inside.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
      await el.updateComplete;
      const stillOpen = el.shadowRoot!.querySelector('.repo-drop') !== null;
      expect(stillOpen, 'still open').to.be.true;
    } finally {
      el.remove();
    }
  });

  it('the row close button closes just that repo', async () => {
    repositoryStore.getState().addRepository(mockRepo('/repo/a', 'a'));
    repositoryStore.getState().addRepository(mockRepo('/repo/b', 'b'));
    const el = create();
    document.body.appendChild(el);
    await el.updateComplete;
    const seen = events(el, 'close-repo');

    chip(el).click();
    await el.updateComplete;
    const row = dropRows(el).find((r) => r.textContent?.includes('/repo/b'))!;
    row.querySelector<HTMLButtonElement>('[data-action="close"]')!.click();
    await el.updateComplete;

    // The toolbar dispatches; the SHELL mutates the store. What is pinned
    // here is the event contract, not the removal.
    expect(seen, 'per-row close').to.deep.equal([{ path: '/repo/b' }]);
  });

  it('Close Others keeps only the active repo', async () => {
    repositoryStore.getState().addRepository(mockRepo('/repo/a', 'a'));
    repositoryStore.getState().addRepository(mockRepo('/repo/b', 'b'));
    repositoryStore.getState().addRepository(mockRepo('/repo/c', 'c'));
    const el = create();
    document.body.appendChild(el);
    await el.updateComplete;
    const seen = events(el, 'close-repo');

    chip(el).click();
    await el.updateComplete;
    dropActions(el).find((b) => b.textContent?.includes('Close Others'))!.click();

    // 'c' was added last and is therefore active; the other two go.
    expect(seen.map((d) => d.path)).to.deep.equal(['/repo/a', '/repo/b']);
  });

  it('Close Tabs to the Right closes everything after the active repo', async () => {
    repositoryStore.getState().addRepository(mockRepo('/repo/a', 'a'));
    repositoryStore.getState().addRepository(mockRepo('/repo/b', 'b'));
    repositoryStore.getState().addRepository(mockRepo('/repo/c', 'c'));
    repositoryStore.getState().setActiveIndex(0);
    const el = create();
    document.body.appendChild(el);
    await el.updateComplete;
    const seen = events(el, 'close-repo');

    chip(el).click();
    await el.updateComplete;
    dropActions(el).find((b) => b.textContent?.includes('to the Right'))!.click();

    expect(seen.map((d) => d.path)).to.deep.equal(['/repo/b', '/repo/c']);
  });

  it('Close All closes every open repo', async () => {
    repositoryStore.getState().addRepository(mockRepo('/repo/a', 'a'));
    repositoryStore.getState().addRepository(mockRepo('/repo/b', 'b'));
    const el = create();
    document.body.appendChild(el);
    await el.updateComplete;
    const seen = events(el, 'close-repo');

    chip(el).click();
    await el.updateComplete;
    dropActions(el).find((b) => b.textContent?.includes('Close All'))!.click();

    expect(seen.map((d) => d.path)).to.deep.equal(['/repo/a', '/repo/b']);
  });

  it('Close Tabs to the Right is disabled on the last tab', async () => {
    repositoryStore.getState().addRepository(mockRepo('/repo/only', 'only'));
    const el = create();
    document.body.appendChild(el);
    await el.updateComplete;

    chip(el).click();
    await el.updateComplete;
    const right = dropActions(el).find((b) => b.textContent?.includes('to the Right'))!;
    expect(right.disabled, 'nothing after the last tab').to.be.true;
  });

  it('the dropdown offers Open/Clone/New repository entries', async () => {
    const el = create();
    document.body.appendChild(el);
    await el.updateComplete;

    chip(el).click();
    await el.updateComplete;
    const actions = dropActions(el).map((b) => b.textContent);
    expect(actions.join(' | ')).to.contain('Open Repository');
    expect(actions.join(' | ')).to.contain('Clone Repository');
    expect(actions.join(' | ')).to.contain('New Repository');
  });

  it('the dropdown Open entry dispatches open-repo for the shell to run', async () => {
    const el = create();
    document.body.appendChild(el);
    await el.updateComplete;
    const seen = events(el, 'open-repo');

    chip(el).click();
    await el.updateComplete;
    dropActions(el).find((b) => b.textContent?.includes('Open Repository'))!.click();

    expect(seen, 'open-repo dispatched').to.have.lengthOf(1);
  });

  it('opens the clone and init dialogs from the host events', async () => {
    const el = create();
    document.body.appendChild(el);
    await el.updateComplete;

    let cloneOpened = 0;
    let initOpened = 0;
    (
      el.shadowRoot!.querySelector('ui-clone-dialog') as unknown as { open: () => void }
    ).open = () => {
      cloneOpened++;
    };
    (
      el.shadowRoot!.querySelector('ui-init-dialog') as unknown as { open: () => void }
    ).open = () => {
      initOpened++;
    };

    el.dispatchEvent(new CustomEvent('clone-repository'));
    el.dispatchEvent(new CustomEvent('init-repository'));
    await el.updateComplete;

    expect(cloneOpened, 'clone dialog opens').to.equal(1);
    expect(initOpened, 'init dialog opens').to.equal(1);
  });

  it('focuses the search box on the host focus-search event', async () => {
    const el = create();
    document.body.appendChild(el);
    await el.updateComplete;

    const input = el.shadowRoot!.querySelector<HTMLInputElement>('.search-box input')!;
    el.dispatchEvent(new CustomEvent('focus-search'));
    await el.updateComplete;
    expect(
      document.activeElement === input || el.shadowRoot!.activeElement === input,
      'the search input holds focus',
    ).to.be.true;
  });

  it('debounces search input into a single search-commit event', async () => {
    const el = create();
    document.body.appendChild(el);
    await el.updateComplete;
    const seen = events(el, 'search-commit');

    const input = el.shadowRoot!.querySelector<HTMLInputElement>('.search-box input')!;
    input.value = 'fix';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.value = 'fix the';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 50));
    expect(seen, 'nothing before the debounce elapses').to.have.lengthOf(0);

    await waitUntil(() => seen.length === 1, 'one event after the debounce');
    expect(seen[0]).to.deep.equal({ text: 'fix the' });
  });

  it('icon buttons dispatch their events', async () => {
    const el = create();
    document.body.appendChild(el);
    await el.updateComplete;
    const names = ['open-settings', 'open-command-palette', 'open-profile-manager', 'manage-accounts'];
    const seen = names.map((n) => events(el, n));

    ['settings', 'palette', 'profiles', 'accounts'].forEach((icon) => {
      el.shadowRoot!.querySelector<HTMLButtonElement>(`.icon-btn[data-icon="${icon}"]`)!.click();
    });

    expect(seen[0], 'settings').to.have.lengthOf(1);
    expect(seen[1], 'palette').to.have.lengthOf(1);
    expect(seen[2], 'profiles').to.have.lengthOf(1);
    expect(seen[3], 'accounts').to.have.lengthOf(1);
  });

  it('never dispatches repository-refresh from any toolbar action', async () => {
    seedRemoteRepo('/repo/refresh', 'refresh');
    const el = create();
    document.body.appendChild(el);
    await el.updateComplete;
    let refresh = 0;
    el.addEventListener('repository-refresh', () => refresh++);

    chip(el).click();
    await el.updateComplete;
    dropRows(el)[0]?.click();
    el.shadowRoot!.querySelector<HTMLInputElement>('.search-box input')!.dispatchEvent(
      new Event('input', { bubbles: true }),
    );
    await new Promise((r) => setTimeout(r, 400));
    expect(refresh, 'no refresh event').to.equal(0);
  });
});
