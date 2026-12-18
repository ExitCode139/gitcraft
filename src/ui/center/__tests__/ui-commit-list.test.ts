/**
 * Tower commit list (Tower UI rewrite, Task 4).
 *
 * Replaces gn-graph-canvas's row surface with the prototype's DOM list
 * (docs/prototypes/2026-12-13-tower-replica.html `.cl-head`/`.commit-row`):
 * graph-dot column (hidden by default), subject with ref badges, author and
 * date columns. Pins ported from gn-graph-canvas.test.ts where they describe
 * behaviour the list keeps: load + refs, selection events, dblclick open,
 * refFilter reachability narrowing, search narrowing, repo-switch reset,
 * pagination, public API (selectCommit/hasLoadedCommit/getLoadedCommits/
 * getTagTips), dense row height and the empty state.
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
const invokeCalls: Array<{ command: string; args: Record<string, unknown> }> = [];
let mockResponses: Record<string, (args: Record<string, unknown>) => unknown> = {};

let cbId = 0;
(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: Record<string, unknown>) => {
    invokeCalls.push({ command, args: args ?? {} });
    const responder = mockResponses[command];
    if (responder) return Promise.resolve(responder(args ?? {}));
    return Promise.resolve(null);
  },
  transformCallback: () => cbId++,
};
(globalThis as Record<string, unknown>).__TAURI_EVENT_PLUGIN_INTERNALS__ = {
  convertCallback: () => 0,
  unregisterListener: () => {},
};

// ── Imports (after Tauri mock) ─────────────────────────────────────────────
import { expect, waitUntil } from '@open-wc/testing';
import type { UiCommitList } from '../ui-commit-list.ts';
import '../ui-commit-list.ts';
import type { Commit, RefInfo, RefsByCommit } from '../../../types/git.types.ts';
import { dragDropService } from '../../../services/drag-drop.service.ts';
import { tryAcquireRefOp, resetRefOpLocks } from '../../../utils/ref-lock.ts';

function mockCommit(index: number, parents: number[]): Commit {
  // parents: indices of the commits ONE GENERATION TOWARDS THE ROOTS, i.e.
  // the array runs tip-first: 0 is the newest, its parent is index+1.
  const oid = `oid${index}`;
  return {
    oid,
    shortId: oid.slice(0, 7),
    message: index === 0 ? 'Initial commit' : `Commit number ${index}`,
    summary: index === 0 ? 'Initial commit' : `Commit number ${index}`,
    body: null,
    parentIds: parents.map((p) => `oid${p}`),
    timestamp: 1700000000 + index * 3600,
    author: { name: 'Ada Lovelace', email: 'ada@example.com', timestamp: 1700000000 },
    committer: { name: 'Ada Lovelace', email: 'ada@example.com', timestamp: 1700000000 },
  };
}

/** A 5-commit chain: 4 ← 3 ← 2 ← 1 ← 0 (0 is the tip). */
function chain(): Commit[] {
  return [
    mockCommit(0, [1]),
    mockCommit(1, [2]),
    mockCommit(2, [3]),
    mockCommit(3, [4]),
    mockCommit(4, []),
  ];
}

function ref(name: string, shorthand: string, refType: RefInfo['refType'], isHead = false): RefInfo {
  return { name, shorthand, refType, isHead };
}

function historyArgs(args: Record<string, unknown>): { skip?: number; limit?: number } {
  return { skip: args.skip as number | undefined, limit: args.limit as number | undefined };
}

async function mountList(overrides: Partial<UiCommitList> = {}): Promise<UiCommitList> {
  const el = document.createElement('ui-commit-list') as UiCommitList;
  Object.assign(el, overrides);
  document.body.appendChild(el);
  await el.updateComplete;
  // Let the initial load settle.
  await waitUntil(
    () => el.getLoadedCommits().length > 0 || (el as unknown as { error: string | null }).error !== null,
    'commits to load',
  );
  await el.updateComplete;
  return el;
}

function rows(el: UiCommitList): HTMLElement[] {
  return Array.from(el.shadowRoot!.querySelectorAll('.commit-row'));
}

function events(el: UiCommitList, name: string): Array<Record<string, unknown>> {
  const seen: Array<Record<string, unknown>> = [];
  el.addEventListener(name, ((e: CustomEvent) => {
    seen.push((e.detail ?? {}) as Record<string, unknown>);
  }) as EventListener);
  return seen;
}

