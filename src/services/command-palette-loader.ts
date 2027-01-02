/**
 * Command Palette Loader (D4 Task 4)
 *
 * The async half of the command palette that used to live on ui-shell: the
 * request-id race guard over the branch/file load, the dismissal supersede,
 * the memoised command table and the two toolbar routes (Clone/Init dispatch
 * and the search-box focus). The table CONSTRUCTION stays in
 * palette-commands.ts (R-D4-15) -- this module only owns the cache, the race
 * guards and the routing. Everything shell-shaped (the @state lists, the
 * graph mirror, the dialogs) arrives through the host closures.
 */

import { msg, str } from '@lit/localize';
import { getLocale } from '../i18n/index.ts';
import { uiStore } from '../stores/index.ts';
import { dialogs } from '../stores/dialog.store.ts';
import { showToast } from './notification.service.ts';
import * as gitService from './git.service.ts';
import {
  buildPaletteCommands,
  type PaletteCommandHost,
} from '../palette-commands.ts';
import type { PaletteCommand } from '../ui/dialogs/ui-command-palette.ts';
import type { SearchDialogMode } from '../ui/dialogs/ui-search-dialog.ts';
import type { Branch } from '../types/git.types.ts';

/**
 * The slice of the active repository the loader reads. Structural on purpose:
 * the tests hand it a two-field stub, the shell passes the real
 * OpenRepository through the host closure.
 */
export interface PaletteRepositorySnapshot {
  repository: { path: string };
  branches?: Branch[] | null;
}

/**
 * The shell-side surface the loader drives. Every member derefs the shell at
 * call time (the same shape repo-telemetry.service uses): the tests replace
 * the whole host, the shell passes closures over its own fields/methods.
 */
export interface CommandPaletteLoaderHost {
  getActiveRepository(): PaletteRepositorySnapshot | null;
  setPaletteBranches(branches: Branch[]): void;
  setPaletteTrackedFiles(files: string[]): void;
  setPaletteRepositoryPath(path: string | null): void;
  syncGraphPaletteData(): void;
  openCommandPaletteDialog(initialQuery: string): void;
  closeCommandPaletteDialog(): void;
  getToolbar(): HTMLElement | null;
  toggleDetailDock(): void;
}

export class CommandPaletteLoader {
  private requestId = 0;
  private commandsCache: PaletteCommand[] | null = null;
  private commandsCacheKey: string | null = null;

  constructor(private readonly host: CommandPaletteLoaderHost) {}

  /**
   * Open the command palette, optionally with the search box pre-filled.
   *
   * `initialQuery` is what makes the palette usable as a targeted picker: the
   * branch entries are labelled "Switch to <branch>", so "Switch to " scores
   * them 80 (prefix match) and every other command below them. Nothing is
   * hidden — the user can still clear the box and reach the whole list.
   */
  async open(initialQuery = ''): Promise<void> {
    const requestId = ++this.requestId;
    // Fetch branches and tracked files for quick switching
    const activeRepository = this.host.getActiveRepository();
    if (activeRepository) {
      const path = activeRepository.repository.path;
      // S5b: the always-mounted branch list mirrors branches into the store
      // (ui-branch-list.ts), and background repos get them via badge
      // hydration; every mutating operation re-mirrors through
      // `repository-refresh`. Read the store instead of re-walking refs on
      // every palette open; fall back to IPC only when the store has none
      // (branch-list load failure / very first frame). Captured before the
      // await so the path guard below still pins the snapshot we read.
      const storeBranches = activeRepository.branches ?? [];
      const [branchResult, filesResult] = await Promise.all([
        storeBranches.length > 0
          ? Promise.resolve(null)
          : gitService.getBranches(path),
        gitService.listTrackedFiles(path),
      ]);
      if (
        requestId !== this.requestId ||
        this.host.getActiveRepository()?.repository.path !== path
      )
        return;
      // Only a failed command is an error. A repository with no branches or no
      // tracked files succeeds with an empty (or absent) payload, and toasting
      // that as "Unknown error" would cry wolf every time the palette opens.
      if (storeBranches.length > 0) {
        this.host.setPaletteBranches(storeBranches);
      } else if (branchResult) {
        if (branchResult.success) {
          this.host.setPaletteBranches(branchResult.data ?? []);
        } else {
          this.host.setPaletteBranches([]);
          showToast(
            msg(
              str`Failed to load branches: ${branchResult.error?.message ?? msg('Unknown error')}`
            ),
            'error'
          );
        }
      }
      if (filesResult.success) {
        this.host.setPaletteTrackedFiles(filesResult.data ?? []);
      } else {
        this.host.setPaletteTrackedFiles([]);
        showToast(
          msg(
            str`Failed to load tracked files: ${filesResult.error?.message ?? msg('Unknown error')}`
          ),
          'error'
        );
      }
      this.host.setPaletteRepositoryPath(path);
    } else {
      this.host.setPaletteBranches([]);
      this.host.setPaletteTrackedFiles([]);
      this.host.setPaletteRepositoryPath(null);
    }
    if (requestId !== this.requestId) return;
    // Belt and braces on top of the graph-commits-changed subscription: the
    // mirror is re-taken here so the palette can never open on a list the
    // canvas has since moved past (a missed event, or a canvas that was
    // mounted after the last one fired).
    this.host.syncGraphPaletteData();
    this.host.openCommandPaletteDialog(initialQuery);
  }

