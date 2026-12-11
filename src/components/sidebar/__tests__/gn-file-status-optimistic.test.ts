/**
 * S5c (P1-5): optimistic stage/unstage in the changes panel.
 *
 * Clicking Stage/Unstage must move the row on the SAME frame — the old flow
 * waited for the full index write + status walk before anything changed on
 * screen. The flip rewrites the local arrays immediately (isStaged toggled,
 * untracked↔new remapped, path-order insert, merge-overwrite for partially
 * staged paths) and ships the IPC in parallel; the reconcile load that
 * follows either confirms the guess silently or, on failure, reloads server
 * truth to roll it back.
 *
 * These tests hold the contract with the IPC gated so the DOM can be
 * inspected BEFORE the server answers — the whole point of the slice.
 */

const invoked: Array<{ command: string; args?: unknown }> = [];
let statusPayload: unknown[] = [];
let mutationGate: { promise: Promise<unknown>; release: () => void } | null = null;
let failMutation = false;

(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: unknown) => {
    invoked.push({ command, args });
    if (command === 'get_status') return Promise.resolve(statusPayload);
    if (command === 'stage_files' || command === 'unstage_files') {
      if (failMutation) return Promise.reject({ code: 'X', message: 'boom' });
      if (mutationGate) return mutationGate.promise.then(() => null);
      return Promise.resolve(null);
    }
    return Promise.resolve(null);
  },
  transformCallback: () => 0,
};

import { expect, fixture, html } from '@open-wc/testing';
import '../gn-file-status.ts';
import type { GnFileStatus } from '../gn-file-status.ts';
import { repositoryStore } from '../../../stores/repository.store.ts';
import type { Repository, StatusEntry } from '../../../types/git.types.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */

function entry(
  path: string,
  status: string,
  isStaged: boolean,
  extra: Partial<StatusEntry> = {},
): StatusEntry {
  return { path, status, isStaged, isConflicted: false, ...extra } as StatusEntry;
}

async function mounted(): Promise<GnFileStatus> {
  const el = await fixture<GnFileStatus>(
    html`<gn-file-status .repositoryPath=${'/repo/a'}></gn-file-status>`,
  );
  await el.updateComplete;
  // The component kicks off its own load from the async updated() hook, which
  // updateComplete does NOT await. Wait until that initial load has actually
  // finished (hasInitiallyLoaded set, nothing in flight) so no load races the
  // optimistic gesture below — otherwise it clobbers the flip with stale truth.
  for (let i = 0; i < 50; i++) {
    await (el as any).ensureStatusFresh();
    await el.updateComplete;
    if ((el as any).hasInitiallyLoaded && !(el as any).statusLoadInFlight) {
      break;
    }
    await new Promise((r) => setTimeout(r, 0));
  }
  return el;
}

function statusCalls(): number {
  return invoked.filter((c) => c.command === 'get_status').length;
}

function mutationCalls(command: string): Array<{ args?: unknown }> {
  return invoked.filter((c) => c.command === command);
}

/** Paths shown in a section, in render order. [0]=Staged, [1]=Changes. */
function sectionPaths(el: GnFileStatus, section: number): string[] {
  const sections = el.shadowRoot!.querySelectorAll('.section');
  return Array.from(sections[section].querySelectorAll('.file-item')).map(
    (item) => item.getAttribute('title') as string,
  );
}

function click(): MouseEvent {
  return new MouseEvent('click', { bubbles: true });
}

/** Hold stage_files/unstage_files until release() — inspect DOM pre-IPC. */
function gateMutation(): void {
  let release!: () => void;
  mutationGate = {
    promise: new Promise<void>((r) => {
      release = r;
    }),
    release: () => release(),
  };
}

