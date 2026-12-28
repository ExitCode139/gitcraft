/**
 * The native menu bridge in ui-shell (macOS support, Task 6).
 *
 * On macOS the native AppKit menu REPLACES the HTML menubar: clicks come back
 * as `native-menu-action` Tauri events — emitted unfiltered, so predefined ids
 * (quit/about/…) may arrive too — and they must route through the existing
 * handleAppMenuAction router, dedup guard included. `open-settings` is
 * deliberately NOT in APP_MENU_ACTIONS (a native-only item), so the bridge
 * special-cases it to the settings dialog. Ids `resolveMenuAction` cannot
 * resolve must be ignored SILENTLY — predefined items get their behavior from
 * AppKit, so the router's "unavailable" warning toast would be wrong.
 *
 * Fixture pattern: app-shell-app-menu.test.ts (shell fixture + Tauri invoke
 * mock). Event mock/trigger: capture the handler registered through
 * `transformCallback` and call it manually, exactly as the Tauri event plugin
 * delivers a backend event. Platform stub: native-menu-sync.service.test.ts.
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
const invokeCalls: Array<{ command: string; args: Record<string, unknown> }> = [];

/** Handlers registered through `listen`, by event name. */
const listeners = new Map<
  string,
  (e: { event: string; id: number; payload: unknown }) => void
>();
const callbacks = new Map<number, (payload: unknown) => void>();
let nextId = 1;

(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  transformCallback: (cb: (payload: unknown) => void) => {
    const id = nextId++;
    callbacks.set(id, cb);
    return id;
  },
  invoke: (command: string, args?: Record<string, unknown>): Promise<unknown> => {
    invokeCalls.push({ command, args: args ?? {} });
    if (command === 'plugin:event|listen') {
      const event = args?.event as string;
      const handler = callbacks.get(args?.handler as number);
      if (handler) {
        listeners.set(
          event,
          handler as (e: { event: string; id: number; payload: unknown }) => void
        );
      }
      // listen() must resolve with an event id so the unlisten closure works.
      return Promise.resolve(nextId++);
    }
    return Promise.resolve(null);
  },
};

/** Deliver a `native-menu-action` exactly as the Rust side emits it. */
function emitNativeMenuAction(id: string): void {
  const handler = listeners.get('native-menu-action');
  if (!handler) {
    throw new Error('the native-menu-action listener never registered');
  }
  handler({ event: 'native-menu-action', id: 1, payload: { id } });
}

// ── Imports (after Tauri mock) ─────────────────────────────────────────────
import { expect, waitUntil } from '@open-wc/testing';
import type { AppShell } from '../ui/chrome/ui-shell.ts';
import '../ui/chrome/ui-shell.ts';
import { repositoryStore, uiStore } from '../stores/index.ts';
import { dialogStore, dialogs } from '../stores/dialog.store.ts';
import { resetAcceleratorGuard } from '../services/app-menu.service.ts';
import { keyboardService } from '../services/keyboard.service.ts';

// Platform stub (same helper as native-menu-sync.service.test.ts): an own data
// property on `navigator` shadows the prototype getter. Save/restore the
// descriptor so stubs never leak into other test files.
let platformDescriptor: PropertyDescriptor | undefined;
function stubPlatform(value: string): void {
  Object.defineProperty(navigator, 'platform', { value, configurable: true });
}

describe('app-shell native menu bridge', () => {
  let el: AppShell | undefined;

  beforeEach(() => {
    invokeCalls.length = 0;
    listeners.clear();
    callbacks.clear();
    uiStore.setState({ toasts: [] });
    repositoryStore.getState().reset();
    dialogs.reset();
    resetAcceleratorGuard();
    platformDescriptor = Object.getOwnPropertyDescriptor(navigator, 'platform');
  });

  afterEach(() => {
    // Removing the element runs disconnectedCallback: the native-menu sync
    // subscriptions and the event listener must be torn down there.
    el?.remove();
    el = undefined;
    keyboardService.resetAllBindings();
    repositoryStore.getState().reset();
    dialogs.reset();
    uiStore.setState({ toasts: [] });
    resetAcceleratorGuard();
    if (platformDescriptor) {
      Object.defineProperty(navigator, 'platform', platformDescriptor);
    } else {
      Reflect.deleteProperty(navigator, 'platform');
    }
  });

  /** Mount the shell — connectedCallback wires the bridge — and render it. */
  async function renderShell(): Promise<AppShell> {
    const shell = document.createElement('ui-shell') as AppShell;
    document.body.appendChild(shell);
    await shell.updateComplete;
    el = shell;
    return shell;
  }

  /** Wait until the bridge has attached its native-menu-action listener. */
  async function bridgeReady(): Promise<void> {
    await waitUntil(
      () => listeners.has('native-menu-action'),
      'the bridge to attach its native-menu-action listener'
    );
  }

  function toasts(type: string): Array<{ message: string }> {
    return uiStore.getState().toasts.filter((t) => t.type === type) as Array<{
      message: string;
    }>;
  }

  function openDialogIds(): string[] {
    return Object.keys(dialogStore.getState().openDialogs);
  }

  it('hides the HTML menubar on macOS', async () => {
    stubPlatform('MacIntel');
    const shell = await renderShell();

    // Boolean form on purpose (app-shell-center-mode.test.ts): a failing
    // element assertion with a DOM element as the actual value hangs the test
    // browser during chai serialization.
    expect(
      shell.shadowRoot?.querySelector('ui-menubar') === null,
      'macOS gets the native menu bar, not the HTML one'
    ).to.be.true;
  });

  it('keeps the HTML menubar on Windows', async () => {
    stubPlatform('Win32');
    const shell = await renderShell();

    expect(
      shell.shadowRoot?.querySelector('ui-menubar'),
      'the HTML menubar still renders off macOS'
    ).to.exist;
  });

  it('routes open-settings native actions to the settings dialog', async () => {
    stubPlatform('MacIntel');
    await renderShell();
    await bridgeReady();

    emitNativeMenuAction('open-settings');

    expect(
      dialogs.isOpen('settings'),
      'the native Settings… item opens the settings dialog'
    ).to.be.true;
  });

  it('routes regular native actions through handleAppMenuAction', async () => {
    stubPlatform('MacIntel');
    await renderShell();
    await bridgeReady();

    emitNativeMenuAction('open-repository');

    // The same assertion the HTML menu's Open Repository test makes: the
    // shell's folder picker is the proof the existing router ran.
    await waitUntil(
      () => invokeCalls.some((c) => c.command.startsWith('plugin:dialog|open')),
      'the folder picker to open'
    );
  });

  it('silently ignores non-routable native menu ids', async () => {
    stubPlatform('MacIntel');
    await renderShell();
    await bridgeReady();
    uiStore.setState({ toasts: [] });
    dialogs.reset();

    // 'quit' is a predefined AppKit item — AppKit owns the behavior, so a
    // stray event must not produce the router's "unavailable" warning.
    expect(() => emitNativeMenuAction('quit'), 'an unroutable id must not throw').to
      .not.throw;
    expect(
      toasts('error'),
      'no warning toast for an id resolveMenuAction cannot route'
    ).to.have.lengthOf(0);
    expect(openDialogIds(), 'and no dialog opens').to.deep.equal([]);
  });
});