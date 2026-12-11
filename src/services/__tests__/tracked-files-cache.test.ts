/**
 * S5b (P1-3): `listTrackedFiles` results are cached per repository path.
 *
 * The command palette awaited a full tracked-files walk on every open, and
 * the cache service already had the LRU machinery for exactly this. These
 * tests hold the cache contract: hits skip the IPC, failures are never
 * cached, and invalidation is repo-scoped (handleRefresh drops one repo's
 * entry after a state-mutating operation without touching other tabs).
 */

const invoked: string[] = [];
let statusResponses: Array<unknown> = [];

(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string) => {
    invoked.push(command);
    if (command === 'list_tracked_files') {
      const next = statusResponses.shift();
      if (next instanceof Error) return Promise.reject(next);
      return Promise.resolve(next ?? null);
    }
    return Promise.resolve(null);
  },
  transformCallback: () => 0,
};

import { expect } from '@open-wc/testing';
import { listTrackedFiles } from '../git/repository.ts';
import {
  trackedFilesCache,
  invalidateRepositoryCache,
  clearAllCaches,
  createCacheKey,
} from '../cache.service.ts';

describe('listTrackedFiles cache', () => {
  beforeEach(() => {
    invoked.length = 0;
    statusResponses = [];
    clearAllCaches();
  });

  it('caches a successful result and serves the next call without IPC', async () => {
    statusResponses = [['a.txt', 'b.txt']];

    const first = await listTrackedFiles('/repo/one');
    expect(first.success).to.be.true;
    expect(first.data).to.deep.equal(['a.txt', 'b.txt']);
    expect(invoked.filter((c) => c === 'list_tracked_files')).to.have.length(1);

    const second = await listTrackedFiles('/repo/one');
    expect(second.success).to.be.true;
    expect(second.data).to.deep.equal(['a.txt', 'b.txt']);
    expect(invoked.filter((c) => c === 'list_tracked_files')).to.have.length(1);
  });

  it('does not cache failures', async () => {
    statusResponses = [new Error('boom')];

    const failed = await listTrackedFiles('/repo/one');
    expect(failed.success).to.be.false;

    // The failure must not poison the cache — the next call re-reads.
    statusResponses = [['x.txt']];
    const retry = await listTrackedFiles('/repo/one');
    expect(retry.success).to.be.true;
    expect(retry.data).to.deep.equal(['x.txt']);
    expect(invoked.filter((c) => c === 'list_tracked_files')).to.have.length(2);
  });

  it('invalidateRepositoryCache clears the repo entry only', async () => {
    statusResponses = [['one.txt']];
    await listTrackedFiles('/repo/one');
    statusResponses = [['two.txt']];
    await listTrackedFiles('/repo/two');

    invalidateRepositoryCache('/repo/one');

    // one must re-read…
    statusResponses = [['one2.txt']];
    const after = await listTrackedFiles('/repo/one');
    expect(after.data).to.deep.equal(['one2.txt']);
    // …while two keeps serving from cache.
    const callsBefore = invoked.length;
    const two = await listTrackedFiles('/repo/two');
    expect(two.data).to.deep.equal(['two.txt']);
    expect(invoked.length).to.equal(callsBefore);
    expect(trackedFilesCache.get(createCacheKey('/repo/two', 'tracked-files'))).to.deep.equal(['two.txt']);
  });

  it('clearAllCaches clears tracked files', async () => {
    statusResponses = [['a.txt']];
    await listTrackedFiles('/repo/one');
    expect(trackedFilesCache.getStats().size).to.equal(1);

    clearAllCaches();
    expect(trackedFilesCache.getStats().size).to.equal(0);
  });

  it('does not cache empty results', async () => {
    // An empty tracked-file list has nothing to reuse, and a transient empty
    // backend response must not hide every file for the TTL window.
    statusResponses = [[]];
    const first = await listTrackedFiles('/repo/one');
    expect(first.success).to.be.true;
    expect(first.data).to.deep.equal([]);

    const second = await listTrackedFiles('/repo/one');
    expect(invoked.filter((c) => c === 'list_tracked_files')).to.have.length(2);
    expect(second.success).to.be.true;
  });

  it('keys are path-scoped', async () => {
    statusResponses = [['one.txt'], ['two.txt']];
    await listTrackedFiles('/repo/one');
    await listTrackedFiles('/repo/two');
    const callsAfterSeed = invoked.length;

    // Both hit their own entry; neither re-reads.
    const one = await listTrackedFiles('/repo/one');
    const two = await listTrackedFiles('/repo/two');
    expect(one.data).to.deep.equal(['one.txt']);
    expect(two.data).to.deep.equal(['two.txt']);
    expect(invoked.length).to.equal(callsAfterSeed);
  });
});