describe('gn-file-status optimistic stage/unstage', () => {
  beforeEach(() => {
    invoked.length = 0;
    statusPayload = [];
    mutationGate = null;
    failMutation = false;
    repositoryStore.getState().reset();
  });

  describe('single file (Task 1)', () => {
    it('T1a flips a single file into the Staged section before the IPC resolves', async () => {
      statusPayload = [entry('a.txt', 'modified', false)];
      const el = await mounted();
      gateMutation();
      invoked.length = 0;

      const pending = (el as any).handleStageFile(statusPayload[0], click());
      await el.updateComplete;

      expect(sectionPaths(el, 0), 'row moved to Staged immediately').to.deep.equal(['a.txt']);
      expect(sectionPaths(el, 1), 'row gone from Changes immediately').to.deep.equal([]);

      mutationGate!.release();
      await pending;
      await el.updateComplete;

      expect(statusCalls(), 'reconcile load ran').to.be.at.least(1);
      expect((el as any).loading, 'loading settled').to.be.false;
    });

    it('T1b a repeated stage gesture does not duplicate the row', async () => {
      statusPayload = [entry('a.txt', 'modified', false)];
      const el = await mounted();
      gateMutation();

      const unstagedEntry = statusPayload[0];
      const first = (el as any).handleStageFile(unstagedEntry, click());
      const second = (el as any).handleStageFile(unstagedEntry, click());
      await el.updateComplete;

      expect(
        sectionPaths(el, 0).filter((p) => p === 'a.txt').length,
        'exactly one row in Staged while the IPCs are still in flight',
      ).to.equal(1);

      // Server agrees with the flip: reconcile confirms, does not reverse.
      statusPayload = [entry('a.txt', 'modified', true)];
      mutationGate!.release();
      await Promise.all([first, second]);
      await el.updateComplete;

      expect(
        sectionPaths(el, 0).filter((p) => p === 'a.txt').length,
        'exactly one row in Staged after reconcile',
      ).to.equal(1);
      expect(
        mutationCalls('stage_files').length,
        'both gestures still shipped their IPC (idempotent server-side)',
      ).to.equal(2);
    });

    it('T1c failure rolls back only when the repo is still current', async () => {
      // (i) same repo: the failed flip is rolled back by a reload of server truth
      statusPayload = [entry('a.txt', 'modified', false)];
      const el = await mounted();
      failMutation = true;
      invoked.length = 0;

      await (el as any).handleStageFile(statusPayload[0], click());
      await el.updateComplete;

      expect(statusCalls(), 'rollback reload fired for the current repo').to.equal(1);
      expect(sectionPaths(el, 1), 'row back in Changes').to.deep.equal(['a.txt']);

      // (ii) repo switched mid-IPC: no rollback against the NEW repo, and
      // switching back re-loads (self-heal via the loaded-path check).
      // Reset the fail flag from (i): this half drives the failure through the
      // GATE (so the IPC is still in flight when the repo switches), not the
      // immediate-reject path — leaving failMutation on would short-circuit the
      // gate and leave its promise unconsumed.
      failMutation = false;
      statusPayload = [entry('b.txt', 'modified', false)];
      const el2 = await mounted();
      let rejectGate!: (v: unknown) => void;
      mutationGate = {
        promise: new Promise<unknown>((_, rej) => {
          rejectGate = rej;
        }),
        release: () => rejectGate({ code: 'X', message: 'boom' }),
      };

      const pending = (el2 as any).handleStageFile(statusPayload[0], click());
      el2.repositoryPath = '/repo/b';
      // updated() awaits startWatching BEFORE loadStatus, and updateComplete
      // covers neither — settle the switch load deterministically (loaded-path
      // reached '/repo/b', nothing in flight) so the reset below cannot race
      // the switch's own get_status into the count.
      for (let i = 0; i < 50; i++) {
        await new Promise((r) => setTimeout(r, 0));
        if (
          (el2 as any).statusLoadedForPath === '/repo/b' &&
          !(el2 as any).statusLoadInFlight
        ) {
          break;
        }
      }

      invoked.length = 0;
      rejectGate({ code: 'X', message: 'boom' });
      await pending;

      expect(
        statusCalls(),
        'the failed gesture must NOT reload the switched-to repo',
      ).to.equal(0);

      // Self-heal: returning to the repo reloads from server truth.
      el2.repositoryPath = '/repo/a';
      await el2.updateComplete;
      await (el2 as any).ensureStatusFresh();
      expect(statusCalls(), 'switching back re-loads the truth').to.be.at.least(1);
    });

    it('T1d unstages a new file back to untracked', async () => {
      statusPayload = [entry('n.txt', 'new', true)];
      const el = await mounted();
      gateMutation();

      const pending = (el as any).handleUnstageFile(statusPayload[0], click());
      await el.updateComplete;

      expect(sectionPaths(el, 1), 'row moved to Changes immediately').to.deep.equal(['n.txt']);
      const flipped = ((el as any).unstagedFiles as StatusEntry[]).find(
        (e) => e.path === 'n.txt',
      );
      expect(flipped!.status, 'new remaps back to untracked').to.equal('untracked');

      mutationGate!.release();
      await pending;
    });

    it('T1e stages an untracked file as new', async () => {
      statusPayload = [entry('u.txt', 'untracked', false)];
      const el = await mounted();
      gateMutation();

      const pending = (el as any).handleStageFile(statusPayload[0], click());
      await el.updateComplete;

      expect(sectionPaths(el, 0), 'row moved to Staged immediately').to.deep.equal(['u.txt']);
      const flipped = ((el as any).stagedFiles as StatusEntry[]).find(
        (e) => e.path === 'u.txt',
      );
      expect(flipped!.status, 'untracked remaps to new').to.equal('new');
      expect(flipped!.isStaged).to.be.true;

      mutationGate!.release();
      await pending;
    });

    it('T1f merges a partially staged path without a duplicate row', async () => {
      statusPayload = [
        entry('p.txt', 'modified', true),
        entry('p.txt', 'modified', false),
      ];
      const el = await mounted();
      gateMutation();

      // Stage the unstaged half of p.txt.
      const pending = (el as any).handleStageFile(statusPayload[1], click());
      await el.updateComplete;

      expect(
        sectionPaths(el, 0).filter((p) => p === 'p.txt').length,
        'no duplicate row after merge',
      ).to.equal(1);

      mutationGate!.release();
      await pending;

      // Unstage the staged half of a new+modified pair: the retained entry
      // takes the flipped status and the path appears exactly once overall.
      statusPayload = [
        entry('q.txt', 'new', true),
        entry('q.txt', 'modified', false),
      ];
      const el2 = await mounted();
      gateMutation();
      const pending2 = (el2 as any).handleUnstageFile(statusPayload[0], click());
      await el2.updateComplete;

      const kept = ((el2 as any).unstagedFiles as StatusEntry[]).filter(
        (e) => e.path === 'q.txt',
      );
      expect(kept.length, 'retained entry only').to.equal(1);
      expect(kept[0].status, 'retained entry takes the flipped status').to.equal('untracked');

      mutationGate!.release();
      await pending2;
    });

    it('T1g inserts the flipped copy at its path-order position', async () => {
      statusPayload = [
        entry('b.txt', 'modified', true),
        entry('m.txt', 'modified', true),
        entry('a.txt', 'modified', false),
        entry('c.txt', 'modified', false),
      ];
      const el = await mounted();
      gateMutation();

      const aEntry = statusPayload[2];
      const pending = (el as any).handleStageFile(aEntry, click());
      await el.updateComplete;

      expect(
        sectionPaths(el, 0),
        'flip lands in path order, not appended',
      ).to.deep.equal(['a.txt', 'b.txt', 'm.txt']);

      // Server agrees with the guessed order: reconcile must not move anything.
      statusPayload = [
        entry('a.txt', 'modified', true),
        entry('b.txt', 'modified', true),
        entry('m.txt', 'modified', true),
        entry('c.txt', 'modified', false),
      ];
      mutationGate!.release();
      await pending;
      await el.updateComplete;

      expect(sectionPaths(el, 0), 'zero second-jump after reconcile').to.deep.equal([
        'a.txt',
        'b.txt',
        'm.txt',
      ]);
    });

    it('T1h mirrors the flip into the repository store and emits status-changed', async () => {
      repositoryStore.getState().addRepository({
        path: '/repo/a',
        name: 'a',
        isValid: true,
        isBare: false,
        headRef: 'main',
        state: 'clean',
        isShallow: false,
        isPartialClone: false,
        cloneFilter: null,
      } as Repository);
      statusPayload = [entry('a.txt', 'modified', false)];
      const el = await mounted();
      gateMutation();

      const events: Array<{ stagedCount: number; totalCount: number }> = [];
      el.addEventListener('status-changed', (e) =>
        events.push((e as CustomEvent).detail),
      );

      const pending = (el as any).handleStageFile(statusPayload[0], click());
      await el.updateComplete;

      const repo = repositoryStore
        .getState()
        .openRepositories.find((r) => r.repository.path === '/repo/a');
      expect(
        repo!.stagedFiles.some((f) => f.path === 'a.txt'),
        'store mirror updated before the IPC resolves',
      ).to.be.true;
      expect(events[0], 'status-changed emitted with the flipped counts').to.deep.equal({
        stagedCount: 1,
        totalCount: 1,
      });

      mutationGate!.release();
      await pending;
    });
  });
});