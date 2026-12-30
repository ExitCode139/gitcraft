import { msg, str } from '@lit/localize';
import type { Commit } from './types/git.types.ts';
import type { IntegrationType } from './types/integration-accounts.types.ts';
import type { OpenRepository } from './stores/index.ts';
import type { PaletteCommand } from './ui/dialogs/ui-command-palette.ts';
import type { SearchDialogMode } from './ui/dialogs/ui-search-dialog.ts';
import type { UiCommitList } from './ui/center/ui-commit-list.ts';
import type { UiCreateTagDialog } from './ui/dialogs/ui-create-tag-dialog.ts';
import type { UiCreateBranchDialog } from './ui/dialogs/ui-create-branch-dialog.ts';
import type { UiExportImportDialog } from './ui/dialogs/ui-export-import-dialog.ts';
import type { UiDescribeDialog } from './ui/dialogs/ui-describe-dialog.ts';
import type { UiCompareBranchesDialog } from './ui/dialogs/ui-compare-branches-dialog.ts';
import { dialogs } from './stores/dialog.store.ts';
import { repositoryStore, settingsStore } from './stores/index.ts';
import { showToast } from './services/notification.service.ts';
import { keyboardService } from './services/keyboard.service.ts';
import { showConfirm, showPrompt } from './services/dialog.service.ts';
import {
  openRepositoryInEditor,
  openRepositoryInFileManager,
  openRepositoryInTerminal,
} from './services/open-location.service.ts';
import { createCheckpoint } from './services/git/checkpoints.ts';

/**
 * What the command table needs from app-shell.
 *
 * The table is ~500 lines of the shell's own operations wrapped in palette
 * entries; lifting it out keeps app-shell to the behaviour and leaves one
 * place to read the full list of commands. This interface is the exact
 * dependency surface — the members it names are the only reason those
 * app-shell members are not private.
 */
export interface PaletteCommandHost {
  readonly activeRepository: OpenRepository | null;
  readonly selectedCommit: Commit | null;
  readonly shadowRoot: ShadowRoot | null;

  readonly commitList?: UiCommitList;
  readonly createTagDialog?: UiCreateTagDialog;
  readonly createBranchDialog?: UiCreateBranchDialog;
  readonly exportImportDialog?: UiExportImportDialog;
  readonly describeDialog?: UiDescribeDialog;
  readonly compareBranchesDialog?: UiCompareBranchesDialog;

  /** Wrap an action so it toasts "open a repository first" when there is none. */
  requiresRepository(action: () => void): () => void;
  warnRepositoryBusy(): void;
  claimRefOperation(repoPath: string): boolean;
  releaseRefOperation(repoPath: string): void;

  handleFetch(): Promise<void>;
  handlePull(pinnedRepoPath?: string): Promise<void>;
  handlePush(): Promise<void>;
  handleRefresh(): Promise<void>;
  handleStageAll(): void;
  handleUnstageAll(): void;
  handleCreateStash(): Promise<void>;
  /** P3-a K5: shared with the Ctrl+Shift+Z binding (S5A-R5). */
  handleUndoLastGitAction(): Promise<void>;
  handleRedoLastGitAction(): Promise<void>;
  handleToggleSearch(): void;
  handleRunGc(aggressive?: boolean): Promise<void>;
  handleRunFsck(): Promise<void>;
  handleRunPrune(): Promise<void>;
  openBranchCleanup(): Promise<void>;
  /** Check out the branch one level up or down the current branch's stack. */
  navigateStack(direction: 'up' | 'down'): Promise<void>;
  /** Put the branch back to before the last Commit Composer run ("Revert last recompose"). */
  undoLastRecompose(): Promise<void>;
  openSearchDialog(mode: SearchDialogMode): void;
  openIntegrationStandalone(type: IntegrationType): void;
  refreshConflictDialogRepo(pinnedPath: string | null): void;
  revealCommitInGraph(oid: string): void;
  toggleLeftPanel(): void;
  toggleTerminalPanel(): void;
  openNewTerminal(): void;
  /** P3-d: the four specialized entries (S5D-R2..R4). */
  handlePaletteInteractiveRebase(): void;
  handlePaletteToggleBlame(): void;
  handlePaletteOpenPullRequests(): void;
  handlePaletteResolveConflicts(): void;
}

