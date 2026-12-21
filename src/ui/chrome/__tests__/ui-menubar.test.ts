/**
 * Tower HTML menubar (Tower UI rewrite, Task 2).
 *
 * The native Rust menu (src-tauri/src/menu.rs) is deleted in this task; this
 * component is its replacement. What is pinned here is the half that must not
 * drift: the menu STRUCTURE (the app's real ~27-item action set, ported from
 * menu.rs), the event contract (each item dispatches MENU_ACTION_EVENT with
 * its id, exactly like the native menu's emit), the repository-scoped enabled
 * state, and the accelerator printed next to each item.
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: () => Promise.resolve(null),
  transformCallback: () => 0,
};

// ── Imports (after Tauri mock) ─────────────────────────────────────────────
import { expect } from '@open-wc/testing';
import {
  getAppMenu,
  type UiMenubar,
} from '../ui-menubar.ts';
import {
  APP_MENU_ACTIONS,
  MENU_ACTION_EVENT,
  acceleratorForMenuItem,
} from '../../../services/app-menu.service.ts';
import { repositoryStore } from '../../../stores/index.ts';

function actionIds(): Set<string> {
  return new Set(APP_MENU_ACTIONS.map((a) => a.id));
}

function allMenuItems(): Array<{ id: string; label: string; repositoryScoped?: boolean }> {
  return getAppMenu().flatMap((section) => section.items).filter(
    (i): i is { id: string; label: string; repositoryScoped?: boolean } => !('separator' in i)
  );
}

describe('ui-menubar', () => {
  beforeEach(() => {
    repositoryStore.getState().reset();
  });

  afterEach(() => {
    repositoryStore.getState().reset();
  });

  function createMenubar(): UiMenubar {
    return document.createElement('ui-menubar') as UiMenubar;
  }

  it('ports the real menu structure: five sections, the app action ids', () => {
    // The structure is the port of menu.rs's APP_MENU — File, Repository,
    // Branch, View, Help, in display order, with the real items (not the
    // prototype's mock ones).
    expect(getAppMenu().map((s) => s.id), 'section order').to.deep.equal([
      'file',
      'repository',
      'branch',
      'view',
      'help',
    ]);

    const items = allMenuItems();
    const bySection = Object.fromEntries(
      getAppMenu().map((s) => [
        s.id,
        s.items
          .filter((i): i is { id: string; label: string } => !('separator' in i))
          .map((i) => i.id),
      ])
    );
    expect(bySection.file).to.deep.equal([
      'open-repository',
      'clone-repository',
      'init-repository',
      'close-repository-tab',
    ]);
    expect(bySection.repository).to.deep.equal([
      'fetch',
      'pull',
      'push',
      'remotes',
      'clean',
      'bisect',
      'worktrees',
      'submodules',
      'lfs',
      'hooks',
      'config',
      'gitignore',
      'repository-health',
    ]);
    expect(bySection.branch).to.deep.equal([
      'create-branch',
      'switch-branch',
      'compare-branches',
      'branch-cleanup',
    ]);
    expect(bySection.view).to.deep.equal([
      'toggle-left-panel',
      'toggle-output-panel',
      'show-analytics',
      'show-commit-panel',
      'command-palette',
      'manage-workspaces',
    ]);
    expect(bySection.help).to.deep.equal(['keyboard-shortcuts', 'about']);

    // Anti-drift guard: every menu id must still name a real action.
    const actions = actionIds();
    for (const item of items) {
      expect(actions.has(item.id), `action for "${item.id}"`).to.be.true;
    }
  });

  it('marks exactly the repository-scoped items menu.rs marked', () => {
    const scoped = allMenuItems()
      .filter((i) => i.repositoryScoped)
      .map((i) => i.id);
    expect(scoped).to.deep.equal([
      'close-repository-tab',
      'fetch',
      'pull',
      'push',
      'remotes',
      'clean',
      'bisect',
      'worktrees',
      'submodules',
      'lfs',
      'hooks',
      'config',
      'gitignore',
      'repository-health',
      'create-branch',
      'switch-branch',
      'compare-branches',
      'branch-cleanup',
      'toggle-output-panel',
      'show-analytics',
      'show-commit-panel',
    ]);
  });

  it('renders one top-level button per section with its label', async () => {
    const el = createMenubar();
    document.body.appendChild(el);
    try {
      await el.updateComplete;
      const buttons = Array.from(
        el.shadowRoot!.querySelectorAll('.menu-btn')
      ).map((b) => b.textContent?.trim());
      expect(buttons).to.deep.equal(['File', 'Repository', 'Branch', 'View', 'Help']);
    } finally {
      el.remove();
    }
  });

  it('clicking an item dispatches MENU_ACTION_EVENT with its id and closes', async () => {
    const el = createMenubar();
    document.body.appendChild(el);
    try {
      await el.updateComplete;
      const events: Array<{ id: string }> = [];
      el.addEventListener(MENU_ACTION_EVENT, ((e: CustomEvent) => {
        events.push(e.detail);
      }) as EventListener);

      const fileBtn = el.shadowRoot!.querySelector<HTMLButtonElement>('.menu-btn')!;
      fileBtn.click();
      await el.updateComplete;

      const items = Array.from(el.shadowRoot!.querySelectorAll('.menu-item')) as HTMLButtonElement[];
      expect(items.length, 'File menu items (4 + separator)').to.be.at.least(4);

      items.find((b) => b.textContent?.includes('Open Repository'))!.click();
      await el.updateComplete;

      expect(events, 'the item id reaches the shell').to.deep.equal([
        { id: 'open-repository' },
      ]);
      expect(
        el.shadowRoot!.querySelector('.menu-drop'),
        'the menu closes after choosing'
      ).to.be.null;
    } finally {
      el.remove();
    }
  });

  it('dispatches a composed bubbling event so hosts outside the shadow root hear it', async () => {
    const el = createMenubar();
    document.body.appendChild(el);
    let heard = false;
    const onBody = () => {
      heard = true;
    };
    try {
      await el.updateComplete;
      document.body.addEventListener(MENU_ACTION_EVENT, onBody);
      el.shadowRoot!.querySelector<HTMLButtonElement>('.menu-btn')!.click();
      await el.updateComplete;
      const items = Array.from(el.shadowRoot!.querySelectorAll('.menu-item')) as HTMLButtonElement[];
      items[0].click();
      expect(heard, 'bubbles out of the shadow root').to.be.true;
    } finally {
      document.body.removeEventListener(MENU_ACTION_EVENT, onBody);
      el.remove();
    }
  });

  it('greys out repository-scoped items until a repository is open', async () => {
    const el = createMenubar();
    document.body.appendChild(el);
    try {
      await el.updateComplete;

      const disabledIds = () =>
        Array.from(el.shadowRoot!.querySelectorAll('.menu-item'))
          .filter((b) => (b as HTMLButtonElement).disabled)
          .map((b) => (b as HTMLElement).dataset.id);

      el.shadowRoot!.querySelector<HTMLButtonElement>('.menu-btn')!.click();
      await el.updateComplete;
      // File menu: only close-repository-tab is repository-scoped.
      expect(disabledIds(), 'no repository: only the repo item is disabled').to.deep.equal([
        'close-repository-tab',
      ]);

      // A disabled item cannot fire.
      let fired = false;
      el.addEventListener(MENU_ACTION_EVENT, () => {
        fired = true;
      });
      const disabledBtn = Array.from(el.shadowRoot!.querySelectorAll('.menu-item')).find(
        (b) => (b as HTMLElement).dataset.id === 'close-repository-tab'
      ) as HTMLButtonElement;
      disabledBtn.click();
      expect(fired, 'a disabled item dispatches nothing').to.be.false;

      // Open a repository: everything in File becomes clickable.
      repositoryStore.getState().addRepository({
        path: '/repo/x',
        name: 'x',
        isValid: true,
        isBare: false,
        headRef: 'main',
        detachedHeadOid: null,
        state: 'clean',
        isShallow: false,
        isPartialClone: false,
        cloneFilter: null,
      });
      await el.updateComplete;
      expect(disabledIds(), 'repository open: nothing disabled').to.deep.equal([]);
    } finally {
      el.remove();
    }
  });

  it('prints the current accelerator next to items that have one', async () => {
    const el = createMenubar();
    document.body.appendChild(el);
    try {
      await el.updateComplete;
      el.shadowRoot!.querySelector<HTMLButtonElement>('.menu-btn')!.click();
      await el.updateComplete;

      for (const item of Array.from(el.shadowRoot!.querySelectorAll('.menu-item'))) {
        const id = (item as HTMLElement).dataset.id!;
        const key = item.querySelector('.key');
        const expected = acceleratorForMenuItem(id);
        if (expected) {
          expect(key?.textContent?.trim(), `accelerator for ${id}`).to.equal(expected);
        } else {
          expect(key, `no accelerator printed for ${id}`).to.be.null;
        }
      }
    } finally {
      el.remove();
    }
  });

  it('Escape closes the open menu', async () => {
    const el = createMenubar();
    document.body.appendChild(el);
    try {
      await el.updateComplete;
      el.shadowRoot!.querySelector<HTMLButtonElement>('.menu-btn')!.click();
      await el.updateComplete;
      expect(el.shadowRoot!.querySelector('.menu-drop'), 'open').to.not.be.null;

      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await el.updateComplete;
      expect(el.shadowRoot!.querySelector('.menu-drop'), 'Escape closes').to.be.null;
    } finally {
      el.remove();
    }
  });

  it('switches to another section on hover while a menu is open', async () => {
    const el = createMenubar();
    document.body.appendChild(el);
    try {
      await el.updateComplete;
      const buttons = Array.from(el.shadowRoot!.querySelectorAll<HTMLButtonElement>('.menu-btn'));
      buttons[0].click();
      await el.updateComplete;
      expect(
        el.shadowRoot!.querySelector('.menu-drop .menu-item')?.textContent,
        'File open'
      ).to.contain('Open Repository');

      buttons[4].dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
      await el.updateComplete;
      expect(
        el.shadowRoot!.querySelector('.menu-drop .menu-item')?.textContent,
        'hovering Help switches the menu'
      ).to.contain('Keyboard Shortcuts');
    } finally {
      el.remove();
    }
  });
});