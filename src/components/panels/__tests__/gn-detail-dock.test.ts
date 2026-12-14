/**
 * Detail dock tests (P1-S1 Task 3) — the read-only file list that will dock
 * under the commit graph. Two modes:
 *
 * - 'working': git status grouped into Staged / Unstaged / Untracked.
 * - 'commit': the file list of one commit (get_commit_files).
 *
 * The dock is mounted permanently inside the shell, so it must NEVER dispatch
 * window events of its own — the shell's refresh fan-out is request/response
 * and a stray 'repository-refresh' from a dock re-render would re-enter it
 * (guardrail: refresh-loop). These tests pin that too.
 */

import { expect, waitUntil } from '@open-wc/testing';
import type { StatusEntry, CommitFileEntry, Commit, RefInfo } from '../../../types/git.types.ts';

let cbId = 0;
const invokeHistory: Array<{ command: string; args?: unknown }> = [];

let statusEntries: StatusEntry[] = [];
let commitFiles: CommitFileEntry[] = [];
/** Paths whose get_status should return an EMPTY list (for switch tests). */
let emptyStatusPaths: Set<string> = new Set();
/** Raw payload for detect_github_repo (null = not a GitHub repo / command fail). */
let detectResult: unknown = null;
/** Paths detect_github_repo was called with, in order. */
const detectCalls: string[] = [];

type MockInvoke = (command: string, args?: unknown) => Promise<unknown>;

const mockInvoke: MockInvoke = (command: string, args?: unknown) => {
  if (command === 'get_status') {
    const p = (args as { path?: string })?.path ?? '';
    return Promise.resolve(emptyStatusPaths.has(p) ? [] : statusEntries);
  }
  if (command === 'get_commit_files') {
    return Promise.resolve(commitFiles);
  }
  if (command === 'detect_github_repo') {
    detectCalls.push((args as { path?: string })?.path ?? '');
    return Promise.resolve(detectResult);
  }
  return Promise.resolve(null);
};

(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: unknown) => {
    invokeHistory.push({ command, args });
    return mockInvoke(command, args);
  },
  transformCallback: () => cbId++,
};

// Import AFTER setting up the mock
import '../gn-detail-dock.ts';
import type { GnDetailDock } from '../gn-detail-dock.ts';
import { dispatchForTests } from '../../../services/watcher.service.ts';

function makeDock(): GnDetailDock {
  return document.createElement('gn-detail-dock') as GnDetailDock;
}

function groups(el: GnDetailDock): Map<string, Element[]> {
  const map = new Map<string, Element[]>();
  for (const section of el.shadowRoot!.querySelectorAll('[data-group]')) {
    map.set(section.getAttribute('data-group')!, Array.from(section.querySelectorAll('.dock-entry')));
  }
  return map;
}

beforeEach(() => {
  invokeHistory.length = 0;
  statusEntries = [];
  commitFiles = [];
  emptyStatusPaths = new Set();
  detectResult = null;
  detectCalls.length = 0;
});

