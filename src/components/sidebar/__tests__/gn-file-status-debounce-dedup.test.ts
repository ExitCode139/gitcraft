/**
 * S5b (P1-4): the watcher debounce no longer fires a SECOND full status walk
 * after an explicit load has already observed the same generation.
 *
 * Sidebar stage/unstage/discard both write the index (which the backend
 * watcher reports, starting the 300ms debounce) AND call loadStatus()
 * explicitly. Without the dedup every operation costs two get_status walks.
 * The dirty/clean generation counters already encode "a load completed after
 * the last dirty signal" — the debounce timer just has to consult them:
 * equal means the list is current and the redundant walk is skipped; any
 * signal since that load (another watcher event, repository-refresh, a tab
 * switch) leaves them unequal and the load proceeds.
 *
 * These tests pin both halves: the skip happens only when it is safe, and
 * every "something changed since" path still loads.
 */

const invoked: string[] = [];
let statusPayload: unknown = [];
let gate: { promise: Promise<void>; release: () => void } | null = null;
let failNext = false;

(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string) => {
    invoked.push(command);
    if (command === 'get_status') {
      if (failNext) {
        failNext = false;
        return Promise.reject({ code: 'X', message: 'boom' });
      }
      if (gate) return gate.promise.then(() => statusPayload);
      return Promise.resolve(statusPayload);
    }
    return Promise.resolve(null);
  },
  transformCallback: () => 0,
};

import { expect, fixture, html } from '@open-wc/testing';
import '../gn-file-status.ts';
import type { GnFileStatus } from '../gn-file-status.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */

const DEBOUNCE_WAIT_MS = 400; // > STATUS_REFRESH_DEBOUNCE_MS (300)

async function mounted(): Promise<GnFileStatus> {
  const el = await fixture<GnFileStatus>(
    html`<gn-file-status .repositoryPath=${'/repo/a'}></gn-file-status>`,
  );
  await el.updateComplete;
  // Let connectedCallback's initial load settle.
  await (el as any).ensureStatusFresh();
  return el;
}

function statusCalls(): number {
  return invoked.filter((c) => c === 'get_status').length;
}

describe('gn-file-status watcher debounce dedup', () => {
  beforeEach(() => {
    invoked.length = 0;
    statusPayload = [];
    gate = null;
    failNext = false;
  });

  it('skips the debounced load when an explicit load already caught up', async () => {
    const el = await mounted();
    invoked.length = 0;

    // The watcher event a stage would raise: dirty bump + 300ms timer.
    (el as any).handleWatcherEvent({ repoPath: '/repo/a', eventType: 'index-changed' });
    // …and the explicit load the sidebar runs right after the git write.
    await (el as any).loadStatus();

    await new Promise((r) => setTimeout(r, DEBOUNCE_WAIT_MS));

    expect(
      statusCalls(),
      'the redundant second walk must be skipped',
    ).to.equal(1);
  });

  it('does NOT skip when a watcher event arrives during the fetch', async () => {
    const el = await mounted();
    invoked.length = 0;

    // Gate the fetch so it stays in flight; ORDER IS THE POINT: the watcher
    // event must arrive AFTER dirtyAtStart was captured, otherwise the bump
    // is part of the observed generation and skipping would be correct.
    let releaseGate!: () => void;
    gate = { promise: new Promise<void>((r) => { releaseGate = r; }), release: releaseGate };
    const pending = (el as any).loadStatus();
    (el as any).handleWatcherEvent({ repoPath: '/repo/a', eventType: 'index-changed' });

    releaseGate();
    await pending;
    await new Promise((r) => setTimeout(r, DEBOUNCE_WAIT_MS));

    expect(
      statusCalls(),
      'a change since the observed generation must still load',
    ).to.equal(2);
  });

  it('does NOT skip when repository-refresh lands in the debounce window', async () => {
    const el = await mounted();
    invoked.length = 0;

    (el as any).handleWatcherEvent({ repoPath: '/repo/a', eventType: 'index-changed' });
    // The stage-all / stash / reset broadcast: marks dirty WITHOUT loading.
    window.dispatchEvent(new CustomEvent('repository-refresh'));

    await new Promise((r) => setTimeout(r, DEBOUNCE_WAIT_MS));

    expect(
      statusCalls(),
      'an out-of-band mutation inside the window must load',
    ).to.equal(1);
  });

  it('still loads for a pure external edit (watcher only)', async () => {
    const el = await mounted();
    invoked.length = 0;

    (el as any).handleWatcherEvent({ repoPath: '/repo/a', eventType: 'index-changed' });

    await new Promise((r) => setTimeout(r, DEBOUNCE_WAIT_MS));

    expect(
      statusCalls(),
      'no explicit load caught up, so the debounce must load',
    ).to.equal(1);
  });

  it('does NOT skip after a failed load — clean is only set on success', async () => {
    const el = await mounted();
    invoked.length = 0;

    failNext = true;
    (el as any).handleWatcherEvent({ repoPath: '/repo/a', eventType: 'index-changed' });
    // The explicit load fails (invokeCommand wraps the rejection), so the
    // generation must NOT be marked clean.
    await (el as any).loadStatus();

    await new Promise((r) => setTimeout(r, DEBOUNCE_WAIT_MS));

    expect(
      statusCalls(),
      'a failed load must leave the debounce to retry',
    ).to.equal(2);
  });
});