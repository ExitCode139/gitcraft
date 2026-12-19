// ── Tauri mock (must be set before any imports) ────────────────────────────
type MockInvoke = (command: string, args?: unknown) => Promise<unknown>;
let cbId = 0;
let mockInvoke: MockInvoke = () => Promise.resolve(null);
const calls: Array<{ command: string; args: Record<string, unknown> }> = [];
(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: unknown) => {
    calls.push({ command, args: (args ?? {}) as Record<string, unknown> });
    return mockInvoke(command, args);
  },
  transformCallback: () => cbId++,
};

import { expect } from '@open-wc/testing';
import * as forkService from '../fork.service.ts';
import type { ForkRow, ForkSummary } from '../fork.service.ts';

function fork(name: string, owner = 'me', parent = 'up'): ForkSummary {
  return {
    owner,
    name,
    fullName: `${owner}/${name}`,
    defaultBranch: 'main',
    htmlUrl: `https://github.com/${owner}/${name}`,
    pushedAt: '2026-12-01T00:00:00Z',
    parentFullName: `${parent}/${name}`,
    parentOwner: parent,
    parentDefaultBranch: 'main',
  };
}

function row(f: ForkSummary, status: { status: string; behindBy: number; aheadBy: number } | null = null): ForkRow {
  return { fork: f, status, statusError: null, sync: null, syncing: false };
}