describe('ui-commit-list', () => {
  beforeEach(() => {
    invokeCalls.length = 0;
    mockResponses = {
      get_commit_history: () => chain(),
      get_refs_by_commit: () =>
        ({
          oid0: [ref('refs/heads/main', 'main', 'localBranch', true)],
          oid2: [ref('refs/tags/v1', 'v1', 'tag')],
        }) as RefsByCommit,
    };
    document.querySelectorAll('ui-commit-list').forEach((n) => n.remove());
  });

  afterEach(() => {
    document.querySelectorAll('ui-commit-list').forEach((n) => n.remove());
    // Drag-source tests arm the shared service; never let a stale drag leak
    // into the next test (or into the branch-list drop tests).
    dragDropService.endDrag();
  });

  it('loads the full all-refs history on mount and renders a row per commit', async () => {
    const el = await mountList({ repositoryPath: '/repo/demo' });

    const call = invokeCalls.find((c) => c.command === 'get_commit_history');
    expect(call, 'history is fetched').to.exist;
    expect(call!.args.path).to.equal('/repo/demo');
    expect(call!.args.allBranches, 'the full log of all refs').to.be.true;

    // Tower-density redesign: the rigid COMMIT/AUTHOR/DATE column header is
    // gone; each row carries a compact short-OID instead.
    expect(el.shadowRoot!.querySelector('.cl-head'), 'no column header').to.be.null;
    const list = rows(el);
    expect(list[0].querySelector('.c-oid'), 'compact short-oid in the row').to.exist;
    expect(list, 'one row per commit').to.have.lengthOf(5);
    expect(list[0].textContent).to.contain('Initial commit');
    expect(list[0].textContent).to.contain('Ada Lovelace');
    expect(list[0].querySelector('.c-date')?.textContent, 'a date cell').to.not.be.empty;
  });

  it('renders ref badges from get_refs_by_commit', async () => {
    const el = await mountList({ repositoryPath: '/repo/demo' });

    const head = rows(el)[0].querySelector('.ref-badge.head');
    expect(head, 'HEAD badge on the tip').to.exist;
    expect(head!.textContent).to.contain('main');
    const tag = rows(el)[2].querySelector('.ref-badge.tag');
    expect(tag, 'tag badge on its commit').to.exist;
    expect(tag!.textContent).to.contain('v1');
  });

  it('the graph-dot lane is always shown (Tower alignment)', async () => {
    const el = await mountList({ repositoryPath: '/repo/demo' });
    const cg = rows(el)[0].querySelector('.cg') as HTMLElement;
    expect(cg, 'graph column present').to.exist;
    // Tower shows its graph lane in the history list by default (the old
    // "hidden until graph mode" gate was dead CSS — graph-on was never set).
    expect(getComputedStyle(cg).display, 'lane visible in history list').to.equal('flex');
  });

  it('clicking a row selects it and dispatches commit-selected', async () => {
    const el = await mountList({ repositoryPath: '/repo/demo' });
    const seen = events(el, 'commit-selected');

    rows(el)[2].click();
    await el.updateComplete;

    expect(rows(el)[2].classList.contains('selected'), 'accent row').to.be.true;
    expect(seen, 'one selection').to.have.lengthOf(1);
    const detail = seen[0] as { commit: Commit; commits: Commit[]; refs: RefInfo[] };
    expect(detail.commit.oid).to.equal('oid2');
    expect(detail.commits).to.have.lengthOf(1);
    expect(detail.refs.map((r) => r.name)).to.deep.equal(['refs/tags/v1']);
  });

  it('double-clicking a row dispatches commit-open with the oid', async () => {
    const el = await mountList({ repositoryPath: '/repo/demo' });
    const seen = events(el, 'commit-open');

    rows(el)[1].dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));

    expect(seen, 'opened').to.deep.equal([{ oid: 'oid1' }]);
  });

  it('keyboard moves the selection and Escape clears it', async () => {
    const el = await mountList({ repositoryPath: '/repo/demo' });
    const list = el.shadowRoot!.querySelector('.view-body') as HTMLElement;
    const seen = events(el, 'commit-selected');

    list.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    await el.updateComplete;
    expect(rows(el)[0].classList.contains('selected'), 'first row').to.be.true;
    list.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true }));
    await el.updateComplete;
    expect(rows(el)[1].classList.contains('selected'), 'j moves down').to.be.true;
    list.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', bubbles: true }));
    await el.updateComplete;
    expect(rows(el)[0].classList.contains('selected'), 'k moves up').to.be.true;

    list.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await el.updateComplete;
    expect(rows(el).some((r) => r.classList.contains('selected')), 'cleared').to.be.false;
    const last = seen.at(-1) as { commit: Commit | null };
    expect(last.commit, 'clear announced').to.be.null;
  });

  it('Ctrl+C copies the selected commit sha', async () => {
    const el = await mountList({ repositoryPath: '/repo/demo' });
    const seen = events(el, 'copy-sha');
    let copied = '';
    const original = navigator.clipboard;
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: (t: string) => { copied = t; return Promise.resolve(); } },
      configurable: true,
    });

    rows(el)[1].click();
    await el.updateComplete;
    (el.shadowRoot!.querySelector('.view-body') as HTMLElement).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true }),
    );
    await new Promise((r) => setTimeout(r, 0));

    expect(copied, 'clipboard carries the short sha').to.equal('oid1');
    expect(seen.map((d) => d.sha)).to.deep.equal(['oid1']);
    Object.defineProperty(navigator, 'clipboard', { value: original, configurable: true });
  });

  it('refFilter narrows the list to the commits reachable from the tip', async () => {
    const commits = chain();
    mockResponses.get_commit_history = () => commits;
    const el = await mountList({
      repositoryPath: '/repo/demo',
      refFilter: { refType: 'tag', name: 'refs/tags/v1', oid: 'oid2' },
    });

    // oid2 ← oid3 ← oid4 (oid0/oid1 are oid2's DESCENDANTS, not reachable).
    expect(rows(el).map((r) => (r as HTMLElement).getAttribute('data-oid'))).to.deep.equal([
      'oid2',
      'oid3',
      'oid4',
    ]);

    el.refFilter = null;
    await el.updateComplete;
    expect(rows(el), 'clearing restores the full list').to.have.lengthOf(5);
  });

  it('searchFilter narrows rows by subject and author', async () => {
    mockResponses.get_commit_history = () => [
      { ...mockCommit(0, []), summary: 'fix the parser', author: { name: 'ada', email: 'a@b.c', timestamp: 0 }, committer: { name: 'ada', email: 'a@b.c', timestamp: 0 } } as Commit,
      { ...mockCommit(1, []), summary: 'refactor graph', author: { name: 'bob', email: 'b@b.c', timestamp: 0 }, committer: { name: 'bob', email: 'b@b.c', timestamp: 0 } } as Commit,
    ];
    const el = await mountList({
      repositoryPath: '/repo/demo',
      searchFilter: { query: 'fix', author: '', dateFrom: '', dateTo: '', filePath: '', branch: '' },
    });

    const subjects = rows(el).map((r) => r.querySelector('.c-subj')?.textContent ?? '');
    expect(rows(el), 'only the match').to.have.lengthOf(1);
    expect(subjects[0]).to.contain('fix the parser');

    el.searchFilter = null;
    await el.updateComplete;
    expect(rows(el), 'clearing restores').to.have.lengthOf(2);
  });

  it('switching repositories clears the list, selection and reloads', async () => {
    const el = await mountList({ repositoryPath: '/repo/a' });
    rows(el)[0].click();
    await el.updateComplete;
    expect(el.getLoadedCommits().length, 'loaded for repo a').to.be.greaterThan(0);

    invokeCalls.length = 0;
    el.repositoryPath = '/repo/b';
    await el.updateComplete;

    expect(rows(el), 'old rows gone while loading').to.have.lengthOf(0);
    expect(el.getLoadedCommits(), 'store cleared').to.have.lengthOf(0);
    await waitUntil(
      () => invokeCalls.some((c) => c.command === 'get_commit_history' && c.args.path === '/repo/b'),
      'the new repo is fetched',
    );
  });

  it('dense mode shortens the rows', async () => {
    const el = await mountList({ repositoryPath: '/repo/demo', dense: false });
    // Two-line Tower rows use a fixed height (via the --row-h custom property
    // on the sizer), not min-height — the windowed list needs exact rows.
    const standard = getComputedStyle(rows(el)[0]).height;
    expect(standard, 'standard row height').to.equal('40px');

    el.dense = true;
    await el.updateComplete;
    expect(getComputedStyle(rows(el)[0]).height, 'dense row height').to.equal('32px');
  });

  it('scrolling near the bottom loads and appends the next page', async () => {
    mockResponses.get_commit_history = (args) => {
      const { skip } = historyArgs(args);
      if (!skip) return Array.from({ length: 40 }, (_, i) => mockCommit(i, [i + 1]));
      return Array.from({ length: 20 }, (_, i) => mockCommit(40 + i, []));
    };
    mockResponses.get_commit_total = () => 60;
    const el = await mountList({ repositoryPath: '/repo/demo' });
    el.style.height = '300px';
    await el.updateComplete;

    const body = el.shadowRoot!.querySelector('.view-body') as HTMLElement;
    body.scrollTop = body.scrollHeight;
    body.dispatchEvent(new Event('scroll'));

    await waitUntil(
      () => invokeCalls.some((c) => c.command === 'get_commit_history' && (c.args.skip as number) > 0),
      'the next page is requested with a skip',
    );
    await waitUntil(() => el.getLoadedCommits().length === 60, 'rows appended');
    expect(rows(el).length, 'the window shows only part of them').to.be.lessThan(60);
  });

  it('selectCommit distinguishes unknown from loaded oids', async () => {
    const el = await mountList({ repositoryPath: '/repo/demo' });
    const seen = events(el, 'commit-selected');

    expect(el.selectCommit('nope'), 'unknown oid').to.be.false;
    expect(el.selectCommit('oid3'), 'loaded oid').to.be.true;
    await el.updateComplete;
    expect(rows(el)[3].classList.contains('selected'), 'row selected').to.be.true;
    expect(seen.length, 'announced once').to.be.greaterThan(0);
  });

  it('exposes the loaded commits, oids and tag tips for the shell mirrors', async () => {
    const el = await mountList({ repositoryPath: '/repo/demo' });

    expect(el.getLoadedCommits().length).to.equal(5);
    expect(el.hasLoadedCommit('oid0')).to.be.true;
    expect(el.hasLoadedCommit('oid9')).to.be.false;
    // Tag tips carry the DISPLAY name (shorthand), matching the row badges —
    // the palette labels them "Reveal tag v1 in graph".
    expect(el.getTagTips().map((t) => t.name)).to.deep.equal(['v1']);
    expect(el.getHeadOid()).to.equal('oid0');
  });

  it('an empty repository renders the empty state, not a blank list', async () => {
    mockResponses.get_commit_history = () => [];
    const el = document.createElement('ui-commit-list') as UiCommitList;
    el.repositoryPath = '/repo/empty';
    document.body.appendChild(el);
    await el.updateComplete;
    await waitUntil(() => (el as unknown as { hasCompletedLoad: boolean }).hasCompletedLoad, 'load to finish');
    await el.updateComplete;

    const empty = el.shadowRoot!.querySelector('.empty-note');
    expect(empty, 'empty state').to.exist;
    expect(empty!.textContent).to.contain('No commits');
  });

  it('graph-commits-changed fires after the initial load', async () => {
    const el = document.createElement('ui-commit-list') as UiCommitList;
    el.repositoryPath = '/repo/demo';
    document.body.appendChild(el);
    let fired = 0;
    el.addEventListener('graph-commits-changed', () => fired++);
    await waitUntil(() => fired > 0, 'the mirror event fires');
  });

  // ── P2b slice 1: drag source (commit → branch cherry-pick) ──────────────
  // Template-bound drag handlers, NOT makeDraggable: the list is virtualized
  // (rows re-render on scroll), so imperative listener binding would leak.

  it('commit rows carry draggable="true"', async () => {
    const el = await mountList({ repositoryPath: '/repo/demo' });
    expect(rows(el)[0].getAttribute('draggable'), 'row is draggable').to.equal('true');
  });

  it('dragstart writes the commit drag payload', async () => {
    const el = await mountList({ repositoryPath: '/repo/demo' });
    const row = rows(el)[0]; // oid0, the tip
    const dt = new DataTransfer();
    row.dispatchEvent(
      new DragEvent('dragstart', { dataTransfer: dt, bubbles: true, cancelable: true }),
    );

    const raw = dt.getData('application/json');
    expect(raw, 'payload written').to.not.be.empty;
    const item = JSON.parse(raw) as { type: string; data: { oid: string } };
    expect(item.type).to.equal('commit');
    expect(item.data.oid, 'carries the dragged commit').to.equal('oid0');
    expect(dragDropService.getCurrentDrag()?.type, 'service state armed').to.equal('commit');
  });

  it('dragend clears the drag service state', async () => {
    const el = await mountList({ repositoryPath: '/repo/demo' });
    // Arm the service directly so the assertion is about the row's dragend
    // handler itself (dragstart coverage lives in the test above).
    dragDropService.startDrag({ type: 'commit', data: { oid: 'oid0' } });
    expect(dragDropService.getCurrentDrag(), 'armed').to.not.be.null;
    rows(el)[0].dispatchEvent(new DragEvent('dragend', { bubbles: true }));
    expect(dragDropService.getCurrentDrag(), 'row dragend clears the state').to.be.null;
  });

  it('payload is written even under an active filter', async () => {
    mockResponses.get_commit_history = () => [
      { ...mockCommit(0, [1]), summary: 'fix the parser' } as Commit,
      { ...mockCommit(1, []), summary: 'refactor graph' } as Commit,
    ];
    const el = await mountList({
      repositoryPath: '/repo/demo',
      searchFilter: { query: 'fix', author: '', dateFrom: '', dateTo: '', filePath: '', branch: '' },
    });
    expect(rows(el), 'filtered to one row').to.have.lengthOf(1);
    const dt = new DataTransfer();
    rows(el)[0].dispatchEvent(
      new DragEvent('dragstart', { dataTransfer: dt, bubbles: true, cancelable: true }),
    );
    const item = JSON.parse(dt.getData('application/json')) as {
      type: string;
      data: { oid: string };
    };
    expect(item.data.oid, 'the visible row drags').to.equal('oid0');
  });

  // ── P2b slice 2: reorder drop targets + insertion indicator + guards ──────
  // Same-component cross-row drag: dragstart arms `draggedOid`; dragover runs
  // computeReorder and shows an insertion indicator; the Q4 guards forbid
  // filter / incomplete / busy / merge / root / off-HEAD drops. Execution
  // (the reorder_commits call) lands in Task 3 — drop is a placeholder here.
  describe('commit reorder drop targets (P2b slice 2)', () => {
    afterEach(() => {
      // The busy-guard test claims the shared ref-op lock; never leak it.
      resetRefOpLocks();
    });

    function armDrag(el: UiCommitList, sourceIndex: number): DataTransfer {
      const dt = new DataTransfer();
      rows(el)[sourceIndex].dispatchEvent(
        new DragEvent('dragstart', { dataTransfer: dt, bubbles: true, cancelable: true }),
      );
      return dt;
    }

    /** Drag over `targetIndex`, aiming at the top or bottom half of the row. */
    function dragOver(
      el: UiCommitList,
      targetIndex: number,
      half: 'top' | 'bottom',
      dt: DataTransfer,
    ): DragEvent {
      const row = rows(el)[targetIndex];
      const rect = row.getBoundingClientRect();
      const e = new DragEvent('dragover', {
        dataTransfer: dt,
        bubbles: true,
        cancelable: true,
        clientY: half === 'top' ? rect.top + 2 : rect.bottom - 2,
      });
      row.dispatchEvent(e);
      return e;
    }

    function hasIndicator(row: HTMLElement): boolean {
      return (
        row.classList.contains('reorder-above') || row.classList.contains('reorder-below')
      );
    }

    it('dragover the upper half shows the above indicator and accepts the drop', async () => {
      const el = await mountList({ repositoryPath: '/repo/demo' });
      const dt = armDrag(el, 1); // drag oid1 …
      const e = dragOver(el, 0, 'top', dt); // … above oid0 (the tip)
      expect(e.defaultPrevented, 'the drop is accepted').to.be.true;
      await el.updateComplete;
      const target = rows(el)[0];
      expect(target.classList.contains('reorder-above'), 'above indicator').to.be.true;
      expect(target.classList.contains('reorder-below'), 'not below').to.be.false;
    });

    it('dragover the lower half shows the below indicator', async () => {
      const el = await mountList({ repositoryPath: '/repo/demo' });
      const dt = armDrag(el, 2); // drag oid2 …
      const e = dragOver(el, 3, 'bottom', dt); // … below oid3
      expect(e.defaultPrevented, 'accepted').to.be.true;
      await el.updateComplete;
      const target = rows(el)[3];
      expect(target.classList.contains('reorder-below'), 'below indicator').to.be.true;
      expect(target.classList.contains('reorder-above'), 'not above').to.be.false;
    });

    it('the dragged row itself shows no indicator', async () => {
      const el = await mountList({ repositoryPath: '/repo/demo' });
      const dt = armDrag(el, 1);
      const e = dragOver(el, 1, 'top', dt); // self
      expect(e.defaultPrevented, 'a self drop is not accepted').to.be.false;
      await el.updateComplete;
      expect(hasIndicator(rows(el)[1]), 'no indicator on the source row').to.be.false;
    });

    it('an active filter forbids the drop and hints once', async () => {
      mockResponses.get_commit_history = () => [
        { ...mockCommit(0, [1]), summary: 'fix the parser' },
        { ...mockCommit(1, []), summary: 'fix the renderer' },
      ];
      const el = await mountList({
        repositoryPath: '/repo/demo',
        searchFilter: {
          query: 'fix',
          author: '',
          dateFrom: '',
          dateTo: '',
          filePath: '',
          branch: '',
        },
      });
      const notices = events(el, 'graph-notice');
      const dt = armDrag(el, 0);
      const e = dragOver(el, 1, 'top', dt);
      expect(e.defaultPrevented, 'forbidden under the filter').to.be.false;
      expect(notices, 'one hint').to.have.lengthOf(1);
      expect(notices[0].message as string, 'points at the filter').to.contain('filter');
      dragOver(el, 1, 'top', dt);
      expect(notices, 'the hint is throttled per drag session').to.have.lengthOf(1);
    });

    it('an incomplete history forbids the drop', async () => {
      mockResponses.get_commit_total = () => 50; // more than the 5 loaded
      const el = await mountList({ repositoryPath: '/repo/demo' });
      const notices = events(el, 'graph-notice');
      const dt = armDrag(el, 1);
      const e = dragOver(el, 0, 'top', dt);
      expect(e.defaultPrevented, 'forbidden while the history is incomplete').to.be.false;
      expect(notices, 'one hint').to.have.lengthOf(1);
      expect(notices[0].message as string, 'points at the full load').to.contain('full history');
    });

    it('an operation in progress forbids silently', async () => {
      const el = await mountList({ repositoryPath: '/repo/demo' });
      expect(tryAcquireRefOp('/repo/demo'), 'the lock is claimed').to.be.true;
      const notices = events(el, 'graph-notice');
      const dt = armDrag(el, 1);
      const e = dragOver(el, 0, 'top', dt);
      expect(e.defaultPrevented, 'forbidden while an operation runs').to.be.false;
      expect(notices, 'silent — the slice-1 busy pattern').to.have.lengthOf(0);
      await el.updateComplete;
      expect(hasIndicator(rows(el)[0]), 'no indicator').to.be.false;
    });

    it('a merge in the replayed range forbids and points at interactive rebase', async () => {
      mockResponses.get_commit_history = () => [
        { ...mockCommit(0, [1]) },
        { ...mockCommit(1, [2]) },
        { ...mockCommit(2, []), parentIds: ['oid3', 'oidX'] }, // the merge
        { ...mockCommit(3, [4]) },
        { ...mockCommit(4, []) },
      ];
      const el = await mountList({ repositoryPath: '/repo/demo' });
      const notices = events(el, 'graph-notice');
      const dt = armDrag(el, 0); // drag the tip …
      const e = dragOver(el, 4, 'top', dt); // … above the root
      expect(e.defaultPrevented, 'forbidden with a merge in range').to.be.false;
      expect(notices, 'one hint').to.have.lengthOf(1);
      expect(
        notices[0].message as string,
        'the Q2 hint names interactive rebase',
      ).to.contain('interactive rebase');
    });

    it('a no-op slot shows no indicator', async () => {
      const el = await mountList({ repositoryPath: '/repo/demo' });
      const notices = events(el, 'graph-notice');
      const dt = armDrag(el, 0); // drag the tip …
      const e = dragOver(el, 1, 'top', dt); // … above oid1 — its current slot
      expect(e.defaultPrevented, 'a no-op is not accepted (R9)').to.be.false;
      expect(notices, 'silent').to.have.lengthOf(0);
      await el.updateComplete;
      expect(hasIndicator(rows(el)[1]), 'no indicator').to.be.false;
    });

    it('dragend clears the indicator and the drag state', async () => {
      const el = await mountList({ repositoryPath: '/repo/demo' });
      const dt = armDrag(el, 1);
      dragOver(el, 0, 'top', dt); // light the indicator on oid0
      await el.updateComplete;
      expect(rows(el)[0].classList.contains('reorder-above'), 'indicator shown').to.be.true;
      rows(el)[1].dispatchEvent(new DragEvent('dragend', { bubbles: true }));
      await el.updateComplete;
      expect(rows(el)[0].classList.contains('reorder-above'), 'indicator cleared').to.be.false;
    });

    it('a side-tip commit outside the HEAD history is not a valid target', async () => {
      mockResponses.get_commit_history = () => [
        { ...mockCommit(0, [1]) }, // tip, HEAD
        { ...mockCommit(1, [2]) },
        { ...mockCommit(2, [3]) },
        { ...mockCommit(3, []) }, // main root
        { ...mockCommit(4, []), parentIds: ['oid2'] }, // diverged side tip
      ];
      const el = await mountList({ repositoryPath: '/repo/demo' });
      const notices = events(el, 'graph-notice');
      const dt = armDrag(el, 0);
      const e = dragOver(el, 4, 'top', dt); // target the side tip
      expect(e.defaultPrevented, 'off-HEAD is not a valid target').to.be.false;
      expect(notices, 'one hint').to.have.lengthOf(1);
      expect(
        notices[0].message as string,
        'names the current-branch constraint',
      ).to.contain('current branch');
    });
  });

  // ── P2b slice 2: reorder execution (drop → reorder_commits → feedback) ────
  // The drop handler runs the operation directly (the repo's dominant pattern:
  // claim the ref-op lock, call the service, toast via graph-notice, dispatch
  // reorder-complete for the shell's canonical refresh). Feedback channels:
  // success/conflict/invoke-error all surface as graph-notice; the busy
  // refusal rides tryAcquireRefOpOrWarn's standard warning toast.
  describe('reorder execution (P2b slice 2)', () => {
    afterEach(() => {
      resetRefOpLocks();
    });

    /** A 3-commit linear history: oid0 (tip, HEAD) ← oid1 ← oid2 (root). */
    async function mountReorderable(): Promise<UiCommitList> {
      mockResponses.get_commit_history = () => [
        mockCommit(0, [1]),
        mockCommit(1, [2]),
        mockCommit(2, []),
      ];
      mockResponses.get_refs_by_commit = () =>
        ({ oid0: [ref('refs/heads/main', 'main', 'localBranch', true)] }) as RefsByCommit;
      return mountList({ repositoryPath: '/repo/demo' });
    }

    function startDrag(el: UiCommitList, sourceIndex: number): DataTransfer {
      const dt = new DataTransfer();
      rows(el)[sourceIndex].dispatchEvent(
        new DragEvent('dragstart', { dataTransfer: dt, bubbles: true, cancelable: true }),
      );
      return dt;
    }

    function dropOn(el: UiCommitList, targetIndex: number, half: 'top' | 'bottom', dt: DataTransfer): void {
      const row = rows(el)[targetIndex];
      const rect = row.getBoundingClientRect();
      row.dispatchEvent(
        new DragEvent('drop', {
          dataTransfer: dt,
          bubbles: true,
          cancelable: true,
          clientY: half === 'top' ? rect.top + 2 : rect.bottom - 2,
        }),
      );
    }

    it('drop executes reorder_commits with the base and the oldest-to-newest order', async () => {
      const el = await mountReorderable();
      mockResponses.reorder_commits = () => ({
        success: true,
        newTip: 'oid1',
        reorderedCount: 2,
        hasConflicts: false,
      });
      const dt = startDrag(el, 1); // drag oid1 …
      dropOn(el, 0, 'top', dt); // … above oid0
      await waitUntil(
        () => invokeCalls.some((c) => c.command === 'reorder_commits'),
        'the reorder ran',
      );
      const call = invokeCalls.find((c) => c.command === 'reorder_commits')!;
      expect(call.args.path).to.equal('/repo/demo');
      // oid1's parent (oid2) is the exclusive base; the segment above it is
      // oid0 then oid1, oldest→newest.
      expect(call.args.baseCommit).to.equal('oid2');
      expect(call.args.commitOrder).to.deep.equal(['oid0', 'oid1']);
    });

    it('success toasts and dispatches reorder-complete', async () => {
      const el = await mountReorderable();
      mockResponses.reorder_commits = () => ({
        success: true,
        newTip: 'new-tip',
        reorderedCount: 2,
        hasConflicts: false,
      });
      const notices = events(el, 'graph-notice');
      const completed = events(el, 'reorder-complete');
      const dt = startDrag(el, 1);
      dropOn(el, 0, 'top', dt);
      await waitUntil(() => completed.length > 0, 'reorder-complete dispatched');
      expect(notices, 'a success notice').to.have.lengthOf(1);
      expect(notices[0].type).to.equal('success');
      expect(notices[0].message as string, 'names the reorder').to.contain('Reordered');
      expect(completed[0].repositoryPath).to.equal('/repo/demo');
    });

    it('conflict toasts error and still dispatches for refetch', async () => {
      const el = await mountReorderable();
      // The backend's conflict return: invoke succeeds, the inner ReorderResult
      // reports success:false + hasConflicts (HEAD restored, ref unmoved).
      mockResponses.reorder_commits = () => ({
        success: false,
        newTip: 'oid0',
        reorderedCount: 0,
        hasConflicts: true,
      });
      const notices = events(el, 'graph-notice');
      const completed = events(el, 'reorder-complete');
      const dt = startDrag(el, 1);
      dropOn(el, 0, 'top', dt);
      await waitUntil(() => completed.length > 0, 'still dispatched for refetch');
      expect(notices, 'an error notice').to.have.lengthOf(1);
      expect(notices[0].type).to.equal('error');
      expect(notices[0].message as string, 'names the conflict').to.contain('conflict');
    });

    it('invoke-level error toasts the backend message and does not refetch', async () => {
      const el = await mountReorderable();
      // A guard refusal (dirty tree, mid-operation) rejects the invoke.
      mockResponses.reorder_commits = () =>
        Promise.reject({
          code: 'OPERATION_FAILED',
          message: 'Working directory has uncommitted changes.',
        });
      const notices = events(el, 'graph-notice');
      const completed = events(el, 'reorder-complete');
      const dt = startDrag(el, 1);
      dropOn(el, 0, 'top', dt);
      await waitUntil(() => notices.length > 0, 'an error notice');
      expect(notices[0].type).to.equal('error');
      expect(notices[0].message as string).to.contain('Working directory has uncommitted changes.');
      expect(completed, 'a pre-mutation guard changed nothing — no refetch').to.have.lengthOf(0);
    });

    it('lock held at drop refuses with no command and cleans up', async () => {
      const el = await mountReorderable();
      mockResponses.reorder_commits = () => ({
        success: true,
        newTip: 'x',
        reorderedCount: 2,
        hasConflicts: false,
      });
      expect(tryAcquireRefOp('/repo/demo'), 'the lock is claimed elsewhere').to.be.true;
      const dt = startDrag(el, 1);
      dropOn(el, 0, 'top', dt);
      await el.updateComplete;
      await Promise.resolve();
      expect(
        invokeCalls.some((c) => c.command === 'reorder_commits'),
        'the refused drop ran no command',
      ).to.be.false;
      expect(dragDropService.getCurrentDrag(), 'the drag session ended').to.be.null;
      await el.updateComplete;
      expect(
        rows(el).some((r) => r.classList.contains('reorder-above') || r.classList.contains('reorder-below')),
        'no indicator lingers',
      ).to.be.false;
    });

    it('drag state is fully cleared after a successful drop', async () => {
      const el = await mountReorderable();
      mockResponses.reorder_commits = () => ({
        success: true,
        newTip: 'new',
        reorderedCount: 2,
        hasConflicts: false,
      });
      const completed = events(el, 'reorder-complete');
      const dt = startDrag(el, 1);
      dropOn(el, 0, 'top', dt);
      await waitUntil(() => completed.length > 0, 'the reorder completed');
      expect(dragDropService.getCurrentDrag(), 'the drag session ended').to.be.null;
      await el.updateComplete;
      expect(
        rows(el).some((r) => r.classList.contains('reorder-above') || r.classList.contains('reorder-below')),
        'no indicator lingers',
      ).to.be.false;
    });
  });
});