describe('gn-detail-dock detail views (Task 4)', () => {
  it("view='none' shows the selection placeholder beside the file list", async () => {
    const el = makeDock();
    el.repositoryPath = '/repo';
    el.mode = 'working';
    el.view = 'none';
    document.body.appendChild(el);
    await el.updateComplete;
    const placeholder = el.shadowRoot!.querySelector('.dock-placeholder');
    expect(placeholder, 'placeholder shown').to.exist;
    expect(placeholder!.textContent).to.include('Select a file');
    el.remove();
  });

  it("view='diff' renders gn-diff-view with the shell's diff state bound", async () => {
    const file: StatusEntry = { path: 'a.ts', status: 'modified', isStaged: false, isConflicted: false };
    const el = makeDock();
    el.repositoryPath = '/repo';
    el.view = 'diff';
    el.diffFile = file;
    el.title = 'Working Changes';
    el.path = 'a.ts';
    document.body.appendChild(el);
    await el.updateComplete;
    const diffView = el.shadowRoot!.querySelector('gn-diff-view') as unknown as {
      file: StatusEntry;
      repositoryPath: string;
    };
    expect(diffView, 'gn-diff-view mounted inside the dock').to.exist;
    expect(diffView.file).to.equal(file);
    expect(diffView.repositoryPath).to.equal('/repo');
    // The header carries the title/path and a close button (Task 4 contract).
    expect(el.shadowRoot!.querySelector('.dock-header')!.textContent).to.include('Working Changes');
    expect(el.shadowRoot!.querySelector('.dock-close-btn')).to.exist;
    el.remove();
  });

  it("view='blame' renders gn-blame-view", async () => {
    const el = makeDock();
    el.repositoryPath = '/repo';
    el.view = 'blame';
    el.blameFilePath = 'a.ts';
    el.blameCommitOid = 'abc123';
    document.body.appendChild(el);
    await el.updateComplete;
    const blame = el.shadowRoot!.querySelector('gn-blame-view') as unknown as {
      filePath: string;
      commitOid: string;
    };
    expect(blame, 'gn-blame-view mounted').to.exist;
    expect(blame.filePath).to.equal('a.ts');
    expect(blame.commitOid).to.equal('abc123');
    el.remove();
  });

  it("view='fileHistory' renders gn-file-history", async () => {
    const el = makeDock();
    el.repositoryPath = '/repo';
    el.view = 'fileHistory';
    el.fileHistoryPath = 'a.ts';
    document.body.appendChild(el);
    await el.updateComplete;
    expect(el.shadowRoot!.querySelector('gn-file-history'), 'gn-file-history mounted').to.exist;
    el.remove();
  });

  it('the header close button dispatches a composed close event', async () => {
    const el = makeDock();
    el.repositoryPath = '/repo';
    el.view = 'diff';
    document.body.appendChild(el);
    await el.updateComplete;
    let closed = false;
    el.addEventListener('close', () => {
      closed = true;
    });
    el.shadowRoot!.querySelector('.dock-close-btn')!.dispatchEvent(
      new MouseEvent('click', { bubbles: true, composed: true })
    );
    expect(closed, 'close event dispatched').to.be.true;
    el.remove();
  });

  it('the file-column handle reports its pointer X so the shell can drive the drag', async () => {
    const el = makeDock();
    el.repositoryPath = '/repo';
    document.body.appendChild(el);
    await el.updateComplete;
    const handle = el.shadowRoot!.querySelector('.dock-col-handle') as HTMLElement;
    expect(handle, 'column resize handle rendered').to.exist;
    let clientX = -1;
    el.addEventListener('dock-file-resize-start', (e) => {
      clientX = (e as CustomEvent<{ clientX: number }>).detail.clientX;
    });
    handle.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, composed: true, clientX: 321 }));
    expect(clientX, 'pointer X forwarded to the shell').to.equal(321);
    el.remove();
  });
});

