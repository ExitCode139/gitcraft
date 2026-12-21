import { repositoryStore } from '../stores/repository.store.ts';
import * as gitService from '../services/git.service.ts';
import { showToast } from '../services/notification.service.ts';
import { samePath } from './path-compare.ts';
import { msg, str } from '@lit/localize';

/**
 * Worktree tab helpers (Tower UI rewrite, Task 8).
 *
 * Lived in components/sidebar/gn-worktree-list.ts, which the sidebar rewrite
 * deleted (the prototype has no worktrees section). The helpers outlived the
 * component: the branch list's worktree context actions, the worktree dialog
 * and the agent-sessions dialog all consume them, so they moved here verbatim.
 */

/**
 * Close any open repository tabs matching the removed worktree path,
 * and prune them from persisted open repositories so deleted worktree tabs
 * never linger or fail to resolve on disk.
 */
export function closeRemovedWorktreeTab(worktreePath: string): void {
  const store = repositoryStore.getState();
  const matching = store.openRepositories.filter((r) =>
    samePath(r.repository.path, worktreePath),
  );
  for (const entry of matching) {
    store.removeRepository(entry.repository.path);
    store.prunePersistedRepo(entry.repository.path);
  }
  const persistedMatches = store.persistedOpenRepos.filter((r) =>
    samePath(r.path, worktreePath),
  );
  for (const p of persistedMatches) {
    store.prunePersistedRepo(p.path);
  }
}

/**
 * Switch to an already-open tab for `worktreePath`, or open it as a new tab.
 */
export async function openOrSwitchWorktreeTab(worktreePath: string): Promise<boolean> {
  const store = repositoryStore.getState();
  const existingIndex = store.openRepositories.findIndex((r) =>
    samePath(r.repository.path, worktreePath),
  );
  if (existingIndex >= 0) {
    store.setActiveIndex(existingIndex);
    return true;
  }

  const result = await gitService.openRepository({ path: worktreePath });
  if (!result.success || !result.data) {
    showToast(
      result.error?.message ?? msg(str`Failed to open worktree at "${worktreePath}"`),
      'error',
    );
    return false;
  }

  store.addRepository(result.data);
  return true;
}