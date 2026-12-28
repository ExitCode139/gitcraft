/**
 * Native menu sync service (macOS support, Task 5).
 *
 * The service serialises the menu (the macOS app/edit sections plus
 * `getAppMenu()`) and pushes it through `sync_native_menu`, re-pushing only
 * when the serialised menu actually changes. These tests mock ONLY the Tauri
 * invoke layer and drive the three change channels the real app drives —
 * repository store, keyboard service, settings store — so the assertions are
 * about the push mechanism (what, when, how often), never about translation
 * content.
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
const captured: Array<{ command: string; args?: unknown }> = [];
const mockInvoke: (command: string, args?: unknown) => Promise<unknown> = (command, args) => {
  captured.push({ command, args });
  return Promise.resolve(null);
};
(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: unknown) => mockInvoke(command, args),
  transformCallback: () => 0,
};

// ── Imports (after Tauri mock) ─────────────────────────────────────────────
import { expect } from '@open-wc/testing';
import { msg } from '@lit/localize';
import {
  buildNativeMenuPayload,
  installNativeMenuSync,
  type NativeMenuNode,
  type NativeMenuPayload,
} from '../native-menu-sync.service.ts';
import { getAppMenu } from '../../ui/chrome/ui-menubar.ts';
import { keyboardService, registerDefaultShortcuts } from '../keyboard.service.ts';
import { toAccelerator } from '../app-menu.service.ts';
import { repositoryStore, type OpenRepository } from '../../stores/repository.store.ts';
import { settingsStore } from '../../stores/settings.store.ts';

const SYNC_COMMAND = 'sync_native_menu';

/** Every payload captured for `sync_native_menu`, in push order. */
function syncedPayloads(): NativeMenuPayload[] {
  return captured
    .filter((entry) => entry.command === SYNC_COMMAND)
    .map((entry) => (entry.args as { payload: NativeMenuPayload }).payload);
}

/** A compact, locale-independent descriptor of a node (kind + id). */
function describeNode(node: NativeMenuNode): string {
  switch (node.kind) {
    case 'separator':
      return 'separator';
    case 'predefined':
      return `predefined:${node.id}`;
    case 'item':
      return `item:${node.id}`;
  }
}

/** The first `item` node with the given id, across all sections. */
function findItem(
  payload: NativeMenuPayload,
  id: string
): Extract<NativeMenuNode, { kind: 'item' }> | undefined {
  for (const section of payload.sections) {
    for (const node of section.items) {
      if (node.kind === 'item' && node.id === id) return node;
    }
  }
  return undefined;
}

/** Minimal open-repo stub — the repository store's own tests use this shape. */
function openRepoStub(): OpenRepository {
  return {
    repository: { path: '/repo/one', name: 'one' },
    branches: [],
    currentBranch: null,
    remotes: [],
    tags: [],
    stashes: [],
    status: [],
    stagedFiles: [],
    unstagedFiles: [],
  } as unknown as OpenRepository;
}

function noop(): void {
  /* stub action */
}

// Platform stub (same helper as platform.test.ts): an own data property on
// `navigator` shadows the prototype getter. Save/restore the descriptor so
// stubs never leak into other test files.
let platformDescriptor: PropertyDescriptor | undefined;
function stubPlatform(value: string): void {
  Object.defineProperty(navigator, 'platform', { value, configurable: true });
}

