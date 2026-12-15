/**
 * Every repo-scoped dialog must expose `operationInFlight`, and it must track
 * the SAME flag the dialog's own dismissal guard consults.
 *
 * The host's tab-close sweep is driven entirely off this getter. A dialog that
 * does not expose it (or exposes one wired to the wrong flag) is silently
 * force-dismissed mid-operation, and the sweep announces a cancellation that
 * never happened — "clean cancelled", then "Deleted 4,913 items".
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
let cbId = 0;
(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: () => Promise.resolve(null),
  transformCallback: () => cbId++,
};

// ── Imports (after Tauri mock) ─────────────────────────────────────────────
import { expect } from '@open-wc/testing';

import '../ui-clean-dialog.ts';
import '../ui-interactive-rebase-dialog.ts';
import '../ui-cherry-pick-dialog.ts';
import '../ui-branch-cleanup-dialog.ts';
import '../ui-worktree-dialog.ts';
import '../ui-submodule-dialog.ts';
import '../ui-lfs-dialog.ts';
import '../ui-reflog-dialog.ts';
import '../ui-remote-dialog.ts';
import '../ui-config-dialog.ts';
import '../ui-hooks-dialog.ts';
import '../ui-gitignore-dialog.ts';
import '../../../ui/dialogs/ui-create-tag-dialog.ts';
import '../../../ui/dialogs/ui-create-branch-dialog.ts';
import '../ui-credentials-dialog.ts';
import '../ui-repository-health-dialog.ts';
import '../ui-changelog-dialog.ts';
import '../ui-export-import-dialog.ts';

/**
 * tag → [private in-flight field, value that means "running"].
 *
 * The field named here is the one the dialog's own `dismiss()` /
 * `handleModalClose()` refuses on, so the two can never drift apart.
 */
const IN_FLIGHT_FIELDS: Array<[string, string, unknown]> = [
  ['ui-clean-dialog', 'cleaning', true],
  ['ui-interactive-rebase-dialog', 'executing', true],
  ['ui-cherry-pick-dialog', 'isExecuting', true],
  ['ui-branch-cleanup-dialog', 'deleting', true],
  ['ui-worktree-dialog', 'removingPath', '/repo/wt'],
  ['ui-submodule-dialog', 'removingPath', 'vendor/lib'],
  ['ui-lfs-dialog', 'pruning', true],
  ['ui-reflog-dialog', 'resetting', true],
  ['ui-remote-dialog', 'saving', true],
  ['ui-remote-dialog', 'pruningRemote', 'origin'],
  ['ui-remote-dialog', 'removingRemote', 'origin'],
  ['ui-remote-dialog', 'fetchingRemote', 'origin'],
  ['ui-config-dialog', 'saving', true],
  ['ui-hooks-dialog', 'saving', true],
  ['ui-gitignore-dialog', 'saving', true],
  ['ui-create-tag-dialog', 'isCreating', true],
  ['ui-create-branch-dialog', 'isCreating', true],
  ['ui-credentials-dialog', 'testing', true],
  ['ui-repository-health-dialog', 'runningAction', 'gc'],
  ['ui-changelog-dialog', 'isGenerating', true],
  ['ui-export-import-dialog', 'operationRunning', true],
];

type Probe = HTMLElement & { operationInFlight?: boolean };

describe('repo-scoped dialogs expose operationInFlight', () => {
  for (const [tag, field, runningValue] of IN_FLIGHT_FIELDS) {
    it(`${tag} reports ${field} through operationInFlight`, () => {
      // Never appended: connectedCallback would kick off IPC loads this test
      // has no business simulating. The getter is pure state.
      const el = document.createElement(tag) as Probe;

      expect(
        'operationInFlight' in el,
        `${tag} must expose operationInFlight — the sweep reads nothing else`,
      ).to.be.true;
      expect(el.operationInFlight, `${tag} is idle on construction`).to.equal(false);

      (el as unknown as Record<string, unknown>)[field] = runningValue;
      expect(
        el.operationInFlight,
        `${tag}.operationInFlight must follow ${field}`,
      ).to.equal(true);
    });
  }

  it('every dialog that pins a repository also reports whether work is running', () => {
    // The pairing IS the contract: `pinnedRepositoryPathIfOpen` is what makes
    // the sweep act on a dialog, and `operationInFlight` is the only thing
    // stopping it from lying about the result.
    const pinned = new Set(IN_FLIGHT_FIELDS.map(([tag]) => tag));
    for (const tag of pinned) {
      const el = document.createElement(tag) as Probe & {
        pinnedRepositoryPathIfOpen?: string | null;
      };
      expect('pinnedRepositoryPathIfOpen' in el, `${tag} pins its repo`).to.be.true;
      expect('operationInFlight' in el, `${tag} reports in-flight work`).to.be.true;
    }
  });
});