/**
 * Every entry of the command palette, in display order.
 *
 * Also the source of truth the native menu bar resolves its item ids against,
 * so an entry's `id` and its `action` are a contract, not an implementation
 * detail: renaming an id here silently unwires the menu item that points at it.
 */
export function buildPaletteCommands(shell: PaletteCommandHost): PaletteCommand[] {
  // P3-a K2: the mod glyph and key strings come from keyboardService's
  // formatter (it carries the platform branch), not a local table.

  const commands: PaletteCommand[] = [
    {
      id: 'fetch',
      label: msg('Fetch from remote'),
      category: 'action',
      icon: 'fetch',
      action: shell.requiresRepository(() => shell.handleFetch()),
    },
    {
      id: 'pull',
      label: msg('Pull from remote'),
      category: 'action',
      icon: 'pull',
      action: shell.requiresRepository(() => shell.handlePull()),
    },
    {
      id: 'push',
      label: msg('Push to remote'),
      category: 'action',
      icon: 'push',
      action: shell.requiresRepository(() => shell.handlePush()),
    },
    {
      id: 'refresh',
      label: msg('Refresh repository'),
      category: 'action',
      icon: 'refresh',
      // P3-a K2: hints read the LIVE keyboard binding — a hardcoded key
      // string is a second table that lies the moment the user rebinds.
      shortcut: keyboardService.getDisplayString('refresh'),
      action: () => shell.handleRefresh(),
    },
    {
      id: 'graph-jump-head',
      label: msg('Graph: Jump to HEAD'),
      category: 'navigation',
      icon: 'commit',
      action: shell.requiresRepository(() => {
        if (shell.commitList?.jumpToHead()) {
          return;
        }
        // Route the miss through the shared reveal helper so the toast
        // distinguishes loaded-but-filtered from not-loaded
        const headOid = shell.commitList?.getHeadOid();
        if (headOid) {
          shell.revealCommitInGraph(headOid);
        } else {
          showToast(msg('HEAD commit is not loaded in the graph'), 'info', 4000);
        }
      }),
    },
    {
      id: 'toggle-output-panel',
      label: msg('Toggle Output Panel'),
      category: 'action',
      icon: 'terminal',
      // The panel is rendered only inside the active-repository layout, so
      // toggling it with nothing open would flip a flag no one can see — and
      // pop the panel open on the next repository the user opened.
      action: shell.requiresRepository(() => {
        dialogs.setOpen('outputPanel', !dialogs.isOpen('outputPanel'));
      }),
    },
    {
      id: 'toggle-terminal',
      label: msg('Toggle Terminal'),
      category: 'action',
      icon: 'terminal',
      action: shell.requiresRepository(() => shell.toggleTerminalPanel()),
    },
    {
      id: 'start-agent-task',
      label: msg('Start agent on a task'),
      category: 'action',
      icon: 'terminal',
      action: shell.requiresRepository(() => { dialogs.open('startAgent'); }),
    },
    {
      id: 'agent-change-feed',
      label: msg('Review agent changes (live feed)'),
      category: 'action',
      icon: 'terminal',
      action: shell.requiresRepository(() => { dialogs.open('changeFeed'); }),
    },
    {
      id: 'new-terminal',
      label: msg('New Terminal'),
      category: 'action',
      icon: 'terminal',
      action: shell.requiresRepository(() => shell.openNewTerminal()),
    },
    {
      id: 'stash',
      label: msg('Create stash'),
      category: 'action',
      icon: 'stash',
      action: shell.requiresRepository(() => shell.handleCreateStash()),
    },
    {
      id: 'create-branch',
      label: msg('Create branch'),
      category: 'action',
      icon: 'branch',
      shortcut: keyboardService.getDisplayString('new-branch'),
      action: shell.requiresRepository(() => shell.createBranchDialog?.open()),
    },
    {
      id: 'create-tag',
      label: msg('Create tag'),
      category: 'action',
      icon: 'tag',
      action: shell.requiresRepository(() => shell.createTagDialog?.open()),
    },
    {
      id: 'export-archive',
      label: msg('Export archive…'),
      category: 'action',
      icon: 'file',
      action: shell.requiresRepository(() => shell.exportImportDialog?.open({ tab: 'archive' })),
    },
    {
      id: 'create-patch',
      label: msg('Create patch from commits…'),
      category: 'action',
      icon: 'commit',
      action: shell.requiresRepository(() =>
        shell.exportImportDialog?.open({
          tab: 'patch',
          patchMode: 'create',
          commitOid: shell.selectedCommit?.oid,
        }),
      ),
    },
    {
      id: 'apply-patch',
      label: msg('Apply patch file…'),
      category: 'action',
      icon: 'commit',
      action: shell.requiresRepository(() =>
        shell.exportImportDialog?.open({ tab: 'patch', patchMode: 'apply' }),
      ),
    },
    {
      id: 'create-bundle',
      label: msg('Create bundle…'),
      category: 'action',
      icon: 'file',
      action: shell.requiresRepository(() =>
        shell.exportImportDialog?.open({ tab: 'bundle', bundleMode: 'create' }),
      ),
    },
    {
      id: 'import-bundle',
      label: msg('Import bundle…'),
      category: 'action',
      icon: 'file',
      action: shell.requiresRepository(() =>
        shell.exportImportDialog?.open({ tab: 'bundle', bundleMode: 'import' }),
      ),
    },
    {
      id: 'settings',
      label: msg('Open settings'),
      category: 'action',
      icon: 'settings',
      shortcut: keyboardService.getDisplayString('settings'),
      action: () => { dialogs.open('settings'); },
    },
    {
      id: 'remotes',
      label: msg('Manage remotes'),
      category: 'action',
      icon: 'globe',
      action: shell.requiresRepository(() => { dialogs.open('remotes'); }),
    },
    {
      id: 'changelog',
      label: msg('Generate Changelog'),
      category: 'action',
      icon: 'tag',
      action: shell.requiresRepository(() => {
        const dialog = shell.shadowRoot?.querySelector('ui-changelog-dialog');
        if (dialog) (dialog as import('./ui/dialogs/ui-changelog-dialog.ts').UiChangelogDialog).open();
      }),
    },
    {
      id: 'commit-composer',
      label: msg('Recompose commits (Commit Composer)'),
      category: 'action',
      icon: 'git-commit',
      action: shell.requiresRepository(() => { dialogs.open('commitComposer'); }),
    },
    {
      id: 'undo-recompose',
      label: msg('Revert last recompose'),
      category: 'action',
      icon: 'git-commit',
      action: shell.requiresRepository(() => { void shell.undoLastRecompose(); }),
    },
    {
      id: 'smart-undo',
      label: msg('Smart Undo (AI)'),
      category: 'action',
      icon: 'undo',
      action: shell.requiresRepository(async () => {
        // Captured BEFORE the prompt/AI/confirm awaits (all yield): the
        // reflog reset must run on the repo it was invoked on, even if the
        // user switches tabs while any of those dialogs/calls are pending.
        const repoPath = shell.activeRepository!.repository.path;
        const query = await showPrompt(msg('Smart Undo (AI)'), msg('Describe what you want to undo (e.g., "before the rebase", "undo last 3 commits"):'));
        if (!query) return;

        const result = await import('./services/ai.service.ts').then(m =>
          m.findReflogEntry(repoPath, query)
        );

        if (result.success && result.data) {
          const match = result.data;

          // Resolve the index to a commit BEFORE the confirm. An AI round
          // trip plus a prompt plus a confirm all elapse between the reflog
          // being read and the reset firing, and any commit or checkout in
          // that window renumbers every entry. Pinning the oid means the
          // reset either lands on the commit named here or is refused.
          const git = await import('./services/git.service.ts');
          const reflog = await git.getReflog(repoPath);
          const target = reflog.success ? reflog.data?.[match.index] : undefined;

          if (!target) {
            showToast(msg('Could not resolve that reflog entry — try again'), 'error');
            return;
          }

          const confirmed = await showConfirm(
            msg('Smart Undo'),
            `${match.description}\n\n` +
              msg(str`Reset to ${target.shortId} (HEAD@{${match.index}})?\n\nThis branch will point at ${target.shortId}. Any commit no longer reachable from it is recoverable only through the reflog. Your changes remain staged.`),
            'warning'
          );
          if (confirmed) {
            // The other caller of reset_to_reflog — ui-reflog-dialog — claims
            // the shared working-tree lock; this palette route to the same
            // command was missed by that sweep. The expected_oid pin guards
            // against a STALE index, not against a checkout moving the branch
            // underneath the reset.
            // runRefExclusive returns silently when the lock is held, which
            // suits context-menu items whose buttons carry a ?disabled
            // binding. This one sits behind a prompt, an AI call and a
            // confirm, so a silent return reads as "the reset happened".
            if (!shell.claimRefOperation(repoPath)) {
              shell.warnRepositoryBusy();
              return;
            }
            try {
              const resetResult = await git.resetToReflog(
                repoPath,
                match.index,
                'soft',
                target.oid
              );
              if (resetResult.success) {
                showToast(msg('Undo successful'), 'success');
                shell.refreshConflictDialogRepo(repoPath);
              } else {
                showToast(resetResult.error?.message ?? msg('Undo failed'), 'error');
              }
            } finally {
              shell.releaseRefOperation(repoPath);
            }
          }
        } else {
          showToast(result.error?.message ?? msg('Could not find matching reflog entry'), 'error');
        }
      }),
    },
    {
      id: 'clean',
      label: msg('Clean working directory'),
      category: 'action',
      icon: 'trash',
      action: shell.requiresRepository(() => { dialogs.open('clean'); }),
    },
    {
      id: 'branch-cleanup',
      label: msg('Clean up branches'),
      category: 'action',
      icon: 'git-branch',
      action: shell.requiresRepository(() => { void shell.openBranchCleanup(); }),
    },
    {
      id: 'stack-up',
      label: msg('Stack: check out the branch above'),
      category: 'action',
      icon: 'git-branch',
      action: shell.requiresRepository(() => { void shell.navigateStack('up'); }),
    },
    {
      id: 'stack-down',
      label: msg('Stack: check out the branch below'),
      category: 'action',
      icon: 'git-branch',
      action: shell.requiresRepository(() => { void shell.navigateStack('down'); }),
    },
    {
      id: 'bisect',
      label: msg('Start bisect (find bug)'),
      category: 'action',
      icon: 'search',
      action: shell.requiresRepository(() => { dialogs.open('bisect'); }),
    },
    {
      id: 'submodules',
      label: msg('Manage submodules'),
      category: 'action',
      icon: 'folder',
      action: shell.requiresRepository(() => { dialogs.open('submodules'); }),
    },
    {
      id: 'worktrees',
      label: msg('Manage worktrees'),
      category: 'action',
      icon: 'folder',
      action: shell.requiresRepository(() => { dialogs.open('worktrees'); }),
    },
    {
      id: 'lfs',
      label: msg('Manage Git LFS'),
      category: 'action',
      icon: 'folder',
      action: shell.requiresRepository(() => { dialogs.open('lfs'); }),
    },
    {
      id: 'gpg',
      label: msg('GPG Signing Settings'),
      category: 'action',
      icon: 'key',
      action: shell.requiresRepository(() => { dialogs.open('gpg'); }),
    },
    {
      id: 'ssh',
      label: msg('SSH Key Management'),
      category: 'action',
      icon: 'key',
      action: () => { dialogs.open('ssh'); },
    },
    {
      id: 'config',
      label: msg('Git Configuration'),
      category: 'action',
      icon: 'settings',
      action: shell.requiresRepository(() => { dialogs.open('config'); }),
    },
    {
      id: 'credentials',
      label: msg('Credential Management'),
      category: 'action',
      icon: 'key',
      action: shell.requiresRepository(() => { dialogs.open('credentials'); }),
    },
    {
      id: 'gc',
      label: msg('Run Garbage Collection'),
      category: 'action',
      icon: 'trash',
      action: shell.requiresRepository(() => shell.handleRunGc()),
    },
    {
      id: 'gc-aggressive',
      label: msg('Run Garbage Collection (Aggressive)'),
      category: 'action',
      icon: 'trash',
      action: shell.requiresRepository(() => shell.handleRunGc(true)),
    },
    {
      id: 'fsck',
      label: msg('Check Repository Integrity'),
      category: 'action',
      icon: 'search',
      action: shell.requiresRepository(() => shell.handleRunFsck()),
    },
    {
      id: 'prune',
      label: msg('Prune Unreachable Objects'),
      category: 'action',
      icon: 'trash',
      action: shell.requiresRepository(() => shell.handleRunPrune()),
    },
    {
      id: 'repository-health',
      label: msg('Repository Health & Maintenance'),
      category: 'action',
      icon: 'activity',
      action: shell.requiresRepository(() => { dialogs.open('repositoryHealth'); }),
    },
    {
      id: 'show-analytics',
      label: msg('Show Repository Analytics'),
      category: 'action',
      icon: 'activity',
      action: shell.requiresRepository(() => { dialogs.open('analytics'); }),
    },
    {
      id: 'show-commit-panel',
      label: msg('Show Commit Details & Amend'),
      category: 'action',
      icon: 'git-commit',
      action: shell.requiresRepository(() => { dialogs.open('commitPanel'); }),
    },
    {
      id: 'github',
      label: msg('GitHub Integration'),
      category: 'action',
      icon: 'github',
      // Account connection is repo-independent; only PR/issue/pipeline tabs guard themselves.
      action: () => shell.openIntegrationStandalone('github'),
    },
    {
      id: 'gitlab',
      label: msg('GitLab Integration'),
      category: 'action',
      icon: 'gitlab',
      action: () => shell.openIntegrationStandalone('gitlab'),
    },
    {
      id: 'bitbucket',
      label: msg('Bitbucket Integration'),
      category: 'action',
      icon: 'bitbucket',
      action: () => shell.openIntegrationStandalone('bitbucket'),
    },
    {
      id: 'azure-devops',
      label: msg('Azure DevOps Integration'),
      category: 'action',
      icon: 'azure',
      action: () => shell.openIntegrationStandalone('azure-devops'),
    },
    {
      id: 'oidc',
      label: msg('Enterprise SSO (OIDC) Integration'),
      category: 'action',
      icon: 'key',
      action: () => shell.openIntegrationStandalone('oidc'),
    },
    {
      id: 'profiles',
      label: msg('Profiles & Accounts'),
      category: 'action',
      icon: 'user',
      action: () => { dialogs.open('profileManager'); },
    },
    {
      id: 'search',
      label: msg('Search commits'),
      category: 'action',
      icon: 'search',
      shortcut: keyboardService.getDisplayString('search'),
      action: () => shell.handleToggleSearch(),
    },
    {
      id: 'search-in-files',
      label: msg('Search in files'),
      category: 'action',
      icon: 'search',
      action: shell.requiresRepository(() => shell.openSearchDialog('files')),
    },
    {
      id: 'search-in-diff',
      label: msg('Search in current diff'),
      category: 'action',
      icon: 'search',
      action: shell.requiresRepository(() => shell.openSearchDialog('diff')),
    },
    {
      id: 'search-commit-content',
      label: msg('Find commits that changed text'),
      category: 'action',
      icon: 'search',
      action: shell.requiresRepository(() => shell.openSearchDialog('commits')),
    },
    // "all" means "everything the Changes list is showing" — the same set the
    // section header button acts on, so the palette, the s/u shortcuts and the
    // button can never disagree. The label stays unqualified because the path
    // filter is a transient state and this table is built once (see
    // app-shell's getPaletteCommands memoisation); gn-file-status reports the
    // narrowed scope in a toast when a filter was in force.
    {
      id: 'stage-all',
      label: msg('Stage all changes'),
      category: 'action',
      icon: 'commit',
      action: shell.requiresRepository(() => shell.handleStageAll()),
    },
    {
      id: 'unstage-all',
      label: msg('Unstage all changes'),
      category: 'action',
      icon: 'commit',
      action: shell.requiresRepository(() => shell.handleUnstageAll()),
    },
    {
      id: 'toggle-left-panel',
      label: msg('Toggle left panel'),
      category: 'navigation',
      shortcut: keyboardService.getDisplayString('toggle-left'),
      action: () => shell.toggleLeftPanel(),
    },
    {
      id: 'undo',
      label: msg('Undo (open reflog)'),
      category: 'action',
      icon: 'refresh',
      shortcut: keyboardService.getDisplayString('reflog'),
      action: shell.requiresRepository(() => { dialogs.open('reflog'); }),
    },
    {
      id: 'undo-last-action',
      label: msg('Undo Last Git Action'),
      category: 'action',
      icon: 'undo',
      // P3-a K5 (S5A-R5): the body lives in the shell now — the Ctrl+Shift+Z
      // binding and this entry are one implementation.
      action: shell.requiresRepository(() => shell.handleUndoLastGitAction()),
    },
    {
      id: 'redo-last-action',
      label: msg('Redo Last Git Action'),
      category: 'action',
      icon: 'refresh',
      action: shell.requiresRepository(() => shell.handleRedoLastGitAction()),
    },
    // ── P3-d: the four specialized entries (§2.5 — every specialized area
    // was unreachable from the palette). Thin forwarders; the routing and
    // guards live in the shell host methods.
    {
      id: 'interactive-rebase',
      label: msg('Interactive Rebase…'),
      category: 'action',
      icon: 'branch',
      action: shell.requiresRepository(() => shell.handlePaletteInteractiveRebase()),
    },
    {
      id: 'toggle-blame',
      label: msg('Toggle Blame'),
      category: 'action',
      icon: 'commit',
      action: shell.requiresRepository(() => shell.handlePaletteToggleBlame()),
    },
    {
      id: 'open-pull-requests',
      label: msg('Open Pull Requests'),
      category: 'navigation',
      icon: 'pull',
      action: () => shell.handlePaletteOpenPullRequests(),
    },
    {
      id: 'resolve-conflicts',
      label: msg('Resolve Conflicts…'),
      category: 'action',
      icon: 'commit',
      action: shell.requiresRepository(() => shell.handlePaletteResolveConflicts()),
    },
    {
      id: 'bookmark-repository',
      label: msg('Toggle Bookmark for Current Repository'),
      category: 'action',
      icon: 'tag',
      action: shell.requiresRepository(async () => {
        const repo = shell.activeRepository!.repository;
        const git = await import('./services/git.service.ts');
        const existingRes = await git.getBookmarks();
        const isBookmarked =
          existingRes.success && existingRes.data?.some(b => b.path === repo.path);
        if (isBookmarked) {
          const removeRes = await git.removeBookmark(repo.path);
          if (removeRes.success) {
            showToast(msg(str`Removed bookmark for ${repo.name}`), 'info');
          } else {
            showToast(removeRes.error?.message ?? msg('Failed to remove bookmark'), 'error');
          }
        } else {
          const result = await git.addBookmark(repo.path, repo.name);
          if (result.success) {
            showToast(msg(str`Bookmarked ${repo.name}`), 'success');
          } else {
            showToast(result.error?.message ?? msg('Failed to bookmark repository'), 'error');
          }
        }
      }),
    },
    {
      id: 'open-bookmarked-repository',
      label: msg('Open Bookmarked Repository…'),
      category: 'navigation',
      icon: 'folder',
      action: async () => {
        const git = await import('./services/git.service.ts');
        const res = await git.getBookmarks();
        if (!res.success || !res.data || res.data.length === 0) {
          showToast(msg('No bookmarked repositories yet'), 'info');
          return;
        }
        const names = res.data.map(b => `${b.name} (${b.path})`).join(', ');
        const chosen = await showPrompt(msg('Open Bookmarked Repository'), msg(str`Choose bookmark by name or path (${names}):`));
        if (!chosen) return;
        const needle = chosen.trim().toLowerCase();
        const match = res.data.find(
          b => b.name.toLowerCase() === needle || b.path.toLowerCase() === needle
        );
        if (!match) {
          showToast(msg(str`Bookmark "${chosen}" not found`), 'error');
          return;
        }
        const openRes = await git.openRepository({ path: match.path });
        if (openRes.success && openRes.data) {
          repositoryStore.getState().addRepository(openRes.data);
          showToast(msg(str`Opened ${match.name}`), 'success');
        } else {
          showToast(openRes.error?.message ?? msg(str`Failed to open ${match.name}`), 'error');
        }
      },
    },
    {
      id: 'create-custom-action',
      label: msg('Create Custom Action…'),
      category: 'action',
      icon: 'terminal',
      action: shell.requiresRepository(async () => {
        const repoPath = shell.activeRepository!.repository.path;
        const name = await showPrompt(msg('Create Custom Action'), msg('Action name:'));
        if (!name || !name.trim()) return;
        const command = await showPrompt(msg('Create Custom Action'), msg(str`Shell command for "${name.trim()}":`));
        if (!command || !command.trim()) return;
        const git = await import('./services/git.service.ts');
        const id = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || `action-${Date.now()}`;
        const saveRes = await git.saveCustomAction(repoPath, {
          id,
          name: name.trim(),
          command: command.trim(),
          arguments: null,
          workingDirectory: null,
          confirmBeforeRun: false,
        });
        if (saveRes.success) {
          showToast(msg(str`Saved custom action "${name.trim()}"`), 'success');
        } else {
          showToast(saveRes.error?.message ?? msg('Failed to save custom action'), 'error');
        }
      }),
    },
    {
      id: 'delete-custom-action',
      label: msg('Delete Custom Action…'),
      category: 'action',
      icon: 'trash',
      action: shell.requiresRepository(async () => {
        const repoPath = shell.activeRepository!.repository.path;
        const git = await import('./services/git.service.ts');
        const actionsRes = await git.getCustomActions(repoPath);
        if (!actionsRes.success || !actionsRes.data || actionsRes.data.length === 0) {
          showToast(msg('No custom actions configured for this repository'), 'info');
          return;
        }
        const names = actionsRes.data.map(a => a.name).join(', ');
        const chosen = await showPrompt(msg('Delete Custom Action'), msg(str`Action to delete (${names}):`));
        if (!chosen) return;
        const match = actionsRes.data.find(
          a => a.name.toLowerCase() === chosen.trim().toLowerCase() || a.id === chosen.trim()
        );
        if (!match) {
          showToast(msg(str`Custom action "${chosen}" not found`), 'error');
          return;
        }
        const delRes = await git.deleteCustomAction(repoPath, match.id);
        if (delRes.success) {
          showToast(msg(str`Deleted custom action "${match.name}"`), 'info');
        } else {
          showToast(delRes.error?.message ?? msg('Failed to delete custom action'), 'error');
        }
      }),
    },
    {
      id: 'run-custom-action',
      label: msg('Run Custom Action…'),
      category: 'action',
      icon: 'terminal',
      action: shell.requiresRepository(async () => {
        const repoPath = shell.activeRepository!.repository.path;
        const git = await import('./services/git.service.ts');
        const actionsRes = await git.getCustomActions(repoPath);
        if (!actionsRes.success || !actionsRes.data || actionsRes.data.length === 0) {
          showToast(msg('No custom actions configured for this repository'), 'info');
          return;
        }
        const names = actionsRes.data.map(a => a.name).join(', ');
        const chosen = await showPrompt(msg('Run Custom Action'), msg(str`Available actions (${names}):`));
        if (!chosen) return;
        const match = actionsRes.data.find(
          a => a.name.toLowerCase() === chosen.trim().toLowerCase() || a.id === chosen.trim()
        );
        if (!match) {
          showToast(msg(str`Custom action "${chosen}" not found`), 'error');
          return;
        }
        // D1c: the run prompt is gated on the per-action confirmBeforeRun
        // flag OR the global executionGate setting.
        if (settingsStore.getState().executionGate || match.confirmBeforeRun) {
          const ok = await showConfirm(msg('Run Custom Action'), msg(str`Run "${match.name}" (${match.command})?`), 'warning');
          if (!ok) return;
        }
        const runRes = await git.runCustomAction(repoPath, match.id);
        if (runRes.success && runRes.data?.success) {
          showToast(msg(str`Completed "${match.name}"`), 'success');
          await shell.handleRefresh();
        } else {
          showToast(runRes.error?.message ?? runRes.data?.stderr ?? msg(str`Custom action "${match.name}" failed`), 'error');
        }
      }),
    },
    {
      id: 'agent-sessions',
      label: msg('Agent Sessions (running coding agents)'),
      category: 'action',
      icon: 'terminal',
      action: shell.requiresRepository(() => { dialogs.open('agentSessions'); }),
    },
    {
      id: 'checkpoints',
      label: msg('Checkpoints (working tree snapshots)'),
      category: 'action',
      icon: 'refresh',
      action: shell.requiresRepository(() => { dialogs.open('checkpoints'); }),
    },
    {
      id: 'create-checkpoint',
      label: msg('Create checkpoint'),
      category: 'action',
      icon: 'refresh',
      action: shell.requiresRepository(() => {
        const repoPath = shell.activeRepository!.repository.path;
        void createCheckpoint(repoPath).then((result) => {
          if (result.success && result.data) {
            showToast(msg(str`Checkpoint "${result.data.label}" created`), 'success');
          } else {
            showToast(
              msg(str`Failed to create checkpoint: ${result.error?.message ?? msg('Unknown error')}`),
              'error',
            );
          }
        });
      }),
    },
    {
      id: 'describe',
      label: msg('Describe commit (git describe)'),
      category: 'action',
      icon: 'tag',
      action: shell.requiresRepository(() => { shell.describeDialog?.open(); }),
    },
    {
      id: 'compare-branches',
      label: msg('Compare branches'),
      category: 'action',
      icon: 'branch',
      action: shell.requiresRepository(() => { shell.compareBranchesDialog?.open(); }),
    },
    {
      id: 'workspaces',
      label: msg('Manage workspaces'),
      category: 'action',
      icon: 'folder',
      action: () => { dialogs.open('workspaceManager'); },
    },
    {
      id: 'hooks',
      label: msg('Manage git hooks'),
      category: 'action',
      icon: 'terminal',
      action: shell.requiresRepository(() => { dialogs.open('hooks'); }),
    },
    {
      id: 'gitignore',
      label: msg('Edit .gitignore & .gitattributes'),
      category: 'action',
      icon: 'file',
      action: shell.requiresRepository(() => { dialogs.open('gitignore'); }),
    },
    // The palette acts on the ACTIVE repository; it is the only consumer of
    // this service (the repository-tab context menu that once shared it is
    // gone). Failures (no terminal emulator, a path that has gone away, an
    // editor that cannot be spawned) are toasted by the shared service with
    // the backend message.
    {
      id: 'open-in-terminal',
      label: msg('Open in Terminal'),
      category: 'action',
      icon: 'terminal',
      action: shell.requiresRepository(() => {
        void openRepositoryInTerminal(shell.activeRepository!.repository.path);
      }),
    },
    {
      id: 'reveal-in-file-manager',
      label: msg('Reveal in File Manager'),
      category: 'action',
      icon: 'folder',
      action: shell.requiresRepository(() => {
        void openRepositoryInFileManager(shell.activeRepository!.repository.path);
      }),
    },
    {
      id: 'open-in-editor',
      label: msg('Open in Editor'),
      category: 'action',
      icon: 'file',
      action: shell.requiresRepository(() => {
        void openRepositoryInEditor(shell.activeRepository!.repository.path);
      }),
    },
  ];

  return commands;
}