describe('fork.service (Forks bulk-sync)', () => {
  beforeEach(() => {
    calls.length = 0;
  });

  it('listForks unwraps the backend page', async () => {
    mockInvoke = async (command) => {
      if (command === 'list_github_forks') {
        return { forks: [fork('tool')], hasMore: false };
      }
      return null;
    };
    const result = await forkService.listForks();
    expect(result.success, 'success').to.be.true;
    expect(result.data?.forks.length).to.equal(1);
    expect(result.data?.hasMore).to.be.false;
    const call = calls.find((c) => c.command === 'list_github_forks');
    expect(call, 'the command ran').to.exist;
  });

  it('fetchForkStatus maps success and failure without throwing', async () => {
    mockInvoke = async (command) => {
      if (command === 'get_fork_sync_status') {
        return { status: 'behind', behindBy: 5, aheadBy: 1 };
      }
      return null;
    };
    const ok = await forkService.fetchForkStatus(fork('tool'));
    expect(ok.status).to.deep.equal({ status: 'behind', behindBy: 5, aheadBy: 1 });
    expect(ok.error).to.be.null;

    mockInvoke = async (command) => {
      if (command === 'get_fork_sync_status') throw new Error('GitHub API error 500');
      return null;
    };
    const bad = await forkService.fetchForkStatus(fork('tool'));
    expect(bad.status).to.be.null;
    expect(bad.error).to.contain('GitHub API error 500');
  });

  it('refreshStatuses resolves every row and fires the callback per row', async () => {
    const rows = [row(fork('a')), row(fork('b')), row(fork('c'))];
    const resolved: string[] = [];
    mockInvoke = async (command, args) => {
      if (command === 'get_fork_sync_status') {
        const name = (args as { repo: string }).repo;
        return { status: name === 'a' ? 'behind' : 'identical', behindBy: name === 'a' ? 3 : 0, aheadBy: 0 };
      }
      return null;
    };
    await forkService.refreshStatuses(rows, (r) => resolved.push(r.fork.name));
    expect(rows.every((r) => r.status !== null), 'every row resolved').to.be.true;
    expect(resolved.sort()).to.deep.equal(['a', 'b', 'c']);
  });

  it('forkNeedsSync only when behindBy > 0', () => {
    expect(forkService.forkNeedsSync(row(fork('a'), { status: 'behind', behindBy: 2, aheadBy: 0 }))).to.be.true;
    expect(forkService.forkNeedsSync(row(fork('a'), { status: 'identical', behindBy: 0, aheadBy: 0 }))).to.be.false;
    expect(forkService.forkNeedsSync(row(fork('a'), null))).to.be.false;
  });

  it('syncFork maps merge/fast-forward to synced, none to up-to-date', async () => {
    mockInvoke = async (command) => {
      if (command === 'sync_fork_branch') return { mergeType: 'merge', message: 'Merged', baseBranch: 'main' };
      return null;
    };
    const merged = await forkService.syncFork(fork('tool'), 'main');
    expect(merged.state).to.equal('synced');
    expect(merged.message).to.equal('Merged');

    mockInvoke = async (command) => {
      if (command === 'sync_fork_branch') return { mergeType: 'none', message: 'Already up to date', baseBranch: 'main' };
      return null;
    };
    const up = await forkService.syncFork(fork('tool'), 'main');
    expect(up.state).to.equal('up-to-date');
  });

  it('syncFork maps MERGE_CONFLICT to the conflict outcome', async () => {
    mockInvoke = async (command) => {
      if (command === 'sync_fork_branch') {
        throw { code: 'MERGE_CONFLICT', message: 'The fork branch has diverged' };
      }
      return null;
    };
    const outcome = await forkService.syncFork(fork('tool'), 'main');
    expect(outcome.state).to.equal('conflict');
    expect(outcome.message).to.contain('Resolve it on GitHub');
  });

  it('applySyncOutcome zeroes behind on a win but keeps ahead', () => {
    const r = row(fork('a'), { status: 'diverged', behindBy: 4, aheadBy: 2 });
    forkService.applySyncOutcome(r, { state: 'synced', message: 'ok' });
    expect(r.sync?.state).to.equal('synced');
    expect(r.status).to.deep.equal({ status: 'ahead', behindBy: 0, aheadBy: 2 });

    const identical = row(fork('b'), { status: 'behind', behindBy: 4, aheadBy: 0 });
    forkService.applySyncOutcome(identical, { state: 'up-to-date', message: 'ok' });
    expect(identical.status).to.deep.equal({ status: 'identical', behindBy: 0, aheadBy: 0 });
  });

  it('syncAll is sequential, tallies every outcome, and never aborts', async () => {
    const rows = [
      row(fork('a'), { status: 'behind', behindBy: 1, aheadBy: 0 }),
      row(fork('b'), { status: 'identical', behindBy: 0, aheadBy: 0 }),
      row(fork('c'), { status: 'behind', behindBy: 2, aheadBy: 1 }),
      row(fork('d'), { status: 'behind', behindBy: 3, aheadBy: 0 }),
    ];
    const order: string[] = [];
    mockInvoke = async (command, args) => {
      if (command === 'sync_fork_branch') {
        const repo = (args as { repo: string }).repo;
        order.push(repo);
        if (repo === 'c') throw { code: 'MERGE_CONFLICT', message: 'conflict' };
        if (repo === 'd') throw new Error('rate limited');
        return { mergeType: 'fast-forward', message: 'Fast-forwarded', baseBranch: 'main' };
      }
      return null;
    };
    let lastDone = 0;
    const summary = await forkService.syncAll(
      rows,
      (p) => {
        // Strictly sequential: ticks arrive in fork order, one at a time.
        expect(p.done, 'monotonic progress').to.equal(lastDone + 1);
        lastDone = p.done;
        expect(p.total).to.equal(3, 'only the behind forks are targeted');
      },
      () => {},
    );
    expect(order).to.deep.equal(['a', 'c', 'd'], 'strictly sequential, failures included');
    expect(summary).to.deep.equal({ synced: 1, upToDate: 0, conflicts: 1, errors: 1 });
    expect(rows[0].sync?.state).to.equal('synced');
    expect(rows[0].status?.behindBy, 'the win zeroed behind').to.equal(0);
    expect(rows[2].sync?.state).to.equal('conflict');
    expect(rows[3].sync?.state).to.equal('error');
  });
});