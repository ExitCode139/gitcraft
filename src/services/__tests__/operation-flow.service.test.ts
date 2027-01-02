/**
 * Operation Flow Service Tests (D4 Task 5)
 *
 * Covers the pure derivations (operation-state mapping, skippable/abortable
 * gates, the pinned-repo resolver) and the two dialog-side bodies that moved
 * out of ui-shell: the pinned conflict-dialog open (full field snapshot) and
 * the abort double-call guard. The dialogs/repository stores are the real
 * module stores (reset per test), the same idiom the telemetry tests use.
 */

import { expect } from '@open-wc/testing';
import type { OpenRepository } from '../../stores/index.ts';
import type { Repository } from '../../types/git.types.ts';

// No __TAURI_INTERNALS__ stub on purpose: every case below short-circuits
// before any git IPC (pure derivations, store reads, the abort guard's early
// return), and a module-level stub here would clobber the deferred-queue
// mocks the OTHER service tests install when the suite runs in one browser.

import {
  OperationFlowService,
  type OperationFlowHost,
  type ConflictOperationType,
  ABORTABLE_STATES,
  SKIPPABLE_STATES,
  canResolveConflicts,
  deriveConflictOperationType,
  operationLabel,
  resolvePinnedRepo,
} from '../operation-flow.service.ts';
import { repositoryStore } from '../../stores/index.ts';
import { dialogs } from '../../stores/dialog.store.ts';
import type { GitflowFinishContext } from '../../ui/dialogs/ui-conflict-resolution-dialog.ts';

// ---------------------------------------------------------------------------
// Host fixture
// ---------------------------------------------------------------------------

