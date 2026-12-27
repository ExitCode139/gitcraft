/**
 * Tower toolbar (Tower UI rewrite, Task 3).
 *
 * Replaces gn-toolbar + gn-search-bar. Anatomy and styling are 1:1 with the
 * approved prototype's #toolbar
 * (docs/prototypes/2026-12-13-tower-replica.html): 44px bar with Back/Forward
 * (placeholders until the nav stack lands in Task 4), the repo-chip, the
 * 250px search box, Fetch/Pull/Push and the icon buttons.
 *
 * The repository TAB strip collapses into the repo-chip dropdown (user
 * ruling 5): the dropdown lists every open repository with its path, badges
 * and active mark, switches on click, and carries the tabs' close actions
 * (close one / others / to the right / all). Open/Clone/New stay reachable
 * from the dropdown; Open dispatches `open-repo` for the shell to run — the
 * toolbar no longer owns the folder picker.
 *
 * The remote trio keeps the ported availability rules (shared remote slot,
 * working-tree lock for pull, per-repo push slot, the KNOWN-no-remote
 * distinction) so the buttons can never disagree with the runner or with the
 * command palette about what the repository allows.
 */
import { LitElement, html, css, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { localized, msg, str } from '@lit/localize';
import { sharedStyles } from '../../styles/shared-styles.ts';
import { icon } from '../icons.ts';
import { repositoryStore, type OpenRepository } from '../../stores/index.ts';
import { showToast } from '../../services/notification.service.ts';
import {
  knownToHaveNoRemote,
  noRemoteButtonLabel,
  showNoRemoteToast,
} from '../../utils/remote-availability.ts';
import { RefLockController, isPushRunning } from '../../utils/ref-lock.ts';
import { isMacOS } from '../../utils/platform.ts';
import { runningRemoteOperation } from '../../services/remote-operations.service.ts';
import '../dialogs/ui-clone-dialog.ts';
import '../dialogs/ui-init-dialog.ts';

type RemoteOp = 'fetch' | 'pull' | 'push';

/**
 * The shortcut key registered for each operation in keyboard.service.ts
 * (Ctrl+Shift+F/P/U) — ported from gn-toolbar so the tooltip and
 * aria-keyshortcuts can never drift apart from the service.
 */
const REMOTE_SHORTCUT_KEYS: Record<RemoteOp, string> = {
  fetch: 'F',
  pull: 'P',
  push: 'U',
};

/** Search commits after a pause, not on every keystroke. */
const SEARCH_DEBOUNCE_MS = 200;

@customElement('ui-toolbar')
@localized()
export class UiToolbar extends LitElement {
  static styles = [sharedStyles, css`
    :host {
      display: block;
      flex-shrink: 0;
    }

    .toolbar {
      display: flex;
      align-items: center;
      gap: 6px;
      height: 44px;
      padding: 0 10px;
      background: var(--bg-toolbar);
      border-bottom: 1px solid var(--border);
    }

    button {
      border: none;
      background: none;
      font: inherit;
      color: inherit;
      cursor: pointer;
    }

    .tb-btn {
      display: flex;
      align-items: center;
      gap: 5px;
      padding: 5px 10px;
      border-radius: 6px;
      color: var(--text-2);
      font-size: 13px;
    }

    .tb-btn:hover {
      background: var(--bg-hover);
      color: var(--text);
    }

    .tb-btn:disabled {
      opacity: 0.4;
      cursor: default;
    }

    .tb-btn:disabled:hover {
      background: none;
      color: var(--text-2);
    }

    .tb-btn.primary {
      color: var(--accent);
      font-weight: 600;
    }

    .tb-btn.idle {
      opacity: 0.55;
    }

    .tb-sep {
      width: 1px;
      height: 20px;
      background: var(--border);
      margin: 0 4px;
      flex-shrink: 0;
    }

    .tb-spacer {
      flex: 1;
    }

    .remote-count {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 16px;
      height: 16px;
      padding: 0 4px;
      border-radius: 8px;
      background: var(--accent-soft);
      color: var(--accent);
      font-size: 11px;
      font-weight: 600;
    }

    /* repo chip + dropdown */

    .chip-wrap {
      position: relative;
      display: flex;
      min-width: 0;
    }

    .repo-chip {
      display: flex;
      align-items: center;
      gap: 7px;
      padding: 5px 11px;
      border-radius: 7px;
      background: var(--bg-tertiary);
      font-weight: 600;
      font-size: 13px;
      color: var(--text);
      max-width: 260px;
    }

    .repo-chip:hover {
      background: var(--bg-hover);
    }

    .chip-label {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .repo-drop {
      position: absolute;
      top: calc(100% + 6px);
      /* The chip sits at the RIGHT edge (user ruling 2026-12-18): anchor the
         menu's right edge to it so a 320px+ menu extends leftward and cannot
         leave the window. */
      right: 0;
      left: auto;
      z-index: 60;
      min-width: 320px;
      max-width: 420px;
      background: var(--bg);
      border: 1px solid var(--border);
      border-radius: 8px;
      box-shadow: 0 8px 24px rgba(10, 14, 20, 0.18);
      padding: 4px;
    }

    .repo-row {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 6px 8px;
      border-radius: 6px;
      cursor: pointer;
      color: var(--text-2);
    }

    .repo-row:hover {
      background: var(--bg-hover);
      color: var(--text);
    }

    .repo-row.active {
      background: var(--accent-soft);
      color: var(--text);
    }

    .repo-names {
      display: flex;
      flex-direction: column;
      min-width: 0;
      flex: 1;
    }

    .repo-name {
      font-weight: 600;
      font-size: 13px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .repo-path {
      font-size: 11px;
      color: var(--text-3);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .repo-badges {
      display: flex;
      align-items: center;
      gap: 5px;
      font-size: 11px;
      color: var(--text-3);
      flex-shrink: 0;
    }

    .repo-dirty {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: var(--accent);
    }

    .repo-close {
      padding: 2px 6px;
      border-radius: 4px;
      color: var(--text-3);
      flex-shrink: 0;
    }

    .repo-close:hover {
      background: var(--bg-tertiary);
      color: var(--text);
    }

    .drop-sep {
      height: 1px;
      background: var(--border);
      margin: 4px 6px;
    }

    .drop-action {
      display: block;
      width: 100%;
      text-align: left;
      padding: 6px 10px;
      border-radius: 6px;
      font-size: 13px;
      color: var(--text-2);
    }

    .drop-action:hover {
      background: var(--bg-hover);
      color: var(--text);
    }

    .drop-action:disabled {
      opacity: 0.4;
      cursor: default;
    }

    .drop-action:disabled:hover {
      background: none;
      color: var(--text-2);
    }

    /* search */

    .search-box {
      display: flex;
      align-items: center;
      gap: 6px;
      width: 250px;
      padding: 5px 10px;
      background: var(--bg-input);
      border: 1px solid var(--border);
      border-radius: 7px;
      color: var(--text-3);
    }

    .search-box:focus-within {
      border-color: var(--accent);
    }

    .search-box input {
      flex: 1;
      min-width: 0;
      background: none;
      border: none;
      outline: none;
      color: var(--text);
      font: inherit;
      font-size: 13px;
    }

    /* icon buttons */

    .icon-btn {
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 6px;
      border-radius: 6px;
      color: var(--text-2);
    }

    .icon-btn:hover {
      background: var(--bg-hover);
      color: var(--text);
    }

    ui-clone-dialog,
    ui-init-dialog {
      display: block;
    }
  `];

  /** Mirrors the store so Lit sees tab changes (gn-toolbar's pattern). */
  @state() private openRepositories: OpenRepository[] = [];
  @state() private activeIndex = -1;
  @state() private dropOpen = false;

  /**
   * Tower rewrite Task 4: the shell owns the nav stack and tells the toolbar
   * which directions exist; the buttons announce `nav-back`/`nav-forward` and
   * the shell walks its stacks.
   */
  @property({ type: Boolean }) canGoBack = false;
  @property({ type: Boolean }) canGoForward = false;

  private unsubscribe?: () => void;
  private searchTimer?: ReturnType<typeof setTimeout>;

  /**
   * Observes the working-tree lock (the one pull claims) so the Pull button
   * re-renders when an operation starts or ends anywhere in the app. The
   * per-repo push slot notifies the same listener set.
   */
  private lock = new RefLockController(this, () => this.activeRepo?.repository.path);

  connectedCallback(): void {
    super.connectedCallback();
    const initial = repositoryStore.getState();
    this.openRepositories = initial.openRepositories;
    this.activeIndex = initial.activeIndex;
    this.unsubscribe = repositoryStore.subscribe((state) => {
      this.openRepositories = state.openRepositories;
      this.activeIndex = state.activeIndex;
    });

    // Host-driven actions the shell dispatches straight at this element:
    // search focus and the two dialogs the toolbar still owns. (Open
    // Repository moved to the shell — the dropdown dispatches `open-repo`
    // and the shell runs the folder picker.)
    this.addEventListener('focus-search', this.handleFocusSearch);
    this.addEventListener('clone-repository', this.handleCloneRepo);
    this.addEventListener('init-repository', this.handleInitRepo);

    // User-reported (post-P3-d manual test): the repo dropdown only closed on
    // the chip, Escape, or a row — a click anywhere else left it hanging over
    // the app. Every other dropdown in the codebase carries a document-level
    // light-dismiss; this one never had it.
    document.addEventListener('click', this.handleDocumentClick);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    if (this.searchTimer !== undefined) clearTimeout(this.searchTimer);
    this.removeEventListener('focus-search', this.handleFocusSearch);
    this.removeEventListener('clone-repository', this.handleCloneRepo);
    this.removeEventListener('init-repository', this.handleInitRepo);
    document.removeEventListener('click', this.handleDocumentClick);
  }

  /**
   * Light-dismiss for the repo dropdown. composedPath, NOT contains(): a click
   * on a descendant retargets to the host on `document`, so contains() would
   * close the menu on its OWN controls.
   */
  private handleDocumentClick = (e: MouseEvent): void => {
    if (!this.dropOpen) return;
    if (!e.composedPath().includes(this)) {
      this.dropOpen = false;
    }
  };

  private get activeRepo(): OpenRepository | undefined {
    return this.openRepositories[this.activeIndex];
  }

  // ── repo chip + dropdown ────────────────────────────────────────────────

  private toggleDrop(): void {
    this.dropOpen = !this.dropOpen;
  }

  private handleDropKeydown = (e: KeyboardEvent): void => {
    if (e.key === 'Escape' && this.dropOpen) {
      e.stopPropagation();
      this.dropOpen = false;
      this.updateComplete.then(() => {
        this.renderRoot.querySelector<HTMLButtonElement>('.repo-chip')?.focus();
      });
    }
  };

  private handleRowClick(index: number): void {
    const path = this.openRepositories[index]?.repository.path;
    this.dropOpen = false;
    if (path !== undefined) {
      this.dispatchEvent(
        new CustomEvent('switch-repo', {
          detail: { path },
          bubbles: true,
          composed: true,
        }),
      );
    }
  }

  private handleCloseRepo(e: Event, path: string): void {
    e.stopPropagation();
    this.dispatchEvent(
      new CustomEvent('close-repo', {
        detail: { path },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private handleCloseOthers(): void {
    this.dropOpen = false;
    const keep = this.activeRepo?.repository.path;
    for (const repo of this.openRepositories) {
      if (repo.repository.path !== keep) this.emitClose(repo.repository.path);
    }
  }

  private handleCloseTabsToRight(): void {
    this.dropOpen = false;
    for (const repo of this.openRepositories.slice(this.activeIndex + 1)) {
      this.emitClose(repo.repository.path);
    }
  }

  private handleCloseAll(): void {
    this.dropOpen = false;
    for (const repo of this.openRepositories) {
      this.emitClose(repo.repository.path);
    }
  }

  private emitClose(path: string): void {
    this.dispatchEvent(
      new CustomEvent('close-repo', {
        detail: { path },
        bubbles: true,
        composed: true,
      }),
    );
  }

  /**
   * When several open repos share a name (two clones of "api"), the bare
   * name can't identify a row — disambiguate with the parent directory, the
   * same rule the old tab strip used.
   */
  private rowHint(repo: OpenRepository): string | null {
    const sameName = this.openRepositories.filter((r) => r.repository.name === repo.repository.name);
    if (sameName.length < 2) return null;
    // Split on both separators — Windows paths use backslashes.
    const parts = repo.repository.path.split(/[\\/]/).filter(Boolean);
    return parts.length >= 2 ? parts[parts.length - 2] : null;
  }

  private renderDropRow(repo: OpenRepository, index: number) {
    const isActive = index === this.activeIndex;
    const hint = this.rowHint(repo);
    const ab = repo.currentBranch?.aheadBehind;
    const dirty =
      (repo.stagedFiles?.length ?? 0) > 0 || (repo.unstagedFiles?.length ?? 0) > 0;
    return html`
      <div
        class="repo-row ${isActive ? 'active' : ''}"
        role="menuitem"
        aria-current=${isActive ? 'true' : 'false'}
        title=${repo.repository.path}
        tabindex="0"
        @click=${() => this.handleRowClick(index)}
        @keydown=${(e: KeyboardEvent) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            this.handleRowClick(index);
          }
        }}
      >
        <span class="repo-names">
          <span class="repo-name">
            ${repo.repository.name}${hint ? html` <span class="repo-path">(${hint})</span>` : nothing}
          </span>
          <span class="repo-path">${repo.repository.path}</span>
        </span>
        <span class="repo-badges">
          ${ab && (ab.ahead > 0 || ab.behind > 0)
            ? html`<span title=${msg(str`${ab.ahead} ahead, ${ab.behind} behind upstream`)}
                >${ab.ahead > 0 ? html`<span>↑${ab.ahead}</span>` : nothing}${ab.behind > 0
                  ? html`<span>↓${ab.behind}</span>`
                  : nothing}</span
              >`
            : nothing}
          ${dirty
            ? html`<span class="repo-dirty" title=${msg('Uncommitted changes')} aria-label=${msg('Uncommitted changes')}></span>`
            : nothing}
        </span>
        <button
          class="repo-close"
          data-action="close"
          title=${msg('Close this repository')}
          aria-label=${msg(str`Close ${repo.repository.name}`)}
          @click=${(e: Event) => this.handleCloseRepo(e, repo.repository.path)}
        >
          ×
        </button>
      </div>
    `;
  }

  // ── remote trio (ported availability rules) ─────────────────────────────

  private get isMacPlatform(): boolean {
    return isMacOS();
  }

  private remoteShortcut(op: RemoteOp): string {
    const key = REMOTE_SHORTCUT_KEYS[op];
    return this.isMacPlatform ? `⌘⇧${key}` : `Ctrl+Shift+${key}`;
  }

  private remoteAriaShortcut(op: RemoteOp): string {
    return `${this.isMacPlatform ? 'Meta' : 'Control'}+Shift+${REMOTE_SHORTCUT_KEYS[op]}`;
  }

  /**
   * Label, tooltip, count badge and disabled state for one remote button —
   * the port of gn-toolbar's remoteButtonState: one shared per-repo slot for
   * the three operations, the working-tree lock for pull, the per-repo push
   * slot for push, and the KNOWN-no-remote distinction (`remotes: []` is also
   * what a freshly opened tab holds before get_remotes answers).
   */
  private remoteButtonState(op: RemoteOp): {
    disabled: boolean;
    idle: boolean;
    count: number;
    label: string;
  } {
    const repo = this.activeRepo;
    const path = repo?.repository.path;
    const shortcut = this.remoteShortcut(op);
    const name = { fetch: msg('Fetch'), pull: msg('Pull'), push: msg('Push') }[op];

    if (!repo) {
      return { disabled: true, idle: false, count: 0, label: msg(str`${name} — open a repository first`) };
    }
    if (knownToHaveNoRemote(repo)) {
      return { disabled: true, idle: false, count: 0, label: noRemoteButtonLabel(name) };
    }

    const running = runningRemoteOperation(path);
    const inFlight =
      running !== undefined ||
      (op === 'pull' && this.lock.busy) ||
      (op === 'push' && isPushRunning(path));
    if (inFlight) {
      // Name the operation that is actually holding the repository, so the
      // tooltip never claims a push is running during a fetch.
      const reason =
        running === op
          ? msg(str`${name} already in progress…`)
          : running !== undefined
            ? msg(str`${name} — a ${running} is already running in this repository`)
            : msg(str`${name} — an operation is already running in this repository`);
      return { disabled: true, idle: false, count: 0, label: reason };
    }

    const ab = repo.currentBranch?.aheadBehind;
    const ahead = ab?.ahead ?? 0;
    const behind = ab?.behind ?? 0;
    const branch = repo.currentBranch?.shorthand ?? 'HEAD';

    if (op === 'fetch') {
      return { disabled: false, idle: false, count: 0, label: msg(str`Fetch from remote (${shortcut})`) };
    }
    if (op === 'pull') {
      return {
        disabled: false,
        idle: behind === 0,
        count: behind,
        label:
          behind > 0
            ? behind === 1
              ? msg(str`Pull ${behind} incoming commit into ${branch} (${shortcut})`)
              : msg(str`Pull ${behind} incoming commits into ${branch} (${shortcut})`)
            : msg(str`Pull from remote — nothing to pull right now (${shortcut})`),
      };
    }
    // Push. A branch with no upstream has no ahead count and is never "up to
    // date": pushing it publishes it, so it must not be dimmed.
    const hasUpstream = Boolean(repo.currentBranch?.upstream);
    if (!hasUpstream) {
      return {
        disabled: false,
        idle: false,
        count: 0,
        label: msg(str`Push ${branch} to remote — it has no upstream yet (${shortcut})`),
      };
    }
    return {
      disabled: false,
      idle: ahead === 0,
      count: ahead,
      label:
        ahead > 0
          ? ahead === 1
            ? msg(str`Push ${ahead} local commit from ${branch} (${shortcut})`)
            : msg(str`Push ${ahead} local commits from ${branch} (${shortcut})`)
          : msg(str`Push to remote — nothing to push (${shortcut})`),
    };
  }

  /**
   * Run a remote operation through the path that already owns it: the button
   * dispatches, the shell runs handleFetch/handlePull/handlePush (shared
   * locks, progress rows, suggestion recovery). The two refusals below are
   * only reachable in the render/click race window, but a silent return
   * there would look like a dead button.
   */
  private handleRemoteAction(op: RemoteOp): void {
    const repo = this.activeRepo;
    if (!repo) {
      showToast(msg('Please open a repository first'), 'warning');
      return;
    }
    if (knownToHaveNoRemote(repo)) {
      showNoRemoteToast(repo.repository.path);
      return;
    }
    this.dispatchEvent(
      new CustomEvent(`remote-${op}`, {
        bubbles: true,
        composed: true,
      }),
    );
  }

  private renderRemoteButton(op: RemoteOp) {
    const { disabled, idle, count, label } = this.remoteButtonState(op);
    return html`
      <button
        class="tb-btn ${op === 'push' ? 'primary' : ''} ${idle ? 'idle' : ''}"
        data-remote=${op}
        title=${label}
        aria-label=${label}
        aria-keyshortcuts=${this.remoteAriaShortcut(op)}
        ?disabled=${disabled}
        @click=${() => this.handleRemoteAction(op)}
      >
        ${op.charAt(0).toUpperCase() + op.slice(1)}
        ${count > 0 ? html`<span class="remote-count" aria-hidden="true">${count}</span>` : nothing}
      </button>
    `;
  }

  // ── search ──────────────────────────────────────────────────────────────

  private handleFocusSearch = (): void => {
    this.updateComplete.then(() => {
      this.renderRoot.querySelector<HTMLInputElement>('.search-box input')?.focus();
    });
  };

  private handleSearchInput(e: Event): void {
    const value = (e.target as HTMLInputElement).value;
    if (this.searchTimer !== undefined) clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => {
      this.searchTimer = undefined;
      this.dispatchEvent(
        new CustomEvent('search-commit', {
          detail: { text: value },
          bubbles: true,
          composed: true,
        }),
      );
    }, SEARCH_DEBOUNCE_MS);
  }

  // ── host-driven dialogs ─────────────────────────────────────────────────

  private handleCloneRepo = (): void => {
    (this.renderRoot.querySelector('ui-clone-dialog') as { open?: () => void } | null)?.open?.();
  };

  private handleInitRepo = (): void => {
    (this.renderRoot.querySelector('ui-init-dialog') as { open?: () => void } | null)?.open?.();
  };

  // ── icon buttons ────────────────────────────────────────────────────────

  private emitIcon(event: string): void {
    this.dispatchEvent(new CustomEvent(event, { bubbles: true, composed: true }));
  }

  render() {
    const active = this.activeRepo;
    return html`
      <div class="toolbar" role="toolbar" aria-label=${msg('Main toolbar')}>
        <button
          class="tb-btn"
          data-nav="back"
          title=${msg('Back (Alt+Left)')}
          aria-label=${msg('Back')}
          ?disabled=${!this.canGoBack}
          @click=${() => this.emitIcon('nav-back')}
        >
          ${icon('chevron-left', 15)}
        </button>
        <button
          class="tb-btn"
          data-nav="forward"
          title=${msg('Forward (Alt+Right)')}
          aria-label=${msg('Forward')}
          ?disabled=${!this.canGoForward}
          @click=${() => this.emitIcon('nav-forward')}
        >
          ${icon('chevron-right', 15)}
        </button>

        <div class="tb-sep"></div>
        <div class="search-box">
          ${icon('search', 13)}
          <input type="text" placeholder=${msg('Search commits…')} aria-label=${msg('Search commits')} @input=${this.handleSearchInput} />
        </div>

        <div class="tb-sep"></div>

        ${this.renderRemoteButton('fetch')} ${this.renderRemoteButton('pull')}
        ${this.renderRemoteButton('push')}

        <div class="tb-sep"></div>

        <button
          class="icon-btn"
          data-icon="settings"
          title=${msg('Settings')}
          aria-label=${msg('Settings')}
          @click=${() => this.emitIcon('open-settings')}
        >
          ${icon('settings', 15)}
        </button>
        <button
          class="icon-btn"
          data-icon="palette"
          title=${msg('Command palette (Ctrl+P)')}
          aria-label=${msg('Command palette')}
          @click=${() => this.emitIcon('open-command-palette')}
        >
          ${icon('square-terminal', 15)}
        </button>
        <button
          class="icon-btn"
          data-icon="profiles"
          title=${msg('Profiles')}
          aria-label=${msg('Profiles')}
          @click=${() => this.emitIcon('open-profile-manager')}
        >
          ${icon('user', 15)}
        </button>
        <button
          class="icon-btn"
          data-icon="accounts"
          title=${msg('Accounts')}
          aria-label=${msg('Accounts')}
          @click=${() => this.emitIcon('manage-accounts')}
        >
          ${icon('shield', 15)}
        </button>

        <div class="tb-spacer"></div>

        <div class="chip-wrap">
          <button
            class="repo-chip"
            title=${active?.repository.path ?? msg('Open a repository')}
            aria-haspopup="menu"
            aria-expanded=${this.dropOpen ? 'true' : 'false'}
            @click=${this.toggleDrop}
          >
            ${icon('folder', 15)}
            <span class="chip-label">
              ${active ? active.repository.name : msg('Open Repository')}
            </span>
            ${icon('chevron-down', 11)}
          </button>

          ${this.dropOpen
            ? html`
                <div
                  class="repo-drop"
                  role="menu"
                  aria-label=${msg('Open repositories')}
                  tabindex="-1"
                  @keydown=${this.handleDropKeydown}
                >
                  ${this.openRepositories.map((repo, i) => this.renderDropRow(repo, i))}
                  <div class="drop-sep"></div>
                  <button
                    class="drop-action"
                    @click=${() => {
                      this.dropOpen = false;
                      this.dispatchEvent(
                        new CustomEvent('open-repo', { bubbles: true, composed: true }),
                      );
                    }}
                  >
                    ${msg('Open Repository…')}
                  </button>
                  <button
                    class="drop-action"
                    @click=${() => {
                      this.dropOpen = false;
                      this.handleCloneRepo();
                    }}
                  >
                    ${msg('Clone Repository…')}
                  </button>
                  <button
                    class="drop-action"
                    @click=${() => {
                      this.dropOpen = false;
                      this.handleInitRepo();
                    }}
                  >
                    ${msg('New Repository…')}
                  </button>
                  <div class="drop-sep"></div>
                  <button
                    class="drop-action"
                    ?disabled=${this.openRepositories.length < 2}
                    @click=${this.handleCloseOthers}
                  >
                    ${msg('Close Others')}
                  </button>
                  <button
                    class="drop-action"
                    ?disabled=${this.activeIndex >= this.openRepositories.length - 1}
                    @click=${this.handleCloseTabsToRight}
                  >
                    ${msg('Close Tabs to the Right')}
                  </button>
                  <button
                    class="drop-action"
                    ?disabled=${this.openRepositories.length === 0}
                    @click=${this.handleCloseAll}
                  >
                    ${msg('Close All')}
                  </button>
                </div>
              `
            : nothing}
        </div>

      </div>

      <ui-clone-dialog></ui-clone-dialog>
      <ui-init-dialog></ui-init-dialog>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ui-toolbar': UiToolbar;
  }
}