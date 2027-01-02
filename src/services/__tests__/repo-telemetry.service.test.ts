/**
 * Repo Telemetry Service Tests (D4 Task 2)
 *
 * Covers the sequences that moved out of ui-shell with the telemetry
 * bodies: the badge-hydration debounce/queue/seq guards, the auto-fetch
 * start/stop chaining, the remotes-reload coalesce, and the dispose
 * leak guard. Timer control is a manual setTimeout/clearTimeout harness
 * (the service tests carry no fake-timer library); IPC is the
 * __TAURI_INTERNALS__.invoke mock the other service tests use.
 */

import { expect } from '@open-wc/testing';
import type { Repository } from '../../types/git.types.ts';

// ---------------------------------------------------------------------------
// IPC mock
// ---------------------------------------------------------------------------

interface InvokeCall {
  command: string;
  args: Record<string, unknown>;
}

const invokeCallArgs: InvokeCall[] = [];

/**
 * Per-command deferred response queues. A test pushes an entry before the
 * call it wants to pin; the mock shifts it and records its resolver, so
 * the test can resolve a specific in-flight IPC later.
 */
const deferredResponses: Record<
  string,
  Array<{ resolve?: (value: unknown) => void }>
> = {};

const REMOTES = [{ name: 'origin', url: 'https://example.com/o/r.git' }];

const mockInvoke = (command: string, args?: Record<string, unknown>): Promise<unknown> => {
  invokeCallArgs.push({ command, args: args ?? {} });

  const queue = deferredResponses[command];
  if (queue && queue.length > 0) {
    const entry = queue.shift()!;
    return new Promise((resolve) => {
      entry.resolve = resolve;
    });
  }

  switch (command) {
    case 'get_fetch_remote':
      return Promise.resolve('origin');
    case 'get_remotes':
      return Promise.resolve(REMOTES);
    case 'get_status':
    case 'get_branches':
      return Promise.resolve([]);
    case 'get_remote_status':
      return Promise.resolve({ ahead: 0, behind: 0 });
    default:
      // start_auto_fetch / stop_auto_fetch / trigger_auto_fetch /
      // is_auto_fetch_running / fetch_* / plugin:event|* / account
      // resolution: the wrapper turns null into success-with-no-data,
      // which is exactly what these chains expect.
      return Promise.resolve(null);
  }
};

(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: mockInvoke,
  transformCallback: (_callback: unknown, _once?: boolean) => 0,
};
// The event api's unlisten closure calls through this global BEFORE its IPC
// (node_modules/@tauri-apps/api/event.js _unlisten); without it the closure
// throws synchronously and safeUnlisten swallows the unlisten IPC. Same stub
// shape the app-shell tests use.
(globalThis as Record<string, unknown>).__TAURI_EVENT_PLUGIN_INTERNALS__ = {
  convertCallback: () => 0,
  unregisterListener: () => {},
};

import { RepoTelemetryService, type RepoTelemetryHost } from '../repo-telemetry.service.ts';
import { repositoryStore, settingsStore } from '../../stores/index.ts';

// ---------------------------------------------------------------------------
// Manual timer harness
// ---------------------------------------------------------------------------

interface FakeTimer {
  id: number;
  fn: () => void;
}

let fakeTimers: FakeTimer[] = [];
let nextTimerId = 1;
const realSetTimeout = globalThis.setTimeout.bind(globalThis);
const realClearTimeout = globalThis.clearTimeout.bind(globalThis);

function installFakeTimers(): void {
  fakeTimers = [];
  nextTimerId = 1;
  globalThis.setTimeout = ((fn: (...args: unknown[]) => void, _ms?: number) => {
    const id = nextTimerId++;
    fakeTimers.push({ id, fn: () => fn() });
    return id;
  }) as typeof globalThis.setTimeout;
  globalThis.clearTimeout = ((id: unknown) => {
    fakeTimers = fakeTimers.filter((timer) => timer.id !== id);
  }) as typeof globalThis.clearTimeout;
}

function restoreTimers(): void {
  globalThis.setTimeout = realSetTimeout;
  globalThis.clearTimeout = realClearTimeout;
}

