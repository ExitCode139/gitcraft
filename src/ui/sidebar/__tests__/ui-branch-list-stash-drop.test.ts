/**
 * P2b slice 4: ui-branch-list accepts stash drops (HEAD-only).
 *
 * A stash dragged from ui-stash-list carries { type: 'stash', data: Stash }
 * on drag-drop.service's 'application/json' channel. Only the HEAD branch row
 * accepts the drop (S4-R6: the apply acts on the current checkout — no branch
 * switch, so the stash-index renumbering trap of a checkout-first flow does
 * not exist); other rows stay in the native forbidden state. The drop
 * dispatches 'stash-apply-request' for the shell to relay to the stash panel's
 * applyStashFromDrag — the list itself runs NO git operation.
 *
 * The stash path mirrors the slice-1 commit path exactly (same handlers, same
 * highlight state, wire-first parse) and must not disturb the protected
 * branch→branch drag-merge flow.
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
type MockInvoke = (command: string, args?: unknown) => Promise<unknown>;

let cbId = 0;
let mockInvoke: MockInvoke = () => Promise.resolve(null);
const invokeCalls: Array<{ command: string; args?: unknown }> = [];

(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: unknown) => {
    invokeCalls.push({ command, args });
    return mockInvoke(command, args);
  },
  transformCallback: () => cbId++,
};

// ── Imports (after Tauri mock) ─────────────────────────────────────────────
import { expect, fixture, html } from '@open-wc/testing';
import type { UiBranchList } from '../ui-branch-list.ts';
import '../ui-branch-list.ts';
import { dragDropService } from '../../../services/drag-drop.service.ts';
import type { Commit, Stash } from '../../../types/git.types.ts';
import { tryAcquireRefOp, releaseRefOp } from '../../../utils/ref-lock.ts';

// ── Helpers ────────────────────────────────────────────────────────────────
const REPO_PATH = '/test/repo';

function makeBranch(name: string, isHead = false) {
  return {
    name,
    shorthand: name,
    isHead,
    isRemote: false,
    upstream: null,
    targetOid: 'abc123',
    isStale: false,
  };
}

function makeCommit(oid: string): Commit {
  return {
    oid,
    shortId: oid.slice(0, 7),
    message: `commit ${oid}`,
    summary: `commit ${oid}`,
    body: null,
    parentIds: [],
    timestamp: 1700000000,
    author: { name: 'Ada', email: 'ada@example.com', timestamp: 1700000000 },
    committer: { name: 'Ada', email: 'ada@example.com', timestamp: 1700000000 },
  };
}

function makeStash(index: number, oid: string): Stash {
  return { index, message: `WIP on main: ${oid}`, oid };
}

function defaultMockInvoke(command: string): Promise<unknown> {
  if (command === 'get_branches') return Promise.resolve([]);
  if (command === 'get_remotes') return Promise.resolve([]);
  if (command === 'get_hidden_branches') return Promise.resolve([]);
  if (command === 'get_branch_sort_mode') return Promise.resolve('name');
  return Promise.resolve(null);
}

async function createComponent(): Promise<UiBranchList> {
  mockInvoke = defaultMockInvoke;
  const el = await fixture<UiBranchList>(
    html`<ui-branch-list .repositoryPath=${REPO_PATH}></ui-branch-list>`
  );
  await el.updateComplete;
  return el;
}

/**
 * Minimal DragEvent stand-in (the slice-1 commit-drop file's pattern):
 * a controllable dataTransfer plus a preventDefault probe.
 */
function fakeDragEvent(payload?: unknown): {
  e: DragEvent;
  dt: { dropEffect: string; getData: (k: string) => string };
  probe: { prevented: boolean };
} {
  const store = new Map<string, string>();
  if (payload !== undefined) store.set('application/json', JSON.stringify(payload));
  const dt = {
    dropEffect: 'none',
    getData: (k: string) => store.get(k) ?? '',
    setData: (k: string, v: string) => void store.set(k, v),
  };
  const probe = { prevented: false };
  const e = {
    preventDefault: () => {
      probe.prevented = true;
    },
    dataTransfer: dt,
    altKey: false,
  } as unknown as DragEvent;
  return { e, dt, probe };
}

interface StashApplyRequestDetail {
  stash: Stash;
}

type Handler = (e: DragEvent, b: unknown) => void;
type AsyncHandler = (e: DragEvent, b: unknown) => Promise<void>;

