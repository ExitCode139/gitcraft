/**
 * Application menubar routing in ui-shell.
 *
 * The menubar is HTML (Tower rewrite Task 2 — the native Rust menu is gone),
 * so what is pinned here is the half that can go wrong: an `app-menu-action`
 * id must run the SAME handler its command-palette twin runs, repository-scoped
 * ids must stay guarded when no repository is open, and the bar's DOM event
 * must reach the shell's router. The enabled state lives in the menubar's own
 * tests (ui-menubar.test.ts).
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
const invokeCalls: Array<{ command: string; args: Record<string, unknown> }> = [];

let cbId = 0;
(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: Record<string, unknown>) => {
    invokeCalls.push({ command, args: args ?? {} });
    return Promise.resolve(null);
  },
  transformCallback: () => cbId++,
};

// ── Imports (after Tauri mock) ─────────────────────────────────────────────
import { expect, waitUntil } from '@open-wc/testing';
import type { AppShell } from '../ui/chrome/ui-shell.ts';
import '../ui/chrome/ui-shell.ts';
import { MENU_ACTION_EVENT } from '../services/app-menu.service.ts';
import { repositoryStore, uiStore } from '../stores/index.ts';
import { dialogs, type DialogId } from '../stores/dialog.store.ts';
import {
  APP_MENU_ACTIONS,
  noteAcceleratorKeydown,
  resetAcceleratorGuard,
} from '../services/app-menu.service.ts';
import { keyboardService, registerDefaultShortcuts } from '../services/keyboard.service.ts';
import type { Repository } from '../types/git.types.ts';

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

function noop(): void {
  /* stub action */
}

/* eslint-disable @typescript-eslint/no-explicit-any */

interface PaletteCommandLike {
  id: string;
  label: string;
  action: () => void;
}