/** Run every pending fake timer (callbacks may enqueue more; one pass). */
function flushTimers(): void {
  const batch = fakeTimers;
  fakeTimers = [];
  for (const timer of batch) timer.fn();
}

/** Drain the microtask queue (promise chains) via a real macrotask. */
function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => realSetTimeout(resolve, 0));
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function mockRepo(path: string, name: string): Repository {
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

function seedRepo(path: string): void {
  repositoryStore.getState().addRepository(mockRepo(path, path.split('/').pop() ?? path));
}

function makeHost() {
  const watched = new Set<string>();
  const stale = new Set<string>();
  let activePath: string | undefined = undefined;
  let refreshCount = 0;
  const host: RepoTelemetryHost = {
    getActiveRepositoryPath: () => activePath,
    getWatchedRepoPaths: () => watched,
    getStaleRepoPaths: () => stale,
    requestRefresh: () => {
      refreshCount += 1;
    },
  };
  const service = new RepoTelemetryService(host);
  return {
    service,
    watched,
    stale,
    setActivePath: (path: string | undefined) => {
      activePath = path;
    },
    refreshCount: () => refreshCount,
  };
}

function callsFor(command: string): InvokeCall[] {
  return invokeCallArgs.filter((call) => call.command === command);
}

describe('repo-telemetry.service', () => {
  beforeEach(() => {
    invokeCallArgs.length = 0;
    for (const key of Object.keys(deferredResponses)) {
      delete deferredResponses[key];
    }
    installFakeTimers();
    repositoryStore.getState().reset();
    settingsStore.setState({
      autoFetchInterval: 0,
      offlineMode: false,
      remoteAllowlist: [],
      fetchOnFocus: false,
      minimizeToTray: false,
    });
  });

  afterEach(() => {
    restoreTimers();
    repositoryStore.getState().reset();
  });

  it('badge hydration queue serializes per repo', async () => {
    const h = makeHost();
    seedRepo('/repo/a');
    h.watched.add('/repo/a');

    // Two schedules in one tick: the debounce timer guard admits only one,
    // so the second hydration waits behind the first repo's timer.
    h.service.scheduleBadgeHydration('/repo/a');
    h.service.scheduleBadgeHydration('/repo/a');
    expect(
      h.service.badgeHydrationTimers.has('/repo/a'),
      'one debounce timer for the repo',
    ).to.be.true;

    flushTimers(); // the 1s debounce fires
    await flushMicrotasks();
    await flushMicrotasks();

    expect(callsFor('get_status').length, 'the queued hydration ran once').to.equal(1);
    expect(callsFor('get_status')[0].args.path).to.equal('/repo/a');
    expect(h.service.badgeHydrationTimers.has('/repo/a'), 'timer cleared after firing').to.be
      .false;
  });

  it('badge hydration seq discards stale completions', async () => {
    const h = makeHost();
    seedRepo('/repo/a');

    const entry: { resolve?: (value: unknown) => void } = {};
    deferredResponses['get_status'] = [entry];

    // Hydration 1 (seq 1) parks on the deferred get_status.
    const first = h.service.hydrateRepoBadges('/repo/a');
    await flushMicrotasks();
    expect(callsFor('get_status').length).to.equal(1);

    // Hydration 2 (seq 2) completes immediately with an empty status.
    const second = h.service.hydrateRepoBadges('/repo/a');
    await second;

    expect(entry.resolve, 'the first hydration reached the deferred IPC').to.exist;
    // The stale completion lands AFTER the newer one...
    entry.resolve!([{ isStaged: true }]);
    await first;

    const stored = repositoryStore
      .getState()
      .openRepositories.find((repo) => repo.repository.path === '/repo/a');
    expect(
      stored?.status?.length,
      'the stale completion did not overwrite the newer write',
    ).to.equal(0);
  });

  it('auto-fetch start/stop sequence: supersession guards hold', async () => {
    const h = makeHost();
    seedRepo('/repo/a');

    // First half: a start superseded WHILE its IPC is in flight compensates
    // with a stop; the newer chain still reaches start_auto_fetch.
    const entry: { resolve?: (value: unknown) => void } = {};
    deferredResponses['start_auto_fetch'] = [entry];

    h.service.startAutoFetchLogged('/repo/a', 5); // seq 1, chain A
    await flushMicrotasks(); // A's guard passes; its start IPC is pending
    expect(callsFor('start_auto_fetch').length).to.equal(1);

    h.service.startAutoFetchLogged('/repo/a', 5); // seq 2, chain B queued behind A
    entry.resolve!(null); // A's IPC succeeds
    await flushMicrotasks(); // A's post-IPC guard: 1 !== 2 -> compensating stop
    await flushMicrotasks(); // B runs: seq 2 === 2 -> start proceeds

    expect(
      callsFor('start_auto_fetch').length,
      'chain B (the current one) reached start',
    ).to.equal(2);
    expect(
      callsFor('stop_auto_fetch').length,
      'the superseded start compensates with a stop',
    ).to.equal(1);

    // Second half: a start whose guard microtask has not run yet is
    // superseded silently -- no start IPC at all.
    invokeCallArgs.length = 0;
    h.service.startAutoFetchLogged('/repo/a', 5); // seq 3, chain C
    h.service.stopAutoFetchLogged('/repo/a'); // seq 4, bumped before C's guard
    await flushMicrotasks();

    expect(
      callsFor('start_auto_fetch').length,
      'the silently superseded start never reached the IPC',
    ).to.equal(0);
    expect(callsFor('stop_auto_fetch').length, 'the stop chain ran').to.equal(1);
  });

  it('remotes reload coalesces per repo', async () => {
    const h = makeHost();
    seedRepo('/repo/a');
    h.watched.add('/repo/a');

    h.service.scheduleRemotesReload('/repo/a');
    h.service.scheduleRemotesReload('/repo/a');
    expect(
      h.service.remotesReloadTimers.size,
      'the coalesce guard admits one timer',
    ).to.equal(1);

    flushTimers(); // the 300ms debounce fires
    await flushMicrotasks();

    expect(callsFor('get_remotes').length, 'one coalesced reload read').to.equal(1);
  });

  it('dispose clears every timer and unsubscribes', async () => {
    const h = makeHost();
    seedRepo('/repo/a');
    h.watched.add('/repo/a');
    h.setActivePath('/repo/a');
    settingsStore.setState({ autoFetchInterval: 5, fetchOnFocus: true });

    h.service.scheduleBadgeHydration('/repo/a');
    h.service.scheduleRemotesReload('/repo/a');
    h.service.setupAutoFetch();
    h.service.setupFocusFetch();
    await h.service.setupAutoFetchListeners();

    // The focus fetch works before dispose.
    window.dispatchEvent(new Event('focus'));
    await flushMicrotasks();
    await flushMicrotasks();
    const fetchCallsBefore = callsFor('get_fetch_remote').length;
    const remotesCallsBefore = callsFor('get_remotes').length;
    const startsBefore = callsFor('start_auto_fetch').length;
    expect(fetchCallsBefore, 'the focus fetch ran before dispose').to.be.greaterThan(0);

    h.service.dispose();

    // (a) Pending timers dead.
    flushTimers();
    await flushMicrotasks();
    expect(callsFor('get_status').length, 'the badge hydration timer died').to.equal(0);
    expect(
      callsFor('get_remotes').length,
      'the remotes reload timer died',
    ).to.equal(remotesCallsBefore);

    // (b) The settings subscription was unsubscribed.
    settingsStore.setState({ autoFetchInterval: 7 });
    await flushMicrotasks();
    expect(
      callsFor('start_auto_fetch').length,
      'the settings subscription was unsubscribed',
    ).to.equal(startsBefore);

    // (c) The focus listener was removed.
    window.dispatchEvent(new Event('focus'));
    await flushMicrotasks();
    await flushMicrotasks();
    expect(
      callsFor('get_fetch_remote').length,
      'the focus listener was removed',
    ).to.equal(fetchCallsBefore);

    // (d) The auto-fetch event listeners were unlistened.
    expect(
      callsFor('plugin:event|unlisten').length,
      'the autofetch event listeners were unlistened',
    ).to.be.at.least(2);
  });
});