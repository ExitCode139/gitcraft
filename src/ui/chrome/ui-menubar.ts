/**
 * Tower HTML menubar (Tower UI rewrite, Task 2).
 *
 * Replacement for the native menu bar that used to live in
 * `src-tauri/src/menu.rs` (deleted in this task, the one sanctioned Rust
 * edit). The STRUCTURE is the app's real action set ported from menu.rs —
 * not the prototype's mock items — and each item dispatches the very event
 * the native menu emitted (`app-menu-action` with the item id), so the
 * shell's routing, the palette-twin mapping (`app-menu.service`) and the
 * accelerator guard are all unchanged.
 *
 * Anatomy and styling are 1:1 with the approved prototype's #menubar
 * (docs/prototypes/2026-12-13-tower-replica.html): 30px bar, app name,
 * menu buttons, absolutely-positioned dropdowns with shadow, per-item
 * accelerator on the right.
 */
import { LitElement, html, css, nothing } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { localized, msg } from '@lit/localize';
import {
  MENU_ACTION_EVENT,
  acceleratorForMenuItem,
  formatAcceleratorForDisplay,
} from '../../services/app-menu.service.ts';
import { keyboardService } from '../../services/keyboard.service.ts';
import { repositoryStore } from '../../stores/index.ts';
import { sharedStyles } from '../../styles/shared-styles.ts';

/** A clickable menu entry. */
export interface UiMenuItemDef {
  id: string;
  label: string;
  /** Needs an open repository; disabled (and inert) until one is. */
  repositoryScoped?: boolean;
}

/** A visual separator between entries. */
export interface UiMenuSeparator {
  separator: true;
}

export type UiMenuEntry = UiMenuItemDef | UiMenuSeparator;

export interface UiMenuSection {
  id: string;
  label: string;
  items: readonly UiMenuEntry[];
}

const isSeparator = (entry: UiMenuEntry): entry is UiMenuSeparator =>
  'separator' in entry && entry.separator === true;

const item = (id: string, label: string): UiMenuItemDef => ({ id, label });
const repoItem = (id: string, label: string): UiMenuItemDef => ({
  id,
  label,
  repositoryScoped: true,
});
const sep = (): UiMenuSeparator => ({ separator: true });

/**
 * The application menu, in display order — the direct port of menu.rs's
 * APP_MENU. Every id must have a matching entry in APP_MENU_ACTIONS
 * (pinned by the menubar tests).
 *
 * A function, not a module-level const: the labels go through msg(), and
 * msg() results must be re-evaluated per render or the menu would stay
 * frozen in the startup locale after a language switch.
 */
export function getAppMenu(): readonly UiMenuSection[] {
  return [
    {
      id: 'file',
      label: msg('File'),
      items: [
        item('open-repository', msg('Open Repository…')),
        item('clone-repository', msg('Clone Repository…')),
        item('init-repository', msg('New Repository…')),
        sep(),
        repoItem('close-repository-tab', msg('Close Repository Tab')),
      ],
    },
    {
      id: 'repository',
      label: msg('Repository'),
      items: [
        repoItem('fetch', msg('Fetch')),
        repoItem('pull', msg('Pull')),
        repoItem('push', msg('Push')),
        sep(),
        repoItem('remotes', msg('Remotes…')),
        sep(),
        repoItem('clean', msg('Clean Working Directory…')),
        repoItem('bisect', msg('Bisect…')),
        sep(),
        repoItem('worktrees', msg('Worktrees…')),
        repoItem('submodules', msg('Submodules…')),
        repoItem('lfs', msg('Git LFS…')),
        repoItem('hooks', msg('Hooks…')),
        sep(),
        repoItem('config', msg('Git Configuration…')),
        repoItem('gitignore', msg('.gitignore & .gitattributes…')),
        repoItem('repository-health', msg('Repository Health & Maintenance…')),
      ],
    },
    {
      id: 'branch',
      label: msg('Branch'),
      items: [
        repoItem('create-branch', msg('New Branch…')),
        repoItem('switch-branch', msg('Switch Branch…')),
        sep(),
        repoItem('compare-branches', msg('Compare Branches…')),
        repoItem('branch-cleanup', msg('Clean Up Branches…')),
      ],
    },
    {
      id: 'view',
      label: msg('View'),
      items: [
        item('toggle-left-panel', msg('Toggle Left Panel')),
        repoItem('toggle-output-panel', msg('Toggle Output Panel')),
        repoItem('show-analytics', msg('Show Repository Analytics')),
        repoItem('show-commit-panel', msg('Show Commit Details & Amend')),
        sep(),
        item('command-palette', msg('Command Palette…')),
        item('manage-workspaces', msg('Manage Workspaces…')),
      ],
    },
    {
      id: 'help',
      label: msg('Help'),
      items: [
        item('keyboard-shortcuts', msg('Keyboard Shortcuts')),
        item('about', msg('About GitCraft')),
      ],
    },
  ];
}

