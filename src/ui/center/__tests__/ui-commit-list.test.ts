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
});
