/**
 * The shared `git worktree remove` flow (runRemoveWorktreeFlow).
 *
 * Extracted verbatim from the worktree dialog so the sidebar Worktrees
 * section runs the identical guarded sequence. The dialog's own suite pins
 * the end-to-end behavior through the component; this suite pins the helper
 * contract the sidebar (and any future surface) relies on: the outcome
 * vocabulary, the guard order, the lock claim/release, the force escalation,
 * and the tab close on success.
 */

import type { Worktree } from '../../services/git.service.ts';

const DIRTY =
  "fatal: '/test/worktree-1' contains modified or untracked files, use --force to delete it";

const MAIN: Worktree = {
  path: '/test/repo',
  headOid: 'abc123',
  branch: 'main',
  isMain: true,
  isLocked: false,
  lockReason: null,
  isBare: false,
  isPrunable: false,
};

const LINKED: Worktree = {
  path: '/test/worktree-1',
  headOid: 'def456',
  branch: 'feature-1',
  isMain: false,
  isLocked: false,
  lockReason: null,
  isBare: false,
  isPrunable: false,
};

const removeCalls: Array<{ worktreePath?: string; force?: boolean }> = [];
const confirmMessages: string[] = [];
/** Cross-cutting event log: confirm / started / remove, in fire order. */
const events: string[] = [];
/** Answers handed back to each successive showConfirm. */
let confirmAnswers: boolean[] = [];
/** When set, an unforced remove_worktree fails with this. */
let unforcedFailure: string | null = null;

type MockInvoke = (command: string, args?: unknown) => Promise<unknown>;

(globalThis as unknown as { __TAURI_INTERNALS__: { invoke: MockInvoke } }).__TAURI_INTERNALS__ = {
  invoke: async (command: string, args?: unknown) => {
    if (command === 'plugin:dialog|confirm' || command === 'plugin:dialog|message') {
      const a = (args ?? {}) as { message?: string };
      confirmMessages.push(a.message ?? '');
      events.push('confirm');
      return confirmAnswers.shift() ? 'Ok' : 'Cancel';
    }
    if (command === 'remove_worktree') {
      const a = (args ?? {}) as { worktreePath?: string; force?: boolean };
      removeCalls.push({ worktreePath: a.worktreePath, force: a.force });
      events.push('remove');
      if (unforcedFailure !== null && !a.force) {
        // What the backend now answers: the dirty refusal classified into
        // WORKTREE_DIRTY; anything else stays a generic failure.
        throw unforcedFailure === DIRTY
          ? { code: 'WORKTREE_DIRTY', message: unforcedFailure }
          : { code: 'COMMAND_ERROR', message: unforcedFailure };
      }
      return null;
    }
    return null;
  },
};

import { expect } from '@open-wc/testing';
import { runRemoveWorktreeFlow } from '../worktree-removal.ts';
import { tryAcquireRefOp, releaseRefOp, resetRefOpLocks } from '../ref-lock.ts';
import { repositoryStore } from '../../stores/repository.store.ts';
import type { Repository } from '../../types/git.types.ts';

function createMockRepo(path: string, name = 'test-repo'): Repository {
  return {
    path,
    name,
    isValid: true,
    isBare: false,
    headRef: 'main',
    detachedHeadOid: null,
    state: 'clean',
    isShallow: false,
    isPartialClone: false,
    cloneFilter: null,
  };
}