/** Prototype #menubar rules, ported into the component's shadow scope. */
const menubarStyles = css`
  :host {
    display: block;
    flex-shrink: 0;
  }
  .menubar {
    display: flex;
    align-items: center;
    gap: 2px;
    height: 30px;
    padding: 0 8px;
    background: var(--bg-toolbar);
    border-bottom: 1px solid var(--border);
    flex-shrink: 0;
    position: relative;
    z-index: 60;
  }
  .app-name {
    font-weight: 700;
    padding: 0 8px 0 2px;
    color: var(--text);
  }
  .menu-btn {
    padding: 4px 9px;
    border-radius: 5px;
    color: var(--text-2);
    background: none;
    border: none;
    font: inherit;
    cursor: default;
  }
  .menu-btn:hover,
  .menu-btn.open {
    background: var(--bg-hover);
    color: var(--text);
  }
  .menu-drop {
    position: absolute;
    top: 30px;
    min-width: 230px;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 8px;
    box-shadow: var(--menu-shadow);
    padding: 4px;
    z-index: 70;
  }
  .menu-item {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    padding: 6px 10px;
    border-radius: 5px;
    text-align: left;
    color: var(--text-2);
    background: none;
    border: none;
    font: inherit;
    cursor: default;
  }
  .menu-item:hover:not(:disabled) {
    background: var(--bg-hover);
    color: var(--text);
  }
  .menu-item:disabled {
    color: var(--text-3);
    cursor: default;
  }
  .menu-item .label {
    flex: 1;
  }
  .menu-item .key {
    margin-left: auto;
    color: var(--text-3);
    font-size: 11px;
  }
  .menu-sep {
    height: 1px;
    background: var(--border);
    margin: 4px 6px;
  }
`;

@customElement('ui-menubar')
@localized()
export class UiMenubar extends LitElement {
  static styles = [sharedStyles, menubarStyles];

  @state() private openSection: string | null = null;
  @state() private openLeft = 0;
  @state() private hasRepository = false;

  private unsubscribe: (() => void) | null = null;
  private settingsUnsubscribe: (() => void) | null = null;

  override connectedCallback(): void {
    super.connectedCallback();
    this.hasRepository = repositoryStore.getState().openRepositories.length > 0;
    this.unsubscribe = repositoryStore.subscribe(() => {
      this.hasRepository = repositoryStore.getState().openRepositories.length > 0;
    });
    // Rebinding a shortcut in Settings must re-print it on the menu.
    this.settingsUnsubscribe = keyboardService.addSettingsChangeListener(() => {
      this.requestUpdate();
    });
    document.addEventListener('keydown', this.onDocumentKeydown);
    document.addEventListener('pointerdown', this.onDocumentPointerDown, true);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.settingsUnsubscribe?.();
    this.settingsUnsubscribe = null;
    document.removeEventListener('keydown', this.onDocumentKeydown);
    document.removeEventListener('pointerdown', this.onDocumentPointerDown, true);
  }

  private onDocumentKeydown = (e: KeyboardEvent): void => {
    if (e.key === 'Escape' && this.openSection) {
      e.stopPropagation();
      this.closeMenu();
    }
  };

  private onDocumentPointerDown = (e: PointerEvent): void => {
    if (!this.openSection) return;
    const path = e.composedPath();
    if (!path.includes(this)) this.closeMenu();
  };

  private openMenu(sectionId: string, button: HTMLElement): void {
    this.openSection = sectionId;
    this.openLeft = button.offsetLeft;
  }

  private closeMenu(): void {
    this.openSection = null;
  }

  private onSectionClick(section: UiMenuSection, e: MouseEvent): void {
    e.stopPropagation();
    if (this.openSection === section.id) {
      this.closeMenu();
    } else {
      this.openMenu(section.id, e.currentTarget as HTMLElement);
    }
  }

  private onSectionHover(section: UiMenuSection, e: MouseEvent): void {
    // Hover only switches while a menu is already open (native menubar feel);
    // it must not open menus the user never asked for.
    if (this.openSection && this.openSection !== section.id) {
      this.openMenu(section.id, e.currentTarget as HTMLElement);
    }
  }

  private onItemClick(def: UiMenuItemDef): void {
    if (def.repositoryScoped && !this.hasRepository) return;
    this.closeMenu();
    this.dispatchEvent(
      new CustomEvent(MENU_ACTION_EVENT, {
        detail: { id: def.id },
        bubbles: true,
        composed: true,
      })
    );
  }

  private renderDrop(section: UiMenuSection) {
    return html`
      <div class="menu-drop" style="left: ${this.openLeft}px" role="menu">
        ${section.items.map((entry) =>
          isSeparator(entry)
            ? html`<div class="menu-sep" role="separator"></div>`
            : (() => {
                const accel = formatAcceleratorForDisplay(acceleratorForMenuItem(entry.id));
                const disabled = entry.repositoryScoped && !this.hasRepository;
                return html`
                  <button
                    class="menu-item"
                    role="menuitem"
                    data-id=${entry.id}
                    ?disabled=${disabled}
                    @click=${() => this.onItemClick(entry)}
                  >
                    <span class="label">${entry.label}</span>
                    ${accel ? html`<span class="key">${accel}</span>` : nothing}
                  </button>
                `;
              })()
        )}
      </div>
    `;
  }

  override render() {
    const open = getAppMenu().find((s) => s.id === this.openSection);
    return html`
      <div class="menubar">
        <span class="app-name">GitCraft</span>
        ${getAppMenu().map(
          (section) => html`
            <button
              class="menu-btn ${this.openSection === section.id ? 'open' : ''}"
              aria-haspopup="menu"
              aria-expanded=${this.openSection === section.id ? 'true' : 'false'}
              @click=${(e: MouseEvent) => this.onSectionClick(section, e)}
              @mouseenter=${(e: MouseEvent) => this.onSectionHover(section, e)}
            >
              ${section.label}
            </button>
          `
        )}
        ${open ? this.renderDrop(open) : nothing}
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ui-menubar': UiMenubar;
  }
}