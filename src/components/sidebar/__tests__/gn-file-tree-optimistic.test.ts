/**
 * S5c (P1-5): optimistic stage/unstage in the Working Copy tree.
 *
 * Same contract as the right panel (gn-file-status-optimistic.test.ts) but
 * against the tree's FLAT entries array: right-click Stage/Unstage must move
 * the row into its target group on the same frame, the IPC ships in parallel,
 * and the reconcile load() either confirms or rolls the flip back.
 *
 * The tree has no store mirror, no dirty generations and no status-changed —
 * spec D6: nothing consumes those here, so optimisticallyFlip touches only
 * `entries`.
 */

type MockInvoke = (command: string, args?: unknown) => Promise<unknown>;

let invokeHistory: Array<{ command: string; args?: unknown }> = [];
let mockInvoke: MockInvoke = () => Promise.resolve(null);
let statusPayload: unknown[] = [];
let mutationGate: { promise: Promise<unknown>; release: () => void } | null = null;
let failMutation = false;

(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: unknown) => {
    invokeHistory.push({ command, args });
    return mockInvoke(command, args);
  },
  transformCallback: () => 1,
};

import { expect, fixture, html } from '@open-wc/testing';
import '../gn-file-tree.ts';
import type { GnFileTree } from '../gn-file-tree.ts';
import type { StatusEntry } from '../../../types/git.types.ts';
import { dispatchForTests } from '../../../services/watcher.service.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */

const REPO = '/test/repo';

function fixtureEntries(): StatusEntry[] {
  return [
    { path: 'src/s.ts', status: 'modified', isStaged: true, isConflicted: false },
    { path: 'src/u.ts', status: 'modified', isStaged: false, isConflicted: false },
    { path: 'docs/n.md', status: 'new', isStaged: true, isConflicted: false },
    { path: 'docs/r.txt', status: 'renamed', isStaged: true, isConflicted: false },
    { path: 'src/c.ts', status: 'conflicted', isStaged: false, isConflicted: true },
  ];
}

function setupDefaultMocks(): void {
  mockInvoke = async (command: string) => {
    switch (command) {
      case 'get_status':
        return statusPayload;
      case 'stage_files':
      case 'unstage_files':
        if (failMutation) return Promise.reject({ code: 'X', message: 'boom' });
        if (mutationGate) return mutationGate.promise.then(() => null);
        return null;
      case 'plugin:dialog|message':
        return 'Ok';
      default:
        return null;
    }
  };
}

async function renderTree(): Promise<GnFileTree> {
  const el = await fixture<GnFileTree>(
    html`<gn-file-tree .repositoryPath=${REPO}></gn-file-tree>`
  );
  await el.updateComplete;
  // connectedCallback fires its own load(); let it land so no load races the
  // gesture below.
  await new Promise((r) => setTimeout(r, 50));
  await el.updateComplete;
  return el;
}

function groupOf(el: GnFileTree, headerText: string): Element | null {
  const headers = Array.from(
    el.shadowRoot!.querySelectorAll('.group-header')
  ) as HTMLElement[];
  const header = headers.find((h) =>
    h.textContent!.trim().startsWith(headerText)
  );
  return header?.parentElement ?? null;
}

/** Right-click a row by path fragment, then click its Stage/Unstage item. */
async function menuAction(
  el: GnFileTree,
  pathFragment: string,
  action: 'Stage' | 'Unstage',
): Promise<void> {
  const row = Array.from(el.shadowRoot!.querySelectorAll('.file-row')).find(
    (f) => f.textContent!.includes(pathFragment)
  ) as HTMLElement;
  expect(row, `row for ${pathFragment} rendered`).to.exist;
  row.dispatchEvent(
    new MouseEvent('contextmenu', { bubbles: true, composed: true })
  );
  await el.updateComplete;
  const item = Array.from(
    el.shadowRoot!.querySelectorAll('.context-menu-item')
  ).find((m) => m.textContent!.includes(action)) as HTMLElement;
  expect(item, `${action} menu item`).to.exist;
  item.click();
  await el.updateComplete;
}