describe('app-shell application menu routing', () => {
  // Platform pin (macOS support, Task 6): the shell now renders <ui-menubar>
  // ONLY off macOS, so this file — which pins the HTML menubar path — must run
  // as Windows regardless of the host. Save/restore the descriptor so the stub
  // can never leak into other test files (same helper as
  // native-menu-sync.service.test.ts).
  let platformDescriptor: PropertyDescriptor | undefined;
  before(() => {
    platformDescriptor = Object.getOwnPropertyDescriptor(navigator, 'platform');
    Object.defineProperty(navigator, 'platform', { value: 'Win32', configurable: true });
  });
  after(() => {
    if (platformDescriptor) {
      Object.defineProperty(navigator, 'platform', platformDescriptor);
    } else {
      Reflect.deleteProperty(navigator, 'platform');
    }
  });

  beforeEach(() => {
    invokeCalls.length = 0;
    uiStore.setState({ toasts: [] });
    repositoryStore.getState().reset();
    resetAcceleratorGuard();
  });

  afterEach(() => {
    repositoryStore.getState().reset();
    keyboardService.resetAllBindings();
    resetAcceleratorGuard();
  });

  function shell(path: string | null = '/repo/active'): AppShell {
    const el = document.createElement('ui-shell') as AppShell;
    if (path) {
      (el as any).activeRepository = { repository: mockRepo(path, 'active') };
    }
    return el;
  }

  function toasts(type: string): Array<{ message: string }> {
    return uiStore.getState().toasts.filter((t) => t.type === type) as Array<{
      message: string;
    }>;
  }

  function paletteCommands(el: AppShell): PaletteCommandLike[] {
    return (el as any).getPaletteCommands() as PaletteCommandLike[];
  }

  function runMenuAction(el: AppShell, id: string): void {
    (el as any).handleAppMenuAction(id);
  }

  it('every palette-backed menu item names a palette command that exists', () => {
    // The anti-drift guard: renaming or dropping a palette command must fail
    // here rather than leaving a menu item that quietly does nothing.
    const ids = new Set(paletteCommands(shell()).map((c) => c.id));

    for (const action of APP_MENU_ACTIONS) {
      if (!action.paletteId) continue;
      expect(ids.has(action.paletteId), `palette command "${action.paletteId}"`).to.be.true;
    }
  });

  it('runs the same handler as the palette twin for repository dialogs', () => {
    const cases: Array<[string, DialogId]> = [
      ['clean', 'clean'],
      ['bisect', 'bisect'],
      ['worktrees', 'worktrees'],
      ['submodules', 'submodules'],
      ['lfs', 'lfs'],
      ['hooks', 'hooks'],
      ['config', 'config'],
      ['gitignore', 'gitignore'],
      ['repository-health', 'repositoryHealth'],
    ];

    for (const [id, dialogId] of cases) {
      // What the palette does…
      const viaPalette = shell();
      dialogs.reset();
      paletteCommands(viaPalette).find((c) => c.id === id)!.action();
      expect(dialogs.isOpen(dialogId), `palette "${id}" opens ${dialogId}`).to.be.true;

      // …the menu must do too.
      const viaMenu = shell();
      dialogs.reset();
      runMenuAction(viaMenu, id);
      expect(dialogs.isOpen(dialogId), `menu "${id}" opens ${dialogId}`).to.be.true;
    }
  });

  it('keeps the repository guard when no repository is open', () => {
    const el = shell(null);
    dialogs.reset();

    runMenuAction(el, 'clean');

    expect(dialogs.isOpen('clean'), 'no dialog without a repository').to.be.false;
    const warnings = toasts('warning');
    expect(warnings, 'the user must be told why nothing happened').to.have.lengthOf(1);
    expect(warnings[0].message).to.contain('open a repository');
  });

  it('opens the palette as a branch switcher, not the bare command list', async () => {
    // "Switch Branch…" used to resolve to a plain openCommandPalette(), so the
    // user landed on every command the app has and had to type the branch
    // filter themselves — a menu item that names one job and then does not do
    // it. The palette IS the switcher; it just has to open on the branches.
    const el = shell('/repo/active');
    dialogs.reset();

    runMenuAction(el, 'switch-branch');
    await waitUntil(() => dialogs.isOpen('commandPalette'), 'the palette to open');

    expect(dialogs.isOpen('commandPalette'), 'the palette opens').to.be.true;
    // Matches the "Switch to <branch>" label ui-command-palette gives every
    // branch entry, which is what pre-filters it to the branches.
    expect((el as any).commandPaletteQuery).to.equal('Switch to ');
  });

  it('leaves the palette unfiltered for the plain Command Palette item', async () => {
    const el = shell('/repo/active');
    dialogs.reset();

    runMenuAction(el, 'command-palette');
    await waitUntil(() => dialogs.isOpen('commandPalette'), 'the palette to open');

    expect(dialogs.isOpen('commandPalette')).to.be.true;
    expect((el as any).commandPaletteQuery, 'every other entry point is unchanged').to.equal('');
  });

  it('opens the keyboard shortcuts dialog from Help', () => {
    const el = shell(null);
    dialogs.reset();
    runMenuAction(el, 'keyboard-shortcuts');
    expect(dialogs.isOpen('shortcuts')).to.be.true;
  });

  it('shows the build marker in the About dialog, not the bare IPC version', async () => {
    // Help > About GitCraft used to render the Rust-side package version
    // (the get_app_version IPC), so it never carried the build marker the
    // window title and Settings > About show — the menu's "which build is
    // this?" answer stayed the static base version (build marker project,
    // found in the field on the installed app, 2026-12-21).
    const el = shell(null);

    runMenuAction(el, 'about');

    await waitUntil(
      () => invokeCalls.some((c) => c.command === 'plugin:dialog|message'),
      'the About dialog to open',
    );
    const call = invokeCalls.find((c) => c.command === 'plugin:dialog|message')!;
    const message = String(call.args.message ?? '');
    // Under web-test-runner there is no vite define, so the fallback marker
    // (0.0.0+0.g0000000) is what renders — deterministic.
    expect(message).to.include('GitCraft 0.0.0+0.g0000000');
  });

  it('closes the active repository tab from File', () => {
    const el = shell('/repo/active');
    repositoryStore.getState().addRepository(mockRepo('/repo/active', 'active'));
    repositoryStore.getState().addRepository(mockRepo('/repo/other', 'other'));

    runMenuAction(el, 'close-repository-tab');

    const paths = repositoryStore.getState().openRepositories.map((r) => r.repository.path);
    expect(paths).to.deep.equal(['/repo/other']);
  });

  it('reports a menu id it cannot route instead of doing nothing', () => {
    const el = shell();

    runMenuAction(el, 'not-a-real-menu-item');

    expect(toasts('error'), 'an unroutable menu item must not be silent').to.have.lengthOf(1);
  });

  it('routes Open Repository to the shell folder picker', async () => {
    // Tower rewrite Task 3: the open flow moved from the toolbar into the
    // shell (the chip dispatches `open-repo`, the menu lands here too).
    const el = shell(null);

    runMenuAction(el, 'open-repository');

    await waitUntil(
      () => invokeCalls.some((c) => c.command.startsWith('plugin:dialog|open')),
      'the folder picker to open',
    );
  });

  it('reports when the toolbar that owns Clone/Init is unavailable', () => {
    // Never rendered, so there is no toolbar in the shadow root.
    const el = shell(null);

    runMenuAction(el, 'clone-repository');

    const errors = toasts('error');
    expect(errors).to.have.lengthOf(1);
    expect(errors[0].message).to.contain('Clone Repository');
  });

  it('routes the menubar DOM event through the same handler', async () => {
    // The HTML menubar dispatches `app-menu-action` inside the shell's shadow
    // root; the shell listens on the <ui-menubar> element. An event from the
    // bar must reach handleAppMenuAction exactly like the native menu's did.
    const el = shell('/repo/active');
    document.body.appendChild(el);
    try {
      await (el as any).updateComplete;
      const bar = el.shadowRoot?.querySelector('ui-menubar');
      expect(bar, 'the shell renders the menubar').to.exist;

      dialogs.reset();
      bar!.dispatchEvent(
        new CustomEvent(MENU_ACTION_EVENT, {
          detail: { id: 'clean' },
          bubbles: true,
          composed: true,
        })
      );
      await waitUntil(() => dialogs.isOpen('clean'), 'the bar event routes like a menu click');
      expect(dialogs.isOpen('clean'), 'the bar event opens the dialog').to.be.true;
    } finally {
      el.remove();
      dialogs.reset();
    }
  });

  it('runs Manage Workspaces through its palette twin', () => {
    // S5c Task 11: the toolbar's Workspaces icon retired; the native menu is
    // now its home. The item must run the palette's own action (which opens
    // the workspace manager dialog), not a second implementation.
    dialogs.reset();
    const el = shell(null);
    document.body.appendChild(el);
    try {
      runMenuAction(el, 'manage-workspaces');
      expect(
        dialogs.isOpen('workspaceManager'),
        'the menu item opens the workspace manager via the palette twin'
      ).to.be.true;
    } finally {
      el.remove();
      dialogs.reset();
    }
  });

  it('does not run an action twice when the webview also saw the accelerator', () => {
    registerDefaultShortcuts({
      navigateUp: noop,
      navigateDown: noop,
      stageAll: noop,
      unstageAll: noop,
      refresh: noop,
      search: noop,
      openSettings: noop,
      openShortcuts: noop,
      toggleLeftPanel: noop,
    });

    // S5b Task 8: the example moved off 'toggle-right-panel' (retired with the
    // right panel) onto the left panel toggle — same palette-backed routing,
    // same accelerator-guard mechanics. Unlike the pure-store right-panel
    // toggle, toggleLeftPanel consults the sidebar for open dialogs, so the
    // shell must be connected (renderRoot) for the call to work.
    const el = shell();
    document.body.appendChild(el);
    try {
      const visible = () => uiStore.getState().panels.left.isVisible;
      const before = visible();

      // The keyboard route has just toggled the left panel for this key press.
      noteAcceleratorKeydown(new KeyboardEvent('keydown', { key: 'B', ctrlKey: true }));

      runMenuAction(el, 'toggle-left-panel');
      expect(visible(), 'the menu event for that same press is dropped').to.equal(before);

      // The next visit to the menu works normally.
      runMenuAction(el, 'toggle-left-panel');
      expect(visible()).to.equal(!before);
    } finally {
      el.remove();
    }
  });
});
