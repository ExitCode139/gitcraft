import { LitElement, html, css, nothing } from 'lit';
import { customElement, state, query } from 'lit/decorators.js';
import { localized, msg, str } from '@lit/localize';
import { getLocale } from '../../i18n/index.ts';
import { sharedStyles } from '../../styles/shared-styles.ts';
import { repositoryStore, uiStore, type OpenRepository } from '../../stores/index.ts';
import {
  dialogStore,
  dialogs,
  type ConflictDialogContext,
} from '../../stores/dialog.store.ts';
import { registerDefaultShortcuts, keyboardService } from '../../services/keyboard.service.ts';
import {
  MENU_ACTION_EVENT,
  resolveMenuAction,
  shouldSuppressMenuAction,
  startAcceleratorWatch,
  type MenuShellHandlers,
} from '../../services/app-menu.service.ts';
import { loggers } from '../../utils/logger.ts';
import { isMacOS } from '../../utils/platform.ts';
import {
  loadNumber,
  saveNumber,
  loadBoolean,
  saveBoolean,
  saveString,
} from '../../utils/panel-persistence.ts';
import { sweepRepoScopedDialogs } from '../../utils/repo-scoped-dialogs.ts';
import { startDividerDrag, endDividerDrag } from '../../utils/divider-drag.ts';
import * as watcherService from '../../services/watcher.service.ts';
import { composeMarker, getBuildInfo } from '../build-info.ts';

const log = loggers.app;

/**
 * Repository states that have a working abort command.
 *
 * The operation banner's Abort button and handleAbortOperation BOTH read this,
 * so the UI can never offer an abort the handler will refuse. The banner used
 * to render for every non-clean state, which made Abort a permanent dead end
 * during a bisect or an in-progress mailbox apply — those have no abort command
 * here (a bisect exits via the bisect dialog's Reset).
 *
 * Typed as RepositoryState so a typo or a renamed state is a compile error.
 */
const ABORTABLE_STATES: readonly RepositoryState[] = [
  'cherrypick',
  'merge',
  'rebase',
  'rebase-interactive',
  'rebase-merge',
  'revert',
];

/**
 * Repository states that have a working skip command.
 *
 * The banner's Skip button and handleSkipOperation BOTH read this, so the UI can
 * never offer a skip the handler will refuse. Rebase is intentionally absent:
 * `skip_rebase_commit` exists in the backend but is not wired to this control,
 * and listing it here without a switch arm would render a dead button.
 */
const SKIPPABLE_STATES: readonly RepositoryState[] = ['cherrypick', 'revert'];

/**
 * P3-d R1: the rebase states that carry the "Manage Todo" banner button —
 * the same set the banner's "Rebase in progress" text keys on. The dialog's
 * openInProgress() refuses a conflict-paused rebase itself (it reads
 * get_rebase_state), so the button needs no conflict condition here.
 */
const REBASE_STATES: readonly RepositoryState[] = ['rebase', 'rebase-interactive', 'rebase-merge'];

/**
 * The palette query that turns the command palette into a branch switcher.
 *
 * Matches the label ui-command-palette gives every branch entry
 * ("Switch to <branch>"), so a prefix match puts them all above every other
 * command. Kept as ONE source so the two cannot drift silently.
 *
 * A function, not a module-level const: the label goes through msg(), and a
 * module-evaluated msg() result would freeze in the startup locale after a
 * language switch.
 */
const SWITCH_BRANCH_PALETTE_QUERY = (): string => msg('Switch to ');

/**
 * How a repository state reads in user-facing prose.
 *
 * The stored state is git's own token, so the raw value produces "Skipped
 * cherrypick" / "Abort cherrypick?" — wording that appears nowhere else in the
 * app. The banner beside these controls already says "Cherry-pick in progress",
 * and the conflict dialog's own Skip/Abort toasts say "cherry-pick"; this keeps
 * the banner's confirms and toasts consistent with both.
 */
function operationLabel(state: RepositoryState): string {
  return state === 'cherrypick' ? 'cherry-pick' : state;
}
import './ui-menubar.ts';
import './ui-toolbar.ts';
import './ui-statusbar.ts';
import '../welcome/ui-welcome.ts';
// Tower rewrite Task 4: the center host is the Tower commit list now. The
// canvas module still loads until Task 5 deletes it (evictGraphCache lives
// there and the repo-close path keeps calling it).
import '../center/ui-commit-list.ts';
import '../center/ui-commit-detail.ts';
import '../right/ui-diff-view.ts';
import type { UiDiffView } from '../right/ui-diff-view.ts';
import '../right/ui-right-pane.ts';
import '../right/ui-blame-view.ts';
import '../panels/ui-output-panel.ts';
import '../panels/ui-output-bar.ts';
import '../panels/ui-terminal-panel.ts';
import type { UiTerminalPanel } from '../panels/ui-terminal-panel.ts';
import '../panels/ui-analytics-panel.ts';
// S5b Task 8 bugfix lesson (still live): if this import is missing, the
// working-copy center pane's tag renders but never upgrades (no module
// side-effect imports it), the pane is an empty unknown element, and the
// shell's stage-all dispatcher finds no stageAll to call.
import '../center/ui-working-copy.ts';
import '../dialogs/ui-commit-panel.ts';
import '../dialogs/ui-mcp-consent-dialog.ts';
// Tower rewrite Task 8: gn-left-panel is gone — the prototype sidebar hosts
// the branch/tag lists under src/ui/sidebar/ and registers itself here.
import '../sidebar/ui-sidebar.ts';
import '../../ui/sidebar/ui-stash-list.ts';
// ui-tag-list: no longer imported here — since the Tower-layout G3 tags-pane
// retirement the left panel imports and hosts it (its Tags tree child).
import '../../ui/sidebar/ui-pr-list.ts';
// P3-c: the PR detail drill-down target of the list's pr-detail-request.
import '../../ui/center/ui-pr-detail.ts';
// §12 wrap-up: the Branches Review center mode's comparison surface.
import '../center/ui-branches-review.ts';
import '../center/ui-forks.ts';
import '../dialogs/ui-settings-dialog.ts';
import '../common/ui-modal.ts';
import '../dialogs/ui-conflict-resolution-dialog.ts';
import type { GitflowFinishContext } from '../dialogs/ui-conflict-resolution-dialog.ts';
import '../dialogs/ui-command-palette.ts';
import '../dialogs/ui-reflog-dialog.ts';
import '../dialogs/ui-start-agent-dialog.ts';
import '../dialogs/ui-change-feed-dialog.ts';
import '../dialogs/ui-agent-sessions-dialog.ts';
import '../dialogs/ui-checkpoints-dialog.ts';
import '../dialogs/ui-commit-composer-dialog.ts';
import '../dialogs/ui-describe-dialog.ts';
import '../dialogs/ui-compare-branches-dialog.ts';
import '../dialogs/ui-search-dialog.ts';
import '../dialogs/ui-keyboard-shortcuts-dialog.ts';
import '../dialogs/ui-remote-dialog.ts';
import '../dialogs/ui-changelog-dialog.ts';
import '../dialogs/ui-clean-dialog.ts';
import '../dialogs/ui-export-import-dialog.ts';
import '../dialogs/ui-bisect-dialog.ts';
import '../dialogs/ui-submodule-dialog.ts';
import '../dialogs/ui-worktree-dialog.ts';
import '../dialogs/ui-lfs-dialog.ts';
import '../dialogs/ui-gpg-dialog.ts';
import '../dialogs/ui-ssh-dialog.ts';
import '../dialogs/ui-config-dialog.ts';
import '../dialogs/ui-gitignore-dialog.ts';
import '../dialogs/ui-credentials-dialog.ts';
import '../dialogs/ui-github-dialog.ts';
import '../dialogs/ui-gitlab-dialog.ts';
import '../dialogs/ui-oidc-dialog.ts';
import '../dialogs/ui-bitbucket-dialog.ts';
import '../dialogs/ui-azure-devops-dialog.ts';
import '../dialogs/ui-profile-manager-dialog.ts';
import '../dialogs/ui-migration-dialog.ts';
import '../dialogs/ui-workspace-manager-dialog.ts';
import '../common/ui-modal.ts';
import '../dialogs/ui-scan-repositories-dialog.ts';
import '../dialogs/ui-init-dialog.ts';
import '../dialogs/ui-hooks-dialog.ts';
import '../dialogs/ui-jira-dialog.ts';
import '../dialogs/ui-create-tag-dialog.ts';
import '../dialogs/ui-create-branch-dialog.ts';
import '../dialogs/ui-cherry-pick-dialog.ts';
import '../dialogs/ui-interactive-rebase-dialog.ts';
import '../dialogs/ui-repository-health-dialog.ts';
import '../right/ui-file-history.ts';
import '../common/ui-toast.ts';
import '../common/ui-progress-indicator.ts';
import { progressService } from '../../services/progress.service.ts';
import type { ProgressOperation } from '../common/ui-progress-indicator.ts';
import type { CommitSelectedEvent } from '../center/ui-commit-list.ts';
import { evictGraphCache } from '../../graph/graph-cache.ts';
import type { UiCommitList } from '../center/ui-commit-list.ts';
import type { UiStashList } from '../sidebar/ui-stash-list.ts';
import type { UiCreateTagDialog } from '../dialogs/ui-create-tag-dialog.ts';
import type { UiCreateBranchDialog } from '../dialogs/ui-create-branch-dialog.ts';
import type { UiCherryPickDialog } from '../dialogs/ui-cherry-pick-dialog.ts';
import type { UiInteractiveRebaseDialog } from '../dialogs/ui-interactive-rebase-dialog.ts';
import type { UiProfileManagerDialog } from '../dialogs/ui-profile-manager-dialog.ts';
import type { UiReflogDialog } from '../dialogs/ui-reflog-dialog.ts';
import type { UiDescribeDialog } from '../dialogs/ui-describe-dialog.ts';
import type { UiCompareBranchesDialog } from '../dialogs/ui-compare-branches-dialog.ts';
import type { UiGitHubDialog } from '../dialogs/ui-github-dialog.ts';
import type { UiGitLabDialog } from '../dialogs/ui-gitlab-dialog.ts';
import type { UiBitbucketDialog } from '../dialogs/ui-bitbucket-dialog.ts';
import type { UiAzureDevOpsDialog } from '../dialogs/ui-azure-devops-dialog.ts';
import type { PullRequestProviderId, SidebarPullRequest } from '../../services/pull-request.service.ts';
import type { SearchDialogMode } from '../dialogs/ui-search-dialog.ts';
import type { UiCleanDialog } from '../dialogs/ui-clean-dialog.ts';
import type { UiExportImportDialog } from '../dialogs/ui-export-import-dialog.ts';
import type { UiRemoteDialog } from '../dialogs/ui-remote-dialog.ts';
import type { UiRepositoryHealthDialog } from '../dialogs/ui-repository-health-dialog.ts';
import type { UiChangelogDialog } from '../dialogs/ui-changelog-dialog.ts';
import type { IntegrationOpenContext, IntegrationType } from '../../types/integration-accounts.types.ts';
import type { Commit, RefInfo, StatusEntry, Tag, Branch, RepositoryState, Stash } from '../../types/git.types.ts';
// The commit-graph search filter. It used to live in gn-search-bar, whose
// filter UI the prototype's plain search box replaces; the shape itself is
// still what gn-graph-canvas reads, so it stays — defined here now.
export interface SearchFilter {
  query: string;
  author: string;
  dateFrom: string;
  dateTo: string;
  filePath: string;
  branch: string;
}
import type { PaletteCommand } from '../dialogs/ui-command-palette.ts';
import { buildPaletteCommands, type PaletteCommandHost } from '../../palette-commands.ts';
import { checkPushGuardrail } from '../../services/push-guardrail.service.ts';
import { stackStep } from '../../utils/stack-navigation.ts';
import * as gitService from '../../services/git.service.ts';
import * as updateService from '../../services/update.service.ts';
import * as unifiedProfileService from '../../services/unified-profile.service.ts';
import { settingsStore } from '../../stores/settings.store.ts';
import { workspaceStore } from '../../stores/workspace.store.ts';
import * as workspaceService from '../../services/workspace.service.ts';
import { listenToEvent, safeUnlisten } from '../../services/tauri-api.ts';
import { installNativeMenuSync } from '../../services/native-menu-sync.service.ts';
import { invalidateRepositoryCache } from '../../services/cache.service.ts';
import {
  startGitCommandLogging,
  stopGitCommandLogging,
} from '../../services/git-output.service.ts';
import { showToast, notifyWarning } from '../../services/notification.service.ts';
import { emitSecuritySettings } from '../../services/security-sync.service.ts';
import { showErrorWithSuggestion } from '../../services/error-suggestion.service.ts';
import { runFetch, runPull, runPush } from '../../services/remote-operations.service.ts';
import { showConfirm, showMessage, showPrompt, openRepositoryDialog } from '../../services/dialog.service.ts';
import {
  confirmGarbageCollection,
  confirmPrune,
  summariseFsck,
  tryAcquireMaintenance,
  tryAcquireMaintenanceReadOnly,
  releaseMaintenance,
  isMaintenanceBlocked,
} from '../../utils/maintenance-confirms.ts';
import {
  tryAcquireRefOp,
  releaseRefOp,
  isRefOpRunning,
  subscribeRefOps,
  warnRepositoryBusy,
  tryAcquirePush,
  releasePush,
  pushTagKey,
} from '../../utils/ref-lock.ts';
import { searchIndexService } from '../../services/search-index.service.ts';
import { initOAuthListener } from '../../services/oauth.service.ts';
import { emit, type UnlistenFn } from '@tauri-apps/api/event';
import {
  startRepositoryDropListener,
  REPOSITORY_SCAN_OFFER_EVENT,
  REPOSITORY_SCAN_RESOLVED_EVENT,
} from '../../services/window-drop.service.ts';

/**
 * S5a: the center pane's modes (branches-review added in the §12 wrap-up).
 * The left panel's navigation tree announces one of these via `mode-change`;
 * anything else (corrupt storage, stale build, the retired 'tags' mode) is
 * rejected by `CENTER_MODE_SET` rather than stranding the user.
 *
 * Tower layout (G3): 'tags' retired as a center mode — the tag list lives in
 * the sidebar's Tags tree child, and selecting a tag filters the history
 * list (activeRefFilter) instead of switching panes.
 */
const CENTER_MODES = ['graph', 'working-copy', 'stashes', 'pull-requests', 'branches-review', 'forks'] as const;
type CenterMode = (typeof CENTER_MODES)[number];
const CENTER_MODE_SET: ReadonlySet<string> = new Set<string>(CENTER_MODES);

/** Tower rewrite Task 4: one nav-stack entry (see navStates below). */
interface NavSnapshot {
  mode: CenterMode;
  openCommitOid: string | null;
  refFilter: { refType: 'localBranch' | 'remoteBranch' | 'tag'; name: string; oid: string } | null;
}

/**
 * Detail-dock width geometry.
 *
 * The drag ceiling used to be a fixed 640px. On a maximized 1920px+ screen
 * that left the center column a wall of whitespace the dock could never eat
 * into ("the right pane can't be dragged wider"), while the dock itself
 * stayed too narrow for comfortable commit-detail reading. The drag cap is
 * now window-proportional (see dockWidthCap); this persistence ceiling only
 * guards against garbage values, so it sits at a generous fixed bound.
 *
 * The bound MUST stay above the widest drag any real window can produce, or
 * a legitimate stored width is discarded on the next launch and the dock
 * reopens at its default (the bug this value used to cause: 1600 sat below
 * the ~1860 cap of a 2560px window, so every wide-screen drag was lost).
 * The widest consumer display is 8K (7680px): its cap is 7680 − 200 (left
 * floor) − 420 (center reserve) = 7060. 8192 clears that with headroom
 * while still rejecting garbage probes like 9999; a stored width beyond the
 * CURRENT window is not garbage — the dock's flex-shrink yields it down to
 * its 240px floor (see .main-content > ui-right-pane).
 */
const MAX_DETAIL_DOCK_WIDTH = 8192;

/**
 * Fresh-install dock width: large monitors (>=1800px) get a wider dock so
 * commit details are readable without dragging; smaller windows keep the
 * historical 360. Only affects users with NO stored width — anyone who has
 * dragged the divider keeps their choice.
 */
function defaultDetailDockWidth(): number {
  return window.innerWidth >= 1800 ? 480 : 360;
}

/**
 * macOS vibrancy (macos-support Task 9, design §4.6) — macOS-only by
 * construction: included only when isMacOS() is true, so Windows and Linux
 * render exactly the styles above and nothing else.
 *
 * The window is transparent (tauri.macos.conf.json) and carries a
 * whole-window NSVisualEffectView (Sidebar material, applied in lib.rs
 * setup). These rules open the sidebar column so the blur shows through, and
 * re-anchor every other region on the same opaque background the :host rule
 * above provides on other platforms — the design keeps center/right opaque
 * for readability.
 *
 * Why not macos.css: it is a light-DOM sheet and cannot reach inside this
 * component's shadow root (the reach note at the top of that file says the
 * same). Two levers work from here:
 *  - `:host { background: transparent }` — later in the styles array than the
 *    opaque :host rule above, same specificity, so it wins on macOS.
 *  - `.left-panel { --bg-sidebar: transparent }` — ui-sidebar's own :host
 *    rule paints `var(--bg-sidebar)`; overriding the custom property ON
 *    .left-panel inherits into ui-sidebar and turns it transparent WITHOUT
 *    touching --bg-sidebar globally (the diff/blame/image-diff views consume
 *    the same token and must stay opaque — they are not under .left-panel).
 * The rgba wash itself (--gn-sidebar-vibrancy-wash) is defined per theme in
 * macos.css, which CAN set it on :root and have it inherit in here.
 */
const macosVibrancyStyles = isMacOS()
  ? css`
      :host {
        background: transparent;
      }

      .left-panel {
        /* See the note above: inherits into ui-sidebar, making its own
           :host background transparent so the wash below is what tints the
           blur. The panel's border-right (from the rule above) still draws
           the seam. */
        --bg-sidebar: transparent;
        background: var(--gn-sidebar-vibrancy-wash);
      }

      /* Center column: the graph area already paints --color-bg-primary;
         this covers the non-graph modes (working-copy / stashes /
         pull-requests), whose panes do not paint their own backdrop. */
      .center-panel {
        background: var(--color-bg-primary);
      }

      /* Bottom strips and overlay panels: their children paint their own
         headers/bodies, but the containers themselves were transparent and
         relied on the opaque :host background. */
      .output-panel-container,
      .terminal-panel-container,
      .analytics-overlay-container,
      .commit-panel-container {
        background: var(--color-bg-primary);
      }

      /* Divider strips (4px): same story — they used to show the :host
         background; keep them opaque so vibrancy never leaks between panes.
         (The :hover rules above still win on hover: higher specificity.) */
      .resize-handle-h,
      .resize-handle-v {
        background: var(--color-bg-primary);
      }
    `
  : css``;

/**
 * Main application shell component
 * Provides the top-level layout and routing
 */
@customElement('ui-shell')
// Only the Settings modal's own title is localised here so far — but the shell
// still has to re-render on a locale change, or that title would go stale while
// the dialog inside it switches language.
@localized()
export class AppShell extends LitElement {
  static styles = [
    sharedStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        height: 100vh;
        width: 100vw;
        overflow: hidden;
        background: var(--color-bg-primary);
        color: var(--color-text-primary);
      }

      .skip-link {
        position: absolute;
        top: -100%;
        left: 16px;
        z-index: 10000;
        padding: 8px 16px;
        background: var(--color-accent);
        color: white;
        text-decoration: none;
        border-radius: 0 0 6px 6px;
        font-size: 14px;
      }

      /* Top level, NOT nested in .skip-link. The rule above was left unclosed,
         so under CSS nesting — which the WebView2 and WKWebView engines Tauri
         uses both support — these compiled to a descendant selector under
         .skip-link and matched nothing: the bar is a SIBLING of the skip link,
         not a descendant. The global progress indicator was invisible for
         every long-running operation, and the skip link lost its own colours
         to boot, since its declarations were stranded after the keyframes. */
      .global-loading-bar {
        position: fixed;
        top: 0;
        left: 0;
        right: 0;
        height: 3px;
        z-index: 9999;
        overflow: hidden;
        background: var(--color-bg-tertiary);
      }

      .global-loading-bar::after {
        content: '';
        display: block;
        height: 100%;
        width: 40%;
        background: var(--color-primary);
        animation: loading-slide 1.2s ease-in-out infinite;
      }

      @keyframes loading-slide {
        0% { transform: translateX(-100%); }
        50% { transform: translateX(150%); }
        100% { transform: translateX(350%); }
      }

      /* Drop affordance for the REPOSITORY-OPEN window.
         The OS drop is accepted in both states — dropping a folder with a repo
         open opens it in a new tab — but only ui-welcome had an overlay, so the
         same drag looked accepted on one screen and ignored on the other. Same
         wording and same dashed frame as ui-welcome's copy; it cannot be shared
         as one element because that one lives inside the welcome component's
         shadow root. Fixed rather than absolute: the shell is a flex column and
         the overlay must cover the whole window, toolbar included. */
      .window-drop-overlay {
        position: fixed;
        inset: var(--spacing-md);
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: var(--spacing-sm);
        border: 2px dashed var(--color-primary);
        border-radius: var(--radius-lg);
        background: var(--color-bg-primary);
        color: var(--color-text-primary);
        z-index: 9998;
        /* The OS owns the drag; the overlay must never swallow a pointer. */
        pointer-events: none;
      }

      .window-drop-overlay svg {
        width: 48px;
        height: 48px;
        color: var(--color-primary);
      }

      .window-drop-overlay-title {
        font-size: var(--font-size-lg);
        font-weight: var(--font-weight-medium);
      }

      .window-drop-overlay-hint {
        font-size: var(--font-size-sm);
        color: var(--color-text-secondary);
        max-width: 380px;
        text-align: center;
      }

      /* The shared reduced-motion rules clamp every animation to one 0.01ms
         iteration, which would park this bar at its final keyframe — 350% to
         the right, i.e. completely off-screen — and the app would look idle
         during long operations. Paint a static full-width bar instead so the
         "busy" state is still visible without motion. */
      @media (prefers-reduced-motion: reduce) {
        .global-loading-bar::after {
          width: 100%;
          transform: none;
        }
      }

      .skip-link:focus {
        top: 0;
      }

      .main-content {
        display: flex;
        flex: 1;
        overflow: hidden;
      }

      .left-panel {
        display: flex;
        flex-direction: column;
        background: var(--color-bg-secondary);
        border-right: 1px solid var(--color-border);
        overflow: hidden;
        /* The left panel is the only .main-content column without a floor
           (center: 400px, dock: 240px), so when stored widths captured on a
           large screen overflow a smaller window (un-maximized 343 + 1858 in
           a 1280px window), flex-shrink squashed THIS column — measured
           136px, far below the 200px drag floor, truncating branch/tag text
           (e2e panel-layout.spec.ts). The 200px floor matches the drag
           minimum, so no column ever renders narrower than a width the user
           could deliberately choose; overflow lands on the dock's 240px
           floor first. */
        min-width: 200px;
      }

      /* Hidden, NOT unmounted. The panel owns the interactive-rebase,
         branch-cleanup and create-branch dialogs; removing it from the
         template tore down an in-progress rebase plan on Ctrl+B, and worse,
         detached the subtree mid-execute, so the open-conflict-dialog event
         it raises on REBASE_CONFLICT never reached app-shell's listener and
         the repo was left mid-rebase with no conflict dialog. Keeping it
         mounted also means ui-branch-list's window listeners stay registered. */
      .left-panel.hidden,
      .resize-handle-h.hidden {
        display: none;
      }

      .center-panel {
        flex: 1;
        display: flex;
        flex-direction: column;
        overflow: hidden;
        min-width: 400px;
        position: relative;
      }

      /* Non-graph modes (working-copy / stashes / pull-requests): Tower-style
         split. The commit column keeps its content width and the detail dock
         (third column) absorbs extra window width. With the plain flex:1
         above, a wide window handed every extra pixel to the commit column
         and turned it into a wall of whitespace, while the reference app
         (Tower) expands only the third column. Graph mode keeps flex:1 — the
         graph canvas wants the width. */
      .center-panel.center-hidden-graph {
        flex: 0 1 auto;
      }

      /* The dock is the growth column in non-graph modes; its inline stored
         width stays the preferred base and the 240px floor above still wins
         under horizontal pressure. Higher specificity than the
         .main-content > ui-right-pane rule, which keeps flex-shrink: 1. */
      .center-panel.center-hidden-graph ~ ui-right-pane {
        flex-grow: 1;
      }



      /* S4b-1/S5a: non-graph modes hide the graph pane — display:none, never
         unmounted (same guardrail as the right pane's own visibility:
         listeners and state survive). The right pane left this rule with the
         Tower Focus layout: it is a sibling of .center-panel, visible in
         every mode, and gates its own visibility inline. working-copy
         additionally carries its legacy .center-wc class (S4b-1 compat). */
      .center-panel.center-hidden-graph .graph-area {
        display: none;
      }

      /* Tower Focus: the detail dock is a full-height right column (a sibling
         of .center-panel inside .main-content); flex stretch gives it the
         full height, its inline style gives width + visibility. It may shrink
         under horizontal pressure (a too-narrow window) so its right edge is
         never clipped — yielding stops at the 240px floor, mirroring the left
         panel's behavior. border-top: 0 kills the under-graph era's :host
         border (the outer rule outranks the component's :host specificity);
         the toolbar's border-bottom already draws the seam. */
      .main-content > ui-right-pane {
        flex-shrink: 1;
        min-width: 240px;
        border-top: 0;
        border-left: 1px solid var(--color-border);
        overflow: hidden;
      }

      /* S5a: full-pane hosts for the stashes / pull-requests modes. */
      .center-mode-pane {
        flex: 1;
        min-height: 0;
        display: flex;
        flex-direction: column;
        overflow-y: auto;
      }

      .output-panel-container {
        /* Height comes from the inline binding (gn-output-panel-height,
           draggable via the .resize-handle-v above it). */
        flex-shrink: 0;
        border-top: 1px solid var(--color-border);
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }

      .terminal-panel-container {
        height: 280px;
        flex-shrink: 0;
        border-top: 1px solid var(--color-border);
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }

      .terminal-panel-container ui-terminal-panel {
        flex: 1;
        min-height: 0;
      }

      /* S5b: repository statistics behind the 'analytics' dialog — a fixed
         strip styled after the terminal panel container; the panel scrolls
         inside it. Mounted only while the dialog is open. */
      .analytics-overlay-container {
        height: 360px;
        flex-shrink: 0;
        border-top: 1px solid var(--color-border);
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }

