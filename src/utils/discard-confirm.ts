import { msg, str } from '@lit/localize';
import type { StatusEntry } from '../types/git.types.ts';
import { settingsStore } from '../stores/settings.store.ts';
import { showConfirm } from '../services/dialog.service.ts';

/**
 * The discard confirmation shared by EVERY surface that discards (the right
 * panel's row ×, context menu and bulk actions; the Working Copy tree).
 *
 * Prompt for a discard, honouring the "Confirm Before Discard" setting.
 * Returns true when the caller should proceed.
 *
 * The setting only suppresses the prompt for TRACKED files, whose content is
 * restored from the index and is therefore recoverable. Any selection that
 * includes an untracked file always prompts: those are deleted from disk with
 * no git object and no trash, and a preference for fewer dialogs must not
 * silently become unrecoverable deletion.
 *
 * It lived private in gn-file-status until the Working Copy tree grew its own
 * discard and drifted: it ignored the setting and prompted untracked files
 * with the tracked-file copy, which reads as "restore X" for what is actually
 * a permanent deletion. Two surfaces over one git operation must not tell two
 * stories about what the operation destroys.
 */
export function discardConfirmCopy(
  files: StatusEntry[],
  scope?: string,
): { title: string; message: string } {
  const untracked = files.filter((f) => f.status === 'untracked').length;
  const tracked = files.length - untracked;
  const where = scope ? msg(str` in "${scope}"`) : '';

  if (files.length === 1) {
    return untracked === 1
      ? {
          title: msg('Delete Untracked File'),
          message: msg(str`Permanently delete the untracked file "${files[0].path}"? It is not in Git and cannot be recovered.`),
        }
      : {
          title: msg('Discard Changes'),
          message: msg(str`Discard changes to "${files[0].path}"? This cannot be undone.`),
        };
  }

  if (untracked === 0) {
    return {
      title: msg('Discard Changes'),
      message:
        tracked === 1
          ? msg(str`Discard changes to ${tracked} file${where}? This cannot be undone.`)
          : msg(str`Discard changes to ${tracked} files${where}? This cannot be undone.`),
    };
  }

  if (tracked === 0) {
    return {
      title: msg('Delete Untracked Files'),
      message:
        untracked === 1
          ? msg(str`Permanently delete ${untracked} untracked file${where}? They are not in Git and cannot be recovered.`)
          : msg(str`Permanently delete ${untracked} untracked files${where}? They are not in Git and cannot be recovered.`),
    };
  }

  return {
    title: msg('Discard Changes'),
    message:
      tracked === 1
        ? untracked === 1
          ? msg(str`Discard changes to ${tracked} file and permanently delete ${untracked} untracked file${where}? This cannot be undone.`)
          : msg(str`Discard changes to ${tracked} file and permanently delete ${untracked} untracked files${where}? This cannot be undone.`)
        : untracked === 1
          ? msg(str`Discard changes to ${tracked} files and permanently delete ${untracked} untracked file${where}? This cannot be undone.`)
          : msg(str`Discard changes to ${tracked} files and permanently delete ${untracked} untracked files${where}? This cannot be undone.`),
  };
}

export async function confirmDiscard(
  files: StatusEntry[],
  scope?: string,
): Promise<boolean> {
  const hasUntracked = files.some((f) => f.status === 'untracked');
  if (!hasUntracked && !settingsStore.getState().confirmBeforeDiscard) {
    return true;
  }

  const { title, message } = discardConfirmCopy(files, scope);
  return showConfirm(title, message, 'warning');
}