// ── Tests ──────────────────────────────────────────────────────────────────
describe('ui-branch-list stash drop (P2b slice 4, HEAD-only)', () => {
  let el: UiBranchList;
  const head = makeBranch('main', true);
  const other = makeBranch('feature/other', false);

  beforeEach(async () => {
    invokeCalls.length = 0;
    dragDropService.endDrag();
    el = await createComponent();
  });

  afterEach(() => {
    dragDropService.endDrag();
  });

  it('HEAD branch row prevents default for a stash drag', async () => {
    const stash = makeStash(0, 'oid-stash');
    dragDropService.startDrag({ type: 'stash', data: stash });
    const { e, dt, probe } = fakeDragEvent({ type: 'stash', data: stash });

    (el as unknown as { handleDragOver: Handler }).handleDragOver(e, head);

    expect(probe.prevented, 'HEAD row accepts the stash drag').to.be.true;
    expect(dt.dropEffect, 'move cursor').to.equal('move');
    expect(
      (el as unknown as { cherryDropTarget: string | null }).cherryDropTarget,
      'highlight state armed on HEAD (shared with the commit path, S4-R2)',
    ).to.equal('main');
  });

  it('non-HEAD branch row does not prevent a stash drag', async () => {
    const stash = makeStash(1, 'oid-x');
    dragDropService.startDrag({ type: 'stash', data: stash });
    const { e, probe } = fakeDragEvent({ type: 'stash', data: stash });

    (el as unknown as { handleDragOver: Handler }).handleDragOver(e, other);

    expect(probe.prevented, 'non-HEAD row stays in the native forbidden state').to.be.false;
  });

  it('stash dragover on HEAD is a forbidden state while an operation runs', async () => {
    expect(tryAcquireRefOp(REPO_PATH), 'lock acquired for the simulated operation').to.be.true;
    try {
      const stash = makeStash(0, 'oid-busy');
      dragDropService.startDrag({ type: 'stash', data: stash });
      const { e, probe } = fakeDragEvent({ type: 'stash', data: stash });

      (el as unknown as { handleDragOver: Handler }).handleDragOver(e, head);

      expect(probe.prevented, 'no affirmative affordance while busy').to.be.false;
      expect(
        (el as unknown as { cherryDropTarget: string | null }).cherryDropTarget,
        'no highlight while busy',
      ).to.be.null;
    } finally {
      releaseRefOp(REPO_PATH);
    }
  });

  it('dropping a stash on HEAD emits stash-apply-request with the payload stash', async () => {
    const stash = makeStash(2, 'oid-drop');
    dragDropService.startDrag({ type: 'stash', data: stash });
    let detail: StashApplyRequestDetail | null = null;
    el.addEventListener('stash-apply-request', (e) => {
      detail = (e as CustomEvent<StashApplyRequestDetail>).detail;
    });

    const { e } = fakeDragEvent({ type: 'stash', data: stash });
    await (el as unknown as { handleDrop: AsyncHandler }).handleDrop(e, head);

    expect(detail, 'request dispatched').to.not.be.null;
    expect(detail!.stash.oid, 'carries the dragged stash').to.equal('oid-drop');
    expect(dragDropService.getCurrentDrag(), 'drag state cleared after drop').to.be.null;
    expect(
      (el as unknown as { cherryDropTarget: string | null }).cherryDropTarget,
      'highlight cleared after drop',
    ).to.be.null;
  });

  it('stash drop on a non-HEAD row emits nothing', async () => {
    const stash = makeStash(0, 'oid-nohead');
    dragDropService.startDrag({ type: 'stash', data: stash });
    let fired = 0;
    el.addEventListener('stash-apply-request', () => fired++);

    const { e } = fakeDragEvent({ type: 'stash', data: stash });
    await (el as unknown as { handleDrop: AsyncHandler }).handleDrop(e, other);

    expect(fired, 'no request on a non-HEAD row').to.equal(0);
    expect(dragDropService.getCurrentDrag(), 'drag state still cleared').to.be.null;
  });

  it('stash drop is refused while an operation is in progress', async () => {
    expect(tryAcquireRefOp(REPO_PATH), 'lock acquired for the simulated operation').to.be.true;
    try {
      const stash = makeStash(0, 'oid-busy-drop');
      dragDropService.startDrag({ type: 'stash', data: stash });
      let fired = 0;
      el.addEventListener('stash-apply-request', () => fired++);

      const { e } = fakeDragEvent({ type: 'stash', data: stash });
      await (el as unknown as { handleDrop: AsyncHandler }).handleDrop(e, head);

      expect(fired, 'no request while the ref-op lock is held').to.equal(0);
      expect(dragDropService.getCurrentDrag(), 'drag state still cleared').to.be.null;
    } finally {
      releaseRefOp(REPO_PATH);
    }
  });

  it('a commit wire item on HEAD keeps the cherry-pick path, never the stash one', async () => {
    const commit = makeCommit('oid-commit');
    dragDropService.startDrag({ type: 'commit', data: commit });
    let stashFired = 0;
    let cherryFired = 0;
    el.addEventListener('stash-apply-request', () => stashFired++);
    el.addEventListener('cherry-pick-request', () => cherryFired++);

    const { e } = fakeDragEvent({ type: 'commit', data: commit });
    await (el as unknown as { handleDrop: AsyncHandler }).handleDrop(e, head);

    expect(stashFired, 'the stash path never sees a commit').to.equal(0);
    expect(cherryFired, 'the commit path is untouched').to.equal(1);
  });

  it('a stash wire item without a service session still applies (wire-authoritative)', async () => {
    // The wire channel is authoritative at drop time (design §4): a service-only
    // session is the fallback, NOT the requirement. Arm no service state.
    const stash = makeStash(1, 'oid-wire-only');
    let detail: StashApplyRequestDetail | null = null;
    el.addEventListener('stash-apply-request', (e) => {
      detail = (e as CustomEvent<StashApplyRequestDetail>).detail;
    });

    const { e } = fakeDragEvent({ type: 'stash', data: stash });
    await (el as unknown as { handleDrop: AsyncHandler }).handleDrop(e, head);

    expect(detail, 'the wire item alone arms the stash path').to.not.be.null;
    expect(detail!.stash.oid).to.equal('oid-wire-only');
  });
});