/** The store's flat Repository shape (addRepository's parameter). */
function mockRepo(path: string): Repository {
  return {
    path,
    name: path.split('/').pop() ?? path,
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

function makeRepo(path: string, state = 'clean'): OpenRepository {
  return {
    repository: { ...mockRepo(path), state },
    branches: [],
    remotes: [],
    tags: [],
    stashes: [],
    status: [],
    currentBranch: null,
  } as unknown as OpenRepository;
}

interface HostFields {
  active: OpenRepository | null;
  operationType: ConflictOperationType;
  stashIndex: number;
  stashOid: string | null;
  dropStashOnComplete: boolean;
  squashMerge: boolean;
  gitflowFinish: unknown;
  initialFilePath: string | null;
  stashSourceCertain: boolean;
  abortInProgress: boolean;
  skipInProgress: boolean;
  claimed: string[];
  released: string[];
  warns: number;
  refreshes: Array<string | null>;
}

function makeHost(): { host: OperationFlowHost; fields: HostFields } {
  const fields: HostFields = {
    active: makeRepo('/tmp/flow-repo', 'cherrypick'),
    operationType: 'rebase',
    stashIndex: 2,
    stashOid: 'stash-oid-9',
    dropStashOnComplete: true,
    squashMerge: false,
    gitflowFinish: null,
    initialFilePath: 'src/a.txt',
    stashSourceCertain: true,
    abortInProgress: false,
    skipInProgress: false,
    claimed: [],
    released: [],
    warns: 0,
    refreshes: [],
  };
  const host: OperationFlowHost = {
    getActiveRepository: () => fields.active,
    getConflictOperationType: () => fields.operationType,
    setConflictOperationType: (t) => {
      fields.operationType = t;
    },
    setConflictStashIndex: (i) => {
      fields.stashIndex = i;
    },
    setConflictStashOid: (oid) => {
      fields.stashOid = oid;
    },
    setConflictDropStashOnComplete: (b) => {
      fields.dropStashOnComplete = b;
    },
    setConflictSquashMerge: (b) => {
      fields.squashMerge = b;
    },
    setConflictGitflowFinish: (ctx) => {
      fields.gitflowFinish = ctx;
    },
    setConflictInitialFilePath: (p) => {
      fields.initialFilePath = p;
    },
    setConflictStashSourceCertain: (b) => {
      fields.stashSourceCertain = b;
    },
    resetConflictDetailState: () => {
      fields.stashIndex = 0;
      fields.stashOid = null;
      fields.dropStashOnComplete = true;
      fields.squashMerge = false;
      fields.gitflowFinish = null;
      fields.initialFilePath = null;
      fields.stashSourceCertain = true;
    },
    claimRefOperation: (path) => {
      fields.claimed.push(path);
      return true;
    },
    releaseRefOperation: (path) => {
      fields.released.push(path);
    },
    warnRepositoryBusy: () => {
      fields.warns++;
    },
    refreshConflictDialogRepo: (pinned) => {
      fields.refreshes.push(pinned);
    },
    getConflictDialogRepoPath: () =>
      dialogs.context('conflict')?.repoPath ?? null,
    getAbortInProgress: () => fields.abortInProgress,
    setAbortInProgress: (b) => {
      fields.abortInProgress = b;
    },
    getSkipInProgress: () => fields.skipInProgress,
    setSkipInProgress: (b) => {
      fields.skipInProgress = b;
    },
    revealCommitInGraph: () => {},
    getConflictSnapshot: () => ({
      initialFilePath: fields.initialFilePath,
      stashSourceCertain: fields.stashSourceCertain,
      stashIndex: fields.stashIndex,
      stashOid: fields.stashOid,
      dropStashOnComplete: fields.dropStashOnComplete,
      squashMerge: fields.squashMerge,
      gitflowFinish: fields.gitflowFinish as GitflowFinishContext | null,
    }),
  };
  return { host, fields };
}

describe('operation-flow.service', () => {
  // NO global store reset here: wtr runs the files concurrently in one
  // realm, and a beforeEach wipe of repositoryStore/dialogs lands mid-mount
  // in the OTHER files' suites (late-remote-completion's mount then hangs
  // until its 10s timeout). Every test below scopes its own cleanup.
  beforeEach(() => {
    dialogs.close('conflict');
  });

  describe('deriveConflictOperationType', () => {
    it('maps each repository state', () => {
      expect(deriveConflictOperationType('cherrypick')).to.equal('cherry-pick');
      expect(deriveConflictOperationType('rebase')).to.equal('rebase');
      expect(deriveConflictOperationType('rebase-interactive')).to.equal('rebase');
      expect(deriveConflictOperationType('rebase-merge')).to.equal('rebase');
      expect(deriveConflictOperationType('revert')).to.equal('revert');
      expect(deriveConflictOperationType('merge')).to.equal('merge');
      // A CLEAN state with conflicts can only be a stash apply.
      expect(deriveConflictOperationType('clean')).to.equal('stash');
      // States the dialog cannot drive.
      expect(deriveConflictOperationType('bisect')).to.equal(null);
      expect(deriveConflictOperationType('am')).to.equal(null);
    });
  });

  describe('canResolveConflicts', () => {
    it('admits exactly the six conflict-bearing states', () => {
      for (const state of ['cherrypick', 'merge', 'rebase', 'rebase-interactive', 'rebase-merge', 'revert']) {
        expect(canResolveConflicts(state)).to.equal(true);
      }
      expect(canResolveConflicts('clean')).to.equal(false);
      expect(canResolveConflicts('bisect')).to.equal(false);
      expect(SKIPPABLE_STATES).to.deep.equal(['cherrypick', 'revert']);
      expect(ABORTABLE_STATES).to.include('revert');
      expect(operationLabel('cherrypick')).to.equal('cherry-pick');
      expect(operationLabel('rebase')).to.equal('rebase');
    });
  });

  describe('resolvePinnedRepo', () => {
    afterEach(() => {
      // Scope the seed: remove exactly what this test added.
      repositoryStore.getState().removeRepository('/tmp/open-tab');
    });

    it('pinned repo wins, falls back to active, refuses a closed tab', () => {
      // No pin -> the active path.
      expect(resolvePinnedRepo(undefined, '/tmp/active')).to.equal('/tmp/active');
      expect(resolvePinnedRepo(null, '/tmp/active')).to.equal('/tmp/active');
      // A pinned repo that IS open resolves to itself.
      repositoryStore.getState().addRepository(mockRepo('/tmp/open-tab'));
      expect(resolvePinnedRepo('/tmp/open-tab', '/tmp/active')).to.equal('/tmp/open-tab');
      // A pinned repo whose tab was CLOSED resolves to null (with a toast,
      // not a silent retarget to the active tab).
      expect(resolvePinnedRepo('/tmp/closed-tab', '/tmp/active')).to.equal(null);
    });
  });

  describe('openConflictDialogPinned', () => {
    it('snapshots the full conflict field set into the dialog context', () => {
      const { host } = makeHost();
      const service = new OperationFlowService(host);

      service.openConflictDialogPinned();
      const ctx = dialogs.context('conflict');
      expect(ctx).to.not.equal(null);
      expect(ctx!.repoPath).to.equal('/tmp/flow-repo');
      expect(ctx!.operationType).to.equal('rebase');
      expect(ctx!.initialFilePath).to.equal('src/a.txt');
      expect(ctx!.stashSourceCertain).to.equal(true);
      expect(ctx!.stashIndex).to.equal(2);
      expect(ctx!.stashOid).to.equal('stash-oid-9');
      expect(ctx!.dropStashOnComplete).to.equal(true);
      expect(ctx!.squashMerge).to.equal(false);
      expect(ctx!.gitflowFinish).to.equal(null);
    });
  });

  describe('handleAbortOperation', () => {
    it('respects the abortInProgress double-call guard', async () => {
      const { host, fields } = makeHost();
      const service = new OperationFlowService(host);

      fields.abortInProgress = true;
      await service.handleAbortOperation('/tmp/flow-repo');
      // The guard fires BEFORE the lock claim and the confirm IPC.
      expect(fields.claimed).to.deep.equal([]);
      expect(fields.abortInProgress).to.equal(true);
    });
  });
});