      .analytics-overlay-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--spacing-sm);
        padding: var(--spacing-xs) var(--spacing-md);
        border-bottom: 1px solid var(--color-border);
        flex-shrink: 0;
      }

      .analytics-overlay-title {
        font-size: var(--font-size-sm);
        font-weight: 600;
        color: var(--color-text-primary);
      }

      .analytics-overlay-close {
        background: none;
        border: none;
        padding: 2px 6px;
        cursor: pointer;
        color: var(--color-text-secondary);
        font-size: 14px;
        line-height: 1;
        border-radius: 4px;
      }

      .analytics-overlay-close:hover {
        opacity: 0.7;
      }

      .analytics-overlay-container ui-analytics-panel {
        flex: 1;
        min-height: 0;
      }

      /* S5b: the commit composer behind the 'commitPanel' dialog — same strip
         pattern as the analytics overlay, a little taller because the message
         area, staged row and AI controls stack inside it. */
      .commit-panel-container {
        height: 420px;
        flex-shrink: 0;
        border-top: 1px solid var(--color-border);
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }

      .commit-panel-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--spacing-sm);
        padding: var(--spacing-xs) var(--spacing-md);
        border-bottom: 1px solid var(--color-border);
        flex-shrink: 0;
      }

      .commit-panel-title {
        font-size: var(--font-size-sm);
        font-weight: 600;
        color: var(--color-text-primary);
      }

      .commit-panel-close {
        background: none;
        border: none;
        padding: 2px 6px;
        cursor: pointer;
        color: var(--color-text-secondary);
        font-size: 14px;
        line-height: 1;
        border-radius: 4px;
      }

      .commit-panel-close:hover {
        opacity: 0.7;
      }

      .commit-panel-container ui-commit-panel {
        flex: 1;
        min-height: 0;
      }

      .output-panel-container ui-output-panel {
        flex: 1;
        min-height: 0;
        display: flex;
        flex-direction: column;
      }

      .graph-area {
        flex: 1;
        overflow: hidden;
        background: var(--color-bg-primary);
        /* Tower layout (G3): the ref-filter chip stacks above the canvas;
           Task 4's commit-detail view shares this flex column. */
        display: flex;
        flex-direction: column;
      }

      .graph-area > ui-commit-list {
        flex: 1;
        min-height: 0;
      }

      /* Tower layout (G4): the drill-down fills the same flex column the
         canvas occupied while it was open. */
      .graph-area > gn-commit-detail-view {
        flex: 1;
        min-height: 0;
      }

      .ref-filter-chip {
        display: flex;
        align-items: center;
        gap: var(--spacing-xs);
        padding: 2px var(--spacing-sm);
        margin: var(--spacing-xs) var(--spacing-sm) 0;
        align-self: flex-start;
        background: var(--color-bg-secondary);
        border: 1px solid var(--color-border);
        border-radius: 999px;
        color: var(--color-text-secondary);
        font-size: var(--font-size-sm);
        line-height: 1.4;
      }

      .ref-filter-chip-clear {
        border: none;
        background: none;
        color: inherit;
        cursor: pointer;
        font-size: var(--font-size-sm);
        line-height: 1;
        padding: 0 2px;
        border-radius: 50%;
      }

      .ref-filter-chip-clear:hover {
        color: var(--color-text-primary);
        background: var(--color-bg-hover, rgba(255, 255, 255, 0.08));
      }

      .operation-banner {
        display: flex;
        align-items: center;
        gap: var(--spacing-sm);
        padding: var(--spacing-xs) var(--spacing-md);
        background: var(--color-warning-bg, #3d3000);
        border-bottom: 1px solid var(--color-warning-border, #665200);
        color: var(--color-warning-text, #ffd700);
        font-size: var(--font-size-sm);
      }

      .operation-banner.cherrypick {
        background: var(--color-info-bg, #002d4d);
        border-color: var(--color-info-border, #004d80);
        color: var(--color-info-text, #66b3ff);
      }

      .operation-banner.merge {
        background: var(--color-success-bg, #0d3d0d);
        border-color: var(--color-success-border, #1a661a);
        color: var(--color-success-text, #66ff66);
      }

      .operation-banner.rebase,
      .operation-banner.rebase-interactive,
      .operation-banner.rebase-merge {
        background: var(--color-warning-bg, #3d3000);
        border-color: var(--color-warning-border, #665200);
        color: var(--color-warning-text, #ffd700);
      }

      .operation-banner.revert {
        background: var(--color-error-bg, #3d0d0d);
        border-color: var(--color-error-border, #661a1a);
        color: var(--color-error-text, #ff6666);
      }

      .operation-icon {
        display: flex;
        align-items: center;
      }

      .operation-text {
        flex: 1;
        font-weight: var(--font-weight-medium);
      }

      .operation-btn {
        padding: var(--spacing-xxs) var(--spacing-sm);
        border: 1px solid currentColor;
        border-radius: var(--radius-sm);
        background: transparent;
        color: inherit;
        font-size: var(--font-size-xs);
        cursor: pointer;
        transition: background-color 0.15s;
      }

      .operation-btn:hover {
        background: rgba(255, 255, 255, 0.1);
      }

      .operation-btn-primary {
        background: rgba(255, 255, 255, 0.15);
        border-color: rgba(255, 255, 255, 0.3);
      }

      .operation-btn-primary:hover {
        background: rgba(255, 255, 255, 0.25);
      }

      .operation-abort-btn {
        padding: var(--spacing-xxs) var(--spacing-sm);
        border: 1px solid currentColor;
        border-radius: var(--radius-sm);
        background: transparent;
        color: inherit;
        font-size: var(--font-size-xs);
        cursor: pointer;
        transition: background-color 0.15s;
      }

      .operation-abort-btn:hover {
        background: rgba(255, 255, 255, 0.1);
      }

      .operation-banner-actions {
        display: flex;
        gap: var(--spacing-xs);
      }

      .resize-handle-h {
        width: 4px;
        cursor: col-resize;
        background: transparent;
        transition: background-color 0.15s ease;
        flex-shrink: 0;
        z-index: 10;
      }

      .resize-handle-h:hover,
      .resize-handle-h.dragging {
        background: var(--color-primary);
      }

      /* Vertical divider above the output panel (P1-S1 Task 5; it used to sit
         above the detail dock, which moved out to the right column in the
         Tower Focus layout). */
      .resize-handle-v {
        height: 4px;
        cursor: row-resize;
        background: transparent;
        transition: background-color 0.15s ease;
        flex-shrink: 0;
        z-index: 10;
      }

      .resize-handle-v:hover,
      .resize-handle-v.dragging {
        background: var(--color-primary);
      }

      ui-welcome {
        flex: 1;
      }

      :host(.resizing) {
        user-select: none;
      }

      :host(.resizing-h) * {
        cursor: col-resize !important;
      }

      /* Vertical drags (output panel, commit-details header) show a row
         cursor — they used to inherit the col-resize one with the rest. */
      :host(.resizing-v) * {
        cursor: row-resize !important;
      }
    `,
    // macOS vibrancy (Task 9): empty off macOS, opens the sidebar column on
    // macOS — see the constant's note for why this cannot live in macos.css.
    macosVibrancyStyles,
  ];

  @state() activeRepository: OpenRepository | null = null;
  @state() selectedCommit: Commit | null = null;
  @state() private selectedCommitRefs: RefInfo[] = [];
  /**
   * Every commit in the graph's current selection (Ctrl/Shift+click), primary
   * included. The graph has always shipped this list on `commit-selected`;
   * dropping it meant a user could select eight commits and find no record of
   * more than one. Write-only since the graph context menus were retired —
   * `handleCommitSelected` still records it on every selection change.
   */
  @state() private selectedCommits: Commit[] = [];

  // Diff view state. Whether the pane is up lives in the dialog store
  // (`dialogs.isOpen('diff')`); these payload fields stay here because they are
  // re-derived from every status refresh, not fixed at open time.
  @state() private diffFile: StatusEntry | null = null;
  @state() private diffCommitFile: { commitOid: string; filePath: string } | null = null;
  @state() private diffFilePartiallyStaged = false;
  @state() private worktreeDialogInitialBranch = '';

  // Blame view state. Open-ness lives in the dialog store, as for the diff.
  @state() private blameFile: string | null = null;
  @state() private blameCommitOid: string | null = null;

  // Progress operations
  @state() private progressOperations: ProgressOperation[] = [];
  private progressUnsubscribe?: () => void;

  /** True while an abort is in flight — blocks a double-click firing two. */
  @state() private abortInProgress = false;
  @state() private skipInProgress = false;

  // Search/filter
  @state() private searchFilter: SearchFilter | null = null;

  // Conflict resolution dialog. Its open flag AND its snapshotted inputs live
  // in the dialog store as the `conflict` dialog's context — see
  // ConflictDialogContext there for why they are snapshotted rather than
  // live-bound to the loose staging fields below.
  @state() private conflictOperationType: 'merge' | 'rebase' | 'cherry-pick' | 'revert' | 'stash' = 'merge';
  // Stash-completion semantics for the conflict dialog (which entry to drop and
  // whether to drop it at all — pop drops, plain apply keeps).
  @state() private conflictStashIndex = 0;
  /** The auto-stash's oid, when the operation reported one. Preferred over the index. */
  @state() private conflictStashOid: string | null = null;
  @state() private conflictDropStashOnComplete = true;
  // Whether a conflicted merge should complete as a squash (single-parent) commit.
  @state() private conflictSquashMerge = false;
  // When a git-flow finish conflicts, the finish context so the dialog can COMPLETE
  // the finish (tag / merge develop / delete branch) after the conflict is resolved.
  @state() private conflictGitflowFinish: GitflowFinishContext | null = null;
  // The file the user clicked to enter the conflict flow — the dialog opens
  // preselected on it instead of always starting at the first conflict.
  @state() private conflictInitialFilePath: string | null = null;
  // False when 'stash' was only inferred from a clean repo state — the dialog
  // must not promise the changes are safe in a stash that may not exist.
  @state() private conflictStashSourceCertain = true;

  // Command palette
  @state() private paletteBranches: Branch[] = [];
  @state() private paletteTrackedFiles: string[] = [];
  private commandPaletteRepositoryPath: string | null = null;
  private commandPaletteRequestId = 0;
  /**
   * Text the palette's search box opens with. Empty for every entry point but
   * the native menu's "Switch Branch…", which opens the palette already
   * filtered to the branch entries rather than the full command list.
   */
  @state() private commandPaletteQuery = '';

  /**
   * Mirror of the graph canvas's loaded commits / tag tips, for the command
   * palette and the export-import dialog.
   *
   * These used to be pulled straight from the canvas inside render()
   * (`.commits=${this.commitList?.getLoadedCommits() ?? []}`), which copied
   * up to a full page of commits and walked the whole ref map on EVERY
   * re-render of this component — and produced a fresh array identity each
   * time, so both consumers rebuilt their lists even while closed. The canvas
   * now announces changes with `graph-commits-changed` and this mirror is
   * refreshed from that (plus once more when the palette opens, so the
   * palette can never show a stale list).
   *
   * `graphPaletteRepositoryPath` is captured in the SAME update as the two
   * lists: the export dialog compares it against its own repositoryPath to
   * decide whether the lists belong to the repo it is showing, so the three
   * must never be sampled at different moments.
   */
  @state() private graphPaletteCommits: Commit[] = [];
  @state() private graphPaletteTags: Array<{ name: string; oid: string }> = [];
  @state() private graphPaletteRepositoryPath = '';

  /**
   * Memoised palette command list. Every entry's action closes over the shell
   * and reads live state when INVOKED (requiresRepository() checks
   * activeRepository at click time), so the only input that changes what the
   * list renders is the modifier-key label — which is the cache key.
   */
  private paletteCommandsCache: PaletteCommand[] | null = null;
  private paletteCommandsCacheKey: string | null = null;

  @state() private vimMode = false;

  // EXPLICIT navigation context for a provider/OIDC dialog opened FROM the
  // profile manager's "Connect a new account" flow. Non-null ONLY while such a
  // dialog is open: it drives the Back arrow, the "Adding to <name>" breadcrumb,
  // and the deterministic return + attach-after-connect. Cleared on every
  // standalone open (command palette/dashboard/toolbar) so those never show a
  // back arrow or auto-attach. Replaces the old open-profile-manager inference.
  @state() private integrationContext: IntegrationOpenContext | null = null;
  // When "Manage Accounts" is opened from a provider dialog, remember which
  // provider so closing the Accounts view can return there — making that
  // navigation reversible rather than a one-way teleport.
  private manageAccountsReturnProvider: IntegrationType | null = null;
  /**
   * The manager closed by returning the user to a provider dialog, so the
   * `profile-manager-closed` announcement is owed only once THAT dialog closes
   * — see handleProfileManagerClose.
   */
  private announceManagerClosedAfterProvider = false;

  /** Folder the scan dialog was opened for, and which of its two modes. */
  @state() private repositoryScanPath = '';
  @state() private repositoryScanMode: 'scan' | 'offer' = 'scan';
  /**
   * Bumped for every request to show the scan dialog. Dropping the SAME folder
   * onto an open dialog changes neither of the two properties above, so without
   * this the dialog could not tell the drop happened and said nothing at all.
   */
  @state() private repositoryScanRequest = 0;
  /** True while an OS drag is over the window, so whichever screen is up —
   *  the welcome screen or an open repository — can show its drop
   *  affordance. The drop is accepted in both states. */
  @state() private fileDragActive = false;

  // Panel dimensions (persisted in localStorage via panel-persistence —
  // out-of-range or corrupt stored values fall back to the defaults).
  @state() private leftPanelWidth = loadNumber('gn-left-panel-width', 280, 200, 520);

  // Detail dock geometry (P1-S1 Task 5): height under the graph, file-column
  // width inside the dock, and visibility (hidden ≠ unmounted — the dock keeps
  // its listeners and scroll position while hidden). The width ceiling is a
  // generous persistence guard only; the DRAG ceiling is window-proportional
  // (dockWidthCap) so a maximized screen lets the dock grow until the center
  // column hits its 400px minimum.
  @state() private detailDockWidth = loadNumber(
    'gn-detail-dock-width',
    defaultDetailDockWidth(),
    240,
    MAX_DETAIL_DOCK_WIDTH
  );
  @state() private detailDockFileWidth = loadNumber('gn-dock-file-width', 280, 200, 400);
  /**
   * Explicit pixel height of the dock's commit-details header (0 = auto, the
   * content-driven ≤55% behavior). Driven by the pane's .rp-row-handle drag;
   * persisted so a tall notes section stays tall across restarts.
   */
  @state() private detailDockHeaderHeight = loadNumber('gn-dock-header-height', 0, 0, 2000);
  /** Ceiling for the header drag, measured from the pane at drag start. */
  private headerResizeMax = 520;
  @state() private detailDockVisible = loadBoolean('gn-detail-dock-visible', true);

  // Center column width for the non-graph modes. There the commit column is
  // the STABLE column (the dock is the remainder / flex-grow column), so the
  // dock divider drags this width and the proportional window-resize scaling
  // scales it; graph mode ignores it (the center is flex:1 there and the
  // divider keeps dragging the dock). The 400 floor matches .center-panel's
  // min-width so a drag can never ask for less than the CSS floor.
  @state() private centerPanelWidth = loadNumber('gn-center-panel-width', 480, 400, 960);

  // Tower layout (G3): the sidebar ref filter. When set, the graph list shows
  // only commits reachable from the ref's tip (the canvas walks parentIds).
  // Owned here, bound to the canvas; cleared by the chip, the History header,
  // a reveal-in-history, and the repo-switch block. NOT persisted — a filter
  // is a session gesture, like the selection.
  @state() private activeRefFilter:
    | { refType: 'localBranch' | 'remoteBranch' | 'tag'; name: string; oid: string }
    | null = null;

  // Tower layout (G4): the commit drill-down. When set, .graph-area swaps the
  // (kept-alive, hidden) canvas for gn-commit-detail-view. Cleared by the back
  // button, any valid mode switch, and the repo-switch block. NOT persisted —
  // a drill-down is a session gesture, like the selection.
  @state() private openCommitOid: string | null = null;

  // P3-c: the PR drill-down inside the pull-requests center mode. Set by the
  // list's `pr-detail-request`, cleared by the detail's `pr-detail-back` and
  // by any valid mode switch (same lifecycle as openCommitOid). NOT persisted.
  @state() private openPr: SidebarPullRequest | null = null;

  // Tower rewrite Task 4: the toolbar's Back/Forward stack (the prototype's
  // pushHistory/hIndex). One entry per nav-relevant state — center mode,
  // drill-down, ref filter — recorded AFTER each user-driven change; Back
  // walks backwards through the recorded states, Forward walks the redo tail.
  // Repo-scoped state dies with the tab switch, so the stacks reset with it.
  @state() private navStates: NavSnapshot[] = [];
  @state() private navIndex = -1;
  // Expanded output panel height (Task 6 renders the container with this).
  @state() private outputPanelHeight = loadNumber('gn-output-panel-height', 240, 120, 600);

  // Panel visibility
  @state() private leftPanelVisible = true;
  // Center-pane mode (S4b-1, four values since S5a): the left panel's tree
  // announces the requested pane.
  //
  // Tower-focus layout ruling (2026-12-13): the app's primary task is
  // reviewing changes and committing, so the startup landing is ALWAYS the
  // working-copy workspace — never the graph/history view. The previous
  // behaviour restored the last mode from localStorage, which stranded users
  // in the graph view on every launch after a single History click. The
  // stored value is still written (see handleModeChange) for forward
  // compatibility, but the startup initializer deliberately ignores it.
  @state() private centerMode: CenterMode = 'working-copy';
  @state() private globalLoading = false;

  // Resize state
  private resizing:
    | 'left'
    | 'right'
    | 'dock'
    | 'dockFile'
    | 'dockHeader'
    | 'output'
    | null = null;
  private resizeStartPos = 0;
  private resizeStartPosY = 0;
  private resizeStartValue = 0;
  // Latest un-applied pointer position while dragging a panel divider, and
  // the frame callback that will apply it. mousemove fires far faster than
  // the display refreshes, and each width assignment re-renders this whole
  // component, so the moves are coalesced into one update per frame.
  private resizePendingClientX: number | null = null;
  private resizePendingClientY: number | null = null;
  private resizeRafId: number | null = null;

  @query('ui-commit-list') commitList?: UiCommitList;
  /**
   * P2b slice 4 (S4-R3): the stashes center pane, the relay target for
   * 'stash-apply-request' drops from the HEAD branch row. Conditionally
   * mounted (stashes mode only) — and a stash drag can only START in that
   * mode, so the query hits exactly when a drop is possible.
   */
  @query('ui-stash-list') private stashList?: UiStashList;
  /**
   * The diff view lives INSIDE the detail dock's shadow root now (it used to
   * be a direct child found by `@query('ui-diff-view')`). A shell-level query
   * would silently find nothing and kill the unsaved-edits warning — this
   * getter pierces the dock instead.
   */
  private get diffView(): UiDiffView | undefined {
    const dock = this.shadowRoot?.querySelector('ui-right-pane');
    return dock?.shadowRoot?.querySelector('ui-diff-view') ?? undefined;
  }
  @query('ui-create-tag-dialog') createTagDialog?: UiCreateTagDialog;
  @query('ui-create-branch-dialog') createBranchDialog?: UiCreateBranchDialog;
  @query('ui-cherry-pick-dialog') private cherryPickDialog?: UiCherryPickDialog;
  @query('ui-export-import-dialog') exportImportDialog?: UiExportImportDialog;
  @query('#app-rebase-dialog') private interactiveRebaseDialog?: UiInteractiveRebaseDialog;
  @query('ui-profile-manager-dialog') private profileManagerDialog?: UiProfileManagerDialog;
  @query('ui-reflog-dialog') private reflogDialog?: UiReflogDialog;
  @query('ui-describe-dialog') describeDialog?: UiDescribeDialog;
  @query('ui-compare-branches-dialog') compareBranchesDialog?: UiCompareBranchesDialog;
  @query('ui-clean-dialog') private cleanDialog?: UiCleanDialog;
  @query('ui-remote-dialog') private remoteDialog?: UiRemoteDialog;
  @query('ui-repository-health-dialog') private repositoryHealthDialog?: UiRepositoryHealthDialog;
  @query('ui-changelog-dialog') private changelogDialog?: UiChangelogDialog;
  @query('ui-github-dialog') private githubDialog?: UiGitHubDialog;
  @query('ui-gitlab-dialog') private gitlabDialog?: UiGitLabDialog;
  @query('ui-bitbucket-dialog') private bitbucketDialog?: UiBitbucketDialog;
  @query('ui-azure-devops-dialog') private azureDevOpsDialog?: UiAzureDevOpsDialog;
  @query('ui-terminal-panel') private terminalPanel?: UiTerminalPanel;

  private unsubscribe?: () => void;
  private unsubscribeUi?: () => void;
  private unsubscribeWatcher?: () => void;
  // Repo paths that currently have a backend file watcher (i.e., all open tabs)
  private watchedRepoPaths = new Set<string>();
  // Background repos that received watcher events and need a refresh when activated
  private staleRepoPaths = new Set<string>();
  // Debounce timers for background tab-badge refreshes, keyed by repo path
  private badgeHydrationTimers = new Map<string, ReturnType<typeof setTimeout>>();
  // Debounce timers for re-reading a repo's remotes after a config change
  private remotesReloadTimers = new Map<string, ReturnType<typeof setTimeout>>();
  // Last auto-fetch interval applied to the backend (settings subscription
  // must only restart timers when THIS value actually changes)
  /** Repos with a window-focus fetch already running. */
  private focusFetchInFlight = new Set<string>();
  /** Guards the graph ref menu's merge/rebase the way ui-branch-list guards
   * its own: from the graph you could right-click a second ref and start a
   * second history rewrite while the first was still running.
   *
   * Keyed by repo path, like destructiveActionsInFlight below. It used to be a
   * single boolean, so a rebase running in one repo tab greyed out every
   * mutating control in EVERY other open repo — with no banner or tooltip to
   * explain why, because those repos are clean. Separate repos have separate
   * working trees and nothing to serialize against each other. Reassigned
   * rather than mutated so Lit sees the change and re-renders the menus. */
  @state() private refOpsVersion = 0;
  private unsubscribeRefOps?: () => void;
  /**
   * Re-render trigger for the dialog store.
   *
   * Which dialogs are open is module state now (see stores/dialog.store.ts), so
   * Lit has nothing of its own to observe. Bumping this from the store
   * subscription is the same trick `refOpsVersion` above uses for the ref lock,
   * and it keeps `await el.updateComplete` after a `dialogs.open(...)` working
   * exactly as it did when each dialog had its own `@state()` flag.
   */
  @state() private dialogVersion = 0;
  private get showJiraDialog(): boolean {
    return dialogs.isOpen('jira');
  }
  private set showJiraDialog(value: boolean) {
    dialogs.setOpen('jira', value);
  }
  private unsubscribeDialogs?: () => void;
  /**
   * Keys for destructive actions already running.
   *
   * Force push, force push tag and force delete are reachable only from an
   * error-suggestion toast's action button, so they never got the
   * claim-before-confirm guard every dialog-hosted destructive button has.
   * Keyed so two repos can each run one, and claimed before the confirm — that
   * confirm is an IPC round trip, and a second dispatch during it would raise a
   * second native prompt for the same operation.
   */
  private destructiveActionsInFlight = new Set<string>();

  /**
   * Claim the graph's working-tree lock for `fn`.
   *
   * The commit context menu's mutating actions live in the same canvas as the
   * ref menu's and touch the same working tree, but were never added to the
   * flag when it was extended by hand — the same stale-enumeration pattern that
   * produced the earlier holes. Wrapping rather than editing each body means no
   * early return can leak the claim.
   */
  private async runRefExclusive(repoPath: string, fn: () => Promise<void>): Promise<void> {
    if (!this.claimRefOperation(repoPath)) {
      // Audible by DEFAULT rather than at a hand-picked set of call sites.
      // A silent return only reads correctly for controls carrying a
      // ?disabled binding, where the refusal is already visible — and every
      // attempt to enumerate "the ones without a binding" has gone stale
      // within a round (toast actions, keyboard shortcuts, palette entries,
      // a batch loop). For a disabled control this can only fire in the race
      // window, where saying so is right too.
      this.warnRepositoryBusy();
      return;
    }
    try {
      await fn();
    } finally {
      this.releaseRefOperation(repoPath);
    }
  }

  /** The one refusal message every busy-repo path shows. */
  warnRepositoryBusy(): void {
    warnRepositoryBusy();
  }

  /** True when `repoPath` (default: the active repo) has a ref operation running. */
  private isRefOperationInFlight(repoPath?: string): boolean {
    // Reading refOpsVersion is what makes this a reactive binding: the lock
    // itself is module state (shared with the sidebar lists), which Lit cannot
    // observe. The subscription in connectedCallback bumps the counter.
    void this.refOpsVersion;
    return isRefOpRunning(repoPath ?? this.activeRepository?.repository.path);
  }

  /** Claim the lock for `repoPath`; false when it is already held. */
  claimRefOperation(repoPath: string): boolean {
    return tryAcquireRefOp(repoPath);
  }

  releaseRefOperation(repoPath: string): void {
    releaseRefOp(repoPath);
  }

  /** Run `fn` unless an identical action is already in flight. */
  /**
   * Push and Force Push must be mutually exclusive across EVERY surface.
   *
   * `destructiveActionsInFlight` is this component's own state, so the context
   * dashboard's Push button could launch a plain push while the force-push
   * confirm raised from a suggestion toast was still on screen. The shared
   * slot is what both can see.
   */
  /** The same exclusion as runPushExclusive, scoped to one tag. */
  private async runTagPushExclusive(
    repoPath: string,
    tagName: string,
    fn: () => Promise<void>,
  ): Promise<void> {
    const key = pushTagKey(repoPath, tagName);
    if (!tryAcquirePush(key)) {
      this.warnRepositoryBusy();
      return;
    }
    try {
      await fn();
    } finally {
      releasePush(key);
    }
  }

  private async runPushExclusive(repoPath: string, fn: () => Promise<void>): Promise<void> {
    if (!tryAcquirePush(repoPath)) {
      this.warnRepositoryBusy();
      return;
    }
    try {
      await fn();
    } finally {
      releasePush(repoPath);
    }
  }

  private async runExclusive(key: string, fn: () => Promise<void>): Promise<void> {
    if (this.destructiveActionsInFlight.has(key)) {
      // Audible for the same reason as runRefExclusive: every caller of this
      // helper is a toast action button, whose affordance the click destroys.
      this.warnRepositoryBusy();
      return;
    }
    this.destructiveActionsInFlight.add(key);
    try {
      await fn();
    } finally {
      this.destructiveActionsInFlight.delete(key);
    }
  }
  private lastOfflineMode = false;
  private lastAutoFetchInterval = 0;
  private lastRemoteAllowlistKey = '';
  private refsChangedDebounceTimer?: ReturnType<typeof setTimeout>;
  private deferredRefsRefreshPending = false;
  private updateUnlisteners: UnlistenFn[] = [];
  /** Teardown for the menubar's key-press watcher (accelerator de-dup guard). */
  private appMenuWatchDispose?: () => void;
  /**
   * Teardown for the native menu bridge (macOS support, Task 6): the menu
   * sync subscriptions and the `native-menu-action` event listener. Both are
   * no-ops off macOS — the sync install returns a no-op dispose there, and
   * the Rust side only ever emits the event from the macOS menu module.
   */
  private disposeNativeMenuSync: (() => void) | null = null;
  private disposeNativeMenuListener: (() => void) | null = null;
  private shownIntegrationSuggestions: Set<string> = new Set();
  private isRestoringRepositories = false;
  private autoFetchUnsubscribe?: () => void;
  /**
   * macOS sidebar vibrancy theme channel (macos-support Task 9) — the store
   * subscription and the matchMedia watcher registered by
   * setupVibrancyThemeSync; both torn down in disconnectedCallback.
   */
  private vibrancyThemeUnsubscribe?: () => void;
  private vibrancySystemThemeCleanup?: () => void;
  private focusHandler?: () => void;

  // Bound event handlers for cleanup
  private boundHandleMouseMove = this.handleResizeMove.bind(this);
  private boundHandleMouseUp = this.handleResizeEnd.bind(this);
  private boundHandleWindowResize = this.handleWindowResize.bind(this);
  // Proportional live resize: the shell width the user-set panel widths were
  // last scaled against; 0 = not baselined yet. Re-baselined on every resize
  // event, including during divider drags (which set absolute widths).
  private lastResizeShellWidth = 0;
  private persistWidthsTimer: ReturnType<typeof setTimeout> | null = null;

  private boundHandleKeyDown = this.handleKeyDown.bind(this);

  // Prevent browser default context menu globally
  private handleContextMenu = (e: MouseEvent): void => {
    // Allow context menu in text inputs/textareas for copy/paste
    const target = e.target as HTMLElement;
    if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') {
      return;
    }
    e.preventDefault();
  };

  // Handle repository-refresh events from window (e.g., after commit).
  // External callers expect a full refresh (store + graph + indexes), not just
  // the graph. handleRefresh itself dispatches a `repository-refresh` window
  // event tagged with `detail.source = 'app-shell'` to notify external
  // listeners (context dashboard, etc.); we MUST ignore those tagged events
  // here, otherwise dispatching it from inside handleRefresh would re-trigger
  // handleWindowRefresh in an unbounded loop.
  private handleWindowRefresh = (e: Event): void => {
    const detail = (e as CustomEvent).detail as { source?: string; repoPath?: string } | undefined;
    if (detail?.source === 'app-shell' || detail?.source === 'sidebar-panel') return;
    // When the refresh names the repo the operation ran on (a sidebar
    // stash/tag/branch success), pin to it — a plain handleRefresh would
    // refresh whichever tab is active if the user switched mid-operation,
    // leaving the originating repo stale until the file watcher notices.
    if (detail?.repoPath) {
      this.refreshConflictDialogRepo(detail.repoPath);
    } else {
      this.handleRefresh();
    }
  };

  /**
   * A fetch, pull or push landed — refresh the repository it ran ON.
   *
   * Raised by remote-operations.service, the one runner behind BOTH surfaces
   * (the shortcuts and palette here, the context dashboard's three buttons),
   * so the two cannot drift apart again. It is a private request rather than
   * the `repository-refresh` broadcast for a reason: every panel listens to
   * that one, and `handleRefresh` emits it itself, so raising it from the
   * runner would refresh the branch list, the analytics panel and the
   * dashboard twice for one fetch.
   *
   * Pinned to the repo in the detail, never the active tab: these are slow
   * network operations and the user can switch tabs while one runs.
   */
  private handleRemoteOperationRefresh = (e: Event): void => {
    const detail = (e as CustomEvent).detail as { repoPath?: string } | undefined;
    this.refreshConflictDialogRepo(detail?.repoPath ?? null);
  };

  // Cycle the active repository tab by offset (wraps around both ends)
  /**
   * Open the branch-cleanup dialog from the command palette.
   *
   * Unlike every sibling palette action, this one cannot just flip a flag on
   * app-shell: the dialog is owned by `ui-branch-list`, which is rendered only
   * while the left panel is visible. With the panel hidden (Ctrl+B) the
   * `open-branch-cleanup` event had no listener at all and the command
   * silently did nothing. Reveal the panel first, then wait for the panel AND
   * its branch list to render — `ui-branch-list` registers the window listener
   * in connectedCallback, so dispatching before it exists is the same dead end.
   */
  async openBranchCleanup(): Promise<void> {
    if (!this.leftPanelVisible) {
      uiStore.getState().togglePanel('left');
      await this.updateComplete;
      const panel = this.renderRoot.querySelector('ui-sidebar') as LitElement | null;
      await panel?.updateComplete;
    }
    window.dispatchEvent(new CustomEvent('open-branch-cleanup'));
  }

  /**
   * Palette "Stack: check out the branch above/below". Resolves the neighbour
   * from the repository's declared stacks and checks it out through the same
   * locked, auto-stashing path the palette's branch checkout uses.
   */
  async navigateStack(direction: 'up' | 'down'): Promise<void> {
    const repo = this.activeRepository;
    if (!repo) return;
    const repoPath = repo.repository.path;
    const result = await gitService.getStacks(repoPath);
    if (!result.success) {
      showToast(msg(str`Could not read stacks: ${result.error?.message ?? msg('Unknown error')}`), 'error');
      return;
    }
    const step = stackStep(result.data ?? [], repo.currentBranch?.name ?? null, direction);
    if (step.target === undefined) {
      showToast(step.reason, 'info');
      return;
    }
    const target = step.target;
    if (step.note) showToast(step.note, 'info');
    await this.runRefExclusive(repoPath, () => this.checkoutBranchFromPalette(repoPath, target));
  }

  /**
   * Palette "Revert last recompose": put the branch back to before the last
   * Commit Composer run, if nothing has been committed on top since.
   */
  async undoLastRecompose(): Promise<void> {
    const repoPath = this.activeRepository?.repository.path;
    if (!repoPath) return;
    const last = await gitService.getLastRecompose(repoPath);
    if (!last.success) {
      showToast(msg(str`Could not check the last recompose: ${last.error?.message ?? msg('Unknown error')}`), 'error');
      return;
    }
    if (!last.data) {
      showToast(msg('There is no recompose to undo (or the branch has moved on since)'), 'info');
      return;
    }
    const record = last.data;
    const confirmed = await showConfirm(
      msg('Undo recompose'),
      msg(str`Put ${record.branch} back to how it was before the last recompose (${record.before.slice(0, 7)})?`),
      'warning',
    );
    if (!confirmed) return;
    await this.runRefExclusive(repoPath, async () => {
      const result = await gitService.undoRecompose(repoPath);
      if (result.success) {
        showToast(msg(str`Restored ${record.branch} to before the recompose`), 'success');
        this.refreshConflictDialogRepo(repoPath);
      } else {
        showToast(msg(str`Undo failed: ${result.error?.message ?? msg('Unknown error')}`), 'error');
      }
    });
  }

  private cycleRepositoryTab(offset: number): void {
    const state = repositoryStore.getState();
    const count = state.openRepositories.length;
    if (count < 2) return;
    const next = (state.activeIndex + offset + count) % count;
    state.setActiveIndex(next);
  }

  // Route file-watcher events. Events for the active repo trigger a
  // (debounced) refresh; events for background repos mark them stale (full
  // refresh happens when their tab activates) and refresh just their tab
  // badge data so the dirty dot / ahead-behind stay live.
  private handleWatcherEvent = (event: watcherService.FileChangeEvent): void => {
    if (event.repoPath !== this.activeRepository?.repository.path) {
      if (this.watchedRepoPaths.has(event.repoPath)) {
        this.staleRepoPaths.add(event.repoPath);
        this.scheduleBadgeHydration(event.repoPath);
      }
      return;
    }
    // The ACTIVE repo's tab badges must stay live too. The shell is the only
    // surface that mirrors status into the store any more (the right panel's
    // gn-file-status used to do this while mounted, which is why the old code
    // skipped hydration then — S5b Task 8 retired the panel).
    this.scheduleBadgeHydration(event.repoPath);
    if (event.eventType === 'refs-changed') {
      this.handleRefsChanged();
    }
    // `.git/config` changed under us — most importantly, a remote added or
    // removed from a terminal. `remotes` in the store is what greys out
    // Fetch/Pull/Push on both button surfaces and what the runner REFUSES on,
    // and its other writers are a refresh (which the Remotes dialog asks for)
    // and tab activation. Neither fires for the repository the user is looking
    // at, so `git remote add origin …` left all five surfaces still insisting
    // the repository had none — while the refusal's own "Add a remote…" button
    // opened a dialog that listed it. A background repo self-heals through
    // `staleRepoPaths`; the active one, the common case, did not.
    if (event.eventType === 'config-changed') {
      this.scheduleRemotesReload(event.repoPath);
    }
  };

  // Per-path monotonic sequence for badge hydration: a superseded hydration
  // (an older watcher tick's) must not overwrite a newer one's store write.
  private badgeHydrationSeq = new Map<string, number>();
  private autoFetchStartSeq = new Map<string, number>();
  private autoFetchOperationChains = new Map<string, Promise<void>>();

  /**
   * Tear down every per-repo backend service and client-side cache for a
   * path. Called both when a tab is closed and when the shell itself
   * disconnects, so the two paths can never drift out of sync (a leak the
   * closed-tab path fixed must not silently reappear on remount).
   */
  private teardownRepoServices(path: string): void {
    watcherService.stopWatching(path).catch(() => {
      /* backend watcher already gone */
    });
    searchIndexService.drop(path);
    // Without this the backend keeps fetching (and toasting about) the
    // closed repo forever
    this.stopAutoFetchLogged(path);
    // A later repo at the same path must not flash this repo's graph
    evictGraphCache(path);
    this.staleRepoPaths.delete(path);
    this.focusFetchInFlight.delete(path);
    const pendingHydration = this.badgeHydrationTimers.get(path);
    if (pendingHydration) {
      clearTimeout(pendingHydration);
      this.badgeHydrationTimers.delete(path);
    }
    const pendingRemotesReload = this.remotesReloadTimers.get(path);
    if (pendingRemotesReload) {
      clearTimeout(pendingRemotesReload);
      this.remotesReloadTimers.delete(path);
    }
  }

  // Auto-fetch start/stop are fire-and-forget, but a failure must not be
  // fully silent — log it (matching the watcher-start error handling) so a
  // repo silently not auto-fetching is diagnosable.
  private startAutoFetchLogged(
    path: string,
    intervalMinutes: number,
    immediate = false,
  ): void {
    const sequence = (this.autoFetchStartSeq.get(path) ?? 0) + 1;
    this.autoFetchStartSeq.set(path, sequence);
    const previous = this.autoFetchOperationChains.get(path) ?? Promise.resolve();
    const operation = previous
      .catch(() => undefined)
      .then(async () => {
        if (this.autoFetchStartSeq.get(path) !== sequence) return;
        const r = await gitService.startAutoFetch(path, intervalMinutes);
        if (!r.success) {
          log.warn('Failed to start auto-fetch for', path, r.error?.message);
          // `immediate` means this is the restart after the backend reported
          // FETCH_REMOTE_CHANGED. That loop is still alive and still parked on
          // its timer, so a failed restart leaves it re-reporting the same
          // change every interval while the ahead/behind badge stays frozen —
          // and, without this, saying nothing at all. Clear the dead loop and
          // tell the user their counts are stale.
          //
          // Only while this restart is still the current one, the same guard
          // the success path below applies: `startAutoFetch` is several IPC
          // round trips, and the repo can be closed — or the loop legitimately
          // restarted — while they are in flight. Reporting a superseded
          // restart's failure toasts about a repo the user has already shut,
          // and stops a loop somebody else just started.
          if (immediate && this.autoFetchStartSeq.get(path) === sequence) {
            this.reportAutoFetchFailure(path, r.error?.message);
            await gitService.stopAutoFetch(path);
          }
          return;
        }
        if (this.autoFetchStartSeq.get(path) !== sequence) {
          await gitService.stopAutoFetch(path);
        } else if (immediate) {
          const triggered = await gitService.triggerAutoFetch(path);
          if (!triggered.success) {
            log.warn('Failed to trigger auto-fetch for', path, triggered.error?.message);
          }
        }
      })
      .catch((err) => log.warn('Failed to start auto-fetch for', path, err))
      .finally(() => {
        if (this.autoFetchOperationChains.get(path) === operation) {
          this.autoFetchOperationChains.delete(path);
        }
      });
    this.autoFetchOperationChains.set(path, operation);
  }

  private stopAutoFetchLogged(path: string): void {
    this.autoFetchStartSeq.set(path, (this.autoFetchStartSeq.get(path) ?? 0) + 1);
    const previous = this.autoFetchOperationChains.get(path) ?? Promise.resolve();
    const operation = previous
      .catch(() => undefined)
      .then(async () => {
        const r = await gitService.stopAutoFetch(path);
        if (!r.success) log.warn('Failed to stop auto-fetch for', path, r.error?.message);
      })
      .catch((err) => log.warn('Failed to stop auto-fetch for', path, err))
      .finally(() => {
        if (this.autoFetchOperationChains.get(path) === operation) {
          this.autoFetchOperationChains.delete(path);
        }
      });
    this.autoFetchOperationChains.set(path, operation);
  }

  private async ensureAutoFetchRunning(path: string): Promise<void> {
    const initialSettings = settingsStore.getState();
    if (initialSettings.autoFetchInterval <= 0 || initialSettings.offlineMode) return;
    const running = await gitService.isAutoFetchRunning(path);
    const settings = settingsStore.getState();
    if (
      running.success &&
      running.data === false &&
      settings.autoFetchInterval > 0 &&
      !settings.offlineMode &&
      repositoryStore
        .getState()
        .openRepositories.some((repo) => repo.repository.path === path)
    ) {
      this.startAutoFetchLogged(path, settings.autoFetchInterval);
    }
  }

  /**
   * Load a repo's status (and, for background repos, branches) into the
   * path-keyed store so its tab badges (dirty dot, ahead/behind) render
   * without the repo ever having been activated. Deliberately light: cheap
   * queries, no graph or index work.
   *
   * For the ACTIVE repo the always-mounted branch list already mirrors
   * branches into the store, so hydrating branches here too would race that
   * (guarded) writer — hydrate only status for the active repo.
   */
  private async hydrateRepoBadges(repoPath: string): Promise<void> {
    const seq = (this.badgeHydrationSeq.get(repoPath) ?? 0) + 1;
    this.badgeHydrationSeq.set(repoPath, seq);
    const isActive = repoPath === this.activeRepository?.repository.path;
    try {
      const [statusResult, branchesResult] = await Promise.all([
        gitService.getStatus(repoPath),
        isActive ? Promise.resolve(null) : gitService.getBranches(repoPath),
      ]);
      // A newer hydration for this path superseded us while we were loading
      if (this.badgeHydrationSeq.get(repoPath) !== seq) return;
      const data: Partial<Omit<OpenRepository, 'repository'>> = {};
      if (statusResult.success && statusResult.data) {
        data.status = statusResult.data;
        data.stagedFiles = statusResult.data.filter((s) => s.isStaged);
        data.unstagedFiles = statusResult.data.filter((s) => !s.isStaged);
      }
      if (branchesResult && branchesResult.success && branchesResult.data) {
        data.branches = branchesResult.data;
        data.currentBranch = branchesResult.data.find((b) => b.isHead) ?? null;
      }
      if (Object.keys(data).length > 0) {
        repositoryStore.getState().updateRepoData(repoPath, data);
      }
    } catch (err) {
      log.warn('Failed to hydrate tab badges for', repoPath, err);
    }
  }

  // Badge hydrations run through a small queue: restoring N tabs must not
  // fire 2×N git walks into the IPC pool at the same instant (the same
  // stampede lazy indexes and staggered auto-fetch exist to avoid).
  private badgeHydrationQueue: string[] = [];
  private badgeHydrationActive = 0;
  private static readonly BADGE_HYDRATION_CONCURRENCY = 2;

  private enqueueBadgeHydration(repoPath: string): void {
    if (this.badgeHydrationQueue.includes(repoPath)) return;
    this.badgeHydrationQueue.push(repoPath);
    this.pumpBadgeHydration();
  }

  private pumpBadgeHydration(): void {
    while (
      this.badgeHydrationActive < AppShell.BADGE_HYDRATION_CONCURRENCY &&
      this.badgeHydrationQueue.length > 0
    ) {
      const repoPath = this.badgeHydrationQueue.shift()!;
      // The repo may have been closed while queued. Checked against the
      // store (not watchedRepoPaths, which the subscription only updates
      // AFTER enqueueing newly opened repos).
      const stillOpen = repositoryStore
        .getState()
        .openRepositories.some((r) => r.repository.path === repoPath);
      if (!stillOpen) continue;
      this.badgeHydrationActive++;
      this.hydrateRepoBadges(repoPath).finally(() => {
        this.badgeHydrationActive--;
        this.pumpBadgeHydration();
      });
    }
  }

  // Debounced badge refresh for watcher events — they can fire in bursts
  // (builds, npm install), one status query per second per repo is plenty
  private scheduleBadgeHydration(repoPath: string): void {
    if (this.badgeHydrationTimers.has(repoPath)) return;
    this.badgeHydrationTimers.set(
      repoPath,
      setTimeout(() => {
        this.badgeHydrationTimers.delete(repoPath);
        if (this.watchedRepoPaths.has(repoPath)) {
          this.enqueueBadgeHydration(repoPath);
        }
      }, 1000)
    );
  }

  /**
   * Re-read a repository's remotes after its `.git/config` changed.
   *
   * Debounced like the badge hydration above and for the same reason: git
   * rewrites `.git/config` for a great many operations, and this is the
   * narrowest possible answer to one — a single local `get_remotes`, not a
   * `handleRefresh` that would re-read the repository, the graph and the
   * search index on every `git config` line the user types. The other
   * config-dependent state (branch upstreams, identity) already rides in on
   * the `refs-changed` refresh those operations also produce.
   *
   * Leading call suppressed, trailing call kept, so a burst of writes settles
   * into one read; the repo may have been closed by the time it fires, which
   * `watchedRepoPaths` is the check for.
   */
  private scheduleRemotesReload(repoPath: string): void {
    if (this.remotesReloadTimers.has(repoPath)) return;
    this.remotesReloadTimers.set(
      repoPath,
      setTimeout(() => {
        this.remotesReloadTimers.delete(repoPath);
        if (this.watchedRepoPaths.has(repoPath)) {
          void this.loadRepositoryRemotes(repoPath);
        }
      }, 300)
    );
  }

  // Handle refs-changed from file watcher (debounced)
  private handleRefsChanged = (): void => {
    if (this.refsChangedDebounceTimer) {
      clearTimeout(this.refsChangedDebounceTimer);
    }
    this.refsChangedDebounceTimer = setTimeout(() => {
      const activePath = this.activeRepository?.repository.path;
      if (activePath && isRefOpRunning(activePath)) {
        // A multi-step ref operation (such as batch branch cleanup) is currently
        // in flight for the active repo. Defer the full refresh until the ref
        // lock is released so we don't fire a storm of graph/index/merge-scan
        // refreshes after every individual ref deletion.
        this.deferredRefsRefreshPending = true;
        return;
      }
      this.deferredRefsRefreshPending = false;
      this.handleRefresh();
    }, 200);
  };

  // Handle open-conflict-dialog events from child components (e.g., interactive rebase)
  private handleOpenConflictDialogEvent = (e: Event): void => {
    const customEvent = e as CustomEvent<{
      operationType?: 'merge' | 'rebase' | 'cherry-pick' | 'revert' | 'stash';
      stashIndex?: number;
      stashOid?: string | null;
      dropStashOnComplete?: boolean;
      squash?: boolean;
      gitflowFinish?: GitflowFinishContext;
      filePath?: string;
      repositoryPath?: string;
    }>;
    if (customEvent.detail?.operationType) {
      this.conflictOperationType = customEvent.detail.operationType;
      // Thread stash-completion semantics so the dialog drops the correct entry
      // (and only when the failed operation had pop semantics).
      this.conflictStashIndex = customEvent.detail?.stashIndex ?? 0;
      this.conflictStashOid = customEvent.detail?.stashOid ?? null;
      this.conflictDropStashOnComplete = customEvent.detail?.dropStashOnComplete ?? true;
      // A squash finish that conflicted must complete as a squash, not a merge commit.
      this.conflictSquashMerge = customEvent.detail?.squash ?? false;
      // A conflicted git-flow finish carries the context to complete the finish.
      this.conflictGitflowFinish = customEvent.detail?.gitflowFinish ?? null;
      this.conflictInitialFilePath = customEvent.detail?.filePath ?? null;
      // An explicit operation always knows its source — clear any uncertainty
      // left over from a previous state-inferred stash flow.
      this.conflictStashSourceCertain = true;
      this.openConflictDialogPinned(customEvent.detail?.repositoryPath);
    } else {
      // No operation context (the diff view's "Open Merge Editor" button, a
      // conflicted-file stage click): derive the operation from repository
      // state, keeping the clicked file preselected when one was given.
      this.openConflictDialogFromState(customEvent.detail?.filePath);
    }
    this.refreshConflictDialogRepo(customEvent.detail?.repositoryPath ?? null);
  };

  // Handle merge-conflict events from branch list (e.g., sidebar merge resulting in conflicts)
  private handleMergeConflictEvent = (e?: Event): void => {
    const detail = (
      e as CustomEvent<{ repositoryPath?: string; operationType?: 'merge' | 'rebase' }> | undefined
    )?.detail;
    // A pull configured to rebase raises REBASE_CONFLICT, and the dialog's
    // Complete/Abort actions differ per operation — continuing a rebase is not
    // committing a merge. Dispatchers that omit the type are all merges, so the
    // default keeps them working unchanged.
    this.conflictOperationType = detail?.operationType ?? 'merge';
    this.resetConflictDetailState();
    this.openConflictDialogPinned(detail?.repositoryPath);
    this.refreshConflictDialogRepo(detail?.repositoryPath ?? null);
  };

  /**
   * Open the conflict dialog with the staged conflict* fields snapshotted
   * and pinned to the repository that is active NOW. Refuses to retarget an
   * ALREADY-OPEN dialog: a new conflicting operation on another repo (or
   * even this one) must not hijack an in-flight resolution's repo,
   * operation type, or completion semantics.
   */
  private openConflictDialogPinned(repoPathOverride?: string): void {
    // The conflicting operation ran on a repo path captured BEFORE its
    // await — pass that path in. Falling back to the active repo is only
    // safe for synchronous open paths; after an await the user may have
    // switched tabs, and pinning the now-active repo would trap them in a
    // dialog whose Complete/Abort target a repo with no operation at all.
    const repoPath = repoPathOverride ?? this.activeRepository?.repository.path;
    if (!repoPath) return;
    // The tab may have been CLOSED during the operation's await — a dialog
    // pinned to a closed repo would float over the empty screen with a
    // post-close refresh that no-ops. The repo on disk still holds the
    // in-progress operation; re-opening the tab surfaces it again.
    if (
      repoPath !== this.activeRepository?.repository.path &&
      !repositoryStore.getState().openRepositories.some((r) => r.repository.path === repoPath)
    ) {
      showToast(
        msg('Conflicts were detected in a repository whose tab was closed — reopen it to resolve them'),
        'warning',
      );
      return;
    }
    if (dialogs.isOpen('conflict')) {
      showToast(
        msg('A conflict resolution is already in progress — finish or close it first'),
        'warning',
      );
      return;
    }
    dialogs.open('conflict', {
      repoPath,
      operationType: this.conflictOperationType,
      initialFilePath: this.conflictInitialFilePath,
      stashSourceCertain: this.conflictStashSourceCertain,
      stashIndex: this.conflictStashIndex,
      stashOid: this.conflictStashOid,
      dropStashOnComplete: this.conflictDropStashOnComplete,
      squashMerge: this.conflictSquashMerge,
      gitflowFinish: this.conflictGitflowFinish,
    });
  }

  /**
   * The conflict dialog's snapshotted inputs, or null while it is shut.
   *
   * Read through the store rather than a field of its own: the snapshot IS the
   * dialog's open-time context, so it is created and dropped by the same
   * `dialogs.open('conflict', …)` / `dialogs.close('conflict')` calls and
   * cannot drift out of step with the flag the way two fields could.
   */
  private get conflictDialogConfig(): ConflictDialogContext | null {
    return dialogs.context('conflict');
  }

  private closeConflictDialog(): void {
    dialogs.close('conflict');
  }

  /** The file the history pane is showing, or null while it is shut. */
  private get fileHistoryPath(): string | null {
    return dialogs.context('fileHistory')?.filePath ?? null;
  }

  /** Which mode the search dialog opened in. */
  private get searchDialogMode(): SearchDialogMode {
    return dialogs.context('search')?.mode ?? 'files';
  }

  /** Which view the Profile Manager should open to. */
  private get profileManagerView(): '' | 'accounts' {
    return dialogs.context('profileManager')?.initialView ?? '';
  }

  // Reset the conflict-dialog completion semantics to defaults so a value set by a
  // prior operation (e.g. squash=true from a git-flow squash finish, or a non-zero
  // stash index) can't leak into an unrelated conflict resolution.
  private resetConflictDetailState(): void {
    this.conflictStashIndex = 0;
    this.conflictStashOid = null;
    this.conflictDropStashOnComplete = true;
    this.conflictSquashMerge = false;
    this.conflictGitflowFinish = null;
    this.conflictInitialFilePath = null;
    this.conflictStashSourceCertain = true;
  }

  // Handle gitflow events (init, feature/release/hotfix operations) to trigger refresh
  private handleGitflowEvent = (e: Event): void => {
    // Pinned refresh, like every other operation completion: the gitflow
    // command ran on the repo the panel showed at click time, which may be
    // backgrounded by the time it finishes.
    const detail = (e as CustomEvent<{ repositoryPath?: string }>).detail;
    this.refreshConflictDialogRepo(detail?.repositoryPath ?? null);
  };

  // Handle show-commit events (e.g., from reflog dialog "Show in graph")
  private handleShowCommitEvent = (e: Event): boolean => {
    const customEvent = e as CustomEvent<{ oid: string; repositoryPath?: string }>;
    if (!customEvent.detail?.oid) return false;
    const repoPath = customEvent.detail.repositoryPath;
    if (repoPath && this.activeRepository?.repository.path !== repoPath) {
      showToast(
        msg('Repository changed — switch back to that repository tab to view this commit in the graph'),
        'info',
        4000,
      );
      return false;
    }
    this.revealCommitInGraph(customEvent.detail.oid);
    return true;
  };

  // Handle settings-changed events from settings dialog to re-render with new settings
  private handleSettingsChanged = (): void => {
    this.requestUpdate();
  };

  connectedCallback(): void {
    super.connectedCallback();
    // Proportional live resize (see handleWindowResize): the shell is the
    // owner of the user-set panel widths, so it owns the resize listener too.
    window.addEventListener('resize', this.boundHandleWindowResize);
    // The ref lock is module state shared with the sidebar lists, so a claim
    // taken there must re-render this component's ?disabled bindings too.
    this.unsubscribeRefOps = subscribeRefOps(() => {
      this.refOpsVersion++;
      const activePath = this.activeRepository?.repository.path;
      if (this.deferredRefsRefreshPending && (!activePath || !isRefOpRunning(activePath))) {
        this.deferredRefsRefreshPending = false;
        this.handleRefsChanged();
      }
    });

    // A freshly mounted shell shows nothing, exactly as it did when every
    // dialog was a `@state()` flag initialised to false on the instance. The
    // store is module state and outlives an instance, so it is cleared here
    // rather than inherited from whatever the previous shell left open.
    dialogs.reset();
    this.unsubscribeDialogs = dialogStore.subscribe(() => {
      this.dialogVersion++;
    });

    this.unsubscribe = repositoryStore.subscribe((state) => {
      const newActiveRepo = state.getActiveRepository();
      const repoChanged = this.activeRepository?.repository.path !== newActiveRepo?.repository.path;
      this.activeRepository = newActiveRepo;

      // Every repo-scoped dialog must die with the last repository.      //
      // These dialogs render inside the `${this.activeRepository ? ...}` block,
      // so closing the last tab destroys the ELEMENT while its open flag stays
      // set. Open the next repository and the element is reconstructed with
      // ?open=true — a full-screen overlay springing up unbidden over a repo
      // the user just opened, freshly constructed with every button
      // re-enabled. ui-repository-health-dialog carries that exact story, and
      // ui-bisect-dialog then reproduced it because it has no pinned path and
      // so was in neither hand-written sweep.
      //
      // This used to reflect over Lit's reactive-property map and match field
      // names against /^show[A-Z]/, minus a hand-kept exclusion list, because
      // nothing enumerated the dialogs. DIALOG_REGISTRY does, so it is now a
      // plain loop over the dialogs declared `repoScoped` — and repo-scoping is
      // a property of the dialog rather than of how its field was named. The
      // default is still the safe one: a newly declared dialog is repo-scoped
      // unless it says otherwise.
      if (state.openRepositories.length === 0) {
        dialogs.closeRepoScoped();
      }

      // Closing the pinned repo's TAB while its conflict dialog is up
      // would leave the dialog floating over whatever renders next, with
      // dead completion plumbing (the open-time guard only covers closes
      // during the triggering operation's await). Close it with an
      // explanation — the operation itself persists on disk and resurfaces
      // when the repo is reopened.
      if (
        dialogs.isOpen('conflict') &&
        this.conflictDialogConfig &&
        !state.openRepositories.some(
          (r) => r.repository.path === this.conflictDialogConfig!.repoPath,
        )
      ) {
        this.closeConflictDialog();
        showToast(
          msg('The repository tab was closed — reopen it to continue resolving its conflicts'),
          'warning',
        );
      }

      // ONE sweep for EVERY repo-scoped dialog. They all pin to their repo at
      // open() and stay open across tab switches, so closing the pinned tab
      // must dismiss them — otherwise they float over another repo and their
      // next click runs against a repository that is no longer in the tab bar.
      //
      // Discovery is from the DOM (`pinnedRepositoryPathIfOpen`), not a list of
      // tag names. This used to be seven hand-written arms plus a hand-written
      // table, and the arms were the stale half: each one force-cleared the
      // host flag or called a bare `close()`, bypassing the dialog's OWN
      // in-flight guard, so closing a tab mid-`clean_files` reported "clean
      // cancelled" and then deleted 4,913 files anyway. The sweep now consults
      // `operationInFlight` — the same flag `dismiss()`/`handleModalClose()`
      // refuse on — and NEVER announces a dismissal that did not happen.
      //
      // The table below only supplies wording and the host flag to clear; a
      // dialog missing from it is still swept, with generic wording.
      sweepRepoScopedDialogs({
        root: this.renderRoot,
        isRepoOpen: (path) =>
          state.openRepositories.some((r) => r.repository.path === path),
        hostHasRepositories: state.openRepositories.length > 0,
        entries: {
          'ui-cherry-pick-dialog': {
            dismissed: msg('cherry-pick cancelled'),
            running: msg('cherry-pick'),
          },
          'ui-interactive-rebase-dialog': {
            dismissed: msg('interactive rebase cancelled'),
            running: msg('interactive rebase'),
          },
          // create-branch even moves HEAD via checkout, so a "cancelled" it did
          // not honour is a silent mutation of a repo not in the tab bar.
          'ui-create-tag-dialog': {
            dismissed: msg('tag creation cancelled'),
            running: msg('tag creation'),
          },
          'ui-create-branch-dialog': {
            dismissed: msg('branch creation cancelled'),
            running: msg('branch creation'),
          },
          'ui-clean-dialog': {
            dismissed: msg('clean cancelled'),
            running: msg('clean'),
            clearFlag: () => { dialogs.close('clean'); },
          },
          // No clearFlag: this dialog owns its own open state via open()/close(),
          // like ui-create-branch-dialog.
          'ui-export-import-dialog': {
            dismissed: msg('export/import cancelled'),
            running: msg('patch/bundle operation'),
          },
          'ui-start-agent-dialog': {
            dismissed: msg('agent task cancelled'),
            running: msg('agent worktree setup'),
            clearFlag: () => { dialogs.close('startAgent'); },
          },
          'ui-change-feed-dialog': {
            dismissed: msg('agent change feed closed'),
            running: msg('accept/revert of an agent change'),
            clearFlag: () => { dialogs.close('changeFeed'); },
          },
          'ui-agent-sessions-dialog': {
            dismissed: msg('agent sessions closed'),
            running: msg('agent session refresh'),
            clearFlag: () => { dialogs.close('agentSessions'); },
          },
          'ui-checkpoints-dialog': {
            dismissed: msg('checkpoints closed'),
            running: msg('checkpoint restore'),
            clearFlag: () => { dialogs.close('checkpoints'); },
          },
          'ui-commit-composer-dialog': {
            dismissed: msg('commit composer closed'),
            running: msg('recompose'),
            clearFlag: () => { dialogs.close('commitComposer'); },
          },
          'ui-reflog-dialog': {
            dismissed: msg('undo history closed'),
            running: msg('reset'),
            clearFlag: () => { dialogs.close('reflog'); },
          },
          // Read-only: it never reports work in flight, so the sweep always
          // takes the dismissal branch here.
          'ui-describe-dialog': {
            dismissed: msg('describe closed'),
            running: msg('describe'),
          },
          'ui-compare-branches-dialog': {
            dismissed: msg('branch comparison closed'),
            running: msg('branch comparison'),
          },
          'ui-search-dialog': {
            dismissed: msg('search closed'),
            running: msg('search'),
            clearFlag: () => { dialogs.close('search'); },
          },
          'ui-remote-dialog': {
            dismissed: msg('remote management closed'),
            running: msg('remote update'),
            clearFlag: () => { dialogs.close('remotes'); },
          },
          // Closing this one DESTROYS the element (its render block is gated on
          // the repositoryHealth dialog), so it implements closeWhenIdle() and the
          // sweep hands the close over rather than orphaning a running gc.
          'ui-repository-health-dialog': {
            dismissed: msg('repository health closed'),
            running: msg('maintenance operation'),
            clearFlag: () => { dialogs.close('repositoryHealth'); },
          },
          'ui-worktree-dialog': {
            dismissed: msg('worktrees closed'),
            running: msg('worktree removal'),
            clearFlag: () => { dialogs.close('worktrees'); },
          },
          'ui-submodule-dialog': {
            dismissed: msg('submodules closed'),
            running: msg('submodule removal'),
            clearFlag: () => { dialogs.close('submodules'); },
          },
          'ui-lfs-dialog': {
            dismissed: msg('Git LFS closed'),
            running: msg('LFS prune'),
            clearFlag: () => { dialogs.close('lfs'); },
          },
          'ui-gpg-dialog': {
            dismissed: msg('signing settings closed'),
            running: msg('signing update'),
            clearFlag: () => { dialogs.close('gpg'); },
          },
          'ui-config-dialog': {
            dismissed: msg('configuration closed'),
            running: msg('configuration save'),
            clearFlag: () => { dialogs.close('config'); },
          },
          'ui-credentials-dialog': {
            dismissed: msg('credentials closed'),
            running: msg('credential test'),
            clearFlag: () => { dialogs.close('credentials'); },
          },
          'ui-hooks-dialog': {
            dismissed: msg('hooks closed'),
            running: msg('hook save'),
            clearFlag: () => { dialogs.close('hooks'); },
          },
          'ui-gitignore-dialog': {
            dismissed: msg('ignore rules closed'),
            running: msg('ignore rule update'),
            clearFlag: () => { dialogs.close('gitignore'); },
          },
          'ui-changelog-dialog': {
            dismissed: msg('changelog closed'),
            running: msg('changelog generation'),
          },
        },
      });

      // The open diff binds a click-time StatusEntry snapshot. Re-derive it
      // from every status refresh so a file that became conflicted since the
      // click (e.g. a merge run in an external terminal) hits the diff view's
      // isConflicted guards instead of rendering raw marker text — and stays
      // in sync in the other direction once it's resolved.
      if (this.diffFile && !repoChanged && newActiveRepo) {
        const fresh =
          newActiveRepo.status.find(
            (f) => f.path === this.diffFile!.path && f.isStaged === this.diffFile!.isStaged
          ) ?? newActiveRepo.status.find((f) => f.path === this.diffFile!.path);
        // Only swap on a real transition — reassigning every refresh would
        // needlessly reload the visible diff.
        if (
          fresh &&
          (fresh.isConflicted !== this.diffFile.isConflicted ||
            fresh.status !== this.diffFile.status)
        ) {
          this.diffFile = fresh;
        } else if (!fresh && this.diffFile.isConflicted) {
          // A conflicted file that left the status entirely was resolved and
          // committed (e.g. Complete Merge) — close the diff rather than
          // showing a permanently stale "has merge conflicts" interstitial.
          // Not a gesture, but the same unmount: if the user was mid-edit on
          // that file the typed text goes with the pane, so say so.
          this.warnIfDiscardingEdits();
          this.diffFile = null;
          dialogs.close('diff');
        }
      }

      // Start/stop per-repo services as tabs open and close. Every OPEN repo
      // gets a watcher (not just the active one) so background repos don't go
      // silently stale; closed repos release their watcher and search index.
      const openPaths = new Set(state.openRepositories.map((r) => r.repository.path));
      for (const path of openPaths) {
        if (!this.watchedRepoPaths.has(path)) {
          watcherService.startWatching(path).catch((err) => {
            // watcher.service already warns the user that auto-refresh is
            // unavailable (with the actionable cause); don't toast twice
            log.warn('Failed to start file watcher:', err);
          });
          const autoFetchInterval = settingsStore.getState().autoFetchInterval;
          if (autoFetchInterval > 0) {
            this.startAutoFetchLogged(path, autoFetchInterval);
          }
          // Populate tab badge data (dirty dot, ahead/behind) — background
          // tabs are never rendered by the status/branch panels, so without
          // this a restored-but-never-activated tab shows no badges at all
          this.enqueueBadgeHydration(path);
        }
      }
      for (const path of this.watchedRepoPaths) {
        if (!openPaths.has(path)) {
          this.teardownRepoServices(path);
        }
      }
      this.watchedRepoPaths = openPaths;

      // Clear view state when switching repositories
      if (repoChanged) {
        this.commandPaletteRequestId++;
        dialogs.close('commandPalette');
        this.commandPaletteRepositoryPath = null;
        this.commandPaletteQuery = '';
        this.paletteBranches = [];
        this.paletteTrackedFiles = [];
        // Clear selected commit and refs
        this.selectedCommit = null;
        this.selectedCommitRefs = [];
        // Tower layout (G3): a ref filter is repo-scoped — the previous repo's
        // branch/tag means nothing here, so the filter dies with the tab switch.
        this.activeRefFilter = null;
        // Tower layout (G4): same for the drill-down — the drilled commit is
        // from the previous repo and its detail view would fetch there.
        this.openCommitOid = null;
        // The graph clears its own selection on a repository switch without
        // announcing it (there is no commit to announce), so the multi-select
        // list has to be dropped here or it would keep describing the
        // previous repo's commits.
        this.selectedCommits = [];
        // Tower rewrite Task 4: the nav stack is repo-scoped too — the
        // recorded views are the previous repo's.
        this.resetNavStacks();

        // Same gesture-owned teardown as handleCloseDiff: the tab switch
        // unmounts the editor along with the pane.
        this.warnIfDiscardingEdits();

        // Close any open overlays
        dialogs.close('diff');
        this.diffFile = null;
        this.diffCommitFile = null;
        dialogs.close('blame');
        this.blameFile = null;
        this.blameCommitOid = null;
        dialogs.close('fileHistory');

        // Clear search filter
        this.searchFilter = null;

        // Load profile for new repository and check integration
        if (newActiveRepo) {
          gitService.loadProfileForRepository(newActiveRepo.repository.path);
          // Only check integration / build indexes if not restoring repos on
          // startup (restore handles the final active repo itself)
          if (!this.isRestoringRepositories) {
            this.checkRepositoryIntegration(newActiveRepo.repository.path);
            // Indexes build lazily on first activation of a tab
            this.ensureRepoIndexes(newActiveRepo.repository.path);
          }
          // Load remotes if they have never been read for this tab (the store
          // seeds an empty list), or if the last read found none — a remote
          // may have been added from outside the app since.
          if (!newActiveRepo.remotesLoaded || newActiveRepo.remotes.length === 0) {
            this.loadRepositoryRemotes(newActiveRepo.repository.path);
          }
          // If this repo changed while it was a background tab, its store
          // data and graph are stale — refresh now that it's visible.
          if (this.staleRepoPaths.delete(newActiveRepo.repository.path)) {
            this.handleRefresh();
          }
        }
      }
    });
    this.unsubscribeUi = uiStore.subscribe((state) => {
      this.leftPanelVisible = state.panels.left.isVisible;
      this.globalLoading = state.globalLoading;
      // Persist on every UI change — cheap writes, and it keeps the flag in
      // sync no matter which surface toggles the panel (palette, shortcut,
      // toolbar).
      saveBoolean('gn-left-panel-visible', state.panels.left.isVisible);
    });
    // Hydrate panel visibility from localStorage AFTER the subscription is
    // wired: the store is the source of truth for both the DOM classes and
    // the persisted flag, and the subscription is what mirrors store state
    // into local render state — hydrating first would notify nobody.
    // (S5b Task 8: the right panel's visibility key is retired — ignored on
    // read, never migrated, per the design doc's cleanup section.)
    const storedLeftVisible = loadBoolean('gn-left-panel-visible', true);
    const uiState = uiStore.getState();
    if (storedLeftVisible !== uiState.panels.left.isVisible) {
      uiStore.setState((state) => ({
        panels: {
          ...state.panels,
          left: { ...state.panels.left, isVisible: storedLeftVisible },
        },
      }));
    }
    // Subscribe to file watcher events (routing logic in handleWatcherEvent)
    this.unsubscribeWatcher = watcherService.onFileChange(this.handleWatcherEvent);
    document.addEventListener('keydown', this.boundHandleKeyDown);
    document.addEventListener('contextmenu', this.handleContextMenu);
    window.addEventListener('repository-refresh', this.handleWindowRefresh);
    window.addEventListener('remote-operation-refresh', this.handleRemoteOperationRefresh);
    window.addEventListener('trigger-pull', this.handleTriggerPull);
    window.addEventListener('force-delete-branch', this.handleForceDeleteBranch as EventListener);
    window.addEventListener('open-settings', this.handleOpenSettings);
    window.addEventListener('open-git-config', this.handleOpenGitConfig);
    window.addEventListener('trigger-abort', this.handleTriggerAbort);
    window.addEventListener('force-push', this.handleForcePush);
    window.addEventListener('force-push-tag', this.handleForcePushTag);
    window.addEventListener('wc-committed', this.handleWcCommitted);
    this.addEventListener('open-conflict-dialog', this.handleOpenConflictDialogEvent);
    this.addEventListener('merge-conflict', this.handleMergeConflictEvent);
    this.addEventListener('gitflow-initialized', this.handleGitflowEvent);
    this.addEventListener('gitflow-operation', this.handleGitflowEvent);
    // Host-level, so it catches the event once wherever the dialog is mounted.
    // Do NOT also bind @rebase-complete on the dialog element: the event
    // bubbles composed, so both would fire and every rebase would run two full
    // refreshes (two open_repository round trips, two graph rebuilds).
    this.addEventListener('rebase-complete', this.handleRebaseComplete);
    this.addEventListener('show-commit', this.handleShowCommitEvent);
    window.addEventListener('settings-changed', this.handleSettingsChanged);
    window.addEventListener(REPOSITORY_SCAN_OFFER_EVENT, this.handleRepositoryScanOffer);
    window.addEventListener(REPOSITORY_SCAN_RESOLVED_EVENT, this.handleRepositoryScanResolved);
    // OS folder drops open repositories from anywhere in the app, not just
    // the welcome screen.
    void this.setupWindowDropListener();

    // Load vim mode from keyboard service
    this.vimMode = keyboardService.isVimMode();

    // Set up remote operation event listeners (for auto-fetch notifications)
    gitService.setupRemoteOperationListeners();

    // Record the backend's real `git` invocations (interactive rebase, force
    // push, difftool, LFS, …) into the Output panel's log.
    void startGitCommandLogging();

    // Load profiles
    gitService.loadProfiles();

    // Check for unified profiles migration
    this.checkUnifiedProfilesMigration();

    // Start periodic token validation for integration accounts
    unifiedProfileService.startPeriodicTokenValidation();

    // Restore previously open repositories
    this.restorePersistedRepositories();

    // Load workspaces
    this.loadWorkspaces();

    // Set up auto-fetch based on settings
    this.setupAutoFetch();

    // macOS only (no-op elsewhere): keep the sidebar vibrancy material in
    // step with the app theme (macos-support Task 9).
    this.setupVibrancyThemeSync();

    // Set up window focus handler for fetch-on-focus
    this.focusHandler = () => {
      if (!settingsStore.getState().fetchOnFocus || !this.activeRepository) return;
      // "Fetch on Window Focus" used to call getRemoteStatus, which only runs
      // graph_ahead_behind over refs already on disk — no network. It
      // recomputed a number that could not have changed, so the setting never
      // did anything. Fetch first, then read the counts — via the background
      // route, because alt-tabbing back into the app is not a gesture that
      // should raise a native "Allow fetch?" modal.
      // Pinned: the user can switch tabs during the fetch; the result belongs
      // to the repo it was started for, so the write below is keyed by that
      // path rather than gated on whichever tab is active when it lands —
      // which is also why the focus fetch now refreshes that repo's TAB badge,
      // which it previously left stale.
      const repoPath = this.activeRepository.repository.path;
      // Alt-tabbing repeatedly used to start a fetch per focus event; on a hung
      // remote they stacked with nothing to cancel them.
      if (this.focusFetchInFlight.has(repoPath)) return;
      this.focusFetchInFlight.add(repoPath);
      void (async () => {
        try {
        await gitService.fetchInBackground(repoPath);
        const result = await gitService.getRemoteStatus(repoPath);
        if (result.success && result.data) {
          this.applyAheadBehind(repoPath, result.data.ahead, result.data.behind);
        }
        } finally {
          this.focusFetchInFlight.delete(repoPath);
        }
      })();
    };
    window.addEventListener('focus', this.focusHandler);

    // Listen for auto-fetch events
    this.setupAutoFetchListeners();

    // Set up update notification listeners
    this.setupUpdateListeners();

    // Initialize OAuth deep link listener
    initOAuthListener().catch((e) => {
      log.warn('Failed to initialize OAuth listener:', e);
    });

    // Register keyboard shortcuts
    registerDefaultShortcuts({
      navigateUp: () => this.commitList?.navigatePrevious?.(),
      navigateDown: () => this.commitList?.navigateNext?.(),
      navigateFirst: () => this.commitList?.navigateFirst?.(),
      navigateLast: () => this.commitList?.navigateLast?.(),
      pageUp: () => this.commitList?.navigatePageUp?.(),
      pageDown: () => this.commitList?.navigatePageDown?.(),
      // The toolbar's Back/Forward titles promise Alt+←/→; bind them to the
      // same handlers the buttons emit nav-back/nav-forward for.
      navBack: () => this.handleNavBack(),
      navForward: () => this.handleNavForward(),
      // P3-a K1: the former selectCommit/commit no-op handlers are gone —
      // Enter/Ctrl+Enter are handled by the focused component (commit list,
      // working-copy composer) or vim mode; the global registrations only
      // swallowed the combos.
      stageAll: this.requiresRepository(() => this.handleStageAll()),
      unstageAll: this.requiresRepository(() => this.handleUnstageAll()),
      refresh: () => this.handleRefresh(),
      search: () => this.handleToggleSearch(),
      openSettings: () => { dialogs.open('settings'); },
      openShortcuts: () => { dialogs.open('shortcuts'); },
      toggleLeftPanel: () => this.toggleLeftPanel(),
      toggleTerminal: this.requiresRepository(() => this.toggleTerminalPanel()),
      openCommandPalette: () => this.openCommandPalette(),
      openReflog: this.requiresRepository(() => { dialogs.open('reflog'); }),
      // Wrapped like the palette entries: pressing Ctrl+Shift+F on the welcome
      // screen used to do nothing at all while the same command from the
      // palette explained that a repository is needed.
      fetch: this.requiresRepository(() => this.handleFetch()),
      pull: this.requiresRepository(() => this.handlePull()),
      push: this.requiresRepository(() => this.handlePush()),
      createStash: this.requiresRepository(() => this.handleCreateStash()),
      createBranch: this.requiresRepository(() => this.createBranchDialog?.open()),
      // P3-a K5: tag dialog, prefilled switch-branch palette (same constant
      // the branch list's context menu uses), and redo. Ctrl+Z stays on
      // reflog (Q-P3-4); undo-last-action remains palette-only.
      createTag: this.requiresRepository(() => this.createTagDialog?.open()),
      switchBranch: this.requiresRepository(() => {
        void this.openCommandPalette(SWITCH_BRANCH_PALETTE_QUERY());
      }),
      redoLastAction: this.requiresRepository(() => {
        void this.handleRedoLastGitAction();
      }),
      // P3-b K4: F6 / Shift+F6 toggle focus between the center pane and the
      // detail dock (S5B-R6 — two surfaces, one symmetric toggle).
      cycleFocus: () => this.cycleCenterDockFocus(),
      closeDiff: () => this.handleCloseOverlay(),
      nextTab: () => this.cycleRepositoryTab(1),
      previousTab: () => this.cycleRepositoryTab(-1),
      selectTab: (index) => repositoryStore.getState().setActiveIndex(index),
    });

    // Wire the application menubar's key-press watcher. AFTER
    // registerDefaultShortcuts, so the guard sees the bindings that exist.
    this.setupAppMenu();

    // Subscribe to progress updates
    this.progressUnsubscribe = progressService.subscribe((operations) => {
      this.progressOperations = operations;
    });
  }

  protected firstUpdated(): void {
    // Tower rewrite Task 4: seed the nav stack with the landing state so the
    // first gesture records a real "back to" entry (an empty stack would
    // auto-seed with the POST-change state and lose the landing).
    this.resetNavStacks();
  }

  // SAFETY: All event listeners registered in connectedCallback are properly removed here.
  // Verified: every addEventListener has a corresponding removeEventListener below.
  disconnectedCallback(): void {
    super.disconnectedCallback();
    stopGitCommandLogging();
    this.unsubscribeRefOps?.();
    this.unsubscribeRefOps = undefined;
    this.unsubscribeDialogs?.();
    this.unsubscribeDialogs = undefined;
    this.unsubscribe?.();
    this.unsubscribeUi?.();
    this.unsubscribeWatcher?.();
    if (this.refsChangedDebounceTimer) {
      clearTimeout(this.refsChangedDebounceTimer);
    }
    if (this.workingTreeRefreshTimer !== null) {
      clearTimeout(this.workingTreeRefreshTimer);
      this.workingTreeRefreshTimer = null;
    }
    for (const timer of this.badgeHydrationTimers.values()) {
      clearTimeout(timer);
    }
    this.badgeHydrationTimers.clear();
    for (const timer of this.remotesReloadTimers.values()) {
      clearTimeout(timer);
    }
    this.remotesReloadTimers.clear();
    // Tear down per-repo backend services so a remount (hot reload, tests)
    // doesn't leave orphaned watchers, auto-fetch tasks, or commit indexes
    // running. Uses the exact same teardown as
    // closing a tab so the two paths can't drift.
    for (const path of this.watchedRepoPaths) {
      this.teardownRepoServices(path);
    }
    this.watchedRepoPaths.clear();
    this.staleRepoPaths.clear();
    this.cancelPendingResizeFrame();
    this.resizePendingClientX = null;
    document.removeEventListener('mousemove', this.boundHandleMouseMove);
    document.removeEventListener('mouseup', this.boundHandleMouseUp);
    document.removeEventListener('keydown', this.boundHandleKeyDown);
    document.removeEventListener('contextmenu', this.handleContextMenu);
    window.removeEventListener('repository-refresh', this.handleWindowRefresh);
    window.removeEventListener('remote-operation-refresh', this.handleRemoteOperationRefresh);
    window.removeEventListener('trigger-pull', this.handleTriggerPull);
    window.removeEventListener('force-delete-branch', this.handleForceDeleteBranch as EventListener);
    window.removeEventListener('open-settings', this.handleOpenSettings);
    window.removeEventListener('open-git-config', this.handleOpenGitConfig);
    window.removeEventListener('trigger-abort', this.handleTriggerAbort);
    window.removeEventListener('force-push', this.handleForcePush);
    window.removeEventListener('force-push-tag', this.handleForcePushTag);
    window.removeEventListener('wc-committed', this.handleWcCommitted);
    this.removeEventListener('open-conflict-dialog', this.handleOpenConflictDialogEvent);
    this.removeEventListener('merge-conflict', this.handleMergeConflictEvent);
    this.removeEventListener('gitflow-initialized', this.handleGitflowEvent);
    this.removeEventListener('gitflow-operation', this.handleGitflowEvent);
    this.removeEventListener('rebase-complete', this.handleRebaseComplete);
    this.removeEventListener('show-commit', this.handleShowCommitEvent);
    window.removeEventListener('settings-changed', this.handleSettingsChanged);
    window.removeEventListener(REPOSITORY_SCAN_OFFER_EVENT, this.handleRepositoryScanOffer);
    window.removeEventListener(REPOSITORY_SCAN_RESOLVED_EVENT, this.handleRepositoryScanResolved);
    this.dropUnlisten?.();
    this.dropUnlisten = undefined;
    gitService.cleanupRemoteOperationListeners();
    // Clean up auto-fetch
    this.autoFetchUnsubscribe?.();
    // Clean up the macOS vibrancy theme channel (Task 9)
    this.vibrancyThemeUnsubscribe?.();
    this.vibrancyThemeUnsubscribe = undefined;
    this.vibrancySystemThemeCleanup?.();
    this.vibrancySystemThemeCleanup = undefined;
    if (this.focusHandler) {
      window.removeEventListener('focus', this.focusHandler);
    }
    window.removeEventListener('resize', this.boundHandleWindowResize);
    if (this.persistWidthsTimer !== null) {
      clearTimeout(this.persistWidthsTimer);
      this.persistWidthsTimer = null;
    }
    // Stop periodic token validation
    unifiedProfileService.stopPeriodicTokenValidation();
    // Clean up update listeners. The update service hands back raw Tauri
    // unlisten closures, which reject where there is no event bridge — and a
    // teardown has no one to hand that rejection to.
    this.updateUnlisteners.forEach((unlisten) => safeUnlisten(unlisten));
    this.updateUnlisteners = [];
    // Unsubscribe from progress service
    this.progressUnsubscribe?.();
    // Tear down the menubar wiring.
    this.appMenuWatchDispose?.();
    this.appMenuWatchDispose = undefined;
    this.removeEventListener(MENU_ACTION_EVENT, this.onMenuActionEvent);
    // Tear down the native menu bridge (macOS support, Task 6).
    this.disposeNativeMenuSync?.();
    this.disposeNativeMenuSync = null;
    this.disposeNativeMenuListener?.();
    this.disposeNativeMenuListener = null;
  }

  private async checkUnifiedProfilesMigration(): Promise<void> {
    try {
      // Initialize unified profiles - this loads profiles and checks migration
      await unifiedProfileService.initializeUnifiedProfiles();

      // Check if migration is still needed (user hasn't migrated yet)
      const needsMigration = await unifiedProfileService.checkMigrationNeeded();
      if (needsMigration) {
        // Show migration dialog after a short delay to let the UI settle
        setTimeout(() => {
          dialogs.open('migration');
        }, 500);
      }
    } catch (error) {
      log.error('Failed to initialize unified profiles:', error);
      showToast(
        error instanceof Error ? error.message : msg('Failed to initialize unified profiles'),
        'error'
      );
    }
  }

  private async setupUpdateListeners(): Promise<void> {
    // Update available - show notification
    const unlistenAvailable = await updateService.onUpdateAvailable((event) => {
      showToast(
        msg(str`Update available: v${event.latestVersion}`),
        'info',
        10000
      );
    });
    this.updateUnlisteners.push(unlistenAvailable);

    // Update downloading
    const unlistenDownloading = await updateService.onUpdateDownloading(() => {
      showToast(msg('Downloading update...'), 'info', 5000);
    });
    this.updateUnlisteners.push(unlistenDownloading);

    // Update ready - will restart
    const unlistenReady = await updateService.onUpdateReady(() => {
      showToast(msg('Update installed - restarting...'), 'success', 3000);
    });
    this.updateUnlisteners.push(unlistenReady);

    // Update error
    const unlistenError = await updateService.onUpdateError((error) => {
      showToast(msg(str`Update failed: ${error.message}`), 'error', 8000);
    });
    this.updateUnlisteners.push(unlistenError);
  }

  /**
   * Check if repository has integration configured and suggest if not
   */
  private async checkRepositoryIntegration(repoPath: string): Promise<void> {
    // Don't check the same repo twice - add immediately to prevent race conditions
    if (this.shownIntegrationSuggestions.has(repoPath)) {
      return;
    }
    this.shownIntegrationSuggestions.add(repoPath);

    try {
      const suggestion = await gitService.detectRepositoryIntegration(repoPath);

      if (suggestion && !suggestion.isConfigured) {
        const features = suggestion.features.slice(0, 2).join(', ');
        showToast(
          msg(str`${suggestion.providerName} repository detected. Connect to enable ${features}.`),
          'info',
          12000,
          {
            label: msg('Configure'),
            callback: () => this.openIntegrationDialog(suggestion.provider),
          }
        );
      }
    } catch {
      // Silently fail - this is a nice-to-have feature
    }
  }

  private openIntegrationDialog(provider: string | null): void {
    // Suggestion-driven open: standalone (no return target, no auto-attach).
    switch (provider) {
      case 'github':
        this.openIntegrationStandalone('github');
        break;
      case 'gitlab':
        this.openIntegrationStandalone('gitlab');
        break;
      case 'bitbucket':
        this.openIntegrationStandalone('bitbucket');
        break;
      case 'ado':
        this.openIntegrationStandalone('azure-devops');
        break;
      case 'oidc':
        this.openIntegrationStandalone('oidc');
        break;
    }
  }

  private handleKeyDown(_e: KeyboardEvent): void {
    // Keyboard shortcuts are handled by the keyboard service.
    //
    // There used to be a `?` arm here "because of the shift key". It matched
    // with no input-focus check and called preventDefault(), so typing a
    // question mark ANYWHERE — commit message, search, branch-rename prompt,
    // hook editor — was impossible: the character was swallowed and the
    // shortcuts dialog opened instead. keyboard.service registers the same
    // shortcut and does bail inside inputs, but it bails by returning, and
    // stopPropagation cannot suppress a sibling listener on the same node,
    // so this copy always won. The guarded registration is the only one now.
  }

  /**
   * Walk a DOM subtree, descending through shadow roots, for a blocking
   * overlay: any open ui-modal, or any dialog reflecting `open`.
   */
  private static containsOpenModal(
    root: ParentNode,
    seen: Set<ShadowRoot>,
    depth = 0,
  ): boolean {
    if (depth > 10) return false;
    for (const el of root.querySelectorAll('*')) {
      const tag = el.tagName;
      if (tag === 'UI-MODAL' && el.hasAttribute('open')) return true;
      if (tag.startsWith('UI-') && tag.endsWith('-DIALOG') && el.hasAttribute('open')) return true;
      const shadow = el.shadowRoot;
      if (shadow && !seen.has(shadow)) {
        seen.add(shadow);
        if (AppShell.containsOpenModal(shadow, seen, depth + 1)) return true;
      }
    }
    return false;
  }

  /**
   * True when any dialog is showing a blocking overlay.
   *
   * Walks from document.body, not from this element. Two earlier attempts
   * drifted by enumerating dialogs; the third fixed that but still hard-coded
   * its ROOT as app-shell's renderRoot, which made ui-prompt-dialog invisible
   * by construction — showPrompt appends that singleton to document.body, so
   * it is app-shell's SIBLING. Escape then closed the diff behind an open
   * prompt as soon as focus left its autofocused input (the keyboard service's
   * composedPath bail only covers the input itself). Starting at the document
   * subsumes app-shell, the sidebar, the toolbar and anything body-level, so
   * the root is no longer a choice that can be wrong.
   */
  private hasModalDialogOpen(): boolean {
    return AppShell.containsOpenModal(document.body, new Set<ShadowRoot>());
  }

  /**
   * True when a dialog owned by the LEFT PANEL is open. Hiding the panel with
   * one of those up makes it invisible without closing it — the overlay is
   * inside the `display: none` subtree — while it still owns Escape, so the
   * key goes dead app-wide with no visible cause.
   */
  private hasSidebarDialogOpen(): boolean {
    const panel = this.renderRoot.querySelector('ui-sidebar');
    return panel?.shadowRoot
      ? AppShell.containsOpenModal(panel.shadowRoot, new Set<ShadowRoot>())
      : false;
  }

  /**
   * Hiding the left panel is refused while it hosts an open dialog — see
   * hasSidebarDialogOpen. Revealing it is always allowed.
   */
  /** Show or hide the embedded terminal. Hiding never stops its shells. */
  toggleTerminalPanel(): void {
    dialogs.setOpen('terminalPanel', !dialogs.isOpen('terminalPanel'));
  }

  /**
   * Show the terminal pane and start another shell in it. When opening the
   * pane auto-starts its first shell, the panel's in-flight guard makes this
   * call a no-op, so the user still gets exactly one new terminal.
   */
  openNewTerminal(): void {
    dialogs.open('terminalPanel');
    void this.updateComplete.then(() => this.terminalPanel?.newTerminal());
  }

  toggleLeftPanel(): void {
    if (this.leftPanelVisible && this.hasSidebarDialogOpen()) {
      showToast(msg('Close the open dialog before hiding the sidebar'), 'info');
      return;
    }
    uiStore.getState().togglePanel('left');
  }

  /**
   * Closing this dialog DESTROYS it (its whole block is behind a conditional),
   * so a dismissal mid-gc leaves `git gc --aggressive` running with no surface
   * and lets a reopened, freshly-constructed dialog start a second one. Refuse
   * while an action is in flight and re-assert the modal, mirroring the
   * in-flight guards on the clean and reflog dialogs.
   */
  private handleRepositoryHealthClose = (): void => {
    if (this.repositoryHealthDialog?.isRunning) {
      const modal = this.renderRoot.querySelector('ui-modal[modalTitle="Repository Health"]');
      if (modal) (modal as HTMLElement & { open: boolean }).open = true;
      return;
    }
    dialogs.close('repositoryHealth');
  };

  private handleCloseOverlay(): void {
    // Close any open overlay in priority order
    if (this.hasModalDialogOpen()) {
      // A modal owns this Escape and dismisses itself, through ui-modal's
      // handler or its own — each now gated on being the TOPMOST overlay.
      //
      // This arm is FIRST. The shortcuts and command-palette arms used
      // to precede it and closed unconditionally, without consulting the
      // stack: opening the undo-history dialog over the shortcuts dialog and
      // pressing Escape once closed BOTH. Both dialogs clear their own flag
      // through their `close` event, so letting the topmost one dismiss itself
      // is all that is needed.
      // Stop here so one keypress cannot also close the diff behind it, and
      // so a dialog that deliberately blocks dismissal mid-operation does not
      // leak the key either.
      //
      // This subsumes the old reflog arm, which assumed reflog was always
      // topmost: a dialog opened over it (via the palette) made Escape discard
      // the reflog session underneath. The dialog's own handler applies the
      // isResetting guard and its `close` event closes the reflog dialog.
      return;
    } else if (dialogs.isOpen('diff')) {
      this.handleCloseDiff();
    } else if (dialogs.isOpen('blame')) {
      this.handleCloseBlame();
    } else if (dialogs.isOpen('fileHistory')) {
      this.handleCloseFileHistory();
    }
  }

  private handleAutoStashToast(
    data: gitService.CheckoutWithStashResult,
    refName: string,
    repoPath: string,
  ): void {
    if (data.stashed && data.stashConflict) {
      showToast(msg(str`Switched to ${refName} — stash conflicts need resolution`), 'warning');
      // Open the conflict dialog so the user can resolve the failed stash pop.
      // Auto-stash is pop semantics: the entry must be dropped once its changes
      // are applied and resolved. Identified by oid rather than assumed to sit
      // at index 0 — checkout_with_autostash no longer trusts that position
      // either, because another surface or a terminal can push a stash in
      // between and renumber the list.
      this.conflictOperationType = 'stash';
      this.resetConflictDetailState();
      this.conflictStashOid = data.stashOid ?? null;
      this.conflictDropStashOnComplete = true;
      this.openConflictDialogPinned(repoPath);
      this.refreshConflictDialogRepo(repoPath);
    } else if (data.stashed && data.stashApplied) {
      showToast(data.message, data.message.includes('staged status was not preserved') ? 'warning' : 'info');
    } else if (data.stashed && !data.stashApplied) {
      showToast(data.message, 'warning');
    }
  }

  /** P2b slice 1: a commit dropped on the HEAD branch row (ui-branch-list,
   *  'cherry-pick-request' bubbling composed out of the sidebar aside). Open
   *  the cherry-pick dialog with the carried commit — slice 1 is the dialog's
   *  first caller. The dialog pins repo/branch at open and claims the ref-op
   *  lock itself when executing (with its own refusal toast). */
  private handleCherryPickRequest(e: CustomEvent<{ commit: Commit }>): void {
    this.cherryPickDialog?.open(e.detail.commit);
  }

  /** P2b slice 4: a stash dropped on the HEAD branch row ('stash-apply-request'
   *  bubbling composed out of the sidebar aside). Relay to the stashes center
   *  pane's public entry — the panel runs the whole flow (lock, oid-resolved
   *  index, apply, conflict dialog, refresh) itself; the shell does no git
   *  work here. */
  private handleStashApplyRequest(e: CustomEvent<{ stash: Stash }>): void {
    this.stashList?.applyStashFromDrag(e.detail.stash);
  }

  /**
   * P3-a K5 (S5A-R5): the undo/redo of the last git action, ONE implementation
   * shared by the command palette entries and the Ctrl+Shift+Z binding. The
   * bodies moved here verbatim from palette-commands.ts (claim the ref-op
   * lock, run, toast, refresh); callers wrap with requiresRepository.
   */
  async handleUndoLastGitAction(): Promise<void> {
    if (!this.activeRepository) return;
    const repoPath = this.activeRepository.repository.path;
    if (!this.claimRefOperation(repoPath)) {
      this.warnRepositoryBusy();
      return;
    }
    try {
      const result = await gitService.undoLastAction(repoPath);
      if (result.success && result.data) {
        showToast(msg(str`Undid action: ${result.data.description}`), 'success');
        await this.handleRefresh();
      } else {
        showToast(result.error?.message ?? msg('Nothing to undo'), 'info');
      }
    } finally {
      this.releaseRefOperation(repoPath);
    }
  }

  async handleRedoLastGitAction(): Promise<void> {
    if (!this.activeRepository) return;
    const repoPath = this.activeRepository.repository.path;
    if (!this.claimRefOperation(repoPath)) {
      this.warnRepositoryBusy();
      return;
    }
    try {
      const result = await gitService.redoLastAction(repoPath);
      if (result.success && result.data) {
        showToast(msg(str`Redid action: ${result.data.description}`), 'success');
        await this.handleRefresh();
      } else {
        showToast(result.error?.message ?? msg('Nothing to redo'), 'info');
      }
    } finally {
      this.releaseRefOperation(repoPath);
    }
  }

  /**
   * P3-b K4 (S5B-R6): toggle focus between the center pane and the detail
   * dock. Where focus already is decides the direction (no stored flag — a
   * mid-cycle mouse click must not desynchronize a toggle). Landing on the
   * center prefers the FIRST ROW so a following s/u stays on the working
   * copy's local keyboard path; the hosts get tabindex="-1" as the
   * no-rows/no-list fallback. Repository-independent: focus is view state.
   */
  cycleCenterDockFocus(): void {
    const root = this.shadowRoot;
    if (!root) return;
    const dock = root.querySelector('ui-right-pane') as HTMLElement | null;
    if (!dock) return;
    const center = (this.centerMode === 'graph'
      ? root.querySelector('ui-commit-list')
      : root.querySelector('ui-working-copy')) as HTMLElement | null;
    if (!center) return;

    const active = root.activeElement;
    const inCenter = !!active && (active === center || center.contains(active));
    if (inCenter) {
      // From the center to the dock.
      dock.tabIndex = -1;
      dock.focus();
    } else {
      // Landing on the center prefers the FIRST ROW so a following s/u stays
      // on the working copy's local keyboard path; the hosts get
      // tabindex="-1" as the no-rows/no-list fallback.
      const firstRow =
        center.querySelector<HTMLElement>('.wc-file') ??
        center.querySelector<HTMLElement>('.commit-row');
      if (firstRow) {
        firstRow.focus();
      } else {
        center.tabIndex = -1;
        center.focus();
      }
    }
  }

  private handleCherryPickComplete(e: CustomEvent): void {
    const { sourceCommit, noCommit, repositoryPath } = e.detail;
    if (noCommit) {
      showToast(msg(str`Staged changes from ${sourceCommit.oid.substring(0, 7)}`), 'success');
    } else {
      showToast(msg(str`Cherry-picked ${sourceCommit.oid.substring(0, 7)}`), 'success');
    }
    // Pinned refresh: after a mid-operation tab switch the cherry-pick
    // completed on the ORIGINATING repo — refreshing the active tab would
    // leave that repo's graph and state stale until the file watcher fires.
    this.refreshConflictDialogRepo(repositoryPath ?? null);
  }

  // Arrow + host-level listener (not an inline binding on one dialog):
  // interactive rebase is dispatched by BOTH the app-shell dialog and the
  // branch-list's own embedded dialog, and a bubbling host listener catches
  // either. The pinned refresh targets the repo the rebase ran on, which
  // may no longer be the active tab.
  private handleRebaseComplete = (e: Event): void => {
    const detail = (e as CustomEvent<{ repositoryPath?: string }>).detail;
    this.refreshConflictDialogRepo(detail?.repositoryPath ?? null);
  };

  // P2b slice 2: commit→commit reorder. The commit list runs the reorder
  // itself (claiming the ref-op lock) and dispatches reorder-complete carrying
  // the repo it operated on. Route it to the same canonical refresh as the
  // rebase: the pinned path refreshes the ORIGINATING repo when a mid-operation
  // tab switch left it backgrounded.
  private handleReorderComplete = (e: Event): void => {
    const detail = (e as CustomEvent<{ repositoryPath?: string }>).detail;
    this.refreshConflictDialogRepo(detail?.repositoryPath ?? null);
  };

  private handleCherryPickConflict(e: Event): void {
    const detail = (e as CustomEvent<{ repositoryPath?: string }>).detail;
    this.showCherryPickConflict(detail?.repositoryPath);
  }

  /**
   * The one "a cherry-pick stopped on conflicts" surface, shared by the
   * cherry-pick dialog's event and the graph's batch pick. Both leave the
   * repository in the same state, so both must reach the same dialog — a
   * second mechanism for the batch case would have to re-implement continue,
   * skip and abort.
   */
  private showCherryPickConflict(repositoryPath?: string): void {
    // Show conflict resolution dialog
    this.conflictOperationType = 'cherry-pick';
    this.resetConflictDetailState();
    this.openConflictDialogPinned(repositoryPath);
    notifyWarning(
      msg('Cherry-pick Conflict'),
      msg('Conflicts detected during cherry-pick. Please resolve conflicts to continue.'),
      !settingsStore.getState().showNativeNotifications
    );
    this.refreshConflictDialogRepo(repositoryPath ?? null);
  }

  private canResolveConflicts(state: string): boolean {
    // These operations can have conflicts that need resolution
    return ['cherrypick', 'merge', 'rebase', 'rebase-interactive', 'rebase-merge', 'revert'].includes(state);
  }

  /** True when the working tree has unmerged (conflicted) files. */
  private get hasConflictedFiles(): boolean {
    return (this.activeRepository?.status ?? []).some((f) => f.isConflicted);
  }

  /**
   * Derive which operation the current index conflicts belong to from the
   * repository state. A CLEAN state with conflicted files means a stash
   * apply conflicted — the only conflict source that leaves no in-progress
   * state. Returns null for states this dialog cannot drive (an external
   * `git am` / `git bisect`): its Complete does not run their --continue
   * and its stash-flavored Abort would discard the conflicted files while
   * leaving the operation wedged mid-flight.
   */
  private deriveConflictOperationType():
    | 'merge'
    | 'rebase'
    | 'cherry-pick'
    | 'revert'
    | 'stash'
    | null {
    const state = this.activeRepository?.repository.state ?? 'clean';
    if (state === 'cherrypick') return 'cherry-pick';
    if (state === 'rebase' || state === 'rebase-interactive' || state === 'rebase-merge') return 'rebase';
    if (state === 'revert') return 'revert';
    if (state === 'merge') return 'merge';
    if (state === 'clean') return 'stash';
    return null;
  }

  /**
   * Open the conflict dialog with the operation derived from repository state.
   * Used when the trigger carries no operation context (banner button, diff
   * view redirect, conflicted-file click).
   */
  private openConflictDialogFromState(initialFilePath?: string): void {
    if (!this.activeRepository) return;

    const operationType = this.deriveConflictOperationType();
    if (operationType === null) {
      showToast(
        msg(str`Conflicts from an external ${this.activeRepository.repository.state} operation — resolve them with git in a terminal`),
        'warning',
      );
      return;
    }
    this.conflictOperationType = operationType;
    this.resetConflictDetailState();
    // A state-derived stash conflict has unknown pop semantics — never drop a
    // stash entry we can't identify (completing keeps the stash), and the
    // source is only inferred (checkout -m / apply -3 look identical), so the
    // dialog must not promise the changes are safe in a stash.
    if (this.conflictOperationType === 'stash') {
      this.conflictDropStashOnComplete = false;
      this.conflictStashSourceCertain = false;
    }
    this.conflictInitialFilePath = initialFilePath ?? null;
    this.openConflictDialogPinned();
  }

  private handleOpenConflictDialog(): void {
    this.openConflictDialogFromState();
  }

  /** `pinnedRepoPath` is optional, so this must NEVER be bound directly as an
   * event handler — a MouseEvent would arrive in that slot and the lookup below
   * would silently find no repo, making Abort do nothing. Bind it as
   * `() => this.handleAbortOperation()`. */
  private async handleAbortOperation(pinnedRepoPath?: string): Promise<void> {
    if (this.abortInProgress) return;

    // An abort discards the in-progress operation AND any conflict resolution,
    // so a toast action must target the repo that failed, not the active tab.
    const repo = pinnedRepoPath
      ? repositoryStore
          .getState()
          .openRepositories.find((r) => r.repository.path === pinnedRepoPath)
      : this.activeRepository;
    if (!repo) return;

    const state = repo.repository.state;
    const path = repo.repository.path;
    let result;

    // Reject an unabortable state BEFORE prompting — otherwise the user
    // confirms a destructive action that was never going to run.
    if (!ABORTABLE_STATES.includes(state)) {
      showToast(msg(str`Cannot abort operation: ${state}`), 'error');
      return;
    }

    // Aborting throws away every conflict resolution made so far and restores
    // the pre-operation working tree. The conflict dialog's own Abort button
    // gates this behind an explicit confirmation panel; the banner button
    // reaches the same command, so it needs the same gate rather than being a
    // one-click path to the identical loss.
    // Claimed BEFORE the confirm, not after. There is an IPC round trip between
    // the click and the native dialog actually opening and taking focus, so a
    // double-click landed a second call while the flag was still false and
    // raised two abort prompts — the second then ran against an
    // already-restored tree with a stale `state` and reported a failure for an
    // operation that had in fact succeeded. Same reasoning as
    // gn-gitflow-panel's handleFinishFeature.
    //
    // The claim is on the SHARED working-tree lock, not just this banner's own
    // flag. An abort is a full working-tree restore, and this is the only
    // always-visible non-modal destructive control — so a hard reset from the
    // graph could run beside it in one direction, and a sidebar discard could
    // start during this confirm's IPC round trip in the other.
    if (!this.claimRefOperation(path)) {
      this.warnRepositoryBusy();
      return;
    }
    this.abortInProgress = true;

    const confirmed = await showConfirm(
      msg(str`Abort ${operationLabel(state)}?`),
      msg(str`This discards all conflict resolutions and restores the working tree to `) +
        msg(str`its state before the ${operationLabel(state)} began. This cannot be undone.`),
      'warning'
    );

    if (!confirmed) {
      this.abortInProgress = false;
      this.releaseRefOperation(path);
      return;
    }

    try {
      switch (state) {
        case 'cherrypick':
          result = await gitService.abortCherryPick({ path });
          break;
        case 'merge':
          result = await gitService.abortMerge({ path });
          break;
        case 'rebase':
        case 'rebase-interactive':
        case 'rebase-merge':
          result = await gitService.abortRebase({ path });
          break;
        case 'revert':
          result = await gitService.abortRevert({ path });
          break;
        default:
          // Unreachable while ABORTABLE_STATES gates entry above. Kept explicit
          // so that adding a state to that list without adding a case here
          // fails loudly instead of silently running an unrelated abort.
          showToast(msg(str`Cannot abort operation: ${state}`), 'error');
          return;
      }

      if (result.success) {
        showToast(msg(str`Aborted ${operationLabel(state)}`), 'success');
        // `path` was captured before the abort await — pin the refresh to it so
        // a mid-abort tab switch doesn't refresh the wrong repo.
        this.refreshConflictDialogRepo(path);
      } else {
        log.error('Abort failed:', result.error);
        showToast(result.error?.message || msg('Abort failed'), 'error');
      }
    } finally {
      this.abortInProgress = false;
      this.releaseRefOperation(path);
    }
  }

  /** `pinnedRepoPath` is optional, so this must NEVER be bound directly as an
   * event handler — see handleAbortOperation. Bind it as
   * `() => this.handleSkipOperation()`. */
  private async handleSkipOperation(pinnedRepoPath?: string): Promise<void> {
    if (this.skipInProgress) return;

    const repo = pinnedRepoPath
      ? repositoryStore
          .getState()
          .openRepositories.find((r) => r.repository.path === pinnedRepoPath)
      : this.activeRepository;
    if (!repo) return;

    const state = repo.repository.state;
    const path = repo.repository.path;
    let result;

    // Reject an unskippable state BEFORE doing anything, so the handler can
    // never run a skip the banner was not offering.
    if (!SKIPPABLE_STATES.includes(state)) {
      showToast(msg(str`Cannot skip operation: ${state}`), 'error');
      return;
    }

    // Same shared working-tree lock the banner's Abort claims, and for the same
    // reason: a skip restores the working tree, so a graph reset or a sidebar
    // discard must not run beside it.
    if (!this.claimRefOperation(path)) {
      this.warnRepositoryBusy();
      return;
    }
    this.skipInProgress = true;

    try {
      // Skip only discards the CURRENT pick — commits already applied stay. When
      // there are conflicted files there IS resolution work to lose, so gate it
      // like Abort; on an empty stop there is nothing to lose and a scary
      // confirm would be pure friction.
      // Gated on the TARGETED repo's status, not `hasConflictedFiles` — that
      // getter reads the ACTIVE tab, which is a different repository whenever
      // this runs with a pinned path.
      if ((repo.status ?? []).some((f) => f.isConflicted)) {
        const confirmed = await showConfirm(
          msg(str`Skip ${operationLabel(state)}?`),
          msg(str`This commit will not be applied and the conflict resolutions for it are `) +
            msg(str`discarded. Commits already applied stay, and the rest of the range continues.`),
          'warning'
        );
        if (!confirmed) return;
      }

      switch (state) {
        case 'cherrypick':
          result = await gitService.skipCherryPick({ path });
          break;
        case 'revert':
          result = await gitService.skipRevert({ path });
          break;
        default:
          // Unreachable while SKIPPABLE_STATES gates entry above. Kept explicit
          // so that adding a state to that list without adding a case here
          // fails loudly instead of silently running an unrelated skip.
          showToast(msg(str`Cannot skip operation: ${state}`), 'error');
          return;
      }

      if (result.success) {
        showToast(msg(str`Skipped ${operationLabel(state)}`), 'success');
        // `path` was captured before the skip await — pin the refresh to it so
        // a mid-skip tab switch doesn't refresh the wrong repo.
        this.refreshConflictDialogRepo(path);
      } else {
        log.error('Skip failed:', result.error);
        showToast(result.error?.message || msg('Skip failed'), 'error');
      }
    } finally {
      this.skipInProgress = false;
      this.releaseRefOperation(path);
    }
  }

  // Error suggestion action handlers
  /**
   * A suggestion toast lives 8 seconds and nothing clears toasts on a repo
   * switch, so an action clicked from one must run against the repo that
   * FAILED — not whichever tab happens to be active by then. Same reasoning as
   * handleForceDeleteBranch; these two were left resolving `activeRepository`.
   */
  private resolvePinnedRepo(repoPath?: string): string | null {
    if (!repoPath) return this.activeRepository?.repository.path ?? null;
    const open = repositoryStore
      .getState()
      .openRepositories.some((r) => r.repository.path === repoPath);
    if (!open) {
      showToast(msg('That repository is no longer open'), 'warning');
      return null;
    }
    return repoPath;
  }

  private handleTriggerPull = (e: Event): void => {
    const repoPath = this.resolvePinnedRepo(
      (e as CustomEvent<{ repoPath?: string }>).detail?.repoPath,
    );
    if (!repoPath) return;
    void this.handlePull(repoPath);
  };

  private handleForceDeleteBranch = (
    e: CustomEvent<{ branchName?: string; repoPath?: string }>
  ): void => {
    const branchName = e.detail?.branchName;
    const repoPath = e.detail?.repoPath;
    if (branchName && repoPath) {
      // The SHARED working-tree lock, not a private key. Its sibling
      // handleRefDeleteBranch says why: a delete can run concurrently with a
      // still-running merge or rebase, and this flag is the only thing
      // serializing them. Keying it privately left the toast button live while
      // every menu was greyed out.
      //
      // runRefExclusive reports the refusal itself, which matters here: a toast
      // action button carries no ?disabled binding, and clicking it destroys
      // the toast — so a silent refusal takes the affordance away with it.
      void this.runRefExclusive(repoPath, () =>
        this.forceDeleteBranch(branchName, repoPath),
      );
    }
  };

  private async forceDeleteBranch(branchName: string, repoPath: string): Promise<void> {
    // The repo comes from the event, NOT from activeRepository. This runs from
    // an 8-second error toast, and nothing clears toasts on a repository
    // switch — so resolving the repo at click time force-deleted from whichever
    // tab was active by then. With two repos both holding a branch of the same
    // name, that discarded unmerged commits in the repo the user never aimed at,
    // under a confirm quoting facts measured in the other one.
    const repo = repositoryStore
      .getState()
      .openRepositories.find((r) => r.repository.path === repoPath);
    if (!repo) {
      showToast(
        msg(str`Cannot force delete ${branchName}: its repository is no longer open`),
        'warning'
      );
      return;
    }

    // This fires from the "Force Delete" action on an error-suggestion toast,
    // i.e. one click away from an ordinary delete that just failed as unmerged.
    // Force-deleting discards commits that exist on no other ref, so it needs
    // its own gate — the sidebar escalation (ui-branch-list.ts) re-confirms
    // here too, and the toast button must not be the cheaper route to the same
    // irreversible outcome.
    const confirmed = await showConfirm(
      msg('Force Delete Branch'),
      msg(str`"${branchName}" in ${repo.repository.name} has commits that are not `) +
        msg(str`merged anywhere else. Force deleting it discards those commits `) +
        msg(str`permanently — they will be recoverable only through the reflog. `) +
        msg(str`Continue?`),
      'warning'
    );

    if (!confirmed) return;

    try {
      const result = await gitService.deleteBranch(repoPath, branchName, true);
      if (result.success) {
        this.refreshConflictDialogRepo(repoPath);
        showToast(msg(str`Force deleted branch ${branchName}`), 'success');
      } else {
        showToast(result.error?.message || msg('Force delete failed'), 'error');
      }
    } catch (err) {
      showToast(
        msg(str`Force delete failed: ${err instanceof Error ? err.message : msg('Unknown error')}`),
        'error'
      );
    }
  };

  private handleOpenSettings = (): void => {
    dialogs.open('settings');
  };

  /** Unlisten for the webview's OS drag/drop events. */
  private dropUnlisten?: UnlistenFn;

  /** Open the scan dialog on a folder the user picked (welcome screen). */
  private handleOpenRepositoryScan = (e: Event): void => {
    const detail = (e as CustomEvent<{ path?: string; mode?: 'scan' | 'offer' }>).detail;
    if (!detail?.path) return;
    this.repositoryScanPath = detail.path;
    this.repositoryScanMode = detail.mode ?? 'scan';
    this.repositoryScanRequest += 1;
    dialogs.open('repositoryScan');
  };

  /**
   * A folder dropped on the window is not a repository: offer to scan it or to
   * initialize one there. Fired on `window` by the drop service, which has no
   * component of its own.
   */
  private handleRepositoryScanOffer = (e: Event): void => {
    const detail = (e as CustomEvent<{ path?: string }>).detail;
    if (!detail?.path) return;
    this.repositoryScanPath = detail.path;
    this.repositoryScanMode = 'offer';
    this.repositoryScanRequest += 1;
    dialogs.open('repositoryScan');
  };

  /**
   * A folder the scan dialog is currently offering to scan or initialize has
   * just been opened as a repository — the user created or cloned one in it and
   * dropped it again, which is exactly the flow the re-drop exists for.
   *
   * The offer is now false ("This folder is not a Git repository") and its
   * Initialize action would hand a real repository to `init`, so the dialog
   * goes. It is closed rather than re-pointed: the drop already produced the
   * answer the dialog was asking about — a repository tab, plus its
   * "Opened <name>" toast — and there is nothing left to ask.
   *
   * ONLY those screens, which is what `isOfferingInitialize` names. Closing
   * unconditionally also threw away a list of results and the ticks made on it,
   * recoverable only by scanning the whole folder again, and aborted a walk the
   * user was still waiting on.
   */
  private handleRepositoryScanResolved = (e: Event): void => {
    const path = (e as CustomEvent<{ path?: string }>).detail?.path;
    if (!path || path !== this.repositoryScanPath) return;
    if (!dialogs.isOpen('repositoryScan')) return;
    const dialog = this.shadowRoot?.querySelector('ui-scan-repositories-dialog');
    if (dialog && !dialog.isOfferingInitialize) return;
    dialogs.close('repositoryScan');
  };

  /**
   * Hand a folder to the init dialog. Only one init dialog is mounted at a
   * time: the welcome screen owns it while no repository is open, the shell
   * owns it once one is.
   */
  private handleInitializeRepositoryRequest = async (e: Event): Promise<void> => {
    const path = (e as CustomEvent<{ path?: string }>).detail?.path;
    dialogs.close('repositoryScan');
    await this.updateComplete;
    const welcome = this.renderRoot.querySelector('ui-welcome');
    if (welcome) {
      welcome.openInitDialog(path);
      return;
    }
    const initDialog = this.renderRoot.querySelector('ui-init-dialog');
    if (initDialog) {
      initDialog.open(path);
      return;
    }
    showToast(msg('Could not open the Initialize Repository dialog'), 'error');
  };

  /** Start listening for folders dropped onto the window. */
  private async setupWindowDropListener(): Promise<void> {
    this.dropUnlisten = await startRepositoryDropListener((active) => {
      this.fileDragActive = active;
    });
  }

  /**
   * Open the Git Configuration dialog — where user.name/user.email are set.
   * Dispatched by the commit panel when there is no identity to sign off with,
   * so the warning it shows leads somewhere.
   */
  private handleOpenGitConfig = (): void => {
    dialogs.open('config');
  };

  // True while any integration dialog is open.
  private get integrationDialogOpen(): boolean {
    return dialogs.isOpen('gitHub') || dialogs.isOpen('gitLab') || dialogs.isOpen('bitbucket') || dialogs.isOpen('azureDevOps') || dialogs.isOpen('oidc');
  }

  // True only while a provider/OIDC dialog is open ON TOP of the profile manager
  // via the explicit "Connect a new account" flow. Drives the profile manager's
  // `demoted` (render-behind) visual. Unlike the old inference, opening a provider
  // dialog standalone (command palette) while the manager happens to be open does
  // NOT demote it — because no return context was set.
  private get profileManagerDemoted(): boolean {
    return this.integrationDialogOpen && this.integrationContext?.returnTo === 'profile-manager';
  }

  /**
   * Open a provider/OIDC dialog FROM the profile manager's connect flow. Captures
   * the explicit return context (from the event detail) so the provider dialog
   * shows a Back arrow + breadcrumb and, on close, returns here and (when the
   * context carries attach intent) attaches the connected account.
   */
  private handleOpenIntegrationFromManager(
    type: IntegrationType,
    e: CustomEvent<IntegrationOpenContext | undefined>,
  ): void {
    // The profile manager always sends an explicit context. Fall back to a
    // non-attaching context if somehow absent, so we never silently auto-attach.
    this.integrationContext = e.detail ?? {
      returnTo: 'profile-manager',
      integrationType: type,
      profileId: '',
      profileName: '',
      attach: false,
    };
    this.setIntegrationDialogOpen(type, true);
  }

  /**
   * Open a provider/OIDC dialog STANDALONE (command palette, dashboard, toolbar).
   * Clears any return context so the dialog shows no Back arrow and never
   * auto-attaches to a profile.
   */
  openIntegrationStandalone(type: IntegrationType): void {
    this.integrationContext = null;
    this.setIntegrationDialogOpen(type, true);
  }

  /**
   * "Connect to <provider>" announced by the pull-request list. The event
   * reached the shell only while the PR list lived in the left sidebar, whose
   * aside carried the listener; the tower mounts ui-pr-list in the CENTER pane
   * (ui-shell center-mode-pane), so the binding has to live on the element
   * that emits it. Both mounts share this handler.
   */
  private handleOpenProviderConnection = (
    e: CustomEvent<{ provider?: PullRequestProviderId }>,
  ): void => {
    const provider = e.detail?.provider;
    if (provider) this.openIntegrationStandalone(provider);
  };

  // Back arrow shows ONLY when the current provider dialog was opened with a
  // return target — derived from explicit context, not global manager state.
  private get integrationBackButton(): boolean {
    return this.integrationContext?.returnTo === 'profile-manager';
  }

  // Breadcrumb name shows only when the open was an attach flow.
  private get integrationAttachName(): string {
    return this.integrationContext?.attach ? this.integrationContext.profileName : '';
  }

  /**
   * "Create pull request..." on a branch in the sidebar.
   *
   * Routed to the provider dialog that ALREADY owns the create flow rather
   * than reimplemented: the dialog holds the form, the account selection, the
   * create call and its own success/error feedback. All this does is open the
   * right one on its create tab with the branch prefilled as the source.
   */
  private handleCreatePullRequest = async (
    e: CustomEvent<{
      provider?: PullRequestProviderId;
      sourceBranch?: string;
      baseBranch?: string;
    }>,
  ): Promise<void> => {
    const provider = e.detail?.provider;
    const sourceBranch = e.detail?.sourceBranch;
    if (!provider || !sourceBranch) return;

    this.openIntegrationStandalone(provider);
    // The dialogs are always rendered (only their `open` flag changes), but the
    // very first open still needs this render to land before the element and
    // its own update cycle are reachable.
    await this.updateComplete;

    switch (provider) {
      case 'github': {
        const dialog = this.githubDialog;
        if (!dialog) break;
        await dialog.updateComplete;
        dialog.startCreatePullRequest(sourceBranch, e.detail?.baseBranch);
        return;
      }
      case 'gitlab': {
        const dialog = this.gitlabDialog;
        if (!dialog) break;
        await dialog.updateComplete;
        dialog.startCreateMergeRequest(sourceBranch, e.detail?.baseBranch);
        return;
      }
      case 'bitbucket': {
        const dialog = this.bitbucketDialog;
        if (!dialog) break;
        await dialog.updateComplete;
        dialog.startCreatePullRequest(sourceBranch, e.detail?.baseBranch);
        return;
      }
      case 'azure-devops': {
        const dialog = this.azureDevOpsDialog;
        if (!dialog) break;
        await dialog.updateComplete;
        dialog.startCreatePullRequest(sourceBranch, e.detail?.baseBranch);
        return;
      }
    }

    // The dialog is open but could not be reached, so the create form was never
    // prefilled. Say so rather than leaving the user staring at a blank form
    // wondering which branch it is about.
    showToast(msg('Could not open the create form. Fill in the branch manually.'), 'error');
  };

  private setIntegrationDialogOpen(type: IntegrationType, open: boolean): void {
    switch (type) {
      case 'github': dialogs.setOpen('gitHub', open); break;
      case 'gitlab': dialogs.setOpen('gitLab', open); break;
      case 'bitbucket': dialogs.setOpen('bitbucket', open); break;
      case 'azure-devops': dialogs.setOpen('azureDevOps', open); break;
      case 'oidc': dialogs.setOpen('oidc', open); break;
    }
  }

  /**
   * A provider/OIDC dialog closed (via Back or ×). When it was opened from the
   * profile manager (explicit context present), deterministically return there
   * and run the explicit attach-after-connect. Otherwise just close it.
   */
  private handleIntegrationDialogClose(type: IntegrationType): void {
    this.setIntegrationDialogOpen(type, false);
    const context = this.integrationContext;
    this.integrationContext = null;
    if (context?.returnTo === 'profile-manager') {
      // The profile manager stayed mounted (demoted) underneath; reveal it and
      // attach the just-connected account per the explicit context.
      void this.profileManagerDialog?.revealAfterConnect(context);
      return;
    }
    // The manager returned the user to this dialog when it closed, deferring
    // its announcement; the detour they took through the manager is over now.
    if (this.announceManagerClosedAfterProvider) {
      this.announceManagerClosedAfterProvider = false;
      this.announceProfileManagerClosed();
    }
  }

  private handleTriggerAbort = (e: Event): void => {
    const repoPath = this.resolvePinnedRepo(
      (e as CustomEvent<{ repoPath?: string }>).detail?.repoPath,
    );
    if (!repoPath) return;
    void this.handleAbortOperation(repoPath);
  };

  /**
   * "Force Push" from a rejected-push suggestion toast.
   *
   * The suggestion for libgit2's "non-fastforwardable" told the user to
   * force-push — the only correct recovery after an amend or rebase — but the
   * app had no affordance for it anywhere, so the advice dead-ended. This is
   * that affordance, and it uses force-with-lease: if the remote moved since
   * the last fetch (someone else pushed while the toast was up) the push is
   * refused rather than silently discarding their commits.
   */
  private handleForcePush = (e: Event): void => {
    const repoPath = this.resolvePinnedRepo(
      (e as CustomEvent<{ repoPath?: string }>).detail?.repoPath,
    );
    if (!repoPath) return;
    void this.runPushExclusive(repoPath, () => this.forcePush(repoPath));
  };

  private async forcePush(repoPath: string): Promise<void> {
    const repo = repositoryStore
      .getState()
      .openRepositories.find((r) => r.repository.path === repoPath);
    if (!repo) return;

    // Names the BRANCH, not just the repository: this is the one operation in
    // the app that can discard commits belonging to someone else, so the
    // confirm has to say which ref it is about to overwrite.
    const branch = repo.currentBranch?.shorthand ?? repo.repository.headRef;
    const confirmed = await showConfirm(
      msg('Force Push'),
      msg(str`This replaces "${branch}" on the remote of ${repo.repository.name} with your `) +
        msg(str`local commits. Any commits on the remote that you do not have will be `) +
        msg(str`removed from it. The push is refused if the remote has moved since your `) +
        msg(str`last fetch.`),
      'error'
    );
    if (!confirmed) return;
    // The same guardrail plain pushes go through: force-pushing agent output
    // must not be the way around it.
    if (!(await checkPushGuardrail(repoPath))) return;

    const opId = progressService.startOperation('push', msg('Force pushing to remote...'), {
      cancellable: true,
    });
    const result = await gitService.push({
      path: repoPath,
      forceWithLease: true,
      silent: true,
      operationId: opId,
    });
    if (result.success) {
      progressService.completeOperation(opId);
      // No success toast here: the backend emits remote-operation-completed and
      // setupRemoteOperationListeners toasts it — naming the branch and remote,
      // which this one could not. Adding a second stacked two messages on one
      // click, the same rule handleFetch/handlePull/handlePush already follow.
      this.refreshConflictDialogRepo(repoPath);
    } else {
      progressService.failOperation(opId);
      if (gitService.isOperationCancelled(result.error)) {
        showToast(msg('Force push cancelled'), 'info');
      } else if (!gitService.isNetworkGateRefusal(result.error)) {
        // NOT through showErrorWithSuggestion: a force push that is itself
        // rejected would match the same branch that produced this toast and
        // offer Force Push again, an unbounded loop over the one action that
        // discards remote commits.
        showToast(result.error?.message || msg('Force push failed'), 'error');
      }
    }
  }

  /**
   * "Force Push Tag" from a rejected tag-push suggestion toast. The previous
   * suggestion said to delete the remote tag first, which GitCraft cannot do.
   */
  private handleForcePushTag = (e: Event): void => {
    const detail = (e as CustomEvent<{ tagName?: string; repoPath?: string; remote?: string }>)
      .detail;
    const tagName = detail?.tagName;
    const repoPath = this.resolvePinnedRepo(detail?.repoPath);
    // The remote the rejected push was aimed at. Re-resolving it here would
    // force-move the tag on whatever the backend picks — for a fork checkout
    // that is `origin`, not the `upstream` the user chose — and report success.
    const remote = detail?.remote;
    if (!tagName || !repoPath) return;
    // The SHARED tag-push key, not a private one. This slot is held across the
    // "this moves the remote tag" confirm, and the sidebar's Push and the graph
    // ref menu's Push Tag claim the same key — so neither can push the tag out
    // from under the force push the user is authorising.
    void this.runTagPushExclusive(repoPath, tagName, () =>
      this.forcePushTag(tagName, repoPath, remote),
    );
  };

  private async forcePushTag(
    tagName: string,
    repoPath: string,
    remote?: string,
  ): Promise<void> {
    const repo = repositoryStore
      .getState()
      .openRepositories.find((r) => r.repository.path === repoPath);
    if (!repo) return;

    const remoteResult = await gitService.getPushRemote(repoPath, remote);
    if (!remoteResult.success || !remoteResult.data) {
      showToast(
        msg(str`Could not determine the tag destination: ${remoteResult.error?.message ?? msg('Unknown error')}`),
        'error',
      );
      return;
    }
    const destination = remoteResult.data;

    const confirmed = await showConfirm(
      msg('Force Push Tag'),
      msg(str`This moves the tag "${tagName}" on "${destination}" in `) +
        msg(str`${repo.repository.name} to your local commit. Anyone who already fetched `) +
        msg(str`the tag keeps the old one until they delete it locally.`),
      'error'
    );
    if (!confirmed) return;

    const result = await gitService.pushTag({
      path: repoPath,
      name: tagName,
      force: true,
      // Always explicit: the destination was resolved above, so the confirm,
      // the toast and git.service's allowlist/token lookups all name the same
      // remote.
      remote: destination,
    });
    if (result.success) {
      showToast(
        msg(str`Force pushed tag ${tagName} to ${destination}`),
        'success',
      );
      this.refreshConflictDialogRepo(repoPath);
    } else if (!gitService.isNetworkGateRefusal(result.error)) {
      // Plain toast, same reason as forcePush: routing through the suggestion
      // service would offer Force Push Tag again.
      showToast(result.error?.message || msg('Force push tag failed'), 'error');
    }
  }

  private handleConflictResolved(): void {
    const pinnedPath = this.conflictDialogConfig?.repoPath ?? null;
    this.closeConflictDialog();
    this.refreshConflictDialogRepo(pinnedPath);
  }

  private handleConflictAborted(): void {
    const pinnedPath = this.conflictDialogConfig?.repoPath ?? null;
    this.closeConflictDialog();
    this.refreshConflictDialogRepo(pinnedPath);
  }

  /**
   * Refresh the repo a conflict dialog operates/operated ON — used both
   * when a conflict opens the dialog and when Complete/Abort closes it.
   * The user can switch tabs during the triggering operation's await (and
   * behind the open dialog), so refreshing the ACTIVE repo could leave the
   * operated-on repo showing a stale merge state (state/status/graph)
   * until some unrelated event refreshed it. Refresh the pinned repo
   * instead: live when it is still active, via the stale-on-activate path
   * (plus a badge hydration so its tab updates promptly) when it is
   * backgrounded.
   */
  refreshConflictDialogRepo(pinnedPath: string | null): void {
    if (!pinnedPath || pinnedPath === this.activeRepository?.repository.path) {
      this.handleRefresh();
      return;
    }
    // Only for a repo that is still OPEN. A slow operation can land after its
    // tab was closed — teardownRepoServices() has already dropped the path,
    // and adding it back here left an entry no one ever removes: it survived
    // for the rest of the session, made a later reopen of the same path do a
    // spurious extra refresh, and grew without bound across close/reopen
    // cycles. Nothing to refresh either way once the tab is gone.
    const isOpen = repositoryStore
      .getState()
      .openRepositories.some((r) => r.repository.path === pinnedPath);
    if (!isOpen) return;

    this.staleRepoPaths.add(pinnedPath);
    this.scheduleBadgeHydration(pinnedPath);
  }

  private handleResizeStart(e: MouseEvent, type: 'left' | 'dock' | 'dockFile' | 'output'): void {
    e.preventDefault();
    this.resizing = type;
    this.resizeStartPos = e.clientX;
    this.resizeStartPosY = e.clientY;
    if (type === 'left') this.resizeStartValue = this.leftPanelWidth;
    else if (type === 'dock')
      // Non-graph modes size the stable CENTER column with this divider (the
      // dock is the remainder column); graph mode keeps dragging the dock.
      this.resizeStartValue =
        this.centerMode === 'graph' ? this.detailDockWidth : this.centerPanelWidth;
    else if (type === 'dockFile') this.resizeStartValue = this.detailDockFileWidth;
    else this.resizeStartValue = this.outputPanelHeight;
    // The cursor class follows the drag's axis: the output panel hangs from
    // the bottom and drags vertically like the commit-details header does.
    this.classList.add('resizing');
    this.classList.add(type === 'output' ? 'resizing-v' : 'resizing-h');

    startDividerDrag();
    document.addEventListener('mousemove', this.boundHandleMouseMove);
    document.addEventListener('mouseup', this.boundHandleMouseUp);
  }

  /**
   * The detail dock's file-column handle lives inside the dock's shadow
   * root; the drag starts there and the shell takes over from the event's
   * clientX. Same machinery as handleResizeStart('dockFile'), minus the
   * MouseEvent (the event carries only the pointer position we need).
   */
  private handleDockFileResizeStart(e: CustomEvent<{ clientX: number }>): void {
    this.resizing = 'dockFile';
    this.resizeStartPos = e.detail.clientX;
    this.resizeStartPosY = 0;
    this.resizeStartValue = this.detailDockFileWidth;
    this.classList.add('resizing', 'resizing-h');
    startDividerDrag();
    document.addEventListener('mousemove', this.boundHandleMouseMove);
    document.addEventListener('mouseup', this.boundHandleMouseUp);
  }

  /**
   * The commit-details header's vertical handle lives inside the pane's
   * shadow root; the drag starts there and the shell takes over from the
   * event's clientY plus the header height the pane measured — the rendered
   * height is the correct start value whether the header is auto-sized or
   * already carries an explicit one. Same machinery as
   * handleDockFileResizeStart, vertical.
   */
  private handleDockHeaderResizeStart(
    e: CustomEvent<{ clientY: number; headerHeight: number }>
  ): void {
    const pane = this.shadowRoot?.querySelector('ui-right-pane') as HTMLElement | null;
    const paneHeight = pane?.offsetHeight ?? 0;
    // Leave the file/diff row below a workable floor. A measurement too small
    // to mean anything (jsdom, hidden dock) falls back to a fixed cap.
    this.headerResizeMax = paneHeight >= 300 ? paneHeight - 140 : 520;
    this.resizing = 'dockHeader';
    this.resizeStartPos = 0;
    this.resizeStartPosY = e.detail.clientY;
    this.resizeStartValue = e.detail.headerHeight;
    this.classList.add('resizing', 'resizing-v');
    startDividerDrag();
    document.addEventListener('mousemove', this.boundHandleMouseMove);
    document.addEventListener('mouseup', this.boundHandleMouseUp);
  }

  /** Double-click on the header handle: forget the explicit height (auto). */
  private handleDockHeaderReset(): void {
    this.detailDockHeaderHeight = 0;
    saveNumber('gn-dock-header-height', 0);
  }

  private handleResizeMove(e: MouseEvent): void {
    if (!this.resizing) return;

    // Only remember where the pointer is; the width is assigned once per
    // frame below. Writing it here re-rendered the whole shell at
    // pointer-event rate (well above the display refresh rate) for a value
    // the user can only ever see once per frame.
    this.resizePendingClientX = e.clientX;
    this.resizePendingClientY = e.clientY;
    if (this.resizeRafId !== null) return;
    this.resizeRafId = requestAnimationFrame(() => {
      this.resizeRafId = null;
      this.applyPendingResize();
    });
  }

  /** Apply the most recent coalesced pointer position to the panel width. */
  private applyPendingResize(): void {
    const clientX = this.resizePendingClientX;
    const clientY = this.resizePendingClientY;
    if (clientX === null || !this.resizing) return;
    this.resizePendingClientX = null;
    this.resizePendingClientY = null;

    const deltaX = clientX - this.resizeStartPos;
    const deltaY = (clientY ?? this.resizeStartPosY) - this.resizeStartPosY;
    if (this.resizing === 'left') {
      this.leftPanelWidth = Math.max(200, Math.min(520, this.resizeStartValue + deltaX));
    } else if (this.resizing === 'dock') {
      if (this.centerMode === 'graph') {
        // Dragging LEFT grows the dock: it sits right of the divider, so moving
        // the divider away from the dock (leftward) hands that space to it.
        this.detailDockWidth = Math.max(
          240,
          Math.min(this.dockWidthCap(), this.resizeStartValue - deltaX)
        );
      } else {
        // Non-graph: dragging RIGHT grows the stable center column; the dock
        // is the remainder column (flex-grow), so it yields as the center
        // grows — no flex-grow snap-back fighting the divider.
        this.centerPanelWidth = Math.max(
          400,
          Math.min(960, this.resizeStartValue + deltaX)
        );
      }
    } else if (this.resizing === 'dockFile') {
      // Dragging RIGHT widens the dock's file column (content shrinks).
      this.detailDockFileWidth = Math.max(200, Math.min(400, this.resizeStartValue + deltaX));
    } else if (this.resizing === 'dockHeader') {
      // The handle sits at the header's BOTTOM edge: dragging DOWN grows it.
      this.detailDockHeaderHeight = Math.max(
        120,
        Math.min(this.headerResizeMax, this.resizeStartValue + deltaY)
      );
    } else {
      // 'output': the expanded panel hangs from the bottom, so dragging UP
      // (negative deltaY) grows it.
      this.outputPanelHeight = Math.max(120, Math.min(600, this.resizeStartValue - deltaY));
    }
  }

  /**
   * The widest the detail dock may be dragged to on the CURRENT window: the
   * shell width minus the left panel and the center column's 400px minimum
   * (the 420px reserve covers the center floor plus both 4px handles and
   * borders). Floored at the historical 640px so narrow windows keep the old
   * limit; on a maximized screen the dock can now grow until the commit list
   * hits its minimum instead of stopping at a fixed 640px that leaves the
   * center a wall of whitespace. If a stored width later exceeds a smaller
   * window (un-maximize, smaller monitor), the dock's flex-shrink yields
   * gracefully down to its 240px floor — the same behavior a too-narrow
   * window already had.
   */
  private dockWidthCap(): number {
    const shellWidth = this.offsetWidth || window.innerWidth;
    const leftWidth = this.leftPanelVisible ? this.leftPanelWidth : 0;
    return Math.max(640, Math.floor(shellWidth - leftWidth - 420));
  }

  private handleResizeEnd(): void {
    // Flush the last coalesced move BEFORE clearing `resizing` (which
    // applyPendingResize checks): mouseup usually lands in the same frame as
    // the final mousemove, and dropping that frame would leave the divider
    // a few pixels away from where the user released it.
    this.cancelPendingResizeFrame();
    this.applyPendingResize();
    const finishedSide = this.resizing;
    this.resizing = null;
    this.classList.remove('resizing', 'resizing-h', 'resizing-v');
    document.removeEventListener('mousemove', this.boundHandleMouseMove);
    document.removeEventListener('mouseup', this.boundHandleMouseUp);
    endDividerDrag();
    // Let components resume work deferred during the gesture (the graph's
    // catch-up chain pauses mid-drag to keep the drag responsive).
    window.dispatchEvent(new CustomEvent('divider-drag-end'));
    if (finishedSide === 'left') {
      saveNumber('gn-left-panel-width', this.leftPanelWidth);
    } else if (finishedSide === 'dock') {
      if (this.centerMode === 'graph') saveNumber('gn-detail-dock-width', this.detailDockWidth);
      else saveNumber('gn-center-panel-width', this.centerPanelWidth);
    } else if (finishedSide === 'dockFile') {
      saveNumber('gn-dock-file-width', this.detailDockFileWidth);
    } else if (finishedSide === 'dockHeader') {
      saveNumber('gn-dock-header-height', this.detailDockHeaderHeight);
    } else if (finishedSide === 'output') {
      saveNumber('gn-output-panel-height', this.outputPanelHeight);
    }
  }

  private cancelPendingResizeFrame(): void {
    if (this.resizeRafId !== null) {
      cancelAnimationFrame(this.resizeRafId);
      this.resizeRafId = null;
    }
  }

  /**
   * Window resize → scale the user-set panel widths proportionally, so the
   * columns follow the window instead of one growth column swallowing every
   * extra pixel (the user's Tower comparison, 2026-12-17). Graph mode scales
   * left + dock (the center is the graph's flex:1); non-graph scales left +
   * center (the dock is the remainder column). Divider drags set absolute
   * widths, so a resize during one only re-baselines the factor.
   */
  private handleWindowResize(): void {
    const width = this.offsetWidth || window.innerWidth;
    if (this.resizing || !this.lastResizeShellWidth) {
      this.lastResizeShellWidth = width;
      return;
    }
    const factor = width / this.lastResizeShellWidth;
    this.lastResizeShellWidth = width;
    if (!(factor > 0) || factor === 1) return;
    this.leftPanelWidth = Math.max(200, Math.min(520, Math.round(this.leftPanelWidth * factor)));
    if (this.centerMode === 'graph') {
      this.detailDockWidth = Math.max(
        240,
        Math.min(MAX_DETAIL_DOCK_WIDTH, Math.round(this.detailDockWidth * factor))
      );
    } else {
      this.centerPanelWidth = Math.max(
        400,
        Math.min(960, Math.round(this.centerPanelWidth * factor))
      );
    }
    this.schedulePersistPanelWidths();
  }

  /** Debounced write of the scaled widths (resize fires at pointer rate). */
  private schedulePersistPanelWidths(): void {
    if (this.persistWidthsTimer !== null) clearTimeout(this.persistWidthsTimer);
    this.persistWidthsTimer = setTimeout(() => {
      this.persistWidthsTimer = null;
      saveNumber('gn-left-panel-width', this.leftPanelWidth);
      if (this.centerMode === 'graph') saveNumber('gn-detail-dock-width', this.detailDockWidth);
      else saveNumber('gn-center-panel-width', this.centerPanelWidth);
    }, 300);
  }

  private handleCommitSelected(e: CustomEvent<CommitSelectedEvent>): void {
    // Selecting a DIFFERENT commit must release a commit-file diff still pinned
    // to the previous one. The right pane's commitOid binding prefers
    // `diffCommitFile.commitOid` over `selectedCommit.oid`, so a stale
    // diffCommitFile would freeze the changed-file list on the old commit no
    // matter which row the user clicks next (the "file list never changes" bug).
    const nextOid = e.detail.commit?.oid;
    if (this.diffCommitFile && nextOid && this.diffCommitFile.commitOid !== nextOid) {
      this.diffCommitFile = null;
    }
    this.selectedCommit = e.detail.commit;
    this.selectedCommitRefs = e.detail.refs;
    // A plain click sends a one-commit list, which IS the "selection cleared
    // back to one" signal — the graph re-announces on every selection change,
    // including the pruning pass after a reload, so this stays in step with
    // what the canvas paints without a second source of truth.
    this.selectedCommits = e.detail.commits.length > 1 ? [...e.detail.commits] : [];
  }

  private handleSelectCommit(e: CustomEvent<{ oid: string }>): void {
    this.revealCommitInGraph(e.detail.oid);
  }

  private async handleCheckoutBranchFromGraph(e: CustomEvent<{ branchName: string }>): Promise<void> {
    // A SINGLE left-click on a branch label reaches here, so this is the
    // easiest checkout in the app to fire twice. With a dirty tree,
    // checkout_with_autostash stashes, applies index 0, then drops index 0 —
    // and a stash index is a position, so a second run's save shifts the
    // first's entry and the two cross-apply and cross-drop each other's work.
    // Routed through the helper rather than claiming inline: the canvas draws
    // its ref labels itself, so this control can render no disabled state and
    // a silent refusal is indistinguishable from a dead click. The helper
    // reports it. The ref-menu handlers below still claim inline, which is
    // fine — their buttons carry ?disabled bindings, so the refusal is
    // already visible there.
    if (!this.activeRepository) return;
    const repoPath = this.activeRepository.repository.path;
    return this.runRefExclusive(repoPath, () => this.checkoutBranchFromGraph(e, repoPath));
  }

  private async checkoutBranchFromGraph(
    e: CustomEvent<{ branchName: string }>,
    repoPath: string,
  ): Promise<void> {
    const branchName = e.detail.branchName;
    const result = await gitService.checkoutWithAutoStash(repoPath, branchName);

    if (result.success && result.data?.success) {
      this.handleAutoStashToast(result.data, branchName, repoPath);
      // Pinned refresh, matching the sibling checkout handlers.
      this.refreshConflictDialogRepo(repoPath);
    } else {
      log.error('Failed to checkout branch:', result.data?.message || result.error);
      showErrorWithSuggestion(
        result.data?.message || result.error?.message || '',
        msg('Failed to checkout branch'),
      );
    }
  }

  private handleCopySha(e: CustomEvent<{ sha: string }>): void {
    // Show brief feedback that SHA was copied
    showToast(msg(str`Copied SHA ${e.detail.sha} to clipboard`), 'success');
  }

  /**
   * A note was added, edited or removed in the commit details panel. Notes
   * live in refs/notes/*, which the graph does not draw, so there is nothing
   * to refresh — the panel owns its own reload. All this needs to do is
   * confirm the write, the same way handleCopySha confirms a copy.
   */
  private handleNotesChanged(
    e: CustomEvent<{ action: 'added' | 'updated' | 'removed'; commitOid: string; notesRef: string }>
  ): void {
    const { action, commitOid } = e.detail;
    const shortOid = commitOid.substring(0, 7);
    const verb =
      action === 'added'
        ? msg('added to')
        : action === 'updated'
          ? msg('updated on')
          : msg('removed from');
    showToast(msg(str`Note ${verb} ${shortOid}`), 'success');
  }

  /**
   * The graph canvas loaded, cleared or extended its commit set (or its
   * refs). Re-take the palette/export mirror so those consumers see the new
   * data without render() having to ask the canvas for it every update.
   */
  private handleGraphCommitsChanged(): void {
    this.syncGraphPaletteData();
  }

  /**
   * Copy the graph canvas's loaded commits and tag tips into state.
   *
   * All three fields are sampled together so the repository path always
   * describes the two lists beside it — ui-export-import-dialog uses exactly
   * that comparison to decide whether the lists belong to the repo it shows.
   */
  private syncGraphPaletteData(): void {
    const list = this.commitList;
    this.graphPaletteCommits = list?.getLoadedCommits() ?? [];
    this.graphPaletteTags = list?.getTagTips() ?? [];
    this.graphPaletteRepositoryPath = list?.repositoryPath ?? '';
  }

  private handleGraphNotice(e: CustomEvent<{ message: string; type?: 'info' | 'success' | 'error' }>): void {
    // User-facing notices from the graph canvas (it has no toast of its own)
    showToast(e.detail.message, e.detail.type ?? 'info', 4000);
  }

  private handleFileSelected(e: CustomEvent<{ file: StatusEntry; isPartiallyStaged?: boolean }>): void {
    this.openWorkingTreeDiff(e.detail.file, e.detail.isPartiallyStaged ?? false);
  }

  /**
   * The working-copy pane's row click. Its `wc-file-selected` carries the raw
   * StatusEntry (no partial-staging flag — the pane does not track it), so this
   * routes straight into the shared working-tree-diff opener: the selected
   * file's diff renders in the detail dock (far right), full width. Conflicted
   * files still divert to the merge editor via openWorkingTreeDiff.
   */
  private handleWcFileSelected(e: CustomEvent<StatusEntry>): void {
    this.openWorkingTreeDiff(e.detail);
  }

  /** Shared by the file list and the diff search, so both route conflicts and
   * blame teardown identically. */
  private openWorkingTreeDiff(file: StatusEntry, isPartiallyStaged = false): void {
    // A conflicted file is resolved in the merge editor, never shown as a raw
    // diff — its working-tree content is git's conflict-marker text. Open the
    // dialog on the file that was actually clicked.
    if (file.isConflicted) {
      this.openConflictDialogFromState(file.path);
      return;
    }
    // Close blame if open
    dialogs.close('blame');
    this.blameFile = null;
    this.blameCommitOid = null;
    // Close file history if open. It sits last in the center pane's
    // priority order, so leaving it set hides it under the new diff and then
    // uncovers it — history for a file the user moved on from — the moment
    // the diff is closed. Unlike the diff a file-history pane opens
    // (`handleFileHistoryViewDiff`), this selection comes from the working
    // tree (the WC view / dock file list), not from history, so there is no
    // drill-down to return to.
    dialogs.close('fileHistory');
    // Working directory file selected - show diff
    this.diffFile = file;
    this.diffFilePartiallyStaged = isPartiallyStaged;
    this.diffCommitFile = null;
    dialogs.open('diff');
  }

  private handleCommitFileSelected(e: CustomEvent<{ commitOid: string; filePath: string }>): void {
    // Close blame if open
    dialogs.close('blame');
    this.blameFile = null;
    this.blameCommitOid = null;
    // Close file history if open — same reason as handleFileSelected: it
    // would otherwise reappear under the user when this diff is closed.
    dialogs.close('fileHistory');
    // Commit file selected - show diff
    this.diffCommitFile = {
      commitOid: e.detail.commitOid,
      filePath: e.detail.filePath,
    };
    this.diffFile = null;
    dialogs.open('diff');
  }

  /**
   * Closing the diff pane unmounts the inline editor with it.
   *
   * The editor guards every teardown it can see — Cancel confirms, a file
   * change warns — but the × button, Escape and a repository tab switch are all
   * owned by app-shell and simply close the diff, dropping typed text
   * with no confirm and no message. Escape is the sharpest case: the editor's
   * own indicator says "Esc to cancel" while the header says "Close diff (Esc)",
   * and which one won depended purely on whether the caret was in the textarea.
   */
  private warnIfDiscardingEdits(): void {
    const editing = this.diffView;
    if (editing?.hasUnsavedEdits) {
      showToast(
        msg(str`Unsaved edits to ${editing.editingPath ?? msg('this file')} were discarded`),
        'warning'
      );
    }
  }

  private handleCloseDiff(): void {
    this.warnIfDiscardingEdits();
    dialogs.close('diff');
    this.diffFile = null;
    this.diffCommitFile = null;
  }

  /**
   * The output bar's click flips the SAME flag the palette command uses
   * (dialogs 'outputPanel'), so bar and palette can never drift apart and
   * the repo-scoped sweep keeps working. The bar only renders with an active
   * repository, so no requiresRepository guard is needed here.
   */
  private handleOutputBarToggle(): void {
    dialogs.setOpen('outputPanel', !dialogs.isOpen('outputPanel'));
  }

  /**
   * Single close entry point for the detail dock. Three surfaces emit
   * composed 'close' events that bubble out of the dock's shadow root — the
   * diff header's ✕ button, ui-blame-view's own header, and ui-file-history's
   * own header — so the dock's `view` decides which handler runs. Same
   * priority as the old template ternary (diff > blame > fileHistory).
   */
  private handleDockClose(): void {
    const view = this.getDockView();
    if (view === 'blame') {
      this.handleCloseBlame();
    } else if (view === 'fileHistory') {
      this.handleCloseFileHistory();
    } else {
      this.handleCloseDiff();
    }
  }

  /**
   * S4b-1: the left panel's mode announcement (S5a: four values). The panel
   * only announces the request; the shell owns the mode, persists it, and the
   * template maps it onto `.center-panel` (graph hidden via CSS in non-graph
   * modes, never unmounted; stashes/PR modes mount their host). The right
   * pane lives outside `.center-panel`, visible in every mode, and gates its
   * own visibility inline (Tower Focus).
   */
  private handleModeChange(e: Event): void {
    const mode = (e as CustomEvent).detail;
    if (typeof mode !== 'string' || !CENTER_MODE_SET.has(mode)) return;
    this.centerMode = mode as CenterMode;
    // Tower layout (G4): any VALID mode switch leaves the commit drill-down —
    // this one line covers the reveal, branch-click, and History-header paths
    // (all of them announce a mode). Invalid modes return earlier and must NOT
    // clear: a rejected announcement changes nothing.
    this.openCommitOid = null;
    // P3-c: the PR drill-down dies with the mode too — coming back to
    // pull-requests lands on the list, not a stale detail.
    this.openPr = null;
    // A mode switch also leaves the commit-browsing context: drop the selected
    // commit and any pinned diff so the detail dock never shows a STALE commit
    // from the previous mode (the dock's content follows the active mode — e.g.
    // selecting a commit in graph then switching to working-copy must clear the
    // commit detail, not carry it over).
    this.selectedCommit = null;
    this.selectedCommitRefs = [];
    this.diffCommitFile = null;
    this.diffFile = null;
    this.diffFilePartiallyStaged = false;
    dialogs.close('diff');
    saveString('gitcraft-center-mode', this.centerMode);
    this.recordNav();
  }

  /**
   * S5a: a stash applied/created/dropped FROM the center-pane stashes view.
   * One window channel, like every other refresh source: handleWindowRefresh
   * pins refreshConflictDialogRepo to detail.repoPath when present, so the
   * refresh lands on the repo the operation ran on even if the user switches
   * tabs mid-operation. (The old sidebar forwarded repository-changed +
   * window repository-refresh; the center pane has no aside wrapper, so the
   * window channel alone is the whole path.)
   *
   * Tower layout (G3): the sidebar's tag list also rides this channel
   * (tags-changed / tag-checkout), so the 'center-pane' source label is now
   * slightly stale — kept as-is because consumers only branch on repoPath.
   */
  private handleCenterListRefresh = (e: Event): void => {
    const repoPath = (e as CustomEvent<{ repositoryPath?: string }>).detail
      ?.repositoryPath;
    window.dispatchEvent(
      new CustomEvent('repository-refresh', {
        detail: { ...(repoPath ? { repoPath } : {}), source: 'center-pane' },
      })
    );
  };

  /**
   * Tower layout (G3): tag-selected raised inside the SIDEBAR's tag list (the
   * Tags tree child). The old center tags pane is retired — selecting a tag
   * filters the history list to the tag's reachable commits instead of
   * switching the center mode.
   */
  private handleSidebarTagSelected = (e: CustomEvent<{ tag: Tag }>): void => {
    const tag = e.detail.tag;
    if (!tag.targetOid) return;
    this.applyRefFilter({ refType: 'tag', name: tag.name, oid: tag.targetOid });
  };

  /**
   * Tower layout (G3): set (or clear, with null) the sidebar ref filter.
   *
   * Setting it clears the commit selection first — the filtered list and the
   * commit-detail dock would otherwise disagree about what is selected — and
   * switches to the graph, the only pane the filter applies to. A tip outside
   * the loaded window renders an empty list AND says so: the walk truncates
   * silently at the window boundary, so without this toast an older-than-
   * loaded ref would look like a branch with no history.
   */
  private applyRefFilter(
    filter: { refType: 'localBranch' | 'remoteBranch' | 'tag'; name: string; oid: string } | null
  ): void {
    this.activeRefFilter = filter;
    if (!filter) {
      // Clearing is a nav gesture of its own; setting one rides the mode
      // switch below, which records the combined state.
      this.recordNav();
      return;
    }
    this.selectedCommit = null;
    this.selectedCommitRefs = [];
    this.selectedCommits = [];
    if (!this.commitList?.hasLoadedCommit(filter.oid)) {
      showToast(msg(str`'${filter.name}' is older than the loaded history`), 'info', 4000);
    }
    this.handleModeChange(new CustomEvent('mode-change', { detail: 'graph' }));
  }

  /**
   * Tower layout (G2): "Reveal in History" from the sidebar branch/tag
   * context menus. An active ref filter is cleared FIRST, and the canvas
   * re-layout must complete before selecting: selectCommit running against
   * the still-filtered layout misses the target and toasts a false "not
   * loaded" (Review Focus #3). Mode switch too — the shell lands on
   * working-copy, and revealing inside the display:none canvas lands nowhere.
   * The ref's own targetOid guard lives in the menu (the item is disabled
   * without one), so the oid is always present here; revealCommitInGraph
   * owns the miss toast.
   */
  private handleRevealInHistory = async (
    e: CustomEvent<{ refType: 'branch' | 'tag'; refName: string; oid: string }>
  ): Promise<void> => {
    this.activeRefFilter = null;
    this.handleModeChange(new CustomEvent('mode-change', { detail: 'graph' }));
    // Let the shell push refFilter=null into the canvas AND the canvas
    // re-layout before selecting (the awaits above only queue; these flush).
    await this.updateComplete;
    await this.commitList?.updateComplete;
    this.revealCommitInGraph(e.detail.oid);
  };

  /**
   * Tower layout (G4): the canvas announces a double-clicked row; the shell
   * swaps the graph area to the commit's detail view (the canvas stays
   * mounted, hidden — a view swap, not a navigation). The two clicks that
   * precede the dblclick still select the row, so `selectedCommit` feeds the
   * detail view's header when the shell has it.
   */
  private handleCommitOpen = (e: CustomEvent<{ oid: string }>): void => {
    this.openCommitOid = e.detail.oid;
    this.recordNav();
  };

  /** "← Back to history" in the detail view: return to the commit list. */
  private handleBackToHistory = (): void => {
    this.openCommitOid = null;
    this.recordNav();
  };

  // ── Tower rewrite Task 4: the Back/Forward nav stack ────────────────────
  //
  // The prototype (pushHistory/hIndex) records a snapshot per nav gesture and
  // Back/Forward walk it. The shell's nav-relevant state is (mode, drill-down,
  // ref filter); selection and search are not nav entries (Tower's Back does
  // not step through row selections either).

  private navSnapshot(): NavSnapshot {
    return {
      mode: this.centerMode,
      openCommitOid: this.openCommitOid,
      refFilter: this.activeRefFilter,
    };
  }

  private sameNavSnapshot(a: NavSnapshot | undefined, b: NavSnapshot): boolean {
    return (
      !!a &&
      a.mode === b.mode &&
      a.openCommitOid === b.openCommitOid &&
      a.refFilter?.oid === b.refFilter?.oid &&
      a.refFilter?.name === b.refFilter?.name
    );
  }

  /** Seed the stack (landing state, nothing to go back to). */
  private resetNavStacks(): void {
    this.navStates = [this.navSnapshot()];
    this.navIndex = 0;
  }

  /** Record the CURRENT state after a user-driven nav change. */
  private recordNav(): void {
    if (this.navStates.length === 0) {
      this.resetNavStacks();
      return;
    }
    // A new gesture after a Back truncates the redo tail.
    if (this.navIndex < this.navStates.length - 1) {
      this.navStates = this.navStates.slice(0, this.navIndex + 1);
    }
    const snap = this.navSnapshot();
    if (this.sameNavSnapshot(this.navStates[this.navStates.length - 1], snap)) return;
    this.navStates = [...this.navStates, snap];
    this.navIndex = this.navStates.length - 1;
    // Bound the memory like any history stack.
    if (this.navStates.length > 51) {
      this.navStates = this.navStates.slice(-50);
      this.navIndex = this.navStates.length - 1;
    }
  }

  private applyNavSnapshot(snap: NavSnapshot): void {
    this.centerMode = snap.mode;
    this.openCommitOid = snap.openCommitOid;
    this.activeRefFilter = snap.refFilter;
    saveString('gitcraft-center-mode', this.centerMode);
  }

  private handleNavBack = (): void => {
    if (this.navIndex <= 0) return;
    this.navIndex--;
    this.applyNavSnapshot(this.navStates[this.navIndex]);
  };

  private handleNavForward = (): void => {
    if (this.navIndex >= this.navStates.length - 1) return;
    this.navIndex++;
    this.applyNavSnapshot(this.navStates[this.navIndex]);
  };

  /**
   * S4b-5: the working-copy view's Commit button announces success on this
   * window channel. Two refreshes follow — the narrow one (a debounced
   * status re-read, the same channel squash / restore-file / AI staging use)
   * and the existing full refresh path (graph reload, branches, remotes),
   * because a commit moved HEAD. Arrow field: window listeners fire with
   * `this === window`.
   */
  private handleWcCommitted = (): void => {
    this.refreshWorkingTreeState();
    void this.handleRefresh();
  };

  /** Maps the dialogStore flags onto the dock's `view` property. */
  private getDockView(): 'diff' | 'blame' | 'fileHistory' | 'none' {
    if (dialogs.isOpen('diff')) return 'diff';
    if (dialogs.isOpen('blame') && this.blameFile) return 'blame';
    if (dialogs.isOpen('fileHistory') && this.fileHistoryPath) return 'fileHistory';
    return 'none';
  }

  /**
   * Tower layout (G3): a branch click FILTERS the history list to the
   * branch's reachable commits — it no longer scrolls the unfiltered list to
   * the tip. Remote branches carry refType 'remoteBranch' so the canvas walk
   * can tell them apart. No targetOid → nothing to filter by; no-op.
   */
  private handleBranchSelected(e: CustomEvent<{ branch: Branch }>): void {
    const branch = e.detail.branch;
    if (!branch.targetOid) return;
    this.applyRefFilter({
      refType: branch.isRemote ? 'remoteBranch' : 'localBranch',
      name: branch.name,
      oid: branch.targetOid,
    });
  }

  private getDiffTitle(): string {
    if (this.diffFile) {
      return this.diffFile.isStaged ? msg('Staged Changes') : msg('Working Changes');
    }
    if (this.diffCommitFile) {
      return msg(str`Commit ${this.diffCommitFile.commitOid.substring(0, 7)}`);
    }
    return msg('Diff');
  }

  private getDiffPath(): string {
    if (this.diffFile) {
      return this.diffFile.path;
    }
    if (this.diffCommitFile) {
      return this.diffCommitFile.filePath;
    }
    return '';
  }

  handleStageAll(): void {
    void this.dispatchToWorkingCopy('stage-all');
  }

  /**
   * P3-d R1: the banner's Manage Todo button. Resume mode reads the
   * rebase's own todo list; the dialog refuses a conflict-paused rebase
   * inside openInProgress (it is the surface that knows the state).
   */
  private handleManageRebaseTodo(): void {
    void this.interactiveRebaseDialog?.openInProgress();
  }

  // ── P3-d: the four specialized palette entries (S5D-R2..R4) ─────────────

  /**
   * Interactive Rebase needs an `onto` ref and the dialog has no branch
   * picker — the graph's selected commit IS the "rebase from here" anchor.
   * Without one, guide instead of opening a dialog with an empty target.
   */
  handlePaletteInteractiveRebase(): void {
    if (!this.selectedCommit) {
      showToast(msg('Select a commit in the graph first — the rebase plans from it'), 'info');
      return;
    }
    void this.interactiveRebaseDialog?.open(this.selectedCommit.oid);
  }

  /**
   * Toggle Blame is three-state: the view is open → close it; a file diff is
   * pinned → blame THAT file (the only file the keyboard flow has in hand);
   * neither → guidance. There is no file-less blame.
   */
  handlePaletteToggleBlame(): void {
    if (dialogs.isOpen('blame')) {
      this.handleCloseBlame();
      return;
    }
    if (this.diffFile) {
      this.handleShowBlame(
        new CustomEvent<{ filePath: string }>('blame-request', {
          detail: { filePath: this.diffFile.path },
        }),
      );
      return;
    }
    showToast(msg('Open a file diff first — blame needs a file'), 'info');
  }

  /** The pull-requests center mode, through the same announcement the sidebar makes. */
  handlePaletteOpenPullRequests(): void {
    this.handleModeChange(new CustomEvent('mode-change', { detail: 'pull-requests' }));
  }

  /** Forward to the conflict wizard opener (its own guards toast when there is nothing to resolve). */
  handlePaletteResolveConflicts(): void {
    this.handleOpenConflictDialog();
  }

  handleUnstageAll(): void {
    void this.dispatchToWorkingCopy('unstage-all');
  }

  /**
   * Post-commit refresh for the dialog-hosted commit panel. The old right
   * panel forwarded the panel's repository-changed through its aside wiring;
   * the dialog host is not inside that aside, so it pins the refresh itself:
   * the repo the commit ran in (captured pre-await by the panel), not
   * whichever tab is active if the user switched mid-commit.
   */
  private handleCommitPanelCreated(e?: Event): void {
    const repoPath = (e as CustomEvent<{ repositoryPath?: string }> | undefined)?.detail
      ?.repositoryPath;
    this.refreshConflictDialogRepo(repoPath ?? null);
    window.dispatchEvent(
      new CustomEvent('repository-refresh', {
        detail: { ...(repoPath ? { repoPath } : {}), source: 'sidebar-panel' },
      })
    );
  }

  /**
   * S5b Task 8: the `s`/`u` shortcuts and the palette's Stage/Unstage All
   * entries are heard by the working-copy view — the right panel (and the
   * gn-file-status inside it that used to listen for `stage-all` /
   * `unstage-all` window events) retired with this task. The dispatcher
   * mounts the view by switching the center pane when it is not mounted,
   * waits for it to render, then calls its public method directly. No window
   * broadcast: that channel died with the panel, and the WC view re-reads
   * the working tree itself before acting (its stageAll/unstageAll), so the
   * old "mounted is not ready / cached list is stale" ordering guards are
   * the component's problem now, not the dispatcher's.
   */
  private async dispatchToWorkingCopy(action: 'stage-all' | 'unstage-all'): Promise<void> {
    if (this.centerMode !== 'working-copy') {
      this.centerMode = 'working-copy';
      saveString('gitcraft-center-mode', this.centerMode);
      await this.updateComplete;
    }
    const wc = this.renderRoot.querySelector('ui-working-copy') as
      | (LitElement & {
          stageAll?: () => Promise<void>;
          unstageAll?: () => Promise<void>;
        })
      | null;
    await wc?.updateComplete;
    if (action === 'stage-all') {
      await wc?.stageAll?.();
    } else {
      await wc?.unstageAll?.();
    }
  }

  // Re-entrancy state for handleRefresh. Multiple callers (file-watcher,
  // @file-edited, @status-changed, child @repository-refresh) can call
  // handleRefresh concurrently; coalesce them into one follow-up pass so the
  // final state always reflects the most recent request.
  private refreshInFlight = false;
  private refreshQueued = false;

  async handleRefresh(): Promise<void> {
    if (this.refreshInFlight) {
      this.refreshQueued = true;
      return;
    }
    this.refreshInFlight = true;
    let refreshingPath: string | null = null;
    if (this.activeRepository) {
      // Capture the path before awaiting: if the user switches tabs during the
      // IPC round-trip, updateActiveRepository would otherwise write repo A's
      // data into repo B's (now-active) tab slot, corrupting its identity.
      refreshingPath = this.activeRepository.repository.path;
    }
    // S5b: any state-mutating operation may have changed the tracked-file
    // set (checkout, commit, external tools) — drop this repo's cached
    // listTrackedFiles result so the next palette open re-reads it.
    if (refreshingPath) {
      invalidateRepositoryCache(refreshingPath);
    }
    // P1-2: the graph reload and the search-index refresh consume NONE of
    // openRepository's result, so they start immediately instead of queueing
    // behind the open_repository IPC round-trip. The search-index target is
    // the path CAPTURED above (path-pin): a tab switch mid-refresh must not
    // retarget the index refresh at whichever repo is active when it lands.
    this.commitList?.refresh?.();
    if (refreshingPath) {
      searchIndexService.refresh(refreshingPath);
    }
    // P1-2: the two independent reads start alongside open_repository instead
    // of after it — neither consumes the open result. The only ordering left:
    // the repository-refresh dispatch must not fire until they settle (the
    // Promise.all below).
    //
    // Remotes are repository state a refresh must RE-READ, not a fact loaded
    // once per tab. The store's `remotes` is what greys out Fetch/Pull/Push
    // on both surfaces and what the runner refuses on, and its other writers
    // run on tab activation, on session restore and on the `config-changed`
    // watcher tick — so adding the first remote in the Remotes dialog (which
    // asks for exactly this refresh, via `remotes-changed`) left every remote
    // surface still insisting the repository had none, and removing the last
    // one left them all bright, ending in git's own "remote 'origin' does
    // not exist".
    // Path-keyed and pinned like the rest of this method, so a tab switch
    // mid-refresh writes the result to the repository it was read from.
    const remotesStep = refreshingPath
      ? this.loadRepositoryRemotes(refreshingPath)
      : Promise.resolve();
    const autoFetchStep = refreshingPath
      ? this.ensureAutoFetchRunning(refreshingPath)
      : Promise.resolve();
    try {
      // Refresh the repository state (e.g., after cherry-pick, merge, rebase)
      if (refreshingPath) {
        const result = await gitService.openRepository({ path: refreshingPath });
        if (result.success && result.data) {
          if (
            repositoryStore.getState().getActiveRepository()?.repository.path === refreshingPath
          ) {
            repositoryStore.getState().updateActiveRepository(result.data);
          }
        } else if (!result.success) {
          showToast(result.error?.message ?? msg('Failed to refresh repository'), 'error');
        }
      }
      // Wait for the parallel reads to settle before announcing the refresh.
      await Promise.all([remotesStep, autoFetchStep]);
      // Dispatch event for OTHER listeners (context dashboard, etc.). The
      // `source: 'app-shell'` tag lets handleWindowRefresh ignore our own
      // emission so we don't loop back into a fresh handleRefresh.
      window.dispatchEvent(
        new CustomEvent('repository-refresh', {
          detail: {
            source: 'app-shell',
            ...(refreshingPath ? { repoPath: refreshingPath } : {}),
          },
        }),
      );
    } finally {
      this.refreshInFlight = false;
    }
    // If a refresh request landed while we were awaiting above, run one more
    // pass and AWAIT it so callers awaiting handleRefresh see the final state.
    if (this.refreshQueued) {
      this.refreshQueued = false;
      await this.handleRefresh();
    }
  }

  // ── P1-1: narrow working-tree refresh ─────────────────────────────────────
  // Staging/unstaging a hunk in the dock (or saving the diff editor) changes
  // no ref, no commit, no graph — a FULL handleRefresh (open_repository +
  // get_remotes + graph reload + search index + autofetch probe) is pure
  // waste on large repos. The narrow path debounces the burst and dispatches
  // the existing `status-refresh` window event, which gn-file-status already
  // listens for (the same channel squash / restore-file / AI staging use):
  // one get_status re-read. The backend watcher's index-changed path stays
  // as the second line of defense.
  private workingTreeRefreshTimer: number | null = null;

  private refreshWorkingTreeState(): void {
    if (this.workingTreeRefreshTimer !== null) {
      clearTimeout(this.workingTreeRefreshTimer);
    }
    // Trailing debounce aligned with the retired file-status component's
    // STATUS_REFRESH_DEBOUNCE_MS: a burst of staged hunks collapses into ONE
    // status re-read after quiet.
    this.workingTreeRefreshTimer = window.setTimeout(() => {
      this.workingTreeRefreshTimer = null;
      window.dispatchEvent(new CustomEvent('status-refresh'));
    }, 300);
  }

  // "Manage Accounts" from a provider dialog: close the provider dialog and open
  // the Profiles & Accounts manager on its Accounts view. REVERSIBLE — we
  // remember which provider we came from so closing the Accounts view returns
  // there (see handleProfileManagerClose), instead of a one-way teleport.
  private handleManageAccounts(e: CustomEvent<{ integrationType?: IntegrationType }>): void {
    const from = e.detail?.integrationType ?? null;
    dialogs.close('gitHub');
    dialogs.close('gitLab');
    dialogs.close('bitbucket');
    dialogs.close('azureDevOps');
    dialogs.close('oidc');
    // If we're pivoting from a provider dialog that was stacked on top of the manager,
    // preserve the integrationContext so we can restore the stacked state later.
    if (!dialogs.isOpen('profileManager')) {
      this.integrationContext = null;
    }
    this.manageAccountsReturnProvider = from;
    dialogs.setContext('profileManager', { initialView: 'accounts' });
    // If the manager is ALREADY open (the provider dialog was launched FROM it,
    // so it's open & demoted), the `open` property won't transition false→true and
    // the manager's willUpdate/open-transition logic that applies `initialView`
    // never runs — it would reveal on its prior view (select-account/edit). Drive
    // the Accounts view explicitly instead so the click isn't a no-op.
    if (dialogs.isOpen('profileManager')) {
      this.profileManagerDialog?.showAccountsView(true);
    } else {
      dialogs.open('profileManager');
    }
  }

  // The profile manager closed. If it was opened via "Manage Accounts" from a
  // provider dialog AND the user closed out OF the Accounts view (i.e. they backed
  // out of account management rather than navigating off to edit profiles),
  // reopen that provider dialog so the navigation is reversible. The view we
  // closed from travels in the event detail (captured before the view reset).
  private handleProfileManagerClose(e: CustomEvent<{ fromView?: string }>): void {
    const returnProvider = this.manageAccountsReturnProvider;
    const closedFromAccounts = e.detail?.fromView === 'accounts';
    dialogs.close('profileManager');
    this.manageAccountsReturnProvider = null;
    if (returnProvider && closedFromAccounts) {
      this.openIntegrationStandalone(returnProvider);
      // ONE return at a time. The provider dialog is where the user most
      // recently came from, so it is where this close takes them; a surface
      // waiting further back (Clone → manager → provider → "Manage Accounts…"
      // → manager → close) is told when that provider dialog closes, not now
      // — announcing now would reopen it stacked under the provider dialog.
      this.announceManagerClosedAfterProvider = true;
      return;
    }
    // No provider return, so any deferred announcement is settled by this one.
    this.announceManagerClosedAfterProvider = false;
    this.announceProfileManagerClosed();
  }

  /**
   * Announced for surfaces that sent the user to the manager mid-task and owe
   * them a way back — the clone dialog's account picker reopens on this. It
   * is deliberately a plain notification rather than a second return target:
   * whoever is waiting decides for itself whether to come back. Fired once
   * per trip, when the trip is actually over (the manager closed and did not
   * hand the user on to a provider dialog, or that provider dialog closed).
   */
  private announceProfileManagerClosed(): void {
    window.dispatchEvent(new CustomEvent('profile-manager-closed'));
  }

  private handleRestoreProvider(): void {
    const returnProvider = this.manageAccountsReturnProvider;
    this.manageAccountsReturnProvider = null;
    if (returnProvider) {
      this.setIntegrationDialogOpen(returnProvider, true);
    }
  }

  handleToggleSearch(): void {
    const toolbar = this.shadowRoot?.querySelector('ui-toolbar');
    if (toolbar) {
      (toolbar as HTMLElement).dispatchEvent(new CustomEvent('focus-search'));
    }
  }

  private handleCloseSettings(): void {
    dialogs.close('settings');
  }

  private handleBlameCommitClick(e: CustomEvent<{ oid: string }>): void {
    dialogs.close('blame');
    this.revealCommitInGraph(e.detail.oid);
  }

  private handleCloseBlame(): void {
    dialogs.close('blame');
    this.blameFile = null;
    this.blameCommitOid = null;
  }

  private handleShowBlame(e: CustomEvent<{ filePath: string; commitOid?: string }>): void {
    // A fourth app-shell-owned gesture that unmounts the diff pane, and so the
    // inline editor with it — same teardown as the × and a tab switch.
    this.warnIfDiscardingEdits();
    // Close diff if open
    dialogs.close('diff');
    this.diffFile = null;
    this.diffCommitFile = null;
    // Open blame
    this.blameFile = e.detail.filePath;
    this.blameCommitOid = e.detail.commitOid ?? null;
    dialogs.open('blame');
  }

  openSearchDialog(mode: SearchDialogMode): void {
    dialogs.open('search', { mode });
  }

  /**
   * A hit from the diff search opens that file's working-tree diff.
   *
   * The search ran against `git diff` output, so the file was modified when
   * the query ran — but a stage/discard/refresh in between can retire the
   * entry. Reporting the miss keeps the row from being a dead click.
   */
  private handleShowWorkingDiff(e: CustomEvent<{ filePath: string; staged: boolean }>): void {
    const status = this.activeRepository?.status ?? [];
    const entry =
      status.find((f) => f.path === e.detail.filePath && f.isStaged === e.detail.staged) ??
      status.find((f) => f.path === e.detail.filePath);
    if (!entry) {
      showToast(
        msg('That file is no longer in the working-tree changes — refresh and search again'),
        'info',
        4000,
      );
      return;
    }
    this.openWorkingTreeDiff(entry);
  }

  /**
   * The toolbar's search box commits its debounced text here. The graph
   * canvas receives the filter via the reactive `.searchFilter` template
   * binding, so it stays in sync automatically — including being cleared to
   * null when the active repo changes (tab switch). Pushing it imperatively
   * instead would leave the canvas holding the previous repo's filter on
   * switch, dimming the new repo's graph for a query the user never applied
   * to it.
   *
   * The prototype's search box is one input with no filter drawer, so the
   * non-query fields ride along empty; the shape itself is gn-graph-canvas's.
   */
  private handleSearchCommit(text: string): void {
    this.searchFilter = text
      ? { query: text, author: '', dateFrom: '', dateTo: '', filePath: '', branch: '' }
      : null;
  }

  /**
   * The folder-picker open flow, ported from the old toolbar (which owned
   * it) when the Tower rewrite moved the flow up to the shell: the chip's
   * `open-repo` event and the File menu land on this one handler.
   */
  private async handleOpenRepository(): Promise<void> {
    try {
      const path = await openRepositoryDialog();
      if (!path) return;

      const store = repositoryStore.getState();
      store.setLoading(true);

      try {
        const result = await gitService.openRepository({ path });
        if (result.success && result.data) {
          store.addRepository(result.data);
          // Build search index in background (non-blocking).
          searchIndexService.buildIndex(path);
        } else {
          const message = result.error?.message ?? msg('Failed to open repository');
          store.setError(message);
          // repositoryStore.error has no render sink, so surface it directly.
          showToast(message, 'error');
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : msg('Unknown error');
        store.setError(message);
        showToast(message, 'error');
      } finally {
        store.setLoading(false);
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : msg('Failed to open repository'), 'error');
    }
  }

  /**
   * Open the command palette, optionally with the search box pre-filled.
   *
   * `initialQuery` is what makes the palette usable as a targeted picker: the
   * branch entries are labelled "Switch to <branch>", so "Switch to " scores
   * them 80 (prefix match) and every other command below them. Nothing is
   * hidden — the user can still clear the box and reach the whole list.
   */
  private async openCommandPalette(initialQuery = ''): Promise<void> {
    const requestId = ++this.commandPaletteRequestId;
    // Fetch branches and tracked files for quick switching
    if (this.activeRepository) {
      const path = this.activeRepository.repository.path;
      // S5b: the always-mounted branch list mirrors branches into the store
      // (ui-branch-list.ts), and background repos get them via badge
      // hydration; every mutating operation re-mirrors through
      // `repository-refresh`. Read the store instead of re-walking refs on
      // every palette open; fall back to IPC only when the store has none
      // (branch-list load failure / very first frame). Captured before the
      // await so the path guard below still pins the snapshot we read.
      const storeBranches = this.activeRepository.branches ?? [];
      const [branchResult, filesResult] = await Promise.all([
        storeBranches.length > 0
          ? Promise.resolve(null)
          : gitService.getBranches(path),
        gitService.listTrackedFiles(path),
      ]);
      if (
        requestId !== this.commandPaletteRequestId ||
        this.activeRepository?.repository.path !== path
      ) return;
      // Only a failed command is an error. A repository with no branches or no
      // tracked files succeeds with an empty (or absent) payload, and toasting
      // that as "Unknown error" would cry wolf every time the palette opens.
      if (storeBranches.length > 0) {
        this.paletteBranches = storeBranches;
      } else if (branchResult) {
        if (branchResult.success) {
          this.paletteBranches = branchResult.data ?? [];
        } else {
          this.paletteBranches = [];
          showToast(
            msg(str`Failed to load branches: ${branchResult.error?.message ?? msg('Unknown error')}`),
            'error',
          );
        }
      }
      if (filesResult.success) {
        this.paletteTrackedFiles = filesResult.data ?? [];
      } else {
        this.paletteTrackedFiles = [];
        showToast(
          msg(str`Failed to load tracked files: ${filesResult.error?.message ?? msg('Unknown error')}`),
          'error',
        );
      }
      this.commandPaletteRepositoryPath = path;
    } else {
      this.paletteBranches = [];
      this.paletteTrackedFiles = [];
      this.commandPaletteRepositoryPath = null;
    }
    if (requestId !== this.commandPaletteRequestId) return;
    // Belt and braces on top of the graph-commits-changed subscription: the
    // mirror is re-taken here so the palette can never open on a list the
    // canvas has since moved past (a missed event, or a canvas that was
    // mounted after the last one fired).
    this.syncGraphPaletteData();
    this.commandPaletteQuery = initialQuery;
    dialogs.open('commandPalette');  }

  /**
   * Dismissal must also supersede an in-flight load. Ctrl+P stays live while
   * the palette is up (keyboard.service lets Ctrl/Cmd combos through an open
   * overlay), so a second press starts another loader; pressing Escape before
   * it settled cleared the flag, then the loader — same requestId, same
   * repository — set it straight back and the palette sprang open again over
   * whatever the user had just returned to.
   */
  private handleCommandPaletteClose(): void {
    this.commandPaletteRequestId++;
    dialogs.close('commandPalette');
  }

  requiresRepository(action: () => void): () => void {
    return () => {
      if (!this.activeRepository) {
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
   * Wire the application menubar.
   *
   * The menubar is HTML (`ui-menubar`, Tower rewrite Task 2). It never
   * implements an action of its own: an item's id arrives through the bar's
   * `app-menu-action` DOM event and is resolved — through `app-menu.service`
   * — to the very function its command-palette twin runs. On macOS the
   * NATIVE menu replaces the HTML bar (macOS support, Task 6): its clicks
   * arrive as `native-menu-action` Tauri events and go through the same
   * `handleAppMenuAction` router below.
   */
  private setupAppMenu(): void {
    // Watch key presses so a menu action triggered by its own accelerator is
    // not run twice on platforms where the webview sees the key press too.
    this.appMenuWatchDispose = startAcceleratorWatch();

    // The menubar dispatches `app-menu-action` as a composed, bubbling DOM
    // event from inside this shell's shadow root. Listening on the shell
    // itself keeps the routing independent of template binding.
    this.addEventListener(MENU_ACTION_EVENT, this.onMenuActionEvent);

    // macOS support (Task 6): push the menu to the native side and route the
    // clicks back through the SAME router the HTML bar uses — the dedup guard
    // lives in handleAppMenuAction, so it cannot be bypassed from here.
    this.disposeNativeMenuSync = installNativeMenuSync();
    void listenToEvent<{ id: string }>('native-menu-action', (payload) => {
      const id = payload.id;
      if (id === 'open-settings') {
        // Native-only item: deliberately NOT in APP_MENU_ACTIONS (adding it
        // there would touch the shared menu definition and its one-menu-item-
        // per-action test), so it is special-cased to the settings dialog.
        dialogs.open('settings');
        return;
      }
      // Predefined/section items either produce no event or are not routable;
      // ignore silently instead of warning about an "unavailable" action.
      // The resolveMenuAction check runs BEFORE handleAppMenuAction so its
      // unknown-id warning toast never fires for them.
      if (!resolveMenuAction(id, this.getPaletteCommands(), this.appMenuShellHandlers())) return;
      this.handleAppMenuAction(id);
    }).then((unlisten) => {
      this.disposeNativeMenuListener = unlisten;
    });
  }

  private onMenuActionEvent = (e: Event): void => {
    this.handleAppMenuAction((e as CustomEvent<{ id: string }>).detail.id);
  };

  /** Run the action a menu item stands for. */
  private handleAppMenuAction(id: string): void {
    if (shouldSuppressMenuAction(id)) return;

    const action = resolveMenuAction(id, this.getPaletteCommands(), this.appMenuShellHandlers());
    if (!action) {
      log.warn(`No handler for application menu item "${id}"`);
      showToast(msg('That menu action is not available'), 'error');
      return;
    }
    action();
  }

  /**
   * The handful of menu actions with no command-palette entry. Each one calls
   * the code that already owns the action - the toolbar's own handlers for
   * open/clone/init, the repository store for closing a tab.
   */
  private appMenuShellHandlers(): MenuShellHandlers {
    return {
      openRepository: () => { void this.handleOpenRepository(); },
      cloneRepository: () => this.dispatchToToolbar('clone-repository', msg('Clone Repository')),
      initRepository: () => this.dispatchToToolbar('init-repository', msg('New Repository')),
      closeRepositoryTab: this.requiresRepository(() => {
        repositoryStore.getState().removeRepository(this.activeRepository!.repository.path);
      }),
      // The palette lists every branch with its checkout action; opening it is
      // the branch switcher, rather than a second one built for the menu. It
      // opens PRE-FILTERED to those entries — a menu item named "Switch Branch…"
      // that lands on the full command list and leaves the user to type is a
      // dead end, not a switcher.
      switchBranch: this.requiresRepository(() => {
        void this.openCommandPalette(SWITCH_BRANCH_PALETTE_QUERY());
      }),
      commandPalette: () => {
        void this.openCommandPalette();
      },
      keyboardShortcuts: () => {
        dialogs.open('shortcuts');
      },
      about: () => {
        void this.showAboutDialog();
      },
      // S5b: analytics left the right panel; the menu item opens the dialog
      // that hosts it. Guarded like closeRepositoryTab — the native item also
      // greys out with no repository (repositoryScoped).
      showAnalytics: this.requiresRepository(() => {
        dialogs.open('analytics');
      }),
      // S5b: the commit composer left the right panel; same guard shape.
      showCommitPanel: this.requiresRepository(() => {
        dialogs.open('commitPanel');
      }),
    };
  }

  /**
   * Hand a menu action to the toolbar, which still owns the Clone/Init
   * dialogs — the same route handleToggleSearch uses. (Open Repository
   * moved here: the toolbar's chip dispatches `open-repo` and
   * handleOpenRepository runs the flow.)
   */
  private dispatchToToolbar(eventName: string, label: string): void {
    const toolbar = this.shadowRoot?.querySelector('ui-toolbar');
    if (!toolbar) {
      showToast(msg(str`${label} is not available right now`), 'error');
      return;
    }
    toolbar.dispatchEvent(new CustomEvent(eventName));
  }

  private async showAboutDialog(): Promise<void> {
    try {
      // The build marker, not the bare get_app_version IPC: this is the menu's
      // "which build is this?" answer and it has to agree with the window
      // title and Settings > About (build marker project, 2026-12-21 — the
      // IPC version stayed the static base release forever).
      const info = getBuildInfo();
      await showMessage(
        msg('About GitCraft'),
        msg(str`GitCraft ${composeMarker(info)}\n\nA fully-featured, open-source, cross-platform Git GUI client.`)
      );
    } catch (error) {
      log.warn('Failed to show the About dialog:', error);
      showToast(msg('Could not show application information'), 'error');
    }
  }

  /**
   * The palette command table lives in palette-commands.ts — it is a long,
   * flat list rather than behaviour, and the native menu bar resolves its own
   * item ids against these entries' `action`s, so the ids and shapes here are
   * a contract. The members it reaches for are declared by PaletteCommandHost,
   * which is why they are not private on this class.
   *
   * Memoised: render() calls this on every update of a component with ~90
   * reactive fields, and rebuilding the table handed ui-command-palette a new
   * array identity each time, making it re-filter its whole list while closed.
   * Nothing in the table varies with repository or dialog state — every action
   * reads live state when it RUNS, which is also what lets the native menu
   * resolve an id to a live action — so the modifier-key label is the entire
   * cache key.
   */
  private getPaletteCommands(): PaletteCommand[] {
    const mod = isMacOS() ? '⌘' : 'Ctrl';
    // The locale is part of the cache key: the table's labels go through
    // msg(), and a memo keyed only on the modifier would hand back the
    // startup locale's labels after a language switch.
    const cacheKey = `${mod}:${getLocale()}`;
    if (this.paletteCommandsCache && this.paletteCommandsCacheKey === cacheKey) {
      return this.paletteCommandsCache;
    }
    const commands: PaletteCommand[] = [
      ...buildPaletteCommands(this satisfies PaletteCommandHost),
      {
        id: 'jira-issues',
        label: msg('Jira Issues...'),
        category: 'action',
        icon: 'globe',
        action: this.requiresRepository(() => {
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
          this.detailDockVisible = !this.detailDockVisible;
          saveBoolean('gn-detail-dock-visible', this.detailDockVisible);
        },
      },
    ];
    this.paletteCommandsCacheKey = cacheKey;
    this.paletteCommandsCache = commands;
    return commands;  }

  private async restorePersistedRepositories(): Promise<void> {
    // "Reopen Last Repositories" off means start on the welcome screen. The
    // persisted list is deliberately LEFT ALONE — not pruned, not cleared — so
    // turning the setting back on brings the same tabs (and the same active
    // one) back. Clearing it here would make the toggle destructive and
    // one-way.
    if (!settingsStore.getState().openLastRepository) return;

    const persistedRepos = repositoryStore.getState().getPersistedOpenRepos();
    if (persistedRepos.length === 0) return;

    // Set flag to prevent duplicate notifications during restore
    this.isRestoringRepositories = true;
    uiStore.getState().setGlobalLoading(true);

    try {
      // Open all persisted repositories in PARALLEL — with many repos a
      // sequential open blocks startup for the sum of every repo's open
      // time. Results are added in the original order so tab order is
      // stable regardless of which open finishes first.
      const results = await Promise.all(
        persistedRepos.map(async (persisted) => {
          try {
            const result = await gitService.openRepository({ path: persisted.path });
            return { persisted, repo: result.success && result.data ? result.data : null };
          } catch (error) {
            console.warn(`Failed to restore repository: ${persisted.path}`, error);
            return { persisted, repo: null };
          }
        })
      );

      // Add without activating each one — activation side effects (index
      // builds, profile/integration loads) belong to the single tab that
      // ends up active, chosen below.
      for (const { repo } of results) {
        if (repo) {
          repositoryStore.getState().addRepository(repo, { activate: false });
        }
      }

      // A repo that failed to restore (moved, deleted, corrupted) must be
      // reported — a silently missing tab that silently fails again on every
      // launch looks like data loss. Prune it so it isn't retried forever;
      // it stays available in the Recent list.
      for (const { persisted, repo } of results) {
        if (!repo) {
          repositoryStore.getState().prunePersistedRepo(persisted.path);
          showToast(msg(str`Could not restore repository "${persisted.name}" (${persisted.path})`), 'error');
        }
      }

      // Remotes load in parallel too (path-keyed store update, order-free).
      await Promise.all(
        results
          .filter((r) => r.repo !== null)
          .map((r) => this.loadRepositoryRemotes(r.persisted.path))
      );

      // Land on the tab the user had active last session; fall back to the
      // last successfully restored repo when that one is gone
      const restoredPaths = results.filter((r) => r.repo !== null).map((r) => r.persisted.path);
      const lastActivePath = repositoryStore.getState().persistedActivePath;
      const targetPath =
        lastActivePath && restoredPaths.includes(lastActivePath)
          ? lastActivePath
          : restoredPaths[restoredPaths.length - 1];
      if (targetPath) {
        repositoryStore.getState().setActiveByPath(targetPath);
      }

      this.isRestoringRepositories = false;

      // Index builds are deliberately NOT started for every restored repo —
      // a search index walk per repo makes startup CPU-bound with many tabs,
      // and background repos may never be used. The active repo gets its
      // index here; the others build lazily when their tab is first activated.
      const activeRepo = repositoryStore.getState().getActiveRepository();
      if (activeRepo) {
        this.ensureRepoIndexes(activeRepo.repository.path);
        this.checkRepositoryIntegration(activeRepo.repository.path);
      }
    } finally {
      uiStore.getState().setGlobalLoading(false);
    }
  }

  /**
   * Kick off a background search index build for a repo if it isn't ready
   * yet. Safe to call repeatedly — build deduplication and readiness
   * tracking are per repo.
   */
  private ensureRepoIndexes(repoPath: string): void {
    if (!searchIndexService.isReady(repoPath)) {
      searchIndexService.buildIndex(repoPath);
    }
  }

  private async loadWorkspaces(): Promise<void> {
    const result = await workspaceService.getWorkspaces();
    if (result.success && result.data) {
      workspaceStore.getState().setWorkspaces(result.data);
    }
  }

  /**
   * Set up auto-fetch for open repositories based on settings
   */
  private setupAutoFetch(): void {
    const settings = settingsStore.getState();

    // Send initial tray settings to backend
    emit('update-tray-settings', { minimizeToTray: settings.minimizeToTray });
    // ...and the security settings the backend enforces for itself. The Rust
    // side keeps its own copy so the very first operation after launch is
    // guarded, but this push is what makes it agree with what Settings shows.
    emitSecuritySettings(settings);

    // Subscribe to settings changes to start/stop auto-fetch and update tray.
    // Newly OPENED repos get auto-fetch from the store subscription's
    // open-set diff (see connectedCallback); this handles interval changes
    // for repos that are already open. Only an ACTUAL interval change may
    // restart the timers — the subscription fires for every settings write
    // (theme, tray, ...) and each backend restart resets the fetch delay, so
    // reacting to unrelated changes would defer fetches indefinitely.
    this.lastAutoFetchInterval = settings.autoFetchInterval;
    this.lastOfflineMode = settings.offlineMode;
    this.lastRemoteAllowlistKey = settings.remoteAllowlist.join('\0');
    this.autoFetchUnsubscribe = settingsStore.subscribe((state) => {
      // Offline mode gates the START call, but the loop it started is a Tokio
      // task with no re-check: turning offline mode on left it fetching every
      // N minutes forever, and turning it back off never revived a repo whose
      // start had been refused. Treat an offline-mode flip like an interval
      // change.
      const offlineChanged = state.offlineMode !== this.lastOfflineMode;
      const allowlistKey = state.remoteAllowlist.join('\0');
      const allowlistChanged = allowlistKey !== this.lastRemoteAllowlistKey;
      if (
        state.autoFetchInterval !== this.lastAutoFetchInterval ||
        offlineChanged ||
        allowlistChanged
      ) {
        this.lastAutoFetchInterval = state.autoFetchInterval;
        this.lastOfflineMode = state.offlineMode;
        this.lastRemoteAllowlistKey = allowlistKey;
        const paths = repositoryStore
          .getState()
          .openRepositories.map((r) => r.repository.path);
        if (allowlistChanged) {
          for (const path of paths) {
            this.stopAutoFetchLogged(path);
          }
        }
        if (state.autoFetchInterval > 0 && !state.offlineMode) {
          for (const path of paths) {
            this.startAutoFetchLogged(path, state.autoFetchInterval);
          }
        } else {
          for (const path of paths) {
            this.stopAutoFetchLogged(path);
          }
        }
      }
      // Update tray settings
      emit('update-tray-settings', { minimizeToTray: state.minimizeToTray });
      // Offline mode and the allowlist are enforced in Rust as well as here,
      // so every change has to reach it — the backend has no way to read the
      // frontend's persisted settings.
      emitSecuritySettings(state);
    });
  }

  /**
   * macOS sidebar vibrancy (macos-support Task 9, design §4.6): keep the
   * window's NSVisualEffectView material in step with the APP theme.
   *
   * The Rust side (lib.rs) applies the vibrancy in setup — with the
   * system-resolved Sidebar material — and listens for `update-vibrancy-theme`
   * to re-tint the effect view. This pushes the RESOLVED theme ('dark' |
   * 'light', never 'system' — Rust never has to guess) once at startup, so
   * the first material matches the theme, and on every change afterwards.
   *
   * 'system' is resolved here with the same matchMedia logic
   * settings.store.applyTheme uses, and a matchMedia watcher covers system
   * flips: the store's own system listener re-applies data-theme WITHOUT
   * writing the store, so its subscription cannot see those.
   *
   * No-op off macOS: the Rust listener is cfg'd to macOS and the vibrancy
   * never exists elsewhere; isMacOS() keeps nothing registered here at all.
   */
  private setupVibrancyThemeSync(): void {
    if (!isMacOS()) return;

    const emitTheme = (): void => {
      const { theme } = settingsStore.getState();
      const resolved: 'dark' | 'light' =
        theme === 'system'
          ? window.matchMedia('(prefers-color-scheme: dark)').matches
            ? 'dark'
            : 'light'
          : theme;
      void emit('update-vibrancy-theme', { theme: resolved });
    };

    emitTheme();

    this.vibrancyThemeUnsubscribe = settingsStore.subscribe((state, prev) => {
      if (state.theme !== prev.theme) {
        emitTheme();
      }
    });

    const colorSchemeQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const handleSystemThemeChange = (): void => {
      if (settingsStore.getState().theme === 'system') {
        emitTheme();
      }
    };
    colorSchemeQuery.addEventListener('change', handleSystemThemeChange);
    this.vibrancySystemThemeCleanup = () =>
      colorSchemeQuery.removeEventListener('change', handleSystemThemeChange);
  }

  /**
   * Listen for auto-fetch completion and remote update events
   */
  private async setupAutoFetchListeners(): Promise<void> {
    const unlistenFetch = await listenToEvent<{
      repoPath: string;
      success: boolean;
      behind: number;
      ahead: number;
      message?: string;
    }>('autofetch-completed', this.handleAutoFetchCompleted);
    this.updateUnlisteners.push(unlistenFetch);

    const unlistenUpdates = await listenToEvent<{
      repoPath: string;
      behind: number;
      ahead: number;
    }>('remote-updates-available', this.handleRemoteUpdatesAvailable);
    this.updateUnlisteners.push(unlistenUpdates);
  }

  /** Repos whose auto-fetch failure has already been reported. Auto-fetch
   * retries on a timer, so an un-deduped toast would repeat forever; a silent
   * failure is worse, though — it freezes the ahead/behind badge the user reads
   * before deciding to push or force-push. Report once per repo per outage. */
  private autoFetchFailureReported = new Set<string>();

  private reportAutoFetchFailure(repoPath: string, message?: string): void {
    if (this.autoFetchFailureReported.has(repoPath)) return;
    this.autoFetchFailureReported.add(repoPath);
    const repoName = repoPath.split(/[\\/]/).filter(Boolean).pop() || repoPath;
    showToast(
      msg(str`${repoName}: auto-fetch failed${message ? ` — ${message}` : ''}. Ahead/behind counts may be stale.`),
      'warning',
      6000,
    );
  }

  /**
   * Mirror freshly computed ahead/behind counts into a repo's store entry.
   *
   * Both remote badges — the tab bar's and the status bar's — render this one
   * field, so a writer that updates only one of them puts them out of step.
   * Path-keyed: a result belongs to the repo it was computed for, never to
   * whichever tab happens to be active when it lands.
   */
  private applyAheadBehind(repoPath: string, ahead: number, behind: number): void {
    const store = repositoryStore.getState();
    const repo = store.openRepositories.find((r) => r.repository.path === repoPath);
    if (!repo?.currentBranch) return;
    store.updateRepoData(repoPath, {
      currentBranch: { ...repo.currentBranch, aheadBehind: { ahead, behind } },
    });
  }

  // Auto-fetch runs for every open repo. Every successful result updates that
  // repo's ahead/behind in the store, which is the single field BOTH badges
  // (tab bar and status bar) render — so a background repo's result freshens
  // its own tab badge and can never paint under the active tab.
  private handleAutoFetchCompleted = (event: {
    repoPath: string;
    success: boolean;
    behind: number;
    ahead: number;
    message?: string;
  }): void => {
    if (!event.success) {
      if (event.message === 'FETCH_REMOTE_CHANGED') {
        const settings = settingsStore.getState();
        const isOpen = repositoryStore
          .getState()
          .openRepositories.some((repo) => repo.repository.path === event.repoPath);
        if (isOpen && settings.autoFetchInterval > 0 && !settings.offlineMode) {
          this.startAutoFetchLogged(event.repoPath, settings.autoFetchInterval, true);
        }
        return;
      }
      this.reportAutoFetchFailure(event.repoPath, event.message);
      return;
    }
    // Recovered — let the next failure speak again.
    this.autoFetchFailureReported.delete(event.repoPath);

    this.applyAheadBehind(event.repoPath, event.ahead, event.behind);
  };

  // With several repos auto-fetching, an unattributed toast is noise — name
  // the repo the commits arrived in. Split on both separators: Windows is a
  // shipped target and its paths use backslashes.
  private handleRemoteUpdatesAvailable = (event: {
    repoPath: string;
    behind: number;
    ahead: number;
  }): void => {
    const repoName = event.repoPath.split(/[\\/]/).filter(Boolean).pop() || event.repoPath;
    showToast(
      event.behind !== 1
        ? msg(str`${repoName}: remote has ${event.behind} new commits available`)
        : msg(str`${repoName}: remote has ${event.behind} new commit available`),
      'info',
      5000,
    );
  };

  /**
   * Load remotes for a repository and update the store
   */
  private async loadRepositoryRemotes(repoPath: string): Promise<void> {
    try {
      const remotesResult = await gitService.getRemotes(repoPath);
      // Only a successful read is written, so a failed one leaves
      // `remotesLoaded` false rather than recording "no remotes": the
      // no-remote rule refuses on a KNOWN absence, and a repository whose
      // remotes could not be read must keep its buttons and fall back to
      // git's own error rather than be told it has nowhere to push.
      if (remotesResult.success && remotesResult.data) {
        repositoryStore.getState().updateRepoData(repoPath, { remotes: remotesResult.data });
      }
    } catch (error) {
      console.warn(`Failed to load remotes for ${repoPath}:`, error);
    }
  }

  handleFetch(): Promise<void> {
    // Pinned before the runner's awaits: a fetch is a slow network op, so if
    // the user switches tabs while it runs the refresh and any error must name
    // the repo the fetch ran ON, not whichever tab is active when it returns.
    const repoPath = this.activeRepository?.repository.path;
    if (!repoPath) return Promise.resolve();
    // The lock, the cancellable progress row, the failure reporting and the
    // refresh all live in remote-operations.service, shared with the context
    // dashboard's and the toolbar's Fetch/Pull/Push buttons — the only
    // mouse-reachable routes to these three operations, which used to run
    // their own divergent copies of all of it. The runner starts the row with
    // `{cancellable: true}` and hands its id to the backend, so the row's
    // Cancel button really aborts the transfer whichever surface started it.
    // The coalescing that matters here is still in force: keyboardService has
    // no e.repeat guard, so HOLDING Ctrl+Shift+F fires many times a second,
    // and every repeat used to launch a fully concurrent fetch.
    //
    // No has-a-remote check here either, and deliberately: these three
    // handlers are where the shortcut, the palette and the native menu
    // converge, and a check written HERE would still leave the dashboard's
    // direct calls to the runner out. The runner refuses a repository with no
    // remote itself, with the toolbar's own wording.
    return runFetch(repoPath);
  }

  handlePull(pinnedRepoPath?: string): Promise<void> {
    // pinnedRepoPath comes from a suggestion toast's Pull Now, which must pull
    // the repo whose push failed even if the user has since switched tabs.
    const repoPath = pinnedRepoPath ?? this.activeRepository?.repository.path;
    if (!repoPath) return Promise.resolve();
    // Claims the SHARED working-tree lock inside the runner, not a private
    // key: a pull's fast-forward runs checkout_tree and its merge and rebase
    // paths rewrite the tree outright, so it must exclude every sidebar
    // checkout, discard and reset — not just other pulls. The runner also owns
    // the cancellable progress row and the MERGE_CONFLICT/REBASE_CONFLICT
    // routing into the resolution dialog.
    return runPull(repoPath);
  }

  handlePush(): Promise<void> {
    const repoPath = this.activeRepository?.repository.path;
    if (!repoPath) return Promise.resolve();
    // The runner claims the same push slot handleForcePush holds across its
    // confirm, which is what keeps Push and Force Push mutually exclusive on
    // one repository.
    return runPush(repoPath);
  }

  private handleCancelOperation(e: CustomEvent<{ id: string }>): void {
    progressService.cancelOperation(e.detail.id);
  }

  handleCreateStash(): Promise<void> {
    if (!this.activeRepository) return Promise.resolve();
    // Pinned: if the user switches tabs while the stash is being created, the
    // refresh must target the repo that was stashed, not the active tab.
    const repoPath = this.activeRepository.repository.path;
    // `git stash push` resets the working tree to HEAD and prepends to the
    // stash list, renumbering every entry — a full working-tree mutation. The
    // shortcut fires through open dialogs, and it was for a long time the only
    // route to a stash at all, so it was never in the enumeration the lock
    // sweep worked from.
    return this.runRefExclusive(repoPath, () => this.createStashOnRepo(repoPath));
  }

  private async createStashOnRepo(repoPath: string): Promise<void> {
    // Prompted here too, not only in the stash panel: the shortcut, the palette
    // and the panel button run the same operation and report the same "Stash
    // created", so a keyboard-started stash must be nameable as well —
    // otherwise it is an indistinguishable "WIP on <branch>". null is a
    // dismissal; '' keeps git's default name. The lock is claimed by
    // runRefExclusive before this runs and released in its finally, so the
    // cancel path needs no extra bookkeeping.
    const message = await showPrompt(
      msg('Stash Changes'),
      msg('Message for this stash (optional):'),
      '',
      'WIP'
    );
    if (message === null) return;
    const stashMessage = message.trim();

    // includeUntracked matches the stash-list button (ui-stash-list.ts): both
    // surfaces report an identical "Stash created", so they must stash the same
    // set — otherwise the shortcut silently leaves untracked files behind and
    // the divergence only surfaces during a later checkout or clean.
    const result = await gitService.createStash({
      path: repoPath,
      // Undefined, not '': the backend only falls back to git's WIP name when
      // no message is sent (src-tauri/src/commands/stash.rs).
      message: stashMessage || undefined,
      includeUntracked: true,
    });
    if (result.success) {
      if (result.data === null) {
        // Clean working tree: nothing to stash — informational, not an error.
        showToast(msg('No local changes to save'), 'info');
        return;
      }
      showToast(msg('Stash created'), 'success');
      this.refreshConflictDialogRepo(repoPath);
    } else {
      showToast(result.error?.message ?? msg('Failed to create stash'), 'error');
    }
  }

  async handleRunGc(aggressive = false): Promise<void> {
    if (!this.activeRepository) return;

    // Pinned before the confirm await, like every other destructive handler —
    // and because reading it afterwards would also re-dereference a possibly
    // null activeRepository inside a floating promise.
    const repoPath = this.activeRepository.repository.path;

    // Checked before the confirm so a destructive prompt is never shown for a
    // run the shared claim below was always going to refuse.
    if (isMaintenanceBlocked(repoPath)) {
      this.warnRepositoryBusy();
      return;
    }

    // Claimed BEFORE the confirm, not only checked. showConfirm is an IPC round
    // trip before the native dialog takes focus, and the palette entry can be
    // re-invoked through it — so a double-invoke read and dismissed the same
    // "permanently deletes unreachable objects" warning twice for one gesture.
    // runExclusive owns the release, including on a declined confirm.
    const claim = `maintenance:${repoPath}`;
    if (this.destructiveActionsInFlight.has(claim)) return;
    this.destructiveActionsInFlight.add(claim);
    try {

    // Shared with the Repository Health dialog so the two surfaces that reach
    // this command cannot drift apart on whether it is gated.
    if (!(await confirmGarbageCollection(aggressive))) return;

    // Claimed AFTER the confirm (a declined confirm must not hold the slot) and
    // shared with the Repository Health dialog, which reaches the same three
    // commands. Only the dialog tracked concurrency, so a palette run could
    // start a second gc over the dialog's — or race a prune against it on the
    // objects directory, which git does not serialise at all.
    if (!tryAcquireMaintenance(repoPath)) {
      this.warnRepositoryBusy();
      return;
    }

    try {
      // silent: the service toasts by default; this handler owns the message.
      const result = await gitService.runGc({ path: repoPath, aggressive, silent: true });
      showToast(
        result.success
          ? aggressive
            ? msg('Aggressive garbage collection completed')
            : msg('Garbage collection completed')
          : msg(str`Garbage collection failed: ${result.error?.message ?? msg('Unknown error')}`),
        result.success ? 'success' : 'error'
      );
    } finally {
      releaseMaintenance(repoPath);
    }
    } finally {
      this.destructiveActionsInFlight.delete(claim);
    }
  }

  async handleRunFsck(): Promise<void> {
    if (!this.activeRepository) return;

    const repoPath = this.activeRepository.repository.path;

    // Read-only: fsck writes nothing, so it must not take the exclusive
    // working-tree lock — see tryAcquireMaintenanceReadOnly.
    if (!tryAcquireMaintenanceReadOnly(repoPath)) {
      this.warnRepositoryBusy();
      return;
    }

    // silent: the service toasts by default; this handler owns the message.
    const result = await gitService
      .runFsck({ path: repoPath, full: true, silent: true })
      .finally(() => releaseMaintenance(repoPath));

    // Reporting IS this command's purpose, so report what git actually said.
    // `git fsck` exits 0 while printing "dangling commit" / "unreachable blob"
    // warnings, and run_fsck packs that output into `message` — asserting a
    // clean bill of health from the exit code alone would hide it.
    showToast(
      result.success
        ? summariseFsck(result.data?.message)
        : msg(str`Repository integrity check failed: ${result.error?.message ?? msg('Unknown error')}`),
      result.success ? 'success' : 'error'
    );
  }

  async handleRunPrune(): Promise<void> {
    if (!this.activeRepository) return;

    const repoPath = this.activeRepository.repository.path;

    if (isMaintenanceBlocked(repoPath)) {
      this.warnRepositoryBusy();
      return;
    }

    // Claimed before the confirm — see handleRunGc.
    const claim = `maintenance:${repoPath}`;
    if (this.destructiveActionsInFlight.has(claim)) return;
    this.destructiveActionsInFlight.add(claim);
    try {
      if (!(await confirmPrune())) return;

      if (!tryAcquireMaintenance(repoPath)) {
        this.warnRepositoryBusy();
        return;
      }

      // silent: the service toasts by default; this handler owns the message.
      const result = await gitService
        .runPrune({ path: repoPath, silent: true })
        .finally(() => releaseMaintenance(repoPath));
      showToast(
        result.success
          ? msg('Pruned unreachable objects')
          : msg(str`Prune failed: ${result.error?.message ?? msg('Unknown error')}`),
        result.success ? 'success' : 'error'
      );
    } finally {
      this.destructiveActionsInFlight.delete(claim);
    }
  }

  private handleCheckoutBranch(
    e: CustomEvent<{ branch: string; repositoryPath: string }>,
  ): Promise<void> {
    // The third checkout surface. Round 33 folded the ref menu's and the graph
    // label's into this lock and left the palette's out — the same stale
    // enumeration again. Two concurrent auto-stash checkouts cross-apply and
    // cross-drop each other's stash, because a stash index is a position.
    const repoPath = e.detail.repositoryPath;
    if (!repoPath || this.activeRepository?.repository.path !== repoPath) {
      return Promise.resolve();
    }
    return this.runRefExclusive(repoPath, () =>
      this.checkoutBranchFromPalette(repoPath, e.detail.branch)
    );
  }

  private async checkoutBranchFromPalette(
    repoPath: string,
    branch: string,
  ): Promise<void> {
    const result = await gitService.checkoutWithAutoStash(repoPath, branch);

    if (result.success && result.data?.success) {
      this.handleAutoStashToast(result.data, branch, repoPath);
      // Pinned: the checkout ran on repoPath, which may be backgrounded by
      // the time it completes — refresh by path, not via the active tab.
      this.refreshConflictDialogRepo(repoPath);
    } else {
      log.error('Failed to checkout branch:', result.data?.message || result.error);
      showErrorWithSuggestion(result.data?.message || result.error?.message || '', msg('Failed to checkout branch'));
    }
  }

  private async handleOpenFileFromPalette(
    e: CustomEvent<{ path: string; repositoryPath: string }>,
  ): Promise<void> {
    const activeRepoPath = this.activeRepository?.repository.path;
    if (!activeRepoPath || activeRepoPath !== e.detail.repositoryPath) return;
    // gitService.openInConfiguredEditor returns a CommandResult (invokeCommand
    // never throws), so we must inspect result.success — the catch-only path
    // could never fire, so a file deleted since the palette listed it, or an
    // editor that fails to launch, closed the palette and did nothing at all.
    const result = await gitService.openInConfiguredEditor(
      e.detail.repositoryPath,
      e.detail.path,
    );
    if (!result.success || !result.data?.success) {
      const message =
        result.data?.message || result.error?.message || msg('Failed to open file in editor');
      log.error('Failed to open file in editor:', message);
      showToast(message, 'error');
    } else if (result.data.notice) {
      showToast(result.data.notice, 'info');
    }
  }

  private async handleWorkspaceOpenRepoFile(e: CustomEvent<{ repoPath: string; filePath: string; lineNumber: number }>): Promise<void> {
    const { repoPath, filePath } = e.detail;

    // Close the workspace manager
    dialogs.close('workspaceManager');

    try {
      const currentRepoPath = this.activeRepository?.repository.path;

      if (repoPath !== currentRepoPath) {
        // Open the different repository
        const result = await gitService.openRepository({ path: repoPath });
        if (result.success && result.data) {
          repositoryStore.getState().addRepository(result.data);
        } else {
          showToast(result.error?.message ?? msg('Failed to open repository'), 'error');
          return;
        }
      }

      // Show blame view for the file
      this.blameFile = filePath;
      this.blameCommitOid = null;
      dialogs.open('blame');
    } catch (error) {
      showToast(error instanceof Error ? error.message : msg('Failed to open repository'), 'error');
    }
  }

  /**
   * Select a commit in the graph, telling the user when it isn't loaded
   * (below the paginated window or hidden by a branch filter) instead of
   * silently doing nothing. ALL reveal-in-graph flows must go through this.
   */
  revealCommitInGraph(oid: string): void {
    if (this.commitList?.selectCommit(oid)) {
      return;
    }
    // Two distinct miss cases need different guidance: a commit hidden by
    // the branch-visibility filter will NEVER appear through scrolling
    if (this.commitList?.hasLoadedCommit(oid)) {
      showToast(msg('Commit is hidden by the branch visibility filter — show its branch to reveal it'), 'info', 4000);
    } else {
      showToast(msg('Commit is not loaded in the graph yet — scroll further back to load it'), 'info', 4000);
    }
  }

  private handleNavigateToCommit(
    e: CustomEvent<{ oid: string; repositoryPath: string }>,
  ): void {
    if (this.activeRepository?.repository.path !== e.detail.repositoryPath) return;
    this.revealCommitInGraph(e.detail.oid);
  }

  private handleShowFileHistory(e: CustomEvent<{ filePath: string }>): void {
    // The center pane renders one view at a time — diff first, then blame,
    // then file history — while the right panel that raises this event stays
    // interactive underneath a diff. So opening history has to close whatever
    // is already up, exactly like handleShowBlame does; otherwise the click
    // does nothing the user can see and the history pane ambushes them later,
    // when closing the diff (or Escape) uncovers it. Dropping the diff
    // unmounts the inline editor with it, same teardown as the x button.
    this.warnIfDiscardingEdits();
    // Close diff if open
    dialogs.close('diff');
    this.diffFile = null;
    this.diffCommitFile = null;
    // Close blame if open
    dialogs.close('blame');
    this.blameFile = null;
    this.blameCommitOid = null;
    // Open file history
    dialogs.open('fileHistory', { filePath: e.detail.filePath });
  }

  private handleCloseFileHistory(): void {
    dialogs.close('fileHistory');
  }

  private handleFileHistoryCommitSelected(e: CustomEvent<{ commit: Commit }>): void {
    // Select the commit in the graph and navigate to it
    this.selectedCommit = e.detail.commit;
    this.revealCommitInGraph(e.detail.commit.oid);
  }

  private handleFileHistoryViewDiff(e: CustomEvent<{ commitOid: string; filePath: string }>): void {
    // Open the diff view for this file at the specific commit
    this.diffCommitFile = {
      commitOid: e.detail.commitOid,
      filePath: e.detail.filePath,
    };
    dialogs.open('diff');
  }

  private handleVimModeChange(e: CustomEvent<{ enabled: boolean }>): void {
    this.vimMode = e.detail.enabled;
    keyboardService.setVimMode(e.detail.enabled);
  }

  /**
   * The status bar's ahead/behind badge.
   *
   * Read from the ACTIVE repo's `currentBranch.aheadBehind` — the SAME field
   * the tab badge renders — not from a private `remoteStatus` field. That
   * field was written only by the tab switch, the fetch-on-focus handler and
   * auto-fetch: nothing in push/pull/fetch touched it, and handleRefresh
   * refreshes the repository, the graph and the indexes but not that. So a
   * push of three commits left the status bar reading up-3 until the next
   * auto-fetch tick, tab switch or refocus — forever with auto-fetch off —
   * which reads as "the push didn't land" and invites a second push, while
   * the tab badge an inch away already showed nothing. One source of truth is
   * the only way the two can never disagree.
   */
  /**
   * The drag-over affordance for a window that already has a repository open.
   *
   * ui-welcome renders its own copy (via `.dragActive`), so this one is only
   * for the other state — otherwise a drag over the welcome screen would show
   * two dashed frames. Without it the window silently accepted a drop it gave
   * no sign of accepting: `startRepositoryDropListener` is bound for the whole
   * window, and dropping a folder with a repo open really does open it in a
   * new tab.
   */
  private renderWindowDropOverlay() {
    if (!this.fileDragActive || !this.activeRepository) return nothing;
    return html`
      <div class="window-drop-overlay" role="status">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
          <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>
        </svg>
        <div class="window-drop-overlay-title">${msg('Drop a folder to open it')}</div>
        <div class="window-drop-overlay-hint">
          ${msg('It opens in a new tab. Git repositories open straight away; any other folder can be scanned or initialized.')}
        </div>
      </div>
    `;
  }

  render() {
    return html`
      <a class="skip-link" href="#main-content" @click=${(e: Event) => {
        e.preventDefault();
        const main = this.shadowRoot?.querySelector('#main-content') as HTMLElement;
        main?.focus();
      }}>${msg('Skip to main content')}</a>

      ${this.globalLoading ? html`<div class="global-loading-bar"></div>` : ''}

      ${this.renderWindowDropOverlay()}

      ${isMacOS() ? nothing : html`<ui-menubar></ui-menubar>`}

      <ui-toolbar
        .canGoBack=${this.navIndex > 0}
        .canGoForward=${this.navIndex < this.navStates.length - 1}
        @nav-back=${this.handleNavBack}
        @nav-forward=${this.handleNavForward}
        @open-settings=${() => { dialogs.open('settings'); }}
        @open-command-palette=${() => {
            // Through openCommandPalette, like Ctrl+P. Setting the flag alone
            // skipped the loader, so the toolbar button opened a palette with
            // no branch or file entries at all on a cold start — and after a
            // tab switch, with the PREVIOUS repo's branches. Selecting one ran
            // a checkout against the active repo, stashing its whole working
            // tree for a ref it does not have, and offered "Switch to <current
            // branch>" — the no-op the palette excludes on purpose.
            void this.openCommandPalette();
          }}
        @open-profile-manager=${() => { dialogs.open('profileManager'); }}
        @search-commit=${(e: CustomEvent<{ text: string }>) => this.handleSearchCommit(e.detail.text)}
        @open-repo=${() => { void this.handleOpenRepository(); }}
        @switch-repo=${(e: CustomEvent<{ path: string }>) =>
          repositoryStore.getState().setActiveByPath(e.detail.path)}
        @close-repo=${(e: CustomEvent<{ path: string }>) =>
          repositoryStore.getState().removeRepository(e.detail.path)}
        @remote-fetch=${this.requiresRepository(() => {
            // The toolbar's Fetch/Pull/Push buttons run the SAME handlers the
            // keyboard shortcuts and the command palette do: the shared locks,
            // the progress rows, the suggestion-toast recovery and the closing
            // handleRefresh() all live there and must not be reimplemented per
            // surface.
            void this.handleFetch();
          })}
        @remote-pull=${this.requiresRepository(() => void this.handlePull())}
        @remote-push=${this.requiresRepository(() => void this.handlePush())}
        @manage-accounts=${this.handleManageAccounts}
      ></ui-toolbar>

      ${this.activeRepository
        ? html`
            <div class="main-content">
              <aside
                class="left-panel ${this.leftPanelVisible ? '' : 'hidden'}"
                style="width: ${this.leftPanelWidth}px"
                @branch-selected=${this.handleBranchSelected}
                @cherry-pick-request=${(e: CustomEvent<{ commit: Commit }>) =>
                  this.handleCherryPickRequest(e)}
                @stash-apply-request=${(e: CustomEvent<{ stash: Stash }>) =>
                  this.handleStashApplyRequest(e)}
                @reveal-in-history=${this.handleRevealInHistory}
                @tag-selected=${this.handleSidebarTagSelected}
                @create-tag=${(e: CustomEvent<{ targetRef?: string }>) =>
                  this.createTagDialog?.open(e.detail?.targetRef)}
                @tags-changed=${this.handleCenterListRefresh}
                @tag-checkout=${this.handleCenterListRefresh}
                @clear-ref-filter=${() => this.applyRefFilter(null)}
                @repository-changed=${(e: CustomEvent<{ repositoryPath?: string }>) =>
                  this.refreshConflictDialogRepo(e.detail?.repositoryPath ?? null)}
                @create-branch=${(e: CustomEvent<{ startPoint?: string }>) =>
                  this.createBranchDialog?.open(e.detail?.startPoint)}
                @interactive-rebase=${(e: CustomEvent<{ onto?: string }>) => {
                  const onto = e.detail?.onto;
                  if (onto) this.interactiveRebaseDialog?.open(onto);
                }}
                @compare-branch=${(e: CustomEvent<{ compareRef?: string }>) =>
                  this.compareBranchesDialog?.open(e.detail?.compareRef)}
                @create-pull-request=${this.handleCreatePullRequest}
                @open-provider-connection=${this.handleOpenProviderConnection}
                @manage-worktrees=${(e: CustomEvent<{ branch?: string }>) => {
                  this.worktreeDialogInitialBranch = e.detail?.branch ?? '';
                  dialogs.open('worktrees');
                }}
                @manage-remotes=${() => {
                  dialogs.open('remotes');
                }}
                @manage-submodules=${() => {
                  dialogs.open('submodules');
                }}
                @file-selected=${this.handleFileSelected}
                @start-agent-worktree=${() => {
                  dialogs.open('startAgent');
                }}
                @mode-change=${this.handleModeChange}
                @open-settings=${() => { dialogs.open('settings'); }}
              >
                <ui-sidebar
                  .centerMode=${this.centerMode}
                  .activeRef=${this.activeRefFilter}
                  @toggle-left-panel=${() => this.toggleLeftPanel()}
                ></ui-sidebar>
              </aside>

              <div
                class="resize-handle-h ${this.resizing === 'left' ? 'dragging' : ''} ${this.leftPanelVisible ? '' : 'hidden'}"
                @mousedown=${(e: MouseEvent) => this.handleResizeStart(e, 'left')}
              ></div>

              <main
                id="main-content"
                class="center-panel ${this.centerMode === 'graph' ? '' : 'center-hidden-graph'} ${this.centerMode === 'working-copy' ? 'center-wc' : ''}"
                style="${this.centerMode === 'graph' ? '' : `width: ${this.centerPanelWidth}px;`}"
                tabindex="-1"
              >
                ${this.activeRepository.repository.state !== 'clean' || this.hasConflictedFiles
                  ? html`
                      <div class="operation-banner ${this.activeRepository.repository.state}">
                        <span class="operation-icon">
                          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <circle cx="12" cy="12" r="10"></circle>
                            <line x1="12" y1="8" x2="12" y2="12"></line>
                            <line x1="12" y1="16" x2="12.01" y2="16"></line>
                          </svg>
                        </span>
                        <span class="operation-text">
                          ${this.activeRepository.repository.state === 'cherrypick' ? msg('Cherry-pick in progress') :
                            this.activeRepository.repository.state === 'merge' ? msg('Merge in progress') :
                            this.activeRepository.repository.state === 'rebase' ||
                            this.activeRepository.repository.state === 'rebase-interactive' ||
                            this.activeRepository.repository.state === 'rebase-merge' ? msg('Rebase in progress') :
                            this.activeRepository.repository.state === 'revert' ? msg('Revert in progress') :
                            this.activeRepository.repository.state === 'bisect' ? msg('Bisect in progress') :
                            this.activeRepository.repository.state === 'clean' ? msg('Conflicts need resolution') :
                            msg(str`Operation in progress: ${this.activeRepository.repository.state}`)}
                        </span>
                        <div class="operation-banner-actions">
                          ${this.canResolveConflicts(this.activeRepository.repository.state) ||
                          (this.activeRepository.repository.state === 'clean' && this.hasConflictedFiles)
                            ? html`
                                <button class="operation-btn operation-btn-primary" @click=${this.handleOpenConflictDialog}>
                                  ${msg('Resolve Conflicts')}
                                </button>
                              `
                            : ''}
                          ${SKIPPABLE_STATES.includes(this.activeRepository.repository.state)
                            ? html`
                                <button
                                  class="operation-btn operation-skip-btn"
                                  ?disabled=${this.skipInProgress ||
                                  this.abortInProgress ||
                                  this.isRefOperationInFlight()}
                                  @click=${() => this.handleSkipOperation()}
                                  title=${msg('Do not apply this commit; keep what is already applied')}
                                >
                                  ${msg('Skip')}
                                </button>
                              `
                            : ''}
                          ${ABORTABLE_STATES.includes(this.activeRepository.repository.state)
                            ? html`
                                <button
                                  class="operation-abort-btn"
                                  ?disabled=${this.skipInProgress ||
                                  this.abortInProgress ||
                                  this.isRefOperationInFlight()}
                                  @click=${() => this.handleAbortOperation()}
                                >
                                  ${msg('Abort')}
                                </button>
                              `
                            : ''}
                          ${this.activeRepository.repository.state === 'bisect'
                            ? html`
                                <button
                                  class="operation-btn operation-btn-primary"
                                  @click=${() => { dialogs.open('bisect'); }}
                                >
                                  ${msg('Manage Bisect')}
                                </button>
                              `
                            : ''}
                          ${REBASE_STATES.includes(this.activeRepository.repository.state)
                            ? html`
                                <!-- P3-d R1: the way back to Tower's todo view.
                                     The conflict guard lives in the dialog
                                     (openInProgress reads get_rebase_state),
                                     so the button renders for every rebase
                                     state. -->
                                <button
                                  class="operation-btn manage-todo-btn"
                                  @click=${() => this.handleManageRebaseTodo()}
                                >
                                  ${msg('Manage Todo')}
                                </button>
                              `
                            : ''}
                        </div>
                      </div>
                    `
                  : ''}
                <div class="graph-area">
                  ${this.activeRefFilter
                    ? html`
                        <!-- Tower layout (G3): the active sidebar ref filter —
                             a status chip naming the ref, with the one gesture
                             that clears it (the History header clears it too). -->
                        <div class="ref-filter-chip" role="status">
                          <span>${msg(str`History: ${this.activeRefFilter.name}`)}</span>
                          <button
                            class="ref-filter-chip-clear"
                            title=${msg('Clear filter')}
                            aria-label=${msg('Clear ref filter')}
                            @click=${() => this.applyRefFilter(null)}
                          >×</button>
                        </div>
                      `
                    : ''}
                  <!-- Tower rewrite Task 4: the Tower commit list replaces the
                       canvas host. Same contract the shell had with the canvas
                       (selection/open/notice/mirror events, imperative surface),
                       minus the gestures the DOM list does not have (context
                       menus, branch checkout, zoom/export). The list stays
                       mounted (hidden) under the drill-down, like the canvas. -->
                  <ui-commit-list
                    repositoryPath=${this.activeRepository.repository.path}
                    .searchFilter=${this.searchFilter}
                    .refFilter=${this.activeRefFilter}
                    style=${this.openCommitOid ? 'display: none;' : ''}
                    @commit-open=${this.handleCommitOpen}
                    @commit-selected=${this.handleCommitSelected}
                    @copy-sha=${this.handleCopySha}
                    @graph-notice=${this.handleGraphNotice}
                    @graph-commits-changed=${this.handleGraphCommitsChanged}
                    @reorder-complete=${this.handleReorderComplete}
                  ></ui-commit-list>
                  ${this.openCommitOid
                    ? html`
                        <!-- Tower rewrite Task 5: the commit drill-down. The
                             list above stays mounted (hidden) — this is a view
                             swap, not a navigation; Back / mode switch / repo
                             switch all return to the list. -->
                        <ui-commit-detail
                          .repositoryPath=${this.activeRepository.repository.path}
                          .commitOid=${this.openCommitOid}
                          .commit=${this.selectedCommit}
                          @back-to-history=${this.handleBackToHistory}
                          @commit-file-selected=${this.handleCommitFileSelected}
                        ></ui-commit-detail>
                      `
                    : ''}
                </div>

                <!-- Tower rewrite Task 6: the working-copy pane (prototype
                     workingCopyHtml anatomy). Mounted only in wc mode; the
                     graph/dock/right-aside above stay mounted but hidden. -->
                ${this.centerMode === 'working-copy'
                  ? html`
                      <ui-working-copy
                        .repositoryPath=${this.activeRepository.repository.path}
                        @wc-file-selected=${this.handleWcFileSelected}
                      ></ui-working-copy>
                    `
                  : ''}

                <!--
                  S5a: stashes / pull-requests center panes. Conditionally
                  mounted (they are the ONLY content of their mode, unlike the
                  keep-alive graph/dock pair); the graph stays mounted but
                  hidden via .center-hidden-graph. Stash mutations announce on
                  the window refresh channel pinned to their repo; the PR list
                  gets .expanded=true — its lazy-load trigger, so nothing is
                  fetched until the user opens this mode.
                -->
                ${this.centerMode === 'stashes'
                  ? html`
                      <div class="center-mode-pane">
                        <ui-stash-list
                          .repositoryPath=${this.activeRepository.repository.path}
                          @stash-applied=${this.handleCenterListRefresh}
                          @stash-created=${this.handleCenterListRefresh}
                          @stash-dropped=${this.handleCenterListRefresh}
                        ></ui-stash-list>
                      </div>
                    `
                  : ''}
                ${this.centerMode === 'pull-requests'
                  ? html`
                      <div class="center-mode-pane">
                        ${this.openPr
                          ? html`
                              <ui-pr-detail
                                .repositoryPath=${this.activeRepository.repository.path}
                                .pullRequest=${this.openPr}
                                @pr-detail-back=${() => {
                                  this.openPr = null;
                                }}
                              ></ui-pr-detail>
                            `
                          : html`
                              <ui-pr-list
                                .repositoryPath=${this.activeRepository.repository.path}
                                .expanded=${true}
                                @open-provider-connection=${this.handleOpenProviderConnection}
                                @pr-detail-request=${(e: CustomEvent) => {
                                  this.openPr = e.detail?.pr ?? null;
                                }}
                              ></ui-pr-list>
                            `}
                      </div>
                    `
                  : ''}
                ${this.centerMode === 'branches-review'
                  ? html`
                      <!-- §12 wrap-up: the Branches Review comparison surface.
                           Conditionally mounted like the stashes/PR panes; the
                           graph stays mounted-but-hidden via .center-hidden-graph.
                           Read-only (compare_branches), so no refresh channel. -->
                      <div class="center-mode-pane">
                        <ui-branches-review
                          .repositoryPath=${this.activeRepository.repository.path}
                        ></ui-branches-review>
                      </div>
                    `
                  : ''}
                ${this.centerMode === 'forks'
                  ? html`
                      <!-- Forks bulk-sync mode: account-level (no repositoryPath),
                           GitHub-API driven, nothing cloned. Conditionally
                           mounted like the other center modes. -->
                      <div class="center-mode-pane">
                        <ui-forks
                          @open-provider-connection=${this.handleOpenProviderConnection}
                        ></ui-forks>
                      </div>
                    `
                  : ''}
                <!-- Tower layout (G3): the tags CENTER pane is retired. The
                     tag list lives in the sidebar's Tags tree child; its
                     events (tag-selected/create-tag/tags-changed/tag-checkout)
                     bind on the aside above. -->

                ${dialogs.isOpen('terminalPanel')
                  ? html`
                      <div class="terminal-panel-container">
                        <ui-terminal-panel
                          .repositoryPath=${this.activeRepository.repository.path}
                          @close=${() => { dialogs.close('terminalPanel'); }}
                        ></ui-terminal-panel>
                      </div>
                    `
                  : ''}
                <!--
                  S5b: repository statistics behind the 'analytics' dialog.
                  Mounted only while open — closing unmounts the panel, which
                  stops the background statistics walk (Review Focus 5).
                -->
                ${dialogs.isOpen('analytics')
                  ? html`
                      <div class="analytics-overlay-container">
                        <div class="analytics-overlay-header">
                          <span class="analytics-overlay-title">Repository Analytics</span>
                          <button
                            class="analytics-overlay-close"
                            title=${msg('Close')}
                            @click=${() => { dialogs.close('analytics'); }}
                          >✕</button>
                        </div>
                        <ui-analytics-panel
                          .repositoryPath=${this.activeRepository.repository.path}
                          .active=${true}
                        ></ui-analytics-panel>
                      </div>
                    `
                  : ''}
                <!--
                  S5b: the commit composer behind the 'commitPanel' dialog.
                  Mounted only while open; stagedCount is the store's live
                  value (0 would disable AI message generation, not just the
                  badge). This dialog is the commit panel's only host since
                  S5b Task 8 removed the right panel.
                -->
                ${dialogs.isOpen('commitPanel')
                  ? html`
                      <div class="commit-panel-container">
                        <div class="commit-panel-header">
                          <span class="commit-panel-title">Commit</span>
                          <button
                            class="commit-panel-close"
                            title=${msg('Close')}
                            @click=${() => { dialogs.close('commitPanel'); }}
                          >✕</button>
                        </div>
                        <ui-commit-panel
                          .repositoryPath=${this.activeRepository.repository.path}
                          .stagedCount=${this.activeRepository.stagedFiles?.length ?? 0}
                          @commit-created=${this.handleCommitPanelCreated}
                        ></ui-commit-panel>
                      </div>
                    `
                  : ''}
              </main>

              <!--
                Tower Focus: the detail dock is a full-height right column — a
                sibling of the center panel, not a child (it used to sit under
                the graph). Mounted permanently: conditional unmounting
                dead-letters the dock's keyboard dispatches (guardrail), so
                hiding it (the detailDockVisible escape hatch) uses
                display:none, never unmounts it. Tower layout (G1, 2026-12-14):
                the dock is VISIBLE IN EVERY MODE; a non-graph mode with no
                selection shows its 'empty' prompt instead of the working list.
                Width drags horizontally and persists as gn-detail-dock-width.
                The dialogStore flags keep their semantics; this template only
                maps them onto the dock's "view" property. mode/commitOid are
                selectedCommit-driven (graph selection is the commit-browsing
                entry), and select-commit / show-file-history / copy-sha are
                heard here: ui-commit-details lives in the dock header and its
                events bubble composed out of the dock's shadow root.
              -->
              ${this.detailDockVisible
                ? html`
                    <div
                      class="resize-handle-h ${this.resizing === 'dock' ? 'dragging' : ''}"
                      title=${msg('Resize detail pane')}
                      @mousedown=${(e: MouseEvent) => this.handleResizeStart(e, 'dock')}
                    ></div>
                  `
                : ''}
              <ui-right-pane
                style="width: ${this.detailDockWidth}px;${this.detailDockVisible ? '' : ' display: none;'}"
                .repositoryPath=${this.activeRepository.repository.path}
                .mode=${this.diffCommitFile || this.selectedCommit
                  ? 'commit'
                  : this.diffFile ||
                      // A requested dock view (blame / file history — diff is
                      // already covered by diffFile above) is something to
                      // SHOW: without this the pane sat in its 'empty' prompt
                      // and the detail content never rendered, so opening
                      // blame from a search hit appeared to do nothing.
                      this.getDockView() !== 'none'
                    ? 'working'
                    : 'empty'}
                .showFileList=${this.centerMode !== 'working-copy' &&
                  (this.centerMode !== 'graph' ||
                    !!(this.diffCommitFile || this.selectedCommit))}
                .commitOid=${this.diffCommitFile?.commitOid ?? this.selectedCommit?.oid ?? null}
                .view=${this.getDockView()}
                .diffFile=${this.diffFile}
                .diffCommitFile=${this.diffCommitFile}
                .hasPartialStaging=${this.diffFilePartiallyStaged}
                .blameFilePath=${this.blameFile}
                .blameCommitOid=${this.blameCommitOid}
                .fileHistoryPath=${this.fileHistoryPath}
                .fileColumnWidth=${this.detailDockFileWidth}
                .commitHeaderHeight=${this.detailDockHeaderHeight}
                .title=${this.getDiffTitle()}
                .path=${this.getDiffPath()}
                .commit=${this.selectedCommit}
                .refs=${this.selectedCommitRefs}
                @close=${this.handleDockClose}
                @dock-file-resize-start=${(e: CustomEvent<{ clientX: number }>) =>
                  this.handleDockFileResizeStart(e)}
                @dock-header-resize-start=${(
                  e: CustomEvent<{ clientY: number; headerHeight: number }>
                ) => this.handleDockHeaderResizeStart(e)}
                @dock-header-reset=${this.handleDockHeaderReset}
                @file-edited=${() => this.refreshWorkingTreeState()}
                @status-changed=${() => this.refreshWorkingTreeState()}
                @file-cleared=${this.handleCloseDiff}
                @file-selected=${this.handleFileSelected}
                @commit-file-selected=${this.handleCommitFileSelected}
                @commit-click=${this.handleBlameCommitClick}
                @commit-selected=${this.handleFileHistoryCommitSelected}
                @view-diff=${this.handleFileHistoryViewDiff}
                @show-blame=${this.handleShowBlame}
                @notes-changed=${this.handleNotesChanged}
                @select-commit=${this.handleSelectCommit}
                @show-file-history=${this.handleShowFileHistory}
                @copy-sha=${this.handleCopySha}
              ></ui-right-pane>
            </div>

            <!--
              Persistent output summary (P1-S1 Task 6): always present with an
              active repo, between the main content and the status bar. The
              expanded panel stays dialogStore-gated ('outputPanel') — the bar
              only flips that flag — so the repo-scoped sweep and the palette
              wiring are untouched. Height is remembered (gn-output-panel-height)
              and the top edge drags it.
            -->
            <ui-output-bar
              .repositoryPath=${this.activeRepository.repository.path}
              @toggle=${this.handleOutputBarToggle}
            ></ui-output-bar>
            ${dialogs.isOpen('outputPanel')
              ? html`
                  <div
                    class="resize-handle-v ${this.resizing === 'output' ? 'dragging' : ''}"
                    title=${msg('Resize output panel')}
                    @mousedown=${(e: MouseEvent) => this.handleResizeStart(e, 'output')}
                  ></div>
                  <div class="output-panel-container" style="height: ${this.outputPanelHeight}px">
                    <ui-output-panel
                      closable
                      .repositoryPath=${this.activeRepository.repository.path}
                      @close=${() => { dialogs.close('outputPanel'); }}
                    ></ui-output-panel>
                  </div>
                `
              : ''}

            <ui-statusbar
              repositoryPath=${this.activeRepository.repository.path}
              headRef=${this.activeRepository.currentBranch?.shorthand ?? this.activeRepository.repository.headRef}
              dirtyCount=${(this.activeRepository.stagedFiles?.length ?? 0) + (this.activeRepository.unstagedFiles?.length ?? 0)}
              aheadCount=${this.activeRepository.currentBranch?.aheadBehind?.ahead ?? 0}
              behindCount=${this.activeRepository.currentBranch?.aheadBehind?.behind ?? 0}
            ></ui-statusbar>
            <!-- S5c Task 10: the context dashboard left the status bar —
                 accounts/integrations live in Settings → Profiles &
                 Accounts; the remote-operation buttons the dashboard
                 hosted remain reachable from the toolbar and menus. -->
          `
        : html`<ui-welcome
            .dragActive=${this.fileDragActive}
            @open-workspace-manager=${() => { dialogs.open('workspaceManager'); }}
            @open-profile-manager=${() => { dialogs.open('profileManager'); }}
            @open-repository-scan=${this.handleOpenRepositoryScan}
            @manage-accounts=${this.handleManageAccounts}
          ></ui-welcome>`}

      ${dialogs.isOpen('settings')
        ? html`
            <ui-modal
              open
              modalTitle=${msg('Settings')}
              @close=${this.handleCloseSettings}
            >
              <ui-settings-dialog
                @close=${this.handleCloseSettings}
                @open-profile-manager=${() => { dialogs.open('profileManager'); }}
              ></ui-settings-dialog>
            </ui-modal>
          `
        : ''}

      ${dialogs.isOpen('conflict') && this.conflictDialogConfig
        ? html`
            <ui-conflict-resolution-dialog
              open
              repositoryPath=${this.conflictDialogConfig.repoPath}
              operationType=${this.conflictDialogConfig.operationType}
              .initialFilePath=${this.conflictDialogConfig.initialFilePath}
              .stashSourceCertain=${this.conflictDialogConfig.stashSourceCertain}
              .stashIndex=${this.conflictDialogConfig.stashIndex}
              .stashOid=${this.conflictDialogConfig.stashOid}
              .dropStashOnComplete=${this.conflictDialogConfig.dropStashOnComplete}
              .squashMerge=${this.conflictDialogConfig.squashMerge}
              .gitflowFinish=${this.conflictDialogConfig.gitflowFinish}
              @operation-completed=${this.handleConflictResolved}
              @operation-aborted=${this.handleConflictAborted}
            ></ui-conflict-resolution-dialog>
          `
        : ''}

      <ui-command-palette
        ?open=${dialogs.isOpen('commandPalette')}
        .repositoryPath=${this.commandPaletteRepositoryPath ?? ''}
        .initialQuery=${this.commandPaletteQuery}
        .commands=${this.getPaletteCommands()}
        .branches=${this.paletteBranches}
        .files=${this.paletteTrackedFiles}
        .commits=${this.graphPaletteCommits}
        .tags=${this.graphPaletteTags}
        @close=${() => { this.handleCommandPaletteClose(); }}
        @checkout-branch=${this.handleCheckoutBranch}
        @open-file=${this.handleOpenFileFromPalette}
        @navigate-to-commit=${this.handleNavigateToCommit}
      ></ui-command-palette>

      <ui-mcp-consent-dialog
        @mcp-write-applied=${(e: CustomEvent<{ repositoryPath?: string }>) => {
          // An agent changed a repository over MCP: refresh it like any other
          // state-modifying operation.
          this.refreshConflictDialogRepo(e.detail?.repositoryPath ?? null);
        }}
      ></ui-mcp-consent-dialog>

      ${this.activeRepository ? html`
        <ui-start-agent-dialog
          ?open=${dialogs.isOpen('startAgent')}
          .repositoryPath=${this.activeRepository.repository.path}
          .defaultBaseRef=${this.activeRepository.currentBranch?.shorthand ?? 'HEAD'}
          @close=${() => { dialogs.close('startAgent'); }}
          @worktrees-changed=${(e: CustomEvent<{ repositoryPath?: string }>) => {
            this.refreshConflictDialogRepo(e.detail?.repositoryPath ?? null);
          }}
        ></ui-start-agent-dialog>

        <ui-change-feed-dialog
          ?open=${dialogs.isOpen('changeFeed')}
          .repositoryPath=${this.activeRepository.repository.path}
          @close=${() => { dialogs.close('changeFeed'); }}
          @change-feed-applied=${(e: CustomEvent<{ repositoryPath?: string }>) => {
            this.refreshConflictDialogRepo(e.detail?.repositoryPath ?? null);
          }}
        ></ui-change-feed-dialog>

        <ui-agent-sessions-dialog
          ?open=${dialogs.isOpen('agentSessions')}
          .repositoryPath=${this.activeRepository.repository.path}
          @close=${() => { dialogs.close('agentSessions'); }}
        ></ui-agent-sessions-dialog>

        <ui-checkpoints-dialog
          ?open=${dialogs.isOpen('checkpoints')}
          .repositoryPath=${this.activeRepository.repository.path}
          @close=${() => { dialogs.close('checkpoints'); }}
          @checkpoints-changed=${(e: CustomEvent<{ repositoryPath?: string; workingTreeChanged?: boolean }>) => {
            // Only a restore rewrites the working tree; creating or deleting a
            // checkpoint touches nothing the rest of the UI shows.
            if (e.detail?.workingTreeChanged) {
              this.refreshConflictDialogRepo(e.detail.repositoryPath ?? null);
            }
          }}
        ></ui-checkpoints-dialog>

        <ui-commit-composer-dialog
          ?open=${dialogs.isOpen('commitComposer')}
          .repositoryPath=${this.activeRepository.repository.path}
          @close=${() => { dialogs.close('commitComposer'); }}
          @recompose-applied=${(e: CustomEvent<{ repositoryPath?: string }>) => {
            this.refreshConflictDialogRepo(e.detail?.repositoryPath ?? null);
          }}
        ></ui-commit-composer-dialog>

        <ui-reflog-dialog
          ?open=${dialogs.isOpen('reflog')}
          .repositoryPath=${this.activeRepository.repository.path}
          @close=${() => { dialogs.close('reflog'); }}
          @undo-complete=${(e: CustomEvent<{ repositoryPath?: string }>) => {
            dialogs.close('reflog');
            this.refreshConflictDialogRepo(e.detail?.repositoryPath ?? null);
          }}
          @show-commit=${(e: CustomEvent<{ oid: string; repositoryPath?: string }>) => {
            e.stopPropagation();
            if (this.handleShowCommitEvent(e)) {
              dialogs.close('reflog');
            }
          }}
        ></ui-reflog-dialog>

        <ui-search-dialog
          ?open=${dialogs.isOpen('search')}
          .mode=${this.searchDialogMode}
          .repositoryPath=${this.activeRepository.repository.path}
          @close=${() => { dialogs.close('search'); }}
          @mode-changed=${(e: CustomEvent<{ mode: SearchDialogMode }>) => { dialogs.setContext('search', { mode: e.detail.mode }); }}
          @show-blame=${this.handleShowBlame}
          @show-working-diff=${this.handleShowWorkingDiff}
        ></ui-search-dialog>
      ` : ''}

      <ui-keyboard-shortcuts-dialog
        ?open=${dialogs.isOpen('shortcuts')}
        ?vimMode=${this.vimMode}
        @close=${() => { dialogs.close('shortcuts'); }}
        @vim-mode-change=${this.handleVimModeChange}
      ></ui-keyboard-shortcuts-dialog>

      ${this.activeRepository ? html`
        <ui-remote-dialog
          ?open=${dialogs.isOpen('remotes')}
          .repositoryPath=${this.activeRepository.repository.path}
          @close=${() => { dialogs.close('remotes'); }}
          @remotes-changed=${(e: CustomEvent<{ repositoryPath?: string }>) =>
            this.refreshConflictDialogRepo(e.detail?.repositoryPath ?? null)}
        ></ui-remote-dialog>
      ` : ''}

      ${this.activeRepository ? html`
        <ui-clean-dialog
          ?open=${dialogs.isOpen('clean')}
          .repositoryPath=${this.activeRepository.repository.path}
          @close=${() => { dialogs.close('clean'); }}
          @files-cleaned=${(e: CustomEvent<{ repositoryPath?: string }>) =>
            this.refreshConflictDialogRepo(e.detail?.repositoryPath ?? null)}
        ></ui-clean-dialog>
      ` : ''}

      ${this.activeRepository ? html`
        <ui-changelog-dialog
          .repositoryPath=${this.activeRepository.repository.path}
        ></ui-changelog-dialog>
      ` : ''}

      ${this.activeRepository && dialogs.isOpen('repositoryHealth') ? html`
        <ui-modal
          modalTitle="Repository Health"
          ?open=${dialogs.isOpen('repositoryHealth')}
          @close=${this.handleRepositoryHealthClose}
        >
          <ui-repository-health-dialog
            .repositoryPath=${this.activeRepository.repository.path}
            @close=${this.handleRepositoryHealthClose}
          ></ui-repository-health-dialog>
        </ui-modal>
      ` : ''}

      ${this.activeRepository ? html`
        <ui-bisect-dialog
          ?open=${dialogs.isOpen('bisect')}
          .repositoryPath=${this.activeRepository.repository.path}
          @close=${() => { dialogs.close('bisect'); }}
          @bisect-step=${(e: CustomEvent<{ repositoryPath?: string }>) =>
            this.refreshConflictDialogRepo(e.detail?.repositoryPath ?? null)}
          @bisect-complete=${(e: CustomEvent<{ repositoryPath?: string }>) => {
            dialogs.close('bisect');
            this.refreshConflictDialogRepo(e.detail?.repositoryPath ?? null);
          }}
        ></ui-bisect-dialog>
      ` : ''}

      ${this.activeRepository ? html`
        <ui-submodule-dialog
          ?open=${dialogs.isOpen('submodules')}
          .repositoryPath=${this.activeRepository.repository.path}
          @close=${() => { dialogs.close('submodules'); }}
          @submodules-changed=${(e: CustomEvent<{ repositoryPath?: string }>) =>
            // Routed to the repo the operation RAN ON. handleRefresh resolves
            // activeRepository at call time, so a Ctrl+Tab during a slow
            // operation refreshed the wrong repo — and left the right one out
            // of staleRepoPaths, so it never recovered on re-activation either.
            this.refreshConflictDialogRepo(e.detail?.repositoryPath ?? null)}
        ></ui-submodule-dialog>
      ` : ''}

      ${this.activeRepository ? html`
        <ui-worktree-dialog
          ?open=${dialogs.isOpen('worktrees')}
          .repositoryPath=${this.activeRepository.repository.path}
          .initialBranch=${this.worktreeDialogInitialBranch}
          @close=${() => {
            this.worktreeDialogInitialBranch = '';
            dialogs.close('worktrees');
          }}
          @worktrees-changed=${(e: CustomEvent<{ repositoryPath?: string }>) =>
            // Routed to the repo the operation RAN ON. handleRefresh resolves
            // activeRepository at call time, so a Ctrl+Tab during a slow
            // operation refreshed the wrong repo — and left the right one out
            // of staleRepoPaths, so it never recovered on re-activation either.
            this.refreshConflictDialogRepo(e.detail?.repositoryPath ?? null)}
        ></ui-worktree-dialog>
      ` : ''}

      ${this.activeRepository ? html`
        <ui-lfs-dialog
          ?open=${dialogs.isOpen('lfs')}
          .repositoryPath=${this.activeRepository.repository.path}
          @close=${() => { dialogs.close('lfs'); }}
          @lfs-changed=${(e: CustomEvent<{ repositoryPath?: string }>) =>
            // Routed to the repo the operation RAN ON. handleRefresh resolves
            // activeRepository at call time, so a Ctrl+Tab during a slow
            // operation refreshed the wrong repo — and left the right one out
            // of staleRepoPaths, so it never recovered on re-activation either.
            this.refreshConflictDialogRepo(e.detail?.repositoryPath ?? null)}
        ></ui-lfs-dialog>
      ` : ''}

      ${this.activeRepository ? html`
        <ui-gpg-dialog
          ?open=${dialogs.isOpen('gpg')}
          .repositoryPath=${this.activeRepository.repository.path}
          @close=${() => { dialogs.close('gpg'); }}
          @gpg-changed=${(e: CustomEvent<{ repositoryPath?: string }>) =>
            this.refreshConflictDialogRepo(e.detail?.repositoryPath ?? null)}
        ></ui-gpg-dialog>
      ` : ''}

      <ui-ssh-dialog
        ?open=${dialogs.isOpen('ssh')}
        @close=${() => { dialogs.close('ssh'); }}
      ></ui-ssh-dialog>

      ${this.activeRepository ? html`
        <ui-config-dialog
          ?open=${dialogs.isOpen('config')}
          .repositoryPath=${this.activeRepository.repository.path}
          @git-identity-changed=${() => this.handleRefresh()}
          @close=${() => { dialogs.close('config'); }}
        ></ui-config-dialog>
      ` : ''}

      ${this.activeRepository ? html`
        <ui-credentials-dialog
          ?open=${dialogs.isOpen('credentials')}
          .repositoryPath=${this.activeRepository.repository.path}
          @close=${() => { dialogs.close('credentials'); }}
        ></ui-credentials-dialog>
      ` : ''}

      <ui-github-dialog
        ?open=${dialogs.isOpen('gitHub')}
        ?backButton=${this.integrationBackButton}
        .attachToProfileName=${this.integrationAttachName}
        .repositoryPath=${this.activeRepository?.repository.path ?? ''}
        @close=${() => this.handleIntegrationDialogClose('github')}
        @manage-accounts=${this.handleManageAccounts}
      ></ui-github-dialog>

      <ui-gitlab-dialog
        ?open=${dialogs.isOpen('gitLab')}
        ?backButton=${this.integrationBackButton}
        .attachToProfileName=${this.integrationAttachName}
        .repositoryPath=${this.activeRepository?.repository.path ?? ''}
        @close=${() => this.handleIntegrationDialogClose('gitlab')}
        @manage-accounts=${this.handleManageAccounts}
      ></ui-gitlab-dialog>

      <ui-bitbucket-dialog
        ?open=${dialogs.isOpen('bitbucket')}
        ?backButton=${this.integrationBackButton}
        .attachToProfileName=${this.integrationAttachName}
        .repositoryPath=${this.activeRepository?.repository.path ?? ''}
        @close=${() => this.handleIntegrationDialogClose('bitbucket')}
        @manage-accounts=${this.handleManageAccounts}
      ></ui-bitbucket-dialog>

      <ui-azure-devops-dialog
        ?open=${dialogs.isOpen('azureDevOps')}
        ?backButton=${this.integrationBackButton}
        .attachToProfileName=${this.integrationAttachName}
        .repositoryPath=${this.activeRepository?.repository.path ?? ''}
        @close=${() => this.handleIntegrationDialogClose('azure-devops')}
        @manage-accounts=${this.handleManageAccounts}
      ></ui-azure-devops-dialog>

      <ui-oidc-dialog
        ?open=${dialogs.isOpen('oidc')}
        ?backButton=${this.integrationBackButton}
        .attachToProfileName=${this.integrationAttachName}
        @close=${() => this.handleIntegrationDialogClose('oidc')}
        @manage-accounts=${this.handleManageAccounts}
      ></ui-oidc-dialog>

      <ui-profile-manager-dialog
        ?open=${dialogs.isOpen('profileManager')}
        ?demoted=${this.profileManagerDemoted}
        .repoPath=${this.activeRepository?.repository.path ?? ''}
        .initialView=${this.profileManagerView}
        @close=${this.handleProfileManagerClose}
        @open-github=${(e: CustomEvent<IntegrationOpenContext>) => this.handleOpenIntegrationFromManager('github', e)}
        @open-gitlab=${(e: CustomEvent<IntegrationOpenContext>) => this.handleOpenIntegrationFromManager('gitlab', e)}
        @open-bitbucket=${(e: CustomEvent<IntegrationOpenContext>) => this.handleOpenIntegrationFromManager('bitbucket', e)}
        @open-azure-devops=${(e: CustomEvent<IntegrationOpenContext>) => this.handleOpenIntegrationFromManager('azure-devops', e)}
        @open-oidc=${(e: CustomEvent<IntegrationOpenContext>) => this.handleOpenIntegrationFromManager('oidc', e)}
        @migration-needed=${() => { dialogs.open('migration'); }}
        @request-restore-provider=${this.handleRestoreProvider}
      ></ui-profile-manager-dialog>

      <ui-migration-dialog
        ?open=${dialogs.isOpen('migration')}
        @close=${() => { dialogs.close('migration'); }}
        @open-profile-manager=${() => { dialogs.open('profileManager'); }}
      ></ui-migration-dialog>

      <ui-workspace-manager-dialog
        ?open=${dialogs.isOpen('workspaceManager')}
        @close=${() => { dialogs.close('workspaceManager'); }}
        @open-repo-file=${this.handleWorkspaceOpenRepoFile}
      ></ui-workspace-manager-dialog>

      <ui-scan-repositories-dialog
        ?open=${dialogs.isOpen('repositoryScan')}
        .scanPath=${this.repositoryScanPath}
        .mode=${this.repositoryScanMode}
        .requestId=${this.repositoryScanRequest}
        @close=${() => { dialogs.close('repositoryScan'); }}
        @initialize-repository=${this.handleInitializeRepositoryRequest}
      ></ui-scan-repositories-dialog>

      ${this.activeRepository
        // The welcome screen mounts its own init dialog, so this one exists
        // only while a repository is open — never two at once.
        ? html`<ui-init-dialog></ui-init-dialog>`
        : ''}

      ${this.activeRepository ? html`
        <ui-hooks-dialog
          ?open=${dialogs.isOpen('hooks')}
          .repoPath=${this.activeRepository.repository.path}
          @close=${() => { dialogs.close('hooks'); }}
        ></ui-hooks-dialog>
        <ui-jira-dialog
          ?open=${dialogs.isOpen('jira')}
          .repositoryPath=${this.activeRepository.repository.path}
          @close=${() => { dialogs.close('jira'); }}
          @branch-created=${() => this.handleRefresh()}
          @jira-config-changed=${() => this.handleRefresh()}
        ></ui-jira-dialog>
      ` : ''}

      ${this.activeRepository ? html`
        <ui-gitignore-dialog
          ?open=${dialogs.isOpen('gitignore')}
          .repositoryPath=${this.activeRepository.repository.path}
          @close=${() => { dialogs.close('gitignore'); }}
          @ignore-rules-changed=${(e: CustomEvent<{ repositoryPath?: string }>) =>
            // Writing .gitignore/.gitattributes changes the working tree, so the
            // file list must be reloaded. Routed to the repo the write RAN ON:
            // handleRefresh resolves activeRepository at call time, so a Ctrl+Tab
            // during the write would otherwise refresh the wrong repository.
            this.refreshConflictDialogRepo(e.detail?.repositoryPath ?? null)}
        ></ui-gitignore-dialog>
      ` : ''}

      ${this.activeRepository ? html`
        <ui-create-tag-dialog
          .repositoryPath=${this.activeRepository.repository.path}
          @tag-created=${(e: CustomEvent<{ repositoryPath?: string }>) =>
            this.refreshConflictDialogRepo(e.detail?.repositoryPath ?? null)}
        ></ui-create-tag-dialog>
        <ui-create-branch-dialog
          .repositoryPath=${this.activeRepository.repository.path}
          @branch-created=${(e: CustomEvent<{ repositoryPath?: string }>) =>
            this.refreshConflictDialogRepo(e.detail?.repositoryPath ?? null)}
        ></ui-create-branch-dialog>
        <ui-describe-dialog
          .repositoryPath=${this.activeRepository.repository.path}
          @describe-create-tag=${(e: CustomEvent<{ target?: string; repositoryPath?: string }>) =>
            this.createTagDialog?.open(e.detail?.target || undefined, e.detail?.repositoryPath || undefined)}
        ></ui-describe-dialog>
        <ui-compare-branches-dialog
          .repositoryPath=${this.activeRepository.repository.path}
        ></ui-compare-branches-dialog>
        <ui-export-import-dialog
          .repositoryPath=${this.activeRepository.repository.path}
          .graphRepositoryPath=${this.graphPaletteRepositoryPath}
          .branches=${this.activeRepository?.branches ?? []}
          .tags=${this.graphPaletteTags}
          .commits=${this.graphPaletteCommits}
          @patch-applied=${(e: CustomEvent<{ repositoryPath?: string }>) =>
            this.refreshConflictDialogRepo(e.detail?.repositoryPath ?? null)}
          @bundle-imported=${(e: CustomEvent<{ repositoryPath?: string }>) =>
            this.refreshConflictDialogRepo(e.detail?.repositoryPath ?? null)}
        ></ui-export-import-dialog>
        <ui-cherry-pick-dialog
          .repositoryPath=${this.activeRepository.repository.path}
          .currentBranch=${this.activeRepository.currentBranch?.shorthand ?? 'HEAD'}
          @cherry-pick-complete=${this.handleCherryPickComplete}
          @cherry-pick-conflict=${this.handleCherryPickConflict}
        ></ui-cherry-pick-dialog>
        <ui-interactive-rebase-dialog
          id="app-rebase-dialog"
          .repositoryPath=${this.activeRepository.repository.path}
        ></ui-interactive-rebase-dialog>
      ` : ''}

      <ui-toast></ui-toast>
      <ui-progress-indicator
        .operations=${this.progressOperations}
        @cancel-operation=${this.handleCancelOperation}
      ></ui-progress-indicator>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ui-shell': AppShell;
  }
}