describe('gn-detail-dock', () => {
  it('working mode groups status entries into Staged/Unstaged/Untracked with counts', async () => {
    statusEntries = [
      { path: 'src/a.ts', status: 'modified', isStaged: true, isConflicted: false },
      { path: 'src/b.ts', status: 'modified', isStaged: false, isConflicted: false },
      { path: 'src/c.ts', status: 'untracked', isStaged: false, isConflicted: false },
      { path: 'src/d.ts', status: 'untracked', isStaged: false, isConflicted: false },
    ];
    const el = makeDock();
    el.repositoryPath = '/repo';
    el.mode = 'working';
    document.body.appendChild(el);
    await el.updateComplete;
    await waitUntil(() => el.shadowRoot!.querySelectorAll('.dock-entry').length === 4);

    const g = groups(el);
    expect(g.get('staged')?.length, 'staged count').to.equal(1);
    expect(g.get('unstaged')?.length, 'unstaged count').to.equal(1);
    expect(g.get('untracked')?.length, 'untracked count').to.equal(2);
    const headers = Array.from(el.shadowRoot!.querySelectorAll('.group-header'));
    expect(headers.map((h) => h.textContent).join(' ')).to.include('Staged');
    el.remove();
  });

  it('working mode shows the empty placeholder when status is clean', async () => {
    const el = makeDock();
    el.repositoryPath = '/repo';
    el.mode = 'working';
    document.body.appendChild(el);
    await el.updateComplete;
    await waitUntil(() => el.shadowRoot!.querySelector('.dock-empty') !== null);
    expect(el.shadowRoot!.querySelector('.dock-empty')!.textContent).to.include('No changes');
    el.remove();
  });

  it('commit mode loads get_commit_files for the commit and lists them', async () => {
    commitFiles = [
      { path: 'x.ts', oldPath: null, status: 'modified', additions: 3, deletions: 1 },
      { path: 'y.ts', oldPath: null, status: 'new', additions: 9, deletions: 0 },
    ];
    const el = makeDock();
    el.repositoryPath = '/repo';
    el.mode = 'commit';
    el.commitOid = 'abc123';
    document.body.appendChild(el);
    await el.updateComplete;
    await waitUntil(() => el.shadowRoot!.querySelectorAll('.dock-entry').length === 2);

    const call = invokeHistory.find((c) => c.command === 'get_commit_files');
    expect(call, 'get_commit_files was invoked').to.exist;
    expect((call!.args as Record<string, unknown>).path).to.equal('/repo');
    expect((call!.args as Record<string, unknown>).commitOid).to.equal('abc123');
    const paths = Array.from(el.shadowRoot!.querySelectorAll('.dock-entry')).map(
      (e) => e.textContent
    );
    expect(paths.join('|')).to.include('x.ts');
    expect(paths.join('|')).to.include('y.ts');
    el.remove();
  });

  it('clicking a working entry emits file-selected with the status entry', async () => {
    statusEntries = [{ path: 'src/a.ts', status: 'modified', isStaged: true, isConflicted: false }];
    const el = makeDock();
    el.repositoryPath = '/repo';
    el.mode = 'working';
    document.body.appendChild(el);
    await el.updateComplete;
    await waitUntil(() => el.shadowRoot!.querySelectorAll('.dock-entry').length === 1);

    let payload: unknown = null;
    el.addEventListener('file-selected', (e) => {
      payload = (e as CustomEvent).detail;
    });
    el.shadowRoot!.querySelector('.dock-entry')!.dispatchEvent(
      new MouseEvent('click', { bubbles: true, composed: true })
    );
    expect(payload).to.exist;
    expect((payload as { file: StatusEntry }).file.path).to.equal('src/a.ts');
    el.remove();
  });

  it('clicking a commit entry emits commit-file-selected with oid and path', async () => {
    commitFiles = [{ path: 'x.ts', oldPath: null, status: 'modified', additions: 1, deletions: 0 }];
    const el = makeDock();
    el.repositoryPath = '/repo';
    el.mode = 'commit';
    el.commitOid = 'abc123';
    document.body.appendChild(el);
    await el.updateComplete;
    await waitUntil(() => el.shadowRoot!.querySelectorAll('.dock-entry').length === 1);

    let payload: unknown = null;
    el.addEventListener('commit-file-selected', (e) => {
      payload = (e as CustomEvent).detail;
    });
    el.shadowRoot!.querySelector('.dock-entry')!.dispatchEvent(
      new MouseEvent('click', { bubbles: true, composed: true })
    );
    expect(payload).to.deep.equal({ commitOid: 'abc123', filePath: 'x.ts' });
    el.remove();
  });

  it('changing repositoryPath clears the list and refetches (no stale entries)', async () => {
    statusEntries = [{ path: 'old.ts', status: 'modified', isStaged: false, isConflicted: false }];
    emptyStatusPaths = new Set(['/repo-b']);
    const el = makeDock();
    el.repositoryPath = '/repo-a';
    el.mode = 'working';
    document.body.appendChild(el);
    await el.updateComplete;
    await waitUntil(() => el.shadowRoot!.querySelectorAll('.dock-entry').length === 1);

    el.repositoryPath = '/repo-b';
    el.mode = el.mode; // no-op; the path change alone must reset
    await el.updateComplete;
    // List must be cleared synchronously with the change, not left showing
    // repo-a's file while repo-b loads.
    expect(
      el.shadowRoot!.querySelectorAll('.dock-entry').length,
      'stale entries cleared on repo switch'
    ).to.equal(0);
    el.remove();
  });

  it('dispatches no window events (refresh-loop guard)', async () => {
    statusEntries = [{ path: 'a.ts', status: 'modified', isStaged: false, isConflicted: false }];
    const seen: string[] = [];
    const spyRefresh = () => seen.push('repository-refresh');
    const spyChanged = () => seen.push('repository-changed');
    const spyStatus = () => seen.push('status-changed');
    window.addEventListener('repository-refresh', spyRefresh);
    window.addEventListener('repository-changed', spyChanged);
    window.addEventListener('status-changed', spyStatus);
    try {
      const el = makeDock();
      el.repositoryPath = '/repo';
      el.mode = 'working';
      document.body.appendChild(el);
      await el.updateComplete;
      await waitUntil(() => el.shadowRoot!.querySelectorAll('.dock-entry').length === 1);
      el.shadowRoot!.querySelector('.dock-entry')!.dispatchEvent(
        new MouseEvent('click', { bubbles: true, composed: true })
      );
      await el.updateComplete;
      expect(seen, 'the dock must not drive shell refresh events').to.deep.equal([]);
      el.remove();
    } finally {
      window.removeEventListener('repository-refresh', spyRefresh);
      window.removeEventListener('repository-changed', spyChanged);
      window.removeEventListener('status-changed', spyStatus);
    }
  });
});

