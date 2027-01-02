/**
 * Remote-Ops Coordinator Tests (D4 Task 6)
 *
 * Pins the wrapper bodies that moved out of ui-shell: the ref-lock
 * ordering around force-delete, the force-push confirm + force-with-lease
 * flag, the lock-refusal path, the force-path error routing (cancel vs
 * network gate vs real failure), the cancel-operation row, and the
 * stash prompt. Fake host + raw-payload IPC mock (invokeCommand unwraps
 * resolve payloads and builds the failure envelope from a rejected
 * {code, message} object).
 */

import { expect } from '@open-wc/testing';

// ---------------------------------------------------------------------------
// IPC mock: module-scope stub (one iframe per test file under wtr, so this
// cannot clobber another file's stub -- the earlier cross-file flake was the
// GLOBAL STORE resets, not the stub).
// ---------------------------------------------------------------------------

interface InvokeCall {
  command: string;
  args?: Record<string, unknown>;
}

const invokeCalls: InvokeCall[] = [];
/** command -> resolver. Missing command = null payload. */
const responses = new Map<string, () => unknown>();
/** command -> error object to reject with (Rust-style). */
const failures = new Map<string, { code: string; message: string }>();

(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  transformCallback: () => 0,
  invoke: (command: string, args?: Record<string, unknown>): Promise<unknown> => {
    invokeCalls.push({ command, args });
    const fail = failures.get(command);
    if (fail) return Promise.reject({ code: fail.code, message: fail.message });
    const resolve = responses.get(command);
    return Promise.resolve(resolve ? resolve() : null);
  },
};

import { progressService } from '../progress.service.ts';
import { RemoteOpsCoordinator, type RemoteOpsHost } from '../remote-ops-coordinator.ts';
import { repositoryStore, uiStore } from '../../stores/index.ts';
import { settingsStore } from '../../stores/settings.store.ts';

const REPO = '/tmp/remote-ops-repo';

interface OrderEvent {
  kind: string;
  detail?: string;
}

function makeHost(overrides?: Partial<RemoteOpsHost>): {
  host: RemoteOpsHost;
  order: OrderEvent[];
  warns: { count: number };
  refreshes: string[];
} {
  const order: OrderEvent[] = [];
  const warns = { count: 0 };
  const refreshes: string[] = [];
  const host: RemoteOpsHost = {
    getActiveRepository: () =>
      repositoryStore.getState().openRepositories.find((r) => r.repository.path === REPO) ?? null,
    resolvePinnedRepo: (repoPath?: string) =>
      repoPath ?? repositoryStore.getState().openRepositories[0]?.repository.path ?? null,
    runRefExclusive: async (repoPath, fn) => {
      order.push({ kind: 'ref-claim', detail: repoPath });
      try {
        await fn();
      } finally {
        order.push({ kind: 'ref-release', detail: repoPath });
      }
    },
    runPushExclusive: async (_repoPath, fn) => {
      order.push({ kind: 'push-claim' });
      try {
        await fn();
      } finally {
        order.push({ kind: 'push-release' });
      }
    },
    runTagPushExclusive: async (_repoPath, _tag, fn) => {
      order.push({ kind: 'tag-claim' });
      try {
        await fn();
      } finally {
        order.push({ kind: 'tag-release' });
      }
    },
    tryClaimDestructive: (claim) => {
      order.push({ kind: 'destructive-claim', detail: claim });
      return true;
    },
    releaseDestructive: (claim) => {
      order.push({ kind: 'destructive-release', detail: claim });
    },
    warnRepositoryBusy: () => {
      warns.count++;
    },
    refreshConflictDialogRepo: (pinned) => {
      refreshes.push(pinned);
    },
    forcePush: (repoPath) => ops.forcePush(repoPath),
    forcePushTag: (tag, repoPath, remote) => ops.forcePushTag(tag, repoPath, remote),
    ...overrides,
  };
  return { host, order, warns, refreshes };
}

// The host closures above reference `ops`; it is a module-level `let`
// reassigned in beforeEach, so the closures resolve it at CALL time.
let ops: RemoteOpsCoordinator;

function lastCall(command: string): InvokeCall | undefined {
  return [...invokeCalls].reverse().find((c) => c.command === command);
}