function gateMutation(): void {
  let release!: () => void;
  mutationGate = {
    promise: new Promise<void>((r) => {
      release = r;
    }),
    release: () => release(),
  };
}

function statusCalls(): number {
  return invokeHistory.filter((h) => h.command === 'get_status').length;
}

function mutationCalls(command: string): Array<{ args?: unknown }> {
  return invokeHistory.filter((h) => h.command === command);
}

describe('gn-file-tree optimistic stage/unstage', () => {
  beforeEach(() => {
    invokeHistory = [];
    statusPayload = fixtureEntries();
    mutationGate = null;
    failMutation = false;
    setupDefaultMocks();
  });

  afterEach(() => {
    window.dispatchEvent(new CustomEvent('repository-refresh', { detail: {} }));
  });

  it('T3a flips a tree row into the Staged group before the IPC resolves', async () => {
    const el = await renderTree();
    invokeHistory = [];
    gateMutation();

    await menuAction(el, 'u.ts', 'Stage');

    const staged = groupOf(el, 'Staged');
    const changes = groupOf(el, 'Changes');
    expect(staged!.textContent, 'row moved to Staged immediately').to.contain('u.ts');
    expect(changes!.textContent, 'row gone from Changes immediately').to.not.contain('u.ts');
    expect(
      staged!.querySelector('.status-letter.staged'),
      'badge shows the staged letter',
    ).to.exist;

    mutationGate!.release();
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;

    expect(statusCalls(), 'reconcile load() ran').to.be.at.least(1);
  });

  it('T3b unstages a new file back to untracked', async () => {
    const el = await renderTree();
    invokeHistory = [];
    gateMutation();

    await menuAction(el, 'n.md', 'Unstage');

    const untracked = groupOf(el, 'Untracked');
    expect(untracked!.textContent, 'row moved to Untracked immediately').to.contain('n.md');
    const flipped = ((el as any).entries as StatusEntry[]).find(
      (e) => e.path === 'docs/n.md'
    );
    expect(flipped!.status, 'new remaps back to untracked').to.equal('untracked');
    expect(flipped!.isStaged, 'isStaged flipped').to.be.false;

    mutationGate!.release();
    await new Promise((r) => setTimeout(r, 50));
  });

  it('T3c skips renamed and conflicted entries', async () => {
    const el = await renderTree();
    invokeHistory = [];
    gateMutation();

    // renamed: no flip, but the IPC and the reconcile still run.
    await menuAction(el, 'r.txt', 'Unstage');
    const staged = groupOf(el, 'Staged');
    expect(staged!.textContent, 'renamed row stayed in Staged').to.contain('r.txt');
    expect(
      (mutationCalls('unstage_files')[0].args as { paths: string[] }).paths,
      'IPC still carries the rename',
    ).to.deep.equal(['docs/r.txt']);

    mutationGate!.release();
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;
    expect(statusCalls(), 'reconcile ran for the slow path').to.be.at.least(1);

    // conflicted: redirect to the merge editor — no IPC, no flip.
    invokeHistory = [];
    const redirects: string[] = [];
    el.addEventListener('open-conflict-dialog', (e) =>
      redirects.push((e as CustomEvent).detail.filePath)
    );
    await menuAction(el, 'c.ts', 'Stage');

    expect(redirects, 'conflicted file routed to the merge editor').to.deep.equal([
      'src/c.ts',
    ]);
    expect(mutationCalls('stage_files').length, 'no IPC for the conflicted file').to.equal(0);
    expect(
      groupOf(el, 'Changes')!.textContent,
      'row stayed in Changes',
    ).to.contain('c.ts');
  });

  it('T3d failure rolls back the flip', async () => {
    const el = await renderTree();
    invokeHistory = [];
    failMutation = true;

    await menuAction(el, 'u.ts', 'Stage');
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;

    expect(statusCalls(), 'rollback load() fired').to.be.at.least(1);
    const changes = groupOf(el, 'Changes');
    expect(changes!.textContent, 'row back in Changes').to.contain('u.ts');
    expect(groupOf(el, 'Staged')!.textContent, 'Staged has no u.ts').to.not.contain('u.ts');
  });

  it('T3e inserts the flipped copy at its path-order position', async () => {
    statusPayload = [
      { path: 'src/a.ts', status: 'modified', isStaged: true, isConflicted: false },
      { path: 'src/c.ts', status: 'modified', isStaged: true, isConflicted: false },
      { path: 'src/b.ts', status: 'modified', isStaged: false, isConflicted: false },
    ];
    const el = await renderTree();
    gateMutation();

    await menuAction(el, 'b.ts', 'Stage');

    expect(
      ((el as any).entries as StatusEntry[]).map((e) => e.path),
      'flat list keeps path order a, b, c',
    ).to.deep.equal(['src/a.ts', 'src/b.ts', 'src/c.ts']);

    mutationGate!.release();
    await new Promise((r) => setTimeout(r, 50));
  });

  // Review follow-up (Important #1): the backend emits a path's STAGED entry
  // before its UNSTAGED one (staging.rs), so the unstage direction processes
  // the source first — the retained-entry lookup must search the FULL entries
  // list, not the partially built output, or the merge misses and a duplicate
  // row appears until reconcile. Mirrors the right panel's T1f shape.
  it('T3f merges a partially staged path on unstage without a duplicate row', async () => {
    statusPayload = [
      { path: 'docs/p.txt', status: 'new', isStaged: true, isConflicted: false },
      { path: 'docs/p.txt', status: 'modified', isStaged: false, isConflicted: false },
    ];
    const el = await renderTree();
    invokeHistory = [];
    gateMutation();

    // First p.txt row is the staged one (Staged group renders first).
    await menuAction(el, 'p.txt', 'Unstage');

    const entries = ((el as any).entries as StatusEntry[]);
    const forPath = entries.filter((e) => e.path === 'docs/p.txt');
    expect(forPath, 'exactly one row for the partially staged path').to.have.lengthOf(1);
    expect(forPath[0].status, 'flipped new remaps to untracked').to.equal('untracked');
    expect(forPath[0].isStaged, 'isStaged flipped').to.be.false;
    const rows = Array.from(el.shadowRoot!.querySelectorAll('.file-row')).filter(
      (f) => f.textContent!.includes('p.txt')
    );
    expect(rows, 'one DOM row').to.have.lengthOf(1);
    expect(groupOf(el, 'Untracked')!.textContent, 'row in Untracked').to.contain('p.txt');

    mutationGate!.release();
    await new Promise((r) => setTimeout(r, 50));
  });

  it('T3g merges a partially staged path on stage without a duplicate row', async () => {
    statusPayload = [
      { path: 'docs/p.txt', status: 'new', isStaged: true, isConflicted: false },
      { path: 'docs/p.txt', status: 'modified', isStaged: false, isConflicted: false },
    ];
    const el = await renderTree();
    invokeHistory = [];
    gateMutation();

    // Right-click the Changes-side row (second p.txt match) → Stage.
    const rows = Array.from(el.shadowRoot!.querySelectorAll('.file-row')).filter(
      (f) => f.textContent!.includes('p.txt')
    );
    expect(rows, 'both sides rendered').to.have.lengthOf(2);
    rows[1].dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, composed: true })
    );
    await el.updateComplete;
    const item = Array.from(
      el.shadowRoot!.querySelectorAll('.context-menu-item')
    ).find((m) => m.textContent!.includes('Stage')) as HTMLElement;
    expect(item, 'Stage menu item').to.exist;
    item.click();
    await el.updateComplete;

    const entries = ((el as any).entries as StatusEntry[]);
    const forPath = entries.filter((e) => e.path === 'docs/p.txt');
    expect(forPath, 'exactly one row for the partially staged path').to.have.lengthOf(1);
    expect(forPath[0].isStaged, 'merged into the staged side').to.be.true;
    expect(groupOf(el, 'Staged Changes')!.textContent, 'row in Staged').to.contain('p.txt');

    mutationGate!.release();
    await new Promise((r) => setTimeout(r, 50));
  });

  it('T3h keeps a renamed target entry labeled renamed when merging', async () => {
    // Review Minor #2 in the tree: stage the Changes-side row of a path whose
    // staged half is renamed — the retained entry keeps 'renamed' (renamed
    // never re-labels, D1) and the path appears exactly once.
    statusPayload = [
      { path: 'docs/r.txt', status: 'renamed', isStaged: true, isConflicted: false },
      { path: 'docs/r.txt', status: 'modified', isStaged: false, isConflicted: false },
    ];
    const el = await renderTree();
    invokeHistory = [];
    gateMutation();

    const rows = Array.from(el.shadowRoot!.querySelectorAll('.file-row')).filter(
      (f) => f.textContent!.includes('r.txt')
    );
    expect(rows, 'both sides rendered').to.have.lengthOf(2);
    rows[1].dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, composed: true })
    );
    await el.updateComplete;
    const item = Array.from(
      el.shadowRoot!.querySelectorAll('.context-menu-item')
    ).find((m) => m.textContent!.includes('Stage')) as HTMLElement;
    expect(item, 'Stage menu item').to.exist;
    item.click();
    await el.updateComplete;

    const entries = ((el as any).entries as StatusEntry[]);
    const forPath = entries.filter((e) => e.path === 'docs/r.txt');
    expect(forPath, 'exactly one row for the partially staged path').to.have.lengthOf(1);
    expect(forPath[0].status, 'renamed target keeps its label').to.equal('renamed');
    expect(forPath[0].isStaged, 'merged into the staged side').to.be.true;

    mutationGate!.release();
    await new Promise((r) => setTimeout(r, 50));
  });
});