describe('native-menu-sync service', () => {
  let dispose: (() => void) | undefined;

  beforeEach(() => {
    captured.length = 0;
    platformDescriptor = Object.getOwnPropertyDescriptor(navigator, 'platform');
    repositoryStore.getState().reset();
    // The 'settings' binding (Ctrl/Cmd+,) must exist for the rebind test;
    // registering the defaults is what app-shell does at startup.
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
      openCommandPalette: noop,
      fetch: noop,
      pull: noop,
      push: noop,
      createBranch: noop,
      createStash: noop,
    });
  });

  afterEach(async () => {
    dispose?.();
    dispose = undefined;
    keyboardService.resetAllBindings();
    if (platformDescriptor) {
      Object.defineProperty(navigator, 'platform', platformDescriptor);
    } else {
      Reflect.deleteProperty(navigator, 'platform');
    }
    // A test may have switched the language; put it back (and AFTER dispose,
    // so the restore itself cannot trigger a push).
    await settingsStore.getState().setLanguage('en');
  });

  it('does nothing on non-macOS platforms', () => {
    stubPlatform('Win32');
    const disposeNonMac = installNativeMenuSync();
    expect(captured, 'no invoke at all on Windows').to.deep.equal([]);
    // The returned dispose is safe — and idempotent — to call.
    disposeNonMac();
    disposeNonMac();
    expect(captured).to.deep.equal([]);
  });

  it('pushes the full menu payload on install', () => {
    stubPlatform('MacIntel');
    dispose = installNativeMenuSync();

    const payloads = syncedPayloads();
    expect(payloads, 'exactly one push on install').to.have.lengthOf(1);
    const payload = payloads[0];

    // Section order: app, edit, then the HTML menubar's sections verbatim.
    const appMenuIds = getAppMenu().map((section) => section.id);
    expect(payload.sections.map((section) => section.id)).to.deep.equal([
      'app',
      'edit',
      ...appMenuIds,
    ]);

    // The app section: HIG order, exactly as the brief's table.
    const app = payload.sections[0];
    expect(app.id).to.equal('app');
    expect(app.label).to.equal('GitCraft');
    expect(app.items.map(describeNode)).to.deep.equal([
      'predefined:about',
      'separator',
      'item:open-settings',
      'separator',
      'predefined:services',
      'predefined:hide',
      'predefined:hideOthers',
      'predefined:showAll',
      'separator',
      'predefined:quit',
    ]);
    expect(findItem(payload, 'open-settings'), 'open-settings item present').to.exist;

    // The edit section: the text-editing reflexes macOS expects.
    const edit = payload.sections[1];
    expect(edit.id).to.equal('edit');
    expect(edit.label).to.equal(msg('Edit'));
    expect(edit.items.map(describeNode)).to.deep.equal([
      'predefined:undo',
      'predefined:redo',
      'separator',
      'predefined:cut',
      'predefined:copy',
      'predefined:paste',
      'separator',
      'predefined:selectall',
    ]);
    expect(edit.items[0]).to.deep.equal({
      kind: 'predefined',
      id: 'undo',
      label: msg('Undo'),
    });
  });

  it('drops the mirrored about item from the native payload; the app section keeps the predefined About', () => {
    // The app section's About is a predefined AppKit item (standard panel);
    // the mirrored getAppMenu() Help section also carries an `about` item
    // (routed to the custom showAboutDialog). Two same-labelled items opening
    // two different dialogs is the bug — the native payload must show About
    // exactly once, so the mirrored item is filtered out. The HTML menubar
    // (Windows) keeps its own about item; this is a native-only filter.
    stubPlatform('MacIntel');
    const payload = buildNativeMenuPayload();

    // The app section still carries the predefined About.
    const app = payload.sections.find((section) => section.id === 'app');
    expect(app, 'app section present').to.exist;
    expect(
      app?.items.some((node) => node.kind === 'predefined' && node.id === 'about'),
      'app section keeps the predefined about'
    ).to.be.true;

    // No mirrored section carries a kind:'item' with id 'about'.
    const mirroredAbout = payload.sections
      .filter((section) => section.id !== 'app' && section.id !== 'edit')
      .flatMap((section) => section.items)
      .filter((node) => node.kind === 'item' && node.id === 'about');
    expect(mirroredAbout, 'no mirrored about item anywhere').to.deep.equal([]);

    // The Help section survives the filter with its remaining item.
    const help = payload.sections.find((section) => section.id === 'help');
    expect(help, 'help section still present').to.exist;
    expect(help?.items.map(describeNode)).to.deep.equal(['item:keyboard-shortcuts']);
  });

  it('disables repository-scoped items when no repository is open, re-enables on open', () => {
    stubPlatform('MacIntel');
    dispose = installNativeMenuSync();

    let payloads = syncedPayloads();
    expect(payloads).to.have.lengthOf(1);
    expect(findItem(payloads[0], 'close-repository-tab')?.enabled).to.be.false;
    expect(findItem(payloads[0], 'open-repository')?.enabled).to.be.true;

    repositoryStore.setState({ openRepositories: [openRepoStub()], activeIndex: 0 });

    payloads = syncedPayloads();
    expect(payloads, 'the repository change re-pushed').to.have.lengthOf(2);
    expect(findItem(payloads[1], 'close-repository-tab')?.enabled).to.be.true;
    expect(findItem(payloads[1], 'open-repository')?.enabled).to.be.true;
  });

  it('re-pushes translated labels after a language switch', async () => {
    stubPlatform('MacIntel');
    dispose = installNativeMenuSync();
    expect(syncedPayloads()).to.have.lengthOf(1);

    await settingsStore.getState().setLanguage('fr');

    const payloads = syncedPayloads();
    expect(payloads, 'the language switch re-pushed').to.have.lengthOf(2);
    const fileSection = payloads[1].sections.find((section) => section.id === 'file');
    expect(fileSection).to.exist;
    // Same `msg` on both sides after the switch: this tests the re-push
    // mechanism, not the translation content.
    expect(fileSection?.label).to.equal(msg('File'));
  });

  it('updates the settings accelerator when the binding is rebound', () => {
    stubPlatform('MacIntel');
    dispose = installNativeMenuSync();

    const payloadsBefore = syncedPayloads();
    const before = findItem(payloadsBefore[0], 'open-settings');
    expect(before?.accelerator).to.equal(
      toAccelerator(keyboardService.getBinding('settings'))
    );

    const rebound = keyboardService.rebind('settings', { key: 'k', meta: true });
    expect(rebound, 'mod+k is free, the rebind must succeed').to.be.true;

    const payloads = syncedPayloads();
    expect(payloads, 'the rebind re-pushed').to.have.lengthOf(2);
    const after = findItem(payloads[1], 'open-settings');
    expect(after?.accelerator).to.equal(
      toAccelerator(keyboardService.getBinding('settings'))
    );
    expect(after?.accelerator).to.equal('CmdOrCtrl+K');
    expect(after?.accelerator, 'and it is no longer the old binding').to.not.equal(
      before?.accelerator
    );
  });

  it('dispose removes all channel subscriptions', async () => {
    stubPlatform('MacIntel');
    const installDispose = installNativeMenuSync();
    expect(syncedPayloads(), 'install pushed exactly once').to.have.lengthOf(1);

    // A state change that leaves the menu unchanged must not re-push: the
    // serialised payload is compared with the last one (JSON equality).
    repositoryStore.setState({ activeIndex: 0 });
    expect(syncedPayloads(), 'unchanged menu is not re-pushed').to.have.lengthOf(1);

    installDispose();
    dispose = installDispose; // afterEach may call it again — idempotent.

    // After dispose, neither repository state nor the language moves it.
    repositoryStore.setState({ openRepositories: [openRepoStub()], activeIndex: 0 });
    await settingsStore.getState().setLanguage('fr');
    await settingsStore.getState().setLanguage('en');
    expect(syncedPayloads(), 'no push after dispose').to.have.lengthOf(1);
  });

  it('buildNativeMenuPayload reflects the live menu without pushing', () => {
    // The exported builder is the single source of truth for the payload;
    // calling it must never touch IPC on its own.
    stubPlatform('MacIntel');
    const payload = buildNativeMenuPayload();
    expect(payload.sections.map((section) => section.id)).to.deep.equal([
      'app',
      'edit',
      ...getAppMenu().map((section) => section.id),
    ]);
    expect(captured, 'building alone pushes nothing').to.deep.equal([]);
  });
});