describe('runRemoveWorktreeFlow', () => {
  beforeEach(() => {
    removeCalls.length = 0;
    confirmMessages.length = 0;
    events.length = 0;
    confirmAnswers = [];
    unforcedFailure = null;
    resetRefOpLocks();
    repositoryStore.getState().reset();
  });

  it('refuses the main worktree without prompting', async () => {
    confirmAnswers = [true];
    const outcome = await runRemoveWorktreeFlow('/test/repo', MAIN, false);

    expect(outcome).to.deep.equal({
      status: 'blocked',
      error: 'Cannot remove the main worktree',
    });
    expect(confirmMessages, 'no confirm for a guard refusal').to.have.length(0);
    expect(removeCalls).to.have.length(0);
  });

  it('refuses the currently-open worktree and says why', async () => {
    const outcome = await runRemoveWorktreeFlow('/test/repo', LINKED, true);

    expect(outcome.status).to.equal('blocked');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((outcome as any).error).to.contain('currently have open');
    expect(removeCalls).to.have.length(0);
  });

  it('reports busy when the shared worktree lock is held elsewhere', async () => {
    expect(tryAcquireRefOp('/test/repo')).to.be.true;
    confirmAnswers = [true];

    const outcome = await runRemoveWorktreeFlow('/test/repo', LINKED, false);

    expect(outcome.status).to.equal('busy');
    expect(confirmMessages, 'the lock path never reaches a confirm').to.have.length(0);
    expect(removeCalls).to.have.length(0);
    releaseRefOp('/test/repo');
  });

  it('releases the lock it claimed so the next removal is not blocked', async () => {
    confirmAnswers = [false];
    await runRemoveWorktreeFlow('/test/repo', LINKED, false);

    // A declined confirm still went through claim → release; the lock must be
    // free again, or every later removal dead-ends on "busy".
    expect(tryAcquireRefOp('/test/repo')).to.be.true;
    releaseRefOp('/test/repo');
  });

  it('does nothing when the first confirm is declined', async () => {
    confirmAnswers = [false];
    const outcome = await runRemoveWorktreeFlow('/test/repo', LINKED, false);

    expect(outcome.status).to.equal('cancelled');
    expect(confirmMessages[0]).to.contain('working directory will be deleted');
    expect(removeCalls).to.have.length(0);
  });

  it('removes without force on the happy path and reports removed', async () => {
    confirmAnswers = [true];
    const outcome = await runRemoveWorktreeFlow('/test/repo', LINKED, false);

    expect(outcome.status).to.equal('removed');
    expect(removeCalls).to.deep.equal([{ worktreePath: '/test/worktree-1', force: undefined }]);
  });

  it('closes any repo tab open on the removed path', async () => {
    repositoryStore.getState().addRepository(createMockRepo('/test/worktree-1'));
    repositoryStore.getState().addRepository(createMockRepo('/test/other'));
    confirmAnswers = [true];

    await runRemoveWorktreeFlow('/test/repo', LINKED, false);

    const paths = repositoryStore.getState().openRepositories.map((r) => r.repository.path);
    expect(paths).to.deep.equal(['/test/other'], 'only the removed worktree tab went away');
  });

  it('fires onRemovalStarted after the confirm and before the native remove', async () => {
    confirmAnswers = [true];
    const outcome = await runRemoveWorktreeFlow('/test/repo', LINKED, false, () => {
      events.push('started');
    });

    // The caller flips into its "operation running" state at exactly this
    // point: the confirm is answered, the native remove has not run yet.
    expect(events).to.deep.equal(['confirm', 'started', 'remove']);
    expect(outcome.status).to.equal('removed');
  });

  it('escalates a dirty refusal to a force confirm naming the work at stake', async () => {
    unforcedFailure = DIRTY;
    confirmAnswers = [true, true];

    const outcome = await runRemoveWorktreeFlow('/test/repo', LINKED, false);

    expect(outcome.status).to.equal('removed');
    expect(removeCalls.map((c) => c.force), 'unforced attempt, then forced').to.deep.equal([
      undefined,
      true,
    ]);
    expect(confirmMessages).to.have.length(2);
    expect(confirmMessages[1]).to.contain('modified or untracked files');
    expect(confirmMessages[1]).to.contain('permanently discard');
  });

  it('declining the force retry keeps the worktree and explains the cancellation', async () => {
    unforcedFailure = DIRTY;
    confirmAnswers = [true, false];

    const outcome = await runRemoveWorktreeFlow('/test/repo', LINKED, false);

    expect(outcome.status).to.equal('failed');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((outcome as any).error).to.contain('Removal cancelled');
    expect(removeCalls.map((c) => c.force)).to.deep.equal([undefined]);
  });

  it('does not force-retry an unrelated failure and passes the git message through', async () => {
    unforcedFailure = 'fatal: not a valid worktree';
    confirmAnswers = [true, true];

    const outcome = await runRemoveWorktreeFlow('/test/repo', LINKED, false);

    expect(outcome.status).to.equal('failed');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((outcome as any).error).to.contain('not a valid worktree');
    expect(removeCalls, 'no force retry for an unrelated error').to.have.length(1);
  });
});