/**
 * S5c Task 4: the tree's watcher debounce must not fire a SECOND full status
 * walk after the mutation's own load() already observed the same generation.
 * Same dirty/clean contract as the right panel (S5b), pinned here against
 * dispatchForTests so the real watcher path is exercised.
 */
describe('gn-file-tree watcher dedup', () => {
  const DEBOUNCE_WAIT_MS = 400; // > WATCHER_REFRESH_DEBOUNCE_MS (300)

  beforeEach(() => {
    invokeHistory = [];
    statusPayload = fixtureEntries();
    mutationGate = null;
    failMutation = false;
    setupDefaultMocks();
  });

  afterEach(() => {
    window.dispatchEvent(new CustomEvent('repository-refresh', { detail: {} }));
  });

  it('T4a skips the debounced reload when the mutation load caught up', async () => {
    const el = await renderTree();
    // Delta-based count (the right panel's S5b pattern): everything after
    // this point must be exactly ONE walk — the explicit load — with the
    // debounced second walk skipped.
    invokeHistory = [];

    dispatchForTests({ repoPath: REPO, eventType: 'index-changed', paths: [] });
    // The load a stage mutation runs right after the git write: it observes
    // the generation the watcher event just bumped.
    await (el as any).load();

    await new Promise((r) => setTimeout(r, DEBOUNCE_WAIT_MS));

    expect(
      statusCalls(),
      'the redundant second walk must be skipped',
    ).to.equal(1);
  });

  it('T4b an external-only watcher event still reloads once', async () => {
    const el = await renderTree();
    invokeHistory = [];

    dispatchForTests({ repoPath: REPO, eventType: 'workdir-changed', paths: [] });

    await new Promise((r) => setTimeout(r, DEBOUNCE_WAIT_MS));
    await el.updateComplete;

    expect(statusCalls(), 'no explicit load caught up, so the debounce loads').to.equal(1);
  });

  it('T4c a burst of events collapses to one reload', async () => {
    const el = await renderTree();
    invokeHistory = [];

    for (let i = 0; i < 3; i++) {
      dispatchForTests({ repoPath: REPO, eventType: 'workdir-changed', paths: [] });
    }

    await new Promise((r) => setTimeout(r, DEBOUNCE_WAIT_MS));
    await el.updateComplete;

    expect(statusCalls(), 'burst collapses to a single debounced reload').to.equal(1);
  });
});