/**
 * Drain the microtask/macrotask queue enough for the FLOATING promises the
 * void window-event wrappers kick off (handleForceDeleteBranch returns
 * without awaiting runRefExclusive) to settle.
 */
async function settle(rounds = 12): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

describe('remote-ops-coordinator', () => {
  let hostBag: ReturnType<typeof makeHost>;

  // Prime the lazily-imported prompt dialog BEFORE any test runs: under a
  // saturated browser (the full 375-file suite) the cold chunk load inside
  // showPrompt blew the test's mount poll and the stash case failed with
  // "the prompt dialog never opened" -- reproduced in two full-suite runs,
  // green in isolation (review finding #1). The warm module cache makes the
  // dynamic import resolve instantly; the poll below stays as the safety net.
  before(async () => {
    await import('../../ui/dialogs/ui-prompt-dialog.ts');
  });

  beforeEach(() => {
    invokeCalls.length = 0;
    responses.clear();
    failures.clear();
    repositoryStore.getState().reset();
    uiStore.setState({ toasts: [] });
    settingsStore.setState({ pushGuardrail: 'off', confirmNetworkOps: false });
    // addRepository takes the FLAT Repository shape.
    repositoryStore.getState().addRepository({
      path: REPO,
      name: 'remote-ops-repo',
      isValid: true,
      isBare: false,
      headRef: 'main',
      detachedHeadOid: null,
      state: 'clean',
      isShallow: false,
      isPartialClone: false,
      cloneFilter: null,
    });
    hostBag = makeHost();
    ops = new RemoteOpsCoordinator(hostBag.host);
  });

  afterEach(() => {
    // removeRepository by flat path so the persist store does not leak into
    // the other files' mounts.
    const state = repositoryStore.getState();
    const idx = state.openRepositories.findIndex((r) => r.repository.path === REPO);
    if (idx >= 0) state.removeRepository(REPO);
  });

  describe('forceDeleteBranch', () => {
    it('claims the ref lock before the delete and releases after', async () => {
      responses.set('plugin:dialog|message', () => 'Ok');
      responses.set('delete_branch', () => null);

      // Through the WINDOW EVENT entry: the lock is claimed by the handler
      // around forceDeleteBranch, exactly as the toast-action path runs it.
      await ops.handleForceDeleteBranch(
        new CustomEvent('force-delete-branch', {
          detail: { branchName: 'feature/x', repoPath: REPO },
        })
      );
      await settle();

      const kinds = hostBag.order.map((o) => o.kind);
      expect(kinds[0], 'the lock is claimed BEFORE the command').to.equal('ref-claim');
      const deleteIdx = invokeCalls.findIndex((c) => c.command === 'delete_branch');
      expect(deleteIdx, 'delete_branch ran').to.be.greaterThan(-1);
      expect(lastCall('delete_branch')!.args).to.include({ path: REPO, name: 'feature/x', force: true });
      expect(kinds[kinds.length - 1], 'the lock is released').to.equal('ref-release');
      expect(hostBag.refreshes).to.include(REPO);
    });

    it('refuses on a busy lock without confirming or deleting', async () => {
      // The refusal path: runRefExclusive reports the refusal itself (the
      // toast action button carries no disabled binding), so a busy lock
      // must never reach the confirm or the command.
      const busyHost = makeHost({
        runRefExclusive: async (_repoPath, _fn) => {
          hostBag.order.push({ kind: 'ref-refusal' });
        },
      });
      ops = new RemoteOpsCoordinator(busyHost.host);

      await ops.handleForceDeleteBranch(
        new CustomEvent('force-delete-branch', {
          detail: { branchName: 'feature/x', repoPath: REPO },
        })
      );
      await settle();

      expect(hostBag.order.map((o) => o.kind)).to.include('ref-refusal');
      expect(
        lastCall('delete_branch'),
        'a refused lock never reaches the command'
      ).to.be.undefined;
      expect(
        lastCall('plugin:dialog|message'),
        'a refused lock never reaches the confirm'
      ).to.be.undefined;
    });
  });

  describe('forcePush', () => {
    it('confirms, then pushes with force-with-lease and no bare force', async () => {
      // plugin-dialog's confirm() rides plugin:dialog|message and resolves
      // (result === okLabel), default okLabel 'Ok'.
      responses.set('plugin:dialog|message', () => 'Ok');
      responses.set('push', () => null);

      await ops.forcePush(REPO);

      expect(lastCall('plugin:dialog|message'), 'the confirm wrapper ran').to.not.be.undefined;
      const push = lastCall('push');
      expect(push, 'the push ran').to.not.be.undefined;
      expect(push!.args!.forceWithLease).to.equal(true);
      expect(push!.args!.force, 'with-lease, not a bare force').to.not.equal(true);
      expect(hostBag.refreshes).to.include(REPO);
    });

    it('routes a cancelled push to an info toast, not an error', async () => {
      responses.set('plugin:dialog|message', () => 'Ok');
      failures.set('push', { code: 'OPERATION_CANCELLED', message: 'Operation cancelled' });

      await ops.forcePush(REPO);

      const toasts = uiStore.getState().toasts;
      expect(
        toasts.filter((t) => t.type === 'error').length,
        'a cancel the user asked for is not a red failure'
      ).to.equal(0);
      expect(toasts.some((t) => /cancelled/i.test(t.message))).to.equal(true);
    });

    it('lets the service surface a backend BLOCKED exactly once', async () => {
      // gitService.push's silent branch runs surfaceBackendRefusal: a BLOCKED
      // that only the BACKEND produced is toasted with its own reason (the
      // frontend gate never spoke). The coordinator must NOT stack a second
      // toast on top -- one error toast, the backend's message.
      responses.set('plugin:dialog|message', () => 'Ok');
      failures.set('push', { code: 'BLOCKED', message: 'the gate already said it' });

      await ops.forcePush(REPO);

      const toasts = uiStore.getState().toasts;
      expect(toasts.length, 'exactly one toast, not a stacked pair').to.equal(1);
      expect(toasts[0].type).to.equal('error');
      expect(toasts[0].message).to.contain('the gate already said it');
    });

    it('shows the backend message on a real failure', async () => {
      responses.set('plugin:dialog|message', () => 'Ok');
      failures.set('push', { code: 'COMMAND_ERROR', message: 'remote hung up' });

      await ops.forcePush(REPO);

      const errors = uiStore.getState().toasts.filter((t) => t.type === 'error');
      expect(errors.length).to.equal(1);
      expect(errors[0].message).to.contain('remote hung up');
    });
  });

  describe('handleCancelOperation', () => {
    it('clears the in-flight row without a toast storm', () => {
      const id = progressService.startOperation('push', 'pushing...', { cancellable: true });
      const seen: string[] = [];
      const unsubscribe = progressService.subscribe((operations) => {
        for (const op of operations) if (!seen.includes(op.id)) seen.push(op.id);
      });
      try {
        ops.handleCancelOperation(
          new CustomEvent('cancel-operation', { detail: { id } })
        );
        expect(lastCall('cancel_operation')!.args!.operationId, 'the id reaches the backend').to.equal(id);
        const after = uiStore.getState().toasts;
        expect(after.length, 'cancelling is silent').to.equal(0);
      } finally {
        unsubscribe();
        progressService.completeOperation(id);
      }
    });
  });

  describe('handleCreateStash', () => {
    it('prompts, then stashes with the trimmed message', async () => {
      responses.set('create_stash', () => ({ oid: 'stash-1' }));

      // showPrompt opens the REAL singleton <ui-prompt-dialog> and parks its
      // resolver; answer it through the same protocol the submit button
      // uses (set value, resolve). A fake element under the same tag would
      // collide with the lazy module's customElements.define and the error
      // would be swallowed as a dismissal.
      const pending = ops.handleCreateStash();
      const dialog = await (async () => {
        for (let i = 0; i < 50; i++) {
          const el = document.querySelector('ui-prompt-dialog') as
            | (HTMLElement & {
                value?: string;
                resolve?: ((v: string | null) => void) | null;
              })
            | null;
          if (el && typeof el.resolve === 'function') return el;
          await new Promise((r) => setTimeout(r, 2));
        }
        throw new Error('the prompt dialog never opened');
      })();
      dialog.value = 'WIP';
      dialog.resolve!('WIP');
      await pending;

      const stash = lastCall('create_stash');
      expect(stash, 'the stash ran').to.not.be.undefined;
      expect(stash!.args!.message).to.equal('WIP');
      expect(stash!.args!.includeUntracked).to.equal(true);
      expect(hostBag.refreshes).to.include(REPO);
    });
  });
});