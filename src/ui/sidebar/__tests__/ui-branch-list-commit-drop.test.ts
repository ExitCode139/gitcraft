/**
 * P2b slice 1: ui-branch-list accepts commit drops (HEAD-only).
 *
 * A commit dragged from ui-commit-list carries { type: 'commit', data: Commit }
 * on drag-drop.service's 'application/json' channel. Only the HEAD branch row
 * accepts the drop (Q1 ruling: backend cherry_pick acts on the current checkout,
 * no branch parameter, no Rust changes); other rows stay in the native
 * forbidden state (no preventDefault → the browser's no-drop cursor). The drop
 * dispatches 'cherry-pick-request' for the shell to open the cherry-pick
 * dialog — the list itself runs NO git operation for a commit drop.
 *
 * Also pins the protected-consumer contract: the branch→branch drag-merge
 * path (activeDragBranch via the service fallback) must not change.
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
import type { Commit } from '../../../types/git.types.ts';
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
 * Minimal DragEvent stand-in (the drop-conflict file's pattern, extended):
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

interface CherryPickRequestDetail {
  commit: Commit;
}

type Handler = (e: DragEvent, b: unknown) => void;
type AsyncHandler = (e: DragEvent, b: unknown) => Promise<void>;

// ── Tests ──────────────────────────────────────────────────────────────────
describe('ui-branch-list commit drop (P2b slice 1, HEAD-only)', () => {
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

  it('HEAD branch row prevents default for a commit drag', async () => {
    const commit = makeCommit('oid-head');
    dragDropService.startDrag({ type: 'commit', data: commit });
    const { e, dt, probe } = fakeDragEvent({ type: 'commit', data: commit });

    (el as unknown as { handleDragOver: Handler }).handleDragOver(e, head);

    expect(probe.prevented, 'HEAD row accepts the commit drag').to.be.true;
    expect(dt.dropEffect, 'move cursor').to.equal('move');
    expect(
      (el as unknown as { cherryDropTarget: string | null }).cherryDropTarget,
      'highlight state armed on HEAD',
    ).to.equal('main');
  });

  it('non-HEAD branch row does not prevent a commit drag', async () => {
    const commit = makeCommit('oid-x');
    dragDropService.startDrag({ type: 'commit', data: commit });
    const { e, probe } = fakeDragEvent({ type: 'commit', data: commit });

    (el as unknown as { handleDragOver: Handler }).handleDragOver(e, other);

    expect(probe.prevented, 'non-HEAD row stays in the native forbidden state').to.be.false;
  });

  it('dropping a commit on HEAD emits cherry-pick-request with the payload commit', async () => {
    const commit = makeCommit('oid-drop');
    dragDropService.startDrag({ type: 'commit', data: commit });
    let detail: CherryPickRequestDetail | null = null;
    el.addEventListener('cherry-pick-request', (e) => {
      detail = (e as CustomEvent<CherryPickRequestDetail>).detail;
    });

    const { e } = fakeDragEvent({ type: 'commit', data: commit });
    await (el as unknown as { handleDrop: AsyncHandler }).handleDrop(e, head);

    expect(detail, 'request dispatched').to.not.be.null;
    expect(detail!.commit.oid, 'carries the dragged commit').to.equal('oid-drop');
    expect(dragDropService.getCurrentDrag(), 'drag state cleared after drop').to.be.null;
  });

  it('commit drop is refused while an operation is in progress', async () => {
    expect(tryAcquireRefOp(REPO_PATH), 'lock acquired for the simulated operation').to.be.true;
    try {
      const commit = makeCommit('oid-busy');
      dragDropService.startDrag({ type: 'commit', data: commit });
      let fired = 0;
      el.addEventListener('cherry-pick-request', () => fired++);

      const { e } = fakeDragEvent({ type: 'commit', data: commit });
      await (el as unknown as { handleDrop: AsyncHandler }).handleDrop(e, head);

      expect(fired, 'no request while the ref-op lock is held').to.equal(0);
      expect(dragDropService.getCurrentDrag(), 'drag state still cleared').to.be.null;
    } finally {
      releaseRefOp(REPO_PATH);
    }
  });

  it('commit dragover/dragenter on the HEAD row is a forbidden state while an operation runs', async () => {
    // Slice-1 review (Important #1): spec §5 slice 1 says "操作进行中……落点
    // 禁止态" — during an operation the HEAD row must NOT show an affirmative
    // affordance (move cursor / highlight / "Cherry-pick" indicator), because
    // handleDrop then refuses silently: a promise followed by nothing. The
    // native no-drop cursor IS the forbidden state (same mechanism as the
    // non-HEAD rows).
    expect(tryAcquireRefOp(REPO_PATH), 'lock acquired for the simulated operation').to.be.true;
    try {
      const commit = makeCommit('oid-busy-afford');
      dragDropService.startDrag({ type: 'commit', data: commit });
      const state = el as unknown as {
        handleDragOver: Handler;
        handleDragEnter: Handler;
        cherryDropTarget: string | null;
      };

      const over = fakeDragEvent({ type: 'commit', data: commit });
      state.handleDragOver(over.e, head);
      expect(over.probe.prevented, 'dragover: no affirmative affordance while busy').to.be.false;
      expect(state.cherryDropTarget, 'dragover: no highlight while busy').to.be.null;

      const enter = fakeDragEvent({ type: 'commit', data: commit });
      state.handleDragEnter(enter.e, head);
      expect(enter.probe.prevented, 'dragenter: no affirmative affordance while busy').to.be.false;
      expect(state.cherryDropTarget, 'dragenter: no highlight while busy').to.be.null;
    } finally {
      releaseRefOp(REPO_PATH);
    }
  });

  it('drop reads the commit from the dataTransfer wire channel (design §4 authoritative)', async () => {
    // Slice-1 review (Minor #2): design §4 (L68) rules the dataTransfer wire
    // channel authoritative at drop time — "服务状态仅作 affordance 判定".
    // Here the wire carries the commit while the SERVICE is not armed (a drag
    // source that skipped startDrag): the drop must still act on the wire.
    const wireCommit = makeCommit('oid-wire');
    let detail: CherryPickRequestDetail | null = null;
    el.addEventListener('cherry-pick-request', (e) => {
      detail = (e as CustomEvent<CherryPickRequestDetail>).detail;
    });
    // Service deliberately NOT armed: getCurrentDrag() is null.
    const { e } = fakeDragEvent({ type: 'commit', data: wireCommit });
    await (el as unknown as { handleDrop: AsyncHandler }).handleDrop(e, head);

    expect(detail, 'drop acted on the wire payload').to.not.be.null;
    expect(detail!.commit.oid, 'with the commit the wire carried').to.equal('oid-wire');
    expect(dragDropService.getCurrentDrag(), 'drag state cleared').to.be.null;
  });

  it('drop falls back to the service state when the wire channel is empty', async () => {
    // The fallback keeps a service-only session working (the pattern the
    // protected branch path relies on for cross-instance drags).
    const commit = makeCommit('oid-service-only');
    dragDropService.startDrag({ type: 'commit', data: commit });
    let detail: CherryPickRequestDetail | null = null;
    el.addEventListener('cherry-pick-request', (e) => {
      detail = (e as CustomEvent<CherryPickRequestDetail>).detail;
    });

    const { e } = fakeDragEvent(); // no payload on the wire
    await (el as unknown as { handleDrop: AsyncHandler }).handleDrop(e, head);

    expect(detail, 'fallback to service state').to.not.be.null;
    expect(detail!.commit.oid, 'with the commit the service carried').to.equal('oid-service-only');
  });

  it('branch-to-branch drag-merge path is unchanged (protected consumer)', async () => {
    // The service-carried branch drag (the cross-instance fallback the branch
    // list relies on): dragover on a non-HEAD row still prevents default and
    // arms the merge action. Full merge execution is covered by the existing
    // drop-conflict / guards files; this pins the contract slice 1 must not
    // disturb.
    const source = makeBranch('feature/source', false);
    dragDropService.startDrag({ type: 'branch', data: source });
    const { e, probe } = fakeDragEvent({ type: 'branch', data: source });

    const handler = el as unknown as {
      handleDragOver: Handler;
      dropAction: string | null;
    };
    handler.handleDragOver(e, other);

    expect(probe.prevented, 'branch drag still accepted on a non-HEAD row').to.be.true;
    expect(handler.dropAction, 'merge armed (no alt)').to.equal('merge');
  });
});