  /**
   * Dismissal must also supersede an in-flight load. Ctrl+P stays live while
   * the palette is up (keyboard.service lets Ctrl/Cmd combos through an open
   * overlay), so a second press starts another loader; pressing Escape before
   * it settled cleared the flag, then the loader — same requestId, same
   * repository — set it straight back and the palette sprang open again over
   * whatever the user had just returned to.
   */
  close(): void {
    this.requestId++;
    this.host.closeCommandPaletteDialog();
  }

  /** Wrap an action so it toasts "open a repository first" when there is none. */
  requiresRepository(action: () => void): () => void {
    return () => {
      if (!this.host.getActiveRepository()) {
        uiStore.getState().addToast({
          type: 'warning',
          message: msg('Please open a repository first'),
          duration: 3000,
        });
        return;
      }
      action();
    };
  }

  /**
   * Hand a menu action to the toolbar, which still owns the Clone/Init
   * dialogs — the same route handleToggleSearch uses.
   */
  dispatchToToolbar(eventName: string, label: string): void {
    const toolbar = this.host.getToolbar();
    if (!toolbar) {
      showToast(msg(str`${label} is not available right now`), 'error');
      return;
    }
    toolbar.dispatchEvent(new CustomEvent(eventName));
  }

  /** Focus the toolbar's search box (the palette command's twin route). */
  focusSearch(): void {
    const toolbar = this.host.getToolbar();
    if (toolbar) {
      toolbar.dispatchEvent(new CustomEvent('focus-search'));
    }
  }

  /** Open the search dialog in the given mode (host-interface member). */
  openSearchDialog(mode: SearchDialogMode): void {
    dialogs.open('search', { mode });
  }

  /**
   * The palette command table. Construction lives in palette-commands.ts —
   * this is the memoised wrapper: render() calls it on every update of a
   * component with ~90 reactive fields, and rebuilding the table handed
   * ui-command-palette a new array identity each time, making it re-filter
   * its whole list while closed. Nothing in the table varies with repository
   * or dialog state — every action reads live state when it RUNS — so the
   * modifier-key label plus the locale is the entire cache key (a memo keyed
   * only on the modifier would hand back the startup locale's labels after a
   * language switch).
   */
  getCommands(host: PaletteCommandHost): PaletteCommand[] {
    const mod = navigator.platform.includes('Mac') ? '⌘' : 'Ctrl';
    const cacheKey = `${mod}:${getLocale()}`;
    if (this.commandsCache && this.commandsCacheKey === cacheKey) {
      return this.commandsCache;
    }
    const commands: PaletteCommand[] = [
      ...buildPaletteCommands(host),
      {
        id: 'jira-issues',
        label: msg('Jira Issues...'),
        category: 'action',
        icon: 'globe',
        action: host.requiresRepository(() => {
          dialogs.open('jira');
        }),
      },
      {
        // P1-S1 Task 5: show/hide the detail dock. Hidden ≠ unmounted —
        // the dock keeps its listeners and scroll position (guardrail).
        id: 'toggle-detail-dock',
        label: msg('Toggle Detail Pane'),
        category: 'navigation',
        action: () => {
          this.host.toggleDetailDock();
        },
      },
    ];
    this.commandsCacheKey = cacheKey;
    this.commandsCache = commands;
    return commands;
  }
}