describe('gn-detail-dock watcher refresh (external editor changes)', () => {
  // Regression: the dock's working list only reloaded on 'repository-refresh'
  // (shell-driven) and path/mode changes. External edits fire only the
  // watcher path, so "Unstaged (4)" stayed stale until the repo was reopened.
  function statusCalls(): number {
    return invokeHistory.filter((h) => h.command === 'get_status').length;
  }

  async function mountWorking(): Promise<GnDetailDock> {
    const el = makeDock();
    el.repositoryPath = '/repo';
    el.mode = 'working';
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
  }

  afterEach(() => {
    document.querySelectorAll('gn-detail-dock').forEach((el) => el.remove());
  });

  it('reloads the working list on workdir-changed for THIS repo', async () => {
    statusEntries = [
      { path: 'a.ts', status: 'modified', isStaged: false, isConflicted: false },
    ];
    const el = await mountWorking();
    await waitUntil(() => el.shadowRoot!.querySelectorAll('.dock-entry').length === 1);

    // External editor adds a second changed file.
    statusEntries = [
      ...statusEntries,
      { path: 'b.ts', status: 'modified', isStaged: false, isConflicted: false },
    ];

    dispatchForTests({
      repoPath: '/repo',
      eventType: 'workdir-changed',
      paths: ['/repo/b.ts'],
    });
    await waitUntil(
      () => el.shadowRoot!.querySelectorAll('.dock-entry').length === 2
    );

    expect(el.shadowRoot!.textContent).to.contain('b.ts');
  });

  it('reloads on index-changed too', async () => {
    statusEntries = [];
    await mountWorking();
    const before = statusCalls();

    dispatchForTests({ repoPath: '/repo', eventType: 'index-changed', paths: [] });
    await new Promise((r) => setTimeout(r, 450));

    expect(statusCalls(), 'index-changed triggers a reload').to.be.greaterThan(before);
  });

  it('ignores events for OTHER repos', async () => {
    statusEntries = [];
    await mountWorking();
    const before = statusCalls();

    dispatchForTests({
      repoPath: '/other/repo',
      eventType: 'workdir-changed',
      paths: [],
    });
    await new Promise((r) => setTimeout(r, 450));

    expect(statusCalls(), 'foreign repo event does not reload').to.equal(before);
  });

  it('ignores refs-changed', async () => {
    statusEntries = [];
    await mountWorking();
    const before = statusCalls();

    dispatchForTests({ repoPath: '/repo', eventType: 'refs-changed', paths: [] });
    await new Promise((r) => setTimeout(r, 450));

    expect(statusCalls(), 'refs-changed does not reload').to.equal(before);
  });

  it('does NOT reload working list while in commit mode', async () => {
    commitFiles = [
      { path: 'c.ts', oldPath: null, status: 'modified', additions: 1, deletions: 0 },
    ];
    const el = makeDock();
    el.repositoryPath = '/repo';
    el.mode = 'commit';
    el.commitOid = 'abc';
    document.body.appendChild(el);
    await el.updateComplete;
    const before = statusCalls();

    dispatchForTests({ repoPath: '/repo', eventType: 'workdir-changed', paths: [] });
    await new Promise((r) => setTimeout(r, 450));

    expect(statusCalls(), 'commit mode does not re-pull status').to.equal(before);
  });
});

describe('gn-detail-dock commit details header (S5b Task 6)', () => {
  function makeCommit(oid: string): Commit {
    const sig = { name: 'Test User', email: 'test@example.com', timestamp: 0 };
    return {
      oid,
      shortId: oid.slice(0, 7),
      message: 'summary\n',
      summary: 'summary',
      body: null,
      author: sig,
      committer: sig,
      parentIds: [],
      timestamp: 0,
    };
  }

  it('hosts gn-commit-details with pass-through props when mode=commit and a commit is set', async () => {
    const el = makeDock();
    el.repositoryPath = '/repo';
    el.mode = 'commit';
    el.commit = makeCommit('abc123def4567890');
    const refs: RefInfo[] = [];
    el.refs = refs;
    document.body.appendChild(el);
    await el.updateComplete;
    const details = el.shadowRoot!.querySelector('gn-commit-details') as unknown as {
      repositoryPath: string;
      commit: Commit | null;
      refs: unknown[];
    } | null;
    expect(details, 'the header hosts the commit details panel').to.exist;
    expect(details!.repositoryPath).to.equal('/repo');
    expect(details!.commit?.oid).to.equal('abc123def4567890');
    expect(details!.refs === refs, 'refs passed through by reference').to.be.true;
    el.remove();
  });

  it('renders no header when mode=commit but no commit is selected', async () => {
    const el = makeDock();
    el.repositoryPath = '/repo';
    el.mode = 'commit';
    el.commit = null;
    document.body.appendChild(el);
    await el.updateComplete;
    expect(
      el.shadowRoot!.querySelector('gn-commit-details') === null,
      'no details panel'
    ).to.be.true;
    expect(el.shadowRoot!.querySelector('.dock-commit-bar') === null, 'no title row either').to.be
      .true;
    el.remove();
  });

  it('renders no header in working mode even with a commit set', async () => {
    const el = makeDock();
    el.repositoryPath = '/repo';
    el.mode = 'working';
    el.commit = makeCommit('abc123def4567890');
    document.body.appendChild(el);
    await el.updateComplete;
    expect(
      el.shadowRoot!.querySelector('gn-commit-details') === null,
      'working mode keeps the header away'
    ).to.be.true;
    el.remove();
  });

  it('collapses to the title row and expands back', async () => {
    const el = makeDock();
    el.repositoryPath = '/repo';
    el.mode = 'commit';
    el.commit = makeCommit('abc123def4567890');
    document.body.appendChild(el);
    await el.updateComplete;
    expect(el.shadowRoot!.querySelector('gn-commit-details'), 'expanded by default').to.exist;

    const bar = el.shadowRoot!.querySelector('.dock-commit-bar');
    expect(bar, 'title row renders').to.exist;
    expect(bar!.textContent).to.include('abc123d');
    expect(bar!.textContent).to.include('summary');

    bar!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await el.updateComplete;
    expect(
      el.shadowRoot!.querySelector('gn-commit-details') === null,
      'collapsing unmounts the panel'
    ).to.be.true;

    el.shadowRoot!
      .querySelector('.dock-commit-bar')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await el.updateComplete;
    expect(el.shadowRoot!.querySelector('gn-commit-details'), 'clicking again expands').to.exist;
    el.remove();
  });
});

describe('gn-detail-dock GitHub repo detection (S5 final-review fix)', () => {
  // The old right panel detected the repo's GitHub owner/repo and handed them
  // to gn-commit-details, which renders the "Linked Issues" badges only when
  // both are set. Task 6's dock mount hardcoded empty strings — a silent
  // regression the whole-branch review caught. The dock now runs the same
  // recipe: detect on connect, re-detect on repositoryPath change, clear when
  // there is no repo.

  function makeCommit(oid: string): Commit {
    const sig = { name: 'Test User', email: 'test@example.com', timestamp: 0 };
    return {
      oid,
      shortId: oid.slice(0, 7),
      message: 'summary\n',
      summary: 'summary',
      body: null,
      author: sig,
      committer: sig,
      parentIds: [],
      timestamp: 0,
    };
  }

  function detailsOf(el: GnDetailDock): { githubOwner: string; githubRepo: string } | null {
    const d = el.shadowRoot!.querySelector('gn-commit-details') as unknown as {
      githubOwner: string;
      githubRepo: string;
    } | null;
    return d;
  }

  it('passes the detected owner/repo to gn-commit-details', async () => {
    detectResult = { owner: 'acme', repo: 'widgets' };
    const el = makeDock();
    el.repositoryPath = '/repo';
    el.mode = 'commit';
    el.commit = makeCommit('abc123def4567890');
    document.body.appendChild(el);
    await el.updateComplete;
    await waitUntil(
      () => detailsOf(el)?.githubOwner === 'acme',
      'the dock detects the GitHub repo and binds owner/repo'
    );
    expect(detailsOf(el)!.githubRepo).to.equal('widgets');
    expect(detectCalls).to.include('/repo');
    el.remove();
  });

  it('re-detects when the repository path changes and clears for a non-GitHub repo', async () => {
    detectResult = { owner: 'acme', repo: 'widgets' };
    const el = makeDock();
    el.repositoryPath = '/repo';
    el.mode = 'commit';
    el.commit = makeCommit('abc123def4567890');
    document.body.appendChild(el);
    await el.updateComplete;
    await waitUntil(() => detailsOf(el)?.githubOwner === 'acme', 'first repo detected');

    // Tab switch to a repo whose remote is not GitHub: detection returns null.
    detectResult = null;
    el.repositoryPath = '/other';
    await el.updateComplete;
    await waitUntil(
      () => detailsOf(el)?.githubRepo === '',
      'the non-GitHub repo clears the stale binding'
    );
    expect(detectCalls).to.include('/other');
    el.remove();
  });

  it('clears the stale binding on path change, then binds the new detection', async () => {
    detectResult = { owner: 'acme', repo: 'widgets' };
    const el = makeDock();
    el.repositoryPath = '/repo';
    el.mode = 'commit';
    el.commit = makeCommit('abc123def4567890');
    document.body.appendChild(el);
    await el.updateComplete;
    await waitUntil(() => detailsOf(el)?.githubOwner === 'acme', 'first repo detected');

    detectResult = { owner: 'other-org', repo: 'other-repo' };
    el.repositoryPath = '/repo2';
    await el.updateComplete;
    // willUpdate clears the binding synchronously with the path change (the
    // dock's no-stale-residue rule), so the old owner is gone immediately...
    expect(detailsOf(el)!.githubOwner, 'stale binding cleared with the path').to.equal('');
    // ...and the new detection lands on top.
    await waitUntil(
      () => detailsOf(el)?.githubOwner === 'other-org',
      'the second repo\'s binding replaces the first'
    );
    expect(detailsOf(el)!.githubRepo).to.equal('other-repo');
    el.remove();
  });
});

describe('gn-detail-dock right-column geometry (Tower Focus)', () => {
  it('keeps a usable detail pane when the dock is narrower than the file column', async () => {
    // Tower Focus made the dock a resizable right column with a 240px floor,
    // while the file column defaults to 280px. Without shrink allowances the
    // file column starves the detail pane to zero width (the old under-graph
    // layout could never get this narrow). The file column yields first; the
    // detail pane keeps its 80px floor.
    const el = makeDock();
    el.repositoryPath = '/repo';
    el.mode = 'working';
    el.fileColumnWidth = 280;
    el.style.width = '240px';
    document.body.appendChild(el);
    await el.updateComplete;

    const files = el.shadowRoot!.querySelector('.dock-files') as HTMLElement;
    const content = el.shadowRoot!.querySelector('.dock-content') as HTMLElement;
    expect(
      files.getBoundingClientRect().width,
      'file column yields under a narrow dock'
    ).to.be.lessThan(280);
    expect(
      content.getBoundingClientRect().width,
      'detail pane stays usable'
    ).to.be.at.least(80);
    el.remove();
  });
});

describe('gn-detail-dock modes (Tower layout G1)', () => {
  it("renders the empty-state prompt in 'empty' mode", async () => {
    const el = makeDock();
    el.repositoryPath = '/repo';
    el.mode = 'empty';
    document.body.appendChild(el);
    await el.updateComplete;
    // No file column, no detail content, no header — just the prompt.
    expect(
      el.shadowRoot!.querySelector('.dock-body') === null,
      'no dock body in empty mode'
    ).to.be.true;
    const placeholder = el.shadowRoot!.querySelector('.dock-placeholder');
    expect(placeholder, 'empty-state prompt shown').to.exist;
    expect(
      placeholder!.textContent,
      'prompt copy is pinned'
    ).to.include('Select a commit to see its details');
    expect(
      invokeHistory.some((c) => c.command === 'get_status'),
      'empty mode must not fetch working status'
    ).to.be.false;
    el.remove();
  });
});