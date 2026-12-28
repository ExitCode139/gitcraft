/**
 * Native macOS menu bar sync (macOS support, Task 5).
 *
 * The Rust side (`src-tauri/src/macos_menu.rs`, Task 4) owns the translation
 * of a serialized menu tree into AppKit menu items; this module owns the
 * serialization: it assembles the menu the app actually has — the macOS app
 * and edit sections plus the HTML menubar's `getAppMenu()` — and pushes it
 * through the `sync_native_menu` command. Menu clicks come back as
 * `native-menu-action` events (wired in a later task), so the payload ids
 * here are the same ids the HTML menubar and the palette already use.
 *
 * The push is CHANGE-DRIVEN: repository state (which items are enabled),
 * locale (every label goes through `msg()`), and shortcut rebinding (the
 * printed accelerators) all feed the payload, and the payload is only sent
 * when its serialized form actually differs from the last one sent — the
 * subscriptions fire on far more events than change the menu.
 *
 * macOS-only by construction: `installNativeMenuSync()` returns a no-op
 * dispose on every other platform and never invokes the command (the Rust
 * wrapper answers with an error there, but the cleaner contract is to not
 * call it at all).
 */

import { msg } from '@lit/localize';
import { isMacOS } from '../utils/platform.ts';
import {
  getAppMenu,
  type UiMenuEntry,
  type UiMenuSection,
  type UiMenuSeparator,
} from '../ui/chrome/ui-menubar.ts';
import { acceleratorForMenuItem, toAccelerator } from './app-menu.service.ts';
import { keyboardService } from './keyboard.service.ts';
import { repositoryStore } from '../stores/repository.store.ts';
import { settingsStore } from '../stores/settings.store.ts';
import { invokeCommand } from './tauri-api.ts';

/**
 * The application menu's name — AppKit renders the FIRST submenu of the root
 * menu as the bold application menu, under this name. Kept in sync with the
 * window title in `tauri.conf.json`.
 */
const APP_NAME = 'GitCraft';

/**
 * The payload shapes, field-for-field identical to the Rust serde types in
 * `src-tauri/src/macos_menu.rs` (internally tagged on `kind`, lowercase
 * variant names). The Rust side rejects anything outside these shapes at
 * build time, so a drift here fails loudly, not silently.
 */
export type NativeMenuNode =
  | { kind: 'item'; id: string; label: string; enabled: boolean; accelerator: string | null }
  | { kind: 'predefined'; id: string; label: string }
  | { kind: 'separator' };

export interface NativeMenuSection {
  id: string;
  label: string;
  items: NativeMenuNode[];
}

export interface NativeMenuPayload {
  sections: NativeMenuSection[];
}

/**
 * The macOS application menu (HIG order): About, Settings…, Services/Hide/
 * Hide Others/Show All, Quit. Everything except Settings is a predefined
 * item — AppKit supplies the behavior (and Quit its native ⌘Q); the labels
 * still go through `msg()` so the menu follows the app's language.
 *
 * Settings' accelerator is read from keyboard.service's CURRENT binding for
 * 'settings' (the user may have rebound it); the literal fallback keeps the
 * item advertising ⌘, even if that binding goes missing.
 */
function buildAppSection(): NativeMenuSection {
  return {
    id: 'app',
    label: APP_NAME,
    items: [
      { kind: 'predefined', id: 'about', label: msg('About GitCraft') },
      { kind: 'separator' },
      {
        kind: 'item',
        id: 'open-settings',
        label: msg('Settings…'),
        enabled: true,
        accelerator: toAccelerator(keyboardService.getBinding('settings')) ?? 'CmdOrCtrl+,',
      },
      { kind: 'separator' },
      { kind: 'predefined', id: 'services', label: msg('Services') },
      { kind: 'predefined', id: 'hide', label: msg('Hide GitCraft') },
      { kind: 'predefined', id: 'hideOthers', label: msg('Hide Others') },
      { kind: 'predefined', id: 'showAll', label: msg('Show All') },
      { kind: 'separator' },
      { kind: 'predefined', id: 'quit', label: msg('Quit GitCraft') },
    ],
  };
}

/**
 * The Edit menu — mandatory on macOS for text-editing reflexivity (undo/redo/
 * cut/copy/paste/select-all must answer to ⌘Z, ⌘X, ⌘C, ⌘V, ⌘A even when the
 * focus is in a native control). The HTML menubar has no such section;
 * Windows does not need one. All predefined: AppKit owns the behavior.
 */
function buildEditSection(): NativeMenuSection {
  return {
    id: 'edit',
    label: msg('Edit'),
    items: [
      { kind: 'predefined', id: 'undo', label: msg('Undo') },
      { kind: 'predefined', id: 'redo', label: msg('Redo') },
      { kind: 'separator' },
      { kind: 'predefined', id: 'cut', label: msg('Cut') },
      { kind: 'predefined', id: 'copy', label: msg('Copy') },
      { kind: 'predefined', id: 'paste', label: msg('Paste') },
      { kind: 'separator' },
      { kind: 'predefined', id: 'selectall', label: msg('Select All') },
    ],
  };
}

/** Same predicate as ui-menubar's own (not exported there); a type guard so
 *  the false branch below narrows to the item shape. */
function isSeparatorEntry(entry: UiMenuEntry): entry is UiMenuSeparator {
  return 'separator' in entry && entry.separator === true;
}

/**
 * Map one HTML-menubar section onto the payload. `getAppMenu()` re-evaluates
 * its `msg()` labels per call, so a fresh build always carries the CURRENT
 * locale's text. The enabled predicate matches the menubar's own rendering
 * rule (ui-menubar.ts): repository-scoped items are disabled until a
 * repository is open.
 *
 * The mirrored `about` item is DROPPED here: the app section already carries
 * the predefined About (the standard AppKit panel), and keeping the mirrored
 * one would show two same-labelled items opening two different dialogs. This
 * filter is native-only — the HTML menubar (Windows) keeps its about item.
 */
function mapAppMenuSection(section: UiMenuSection): NativeMenuSection {
  return {
    id: section.id,
    label: section.label,
    items: section.items
      .filter((entry) => isSeparatorEntry(entry) || entry.id !== 'about')
      .map((entry) =>
        isSeparatorEntry(entry)
          ? { kind: 'separator' as const }
          : {
              kind: 'item' as const,
              id: entry.id,
              label: entry.label,
              enabled:
                !entry.repositoryScoped ||
                repositoryStore.getState().openRepositories.length > 0,
              accelerator: acceleratorForMenuItem(entry.id),
            }
      ),
  };
}

/**
 * Assemble the whole menu: the macOS app and edit sections first (AppKit
 * turns the first section into the application menu), then the HTML
 * menubar's sections in their display order.
 *
 * Exported for tests; the install path below calls it on every push.
 */
export function buildNativeMenuPayload(): NativeMenuPayload {
  return {
    sections: [
      buildAppSection(),
      buildEditSection(),
      ...getAppMenu().map(mapAppMenuSection),
    ],
  };
}

/**
 * Push one payload to the Rust side. Never throws — menu sync is
 * best-effort, and the HTML menubar keeps working if the IPC fails (this
 * mirrors `security-sync.service.ts`: swallow, warn, carry on).
 */
async function syncMenuPayload(payload: NativeMenuPayload): Promise<void> {
  try {
    const result = await invokeCommand<void>('sync_native_menu', { payload });
    if (!result.success) {
      console.warn(
        '[native-menu-sync] failed to sync the native menu:',
        result.error?.message
      );
    }
  } catch (err) {
    console.warn('[native-menu-sync] failed to sync the native menu:', err);
  }
}

/**
 * Install the three change subscriptions and push the first payload
 * immediately. Returns an idempotent dispose that removes every subscription.
 *
 * On non-macOS the call is a true no-op: a dispose that does nothing and
 * ZERO invokes (the Rust command is macOS-only and answers with an error
 * elsewhere — not calling it is the cleaner contract).
 */
export function installNativeMenuSync(): () => void {
  if (!isMacOS()) return () => {};

  let lastJson = '';
  let disposed = false;

  const push = (): void => {
    if (disposed) return;
    const payload = buildNativeMenuPayload();
    const json = JSON.stringify(payload);
    // Push only on change: the subscriptions below fire on every store
    // write, and most of them do not alter the menu.
    if (json === lastJson) return;
    lastJson = json;
    void syncMenuPayload(payload);
  };

  const unsubscribeRepository = repositoryStore.subscribe(() => push());
  const unsubscribeKeyboard = keyboardService.addSettingsChangeListener(() => push());
  const unsubscribeSettings = settingsStore.subscribe((state, prev) => {
    if (state.language !== prev.language) push();
  });

  push();

  return () => {
    if (disposed) return;
    disposed = true;
    unsubscribeRepository();
    unsubscribeKeyboard();
    unsubscribeSettings();
    lastJson = '';
  };
}