/**
 * ui-right-pane tests (Tower UI rewrite, Task 7) — the right-hand detail
 * pane that replaced gn-detail-dock. The dock's pin set transfers (view
 * switching, file list groups, event fan-out, watcher refresh, commit
 * header, GitHub detection, geometry, G1 empty mode) onto the prototype's
 * rp-* anatomy: .rp-empty prompts, .rp-header/.rp-close-btn, .rp-col-handle,
 * .rp-file rows with .st-badge chips, .rp-group-label groups, and the
 * .rp-commit-bar carrying the rp-head metadata (avatar, author, date,
 * oid chip, ref badges).
 *
 * Guardrail: the pane NEVER dispatches window events — the shell's refresh
 * fan-out is request/response and a stray 'repository-refresh' from a pane
 * re-render would re-enter it. These tests pin that too.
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
import '../ui-right-pane.ts';
import type { UiRightPane } from '../ui-right-pane.ts';
import { dispatchForTests } from '../../../services/watcher.service.ts';

function makePane(): UiRightPane {
  return document.createElement('ui-right-pane') as UiRightPane;
}

function groups(el: UiRightPane): Map<string, Element[]> {
  const map = new Map<string, Element[]>();
  for (const section of el.shadowRoot!.querySelectorAll('[data-group]')) {
    map.set(section.getAttribute('data-group')!, Array.from(section.querySelectorAll('.rp-file')));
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

describe('ui-right-pane detail views', () => {
  it("view='none' shows the selection placeholder beside the file list", async () => {
    const el = makePane();
    el.repositoryPath = '/repo';
    el.mode = 'working';
    el.view = 'none';
    document.body.appendChild(el);
    await el.updateComplete;
    const placeholder = el.shadowRoot!.querySelector('.rp-content .rp-empty');
    expect(placeholder, 'placeholder shown').to.exist;
    expect(placeholder!.textContent).to.include('Select a file');
    el.remove();
  });

  it("view='diff' renders ui-diff-view with the shell's diff state bound", async () => {
    const file: StatusEntry = { path: 'a.ts', status: 'modified', isStaged: false, isConflicted: false };
    const el = makePane();
    el.repositoryPath = '/repo';
    el.view = 'diff';
    el.diffFile = file;
    el.title = 'Working Changes';
    el.path = 'a.ts';
    document.body.appendChild(el);
    await el.updateComplete;
    const diffView = el.shadowRoot!.querySelector('ui-diff-view') as unknown as {
      file: StatusEntry;
      repositoryPath: string;
    };
    expect(diffView, 'ui-diff-view mounted inside the pane').to.exist;
    expect(diffView.file).to.equal(file);
    expect(diffView.repositoryPath).to.equal('/repo');
    // The header carries the title/path and a close button (contract).
    expect(el.shadowRoot!.querySelector('.rp-header')!.textContent).to.include('Working Changes');
    expect(el.shadowRoot!.querySelector('.rp-close-btn')).to.exist;
    el.remove();
  });

  it("view='blame' renders ui-blame-view", async () => {
    const el = makePane();
    el.repositoryPath = '/repo';
    el.view = 'blame';
    el.blameFilePath = 'a.ts';
    el.blameCommitOid = 'abc123';
    document.body.appendChild(el);
    await el.updateComplete;
    const blame = el.shadowRoot!.querySelector('ui-blame-view') as unknown as {
      filePath: string;
      commitOid: string;
    };
    expect(blame, 'ui-blame-view mounted').to.exist;
    expect(blame.filePath).to.equal('a.ts');
    expect(blame.commitOid).to.equal('abc123');
    el.remove();
  });

  it("view='fileHistory' renders ui-file-history", async () => {
    const el = makePane();
    el.repositoryPath = '/repo';
    el.view = 'fileHistory';
    el.fileHistoryPath = 'a.ts';
    document.body.appendChild(el);
    await el.updateComplete;
    expect(el.shadowRoot!.querySelector('ui-file-history'), 'ui-file-history mounted').to.exist;
    el.remove();
  });

  it('the header close button dispatches a composed close event', async () => {
    const el = makePane();
    el.repositoryPath = '/repo';
    el.view = 'diff';
    document.body.appendChild(el);
    await el.updateComplete;
    let closed = false;
    el.addEventListener('close', () => {
      closed = true;
    });
    el.shadowRoot!.querySelector('.rp-close-btn')!.dispatchEvent(
      new MouseEvent('click', { bubbles: true, composed: true })
    );
    expect(closed, 'close event dispatched').to.be.true;
    el.remove();
  });

  it('the file-column handle reports its pointer X so the shell can drive the drag', async () => {
    const el = makePane();
    el.repositoryPath = '/repo';
    document.body.appendChild(el);
    await el.updateComplete;
    const handle = el.shadowRoot!.querySelector('.rp-col-handle') as HTMLElement;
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

describe('ui-right-pane file list', () => {
  it('working mode groups status entries into Staged/Unstaged/Untracked with counts', async () => {
    statusEntries = [
      { path: 'src/a.ts', status: 'modified', isStaged: true, isConflicted: false },
      { path: 'src/b.ts', status: 'modified', isStaged: false, isConflicted: false },
      { path: 'src/c.ts', status: 'untracked', isStaged: false, isConflicted: false },
      { path: 'src/d.ts', status: 'untracked', isStaged: false, isConflicted: false },
    ];
    const el = makePane();
    el.repositoryPath = '/repo';
    el.mode = 'working';
    document.body.appendChild(el);
    await el.updateComplete;
    await waitUntil(() => el.shadowRoot!.querySelectorAll('.rp-file').length === 4);

    const g = groups(el);
    expect(g.get('staged')?.length, 'staged count').to.equal(1);
    expect(g.get('unstaged')?.length, 'unstaged count').to.equal(1);
    expect(g.get('untracked')?.length, 'untracked count').to.equal(2);
    const headers = Array.from(el.shadowRoot!.querySelectorAll('.rp-group-label'));
    expect(headers.map((h) => h.textContent).join(' ')).to.include('Staged');
    el.remove();
  });

  it('working mode shows the empty placeholder when status is clean', async () => {
    const el = makePane();
    el.repositoryPath = '/repo';
    el.mode = 'working';
    document.body.appendChild(el);
    await el.updateComplete;
    await waitUntil(() => el.shadowRoot!.querySelector('.rp-list-empty') !== null);
    expect(el.shadowRoot!.querySelector('.rp-list-empty')!.textContent).to.include('No changes');
    el.remove();
  });

  it('status rows carry the colored letter chip', async () => {
    statusEntries = [
      { path: 'a.ts', status: 'modified', isStaged: false, isConflicted: false },
      { path: 'b.ts', status: 'new', isStaged: false, isConflicted: false },
      { path: 'c.ts', status: 'untracked', isStaged: false, isConflicted: false },
    ];
    const el = makePane();
    el.repositoryPath = '/repo';
    el.mode = 'working';
    document.body.appendChild(el);
    await el.updateComplete;
    await waitUntil(() => el.shadowRoot!.querySelectorAll('.rp-file').length === 3);
    const byPath = new Map<string, string>();
    for (const row of Array.from(el.shadowRoot!.querySelectorAll('.rp-file'))) {
      byPath.set(
        row.querySelector('.path')!.textContent!,
        row.querySelector('.st-badge')!.textContent!.trim()
      );
    }
    expect(byPath.get('a.ts'), 'M chip').to.equal('M');
    expect(byPath.get('b.ts'), 'A chip').to.equal('A');
    expect(byPath.get('c.ts'), 'U chip').to.equal('U');
    el.remove();
  });

  it('commit mode loads get_commit_files for the commit and lists them with stats', async () => {
    commitFiles = [
      { path: 'x.ts', oldPath: null, status: 'modified', additions: 3, deletions: 1 },
      { path: 'y.ts', oldPath: null, status: 'new', additions: 9, deletions: 0 },
    ];
    const el = makePane();
    el.repositoryPath = '/repo';
    el.mode = 'commit';
    el.commitOid = 'abc123';
    document.body.appendChild(el);
    await el.updateComplete;
    await waitUntil(() => el.shadowRoot!.querySelectorAll('.rp-file').length === 2);

    const call = invokeHistory.find((c) => c.command === 'get_commit_files');
    expect(call, 'get_commit_files was invoked').to.exist;
    expect((call!.args as Record<string, unknown>).path).to.equal('/repo');
    expect((call!.args as Record<string, unknown>).commitOid).to.equal('abc123');
    const rows = Array.from(el.shadowRoot!.querySelectorAll('.rp-file'));
    expect(rows[0].textContent).to.include('x.ts');
    expect(rows[0].textContent).to.include('+3');
    expect(rows[0].textContent).to.include('-1');
    expect(rows[1].textContent).to.include('y.ts');
    // Zero deletions are omitted (the convention every other view pins).
    expect(rows[1].textContent).to.not.include('-0');
    el.remove();
  });

  it('clicking a working entry emits file-selected with the status entry', async () => {
    statusEntries = [{ path: 'src/a.ts', status: 'modified', isStaged: true, isConflicted: false }];
    const el = makePane();
    el.repositoryPath = '/repo';
    el.mode = 'working';
    document.body.appendChild(el);
    await el.updateComplete;
    await waitUntil(() => el.shadowRoot!.querySelectorAll('.rp-file').length === 1);

    let payload: unknown = null;
    el.addEventListener('file-selected', (e) => {
      payload = (e as CustomEvent).detail;
    });
    el.shadowRoot!.querySelector('.rp-file')!.dispatchEvent(
      new MouseEvent('click', { bubbles: true, composed: true })
    );
    expect(payload).to.exist;
    expect((payload as { file: StatusEntry }).file.path).to.equal('src/a.ts');
    el.remove();
  });

  it('clicking a commit entry emits commit-file-selected with oid and path', async () => {
    commitFiles = [{ path: 'x.ts', oldPath: null, status: 'modified', additions: 1, deletions: 0 }];
    const el = makePane();
    el.repositoryPath = '/repo';
    el.mode = 'commit';
    el.commitOid = 'abc123';
    document.body.appendChild(el);
    await el.updateComplete;
    await waitUntil(() => el.shadowRoot!.querySelectorAll('.rp-file').length === 1);

    let payload: unknown = null;
    el.addEventListener('commit-file-selected', (e) => {
      payload = (e as CustomEvent).detail;
    });
    el.shadowRoot!.querySelector('.rp-file')!.dispatchEvent(
      new MouseEvent('click', { bubbles: true, composed: true })
    );
    expect(payload).to.deep.equal({ commitOid: 'abc123', filePath: 'x.ts' });
    el.remove();
  });

  it('changing repositoryPath clears the list and refetches (no stale entries)', async () => {
    statusEntries = [{ path: 'old.ts', status: 'modified', isStaged: false, isConflicted: false }];
    emptyStatusPaths = new Set(['/repo-b']);
    const el = makePane();
    el.repositoryPath = '/repo-a';
    el.mode = 'working';
    document.body.appendChild(el);
    await el.updateComplete;
    await waitUntil(() => el.shadowRoot!.querySelectorAll('.rp-file').length === 1);

    el.repositoryPath = '/repo-b';
    await el.updateComplete;
    // List must be cleared synchronously with the change, not left showing
    // repo-a's file while repo-b loads.
    expect(
      el.shadowRoot!.querySelectorAll('.rp-file').length,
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
      const el = makePane();
      el.repositoryPath = '/repo';
      el.mode = 'working';
      document.body.appendChild(el);
      await el.updateComplete;
      await waitUntil(() => el.shadowRoot!.querySelectorAll('.rp-file').length === 1);
      el.shadowRoot!.querySelector('.rp-file')!.dispatchEvent(
        new MouseEvent('click', { bubbles: true, composed: true })
      );
      await el.updateComplete;
      expect(seen, 'the pane must not drive shell refresh events').to.deep.equal([]);
      el.remove();
    } finally {
      window.removeEventListener('repository-refresh', spyRefresh);
      window.removeEventListener('repository-changed', spyChanged);
      window.removeEventListener('status-changed', spyStatus);
    }
  });
});

describe('ui-right-pane watcher refresh (external editor changes)', () => {
  function statusCalls(): number {
    return invokeHistory.filter((h) => h.command === 'get_status').length;
  }

  async function mountWorking(): Promise<UiRightPane> {
    const el = makePane();
    el.repositoryPath = '/repo';
    el.mode = 'working';
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
  }

  afterEach(() => {
    document.querySelectorAll('ui-right-pane').forEach((el) => el.remove());
  });

  it('reloads the working list on workdir-changed for THIS repo', async () => {
    statusEntries = [
      { path: 'a.ts', status: 'modified', isStaged: false, isConflicted: false },
    ];
    const el = await mountWorking();
    await waitUntil(() => el.shadowRoot!.querySelectorAll('.rp-file').length === 1);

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
      () => el.shadowRoot!.querySelectorAll('.rp-file').length === 2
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
    const el = makePane();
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

describe('ui-right-pane commit header (rp-head anatomy)', () => {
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

  it('hosts ui-commit-details with pass-through props when mode=commit and a commit is set', async () => {
    const el = makePane();
    el.repositoryPath = '/repo';
    el.mode = 'commit';
    el.commit = makeCommit('abc123def4567890');
    const refs: RefInfo[] = [];
    el.refs = refs;
    document.body.appendChild(el);
    await el.updateComplete;
    const details = el.shadowRoot!.querySelector('ui-commit-details') as unknown as {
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

  it('the bar carries the rp-head metadata: subject, avatar, author, oid chip, refs', async () => {
    const el = makePane();
    el.repositoryPath = '/repo';
    el.mode = 'commit';
    el.commit = makeCommit('abc123def4567890');
    el.refs = [
      { name: 'main', shorthand: 'main', refType: 'localBranch', isHead: true },
      { name: 'origin/main', shorthand: 'origin/main', refType: 'remoteBranch', isHead: false },
    ];
    document.body.appendChild(el);
    await el.updateComplete;
    const bar = el.shadowRoot!.querySelector('.rp-commit-bar')!;
    expect(bar.textContent, 'subject').to.include('summary');
    expect(bar.querySelector('.avatar')!.textContent, 'avatar initials').to.equal('TU');
    expect(bar.querySelector('.rp-author')!.textContent, 'author name').to.equal('Test User');
    expect(bar.querySelector('.oid-chip')!.textContent, 'oid chip').to.equal('abc123d');
    const badges = Array.from(bar.querySelectorAll('.ref-badge'));
    expect(badges.map((b) => b.textContent).join('|'), 'ref badges').to.equal('main|origin/main');
    expect(badges[0].classList.contains('local'), 'local branch chip class').to.be.true;
    expect(badges[1].classList.contains('remote'), 'remote branch chip class').to.be.true;
    el.remove();
  });

  it('renders no header when mode=commit but no commit is selected', async () => {
    const el = makePane();
    el.repositoryPath = '/repo';
    el.mode = 'commit';
    el.commit = null;
    document.body.appendChild(el);
    await el.updateComplete;
    expect(
      el.shadowRoot!.querySelector('ui-commit-details') === null,
      'no details panel'
    ).to.be.true;
    expect(el.shadowRoot!.querySelector('.rp-commit-bar') === null, 'no title row either').to.be
      .true;
    el.remove();
  });

  it('renders no header in working mode even with a commit set', async () => {
    const el = makePane();
    el.repositoryPath = '/repo';
    el.mode = 'working';
    el.commit = makeCommit('abc123def4567890');
    document.body.appendChild(el);
    await el.updateComplete;
    expect(
      el.shadowRoot!.querySelector('ui-commit-details') === null,
      'working mode keeps the header away'
    ).to.be.true;
    el.remove();
  });

  it('collapses to the title row and expands back', async () => {
    const el = makePane();
    el.repositoryPath = '/repo';
    el.mode = 'commit';
    el.commit = makeCommit('abc123def4567890');
    document.body.appendChild(el);
    await el.updateComplete;
    expect(el.shadowRoot!.querySelector('ui-commit-details'), 'expanded by default').to.exist;

    const bar = el.shadowRoot!.querySelector('.rp-commit-bar');
    expect(bar, 'title row renders').to.exist;

    bar!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await el.updateComplete;
    expect(
      el.shadowRoot!.querySelector('ui-commit-details') === null,
      'collapsing unmounts the panel'
    ).to.be.true;

    el.shadowRoot!
      .querySelector('.rp-commit-bar')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await el.updateComplete;
    expect(el.shadowRoot!.querySelector('ui-commit-details'), 'clicking again expands').to.exist;
    el.remove();
  });
});

describe('ui-right-pane GitHub repo detection', () => {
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

  function detailsOf(el: UiRightPane): { githubOwner: string; githubRepo: string } | null {
    const d = el.shadowRoot!.querySelector('ui-commit-details') as unknown as {
      githubOwner: string;
      githubRepo: string;
    } | null;
    return d;
  }

  it('passes the detected owner/repo to ui-commit-details', async () => {
    detectResult = { owner: 'acme', repo: 'widgets' };
    const el = makePane();
    el.repositoryPath = '/repo';
    el.mode = 'commit';
    el.commit = makeCommit('abc123def4567890');
    document.body.appendChild(el);
    await el.updateComplete;
    await waitUntil(
      () => detailsOf(el)?.githubOwner === 'acme',
      'the pane detects the GitHub repo and binds owner/repo'
    );
    expect(detailsOf(el)!.githubRepo).to.equal('widgets');
    expect(detectCalls).to.include('/repo');
    el.remove();
  });

  it('re-detects when the repository path changes and clears for a non-GitHub repo', async () => {
    detectResult = { owner: 'acme', repo: 'widgets' };
    const el = makePane();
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
    const el = makePane();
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
    // pane's no-stale-residue rule), so the old owner is gone immediately...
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

describe('ui-right-pane right-column geometry (Tower Focus)', () => {
  it('keeps a usable detail pane when the pane is narrower than the file column', async () => {
    // The pane is a resizable right column with a 240px floor while the file
    // column defaults to 280px. Without shrink allowances the file column
    // starves the detail pane to zero width. The file column yields first;
    // the detail pane keeps its 80px floor.
    const el = makePane();
    el.repositoryPath = '/repo';
    el.mode = 'working';
    el.fileColumnWidth = 280;
    el.style.width = '240px';
    document.body.appendChild(el);
    await el.updateComplete;

    const files = el.shadowRoot!.querySelector('.rp-files') as HTMLElement;
    const content = el.shadowRoot!.querySelector('.rp-content') as HTMLElement;
    expect(
      files.getBoundingClientRect().width,
      'file column yields under a narrow pane'
    ).to.be.lessThan(280);
    expect(
      content.getBoundingClientRect().width,
      'detail pane stays usable'
    ).to.be.at.least(80);
    el.remove();
  });
});

describe('ui-right-pane modes (Tower layout G1)', () => {
  it("renders the empty-state prompt in 'empty' mode", async () => {
    const el = makePane();
    el.repositoryPath = '/repo';
    el.mode = 'empty';
    document.body.appendChild(el);
    await el.updateComplete;
    // No file column, no detail content, no header — just the prompt.
    expect(
      el.shadowRoot!.querySelector('.rp-split') === null,
      'no split body in empty mode'
    ).to.be.true;
    const placeholder = el.shadowRoot!.querySelector('.rp-empty');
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

describe('ui-right-pane file-row selection highlight', () => {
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

  it('highlights the commit-mode row whose diff is open', async () => {
    commitFiles = [
      { path: 'a.ts', oldPath: null, status: 'modified', additions: 1, deletions: 0 },
      { path: 'b.ts', oldPath: null, status: 'new', additions: 2, deletions: 0 },
    ];
    const el = makePane();
    el.repositoryPath = '/repo';
    el.mode = 'commit';
    el.commit = makeCommit('abc123');
    el.commitOid = 'abc123';
    el.view = 'diff';
    el.diffCommitFile = { commitOid: 'abc123', filePath: 'b.ts' };
    document.body.appendChild(el);
    await el.updateComplete;
    await waitUntil(() => el.shadowRoot!.querySelectorAll('.rp-file').length === 2);

    const rows = Array.from(el.shadowRoot!.querySelectorAll('.rp-file'));
    const selected = rows.filter((r) => r.classList.contains('selected'));
    expect(selected.length, 'exactly one row highlighted').to.equal(1);
    expect(selected[0].textContent, 'the open diff’s file is the highlighted row').to.include('b.ts');
    el.remove();
  });

  it('does not highlight when the open diff belongs to another commit', async () => {
    commitFiles = [{ path: 'a.ts', oldPath: null, status: 'modified', additions: 1, deletions: 0 }];
    const el = makePane();
    el.repositoryPath = '/repo';
    el.mode = 'commit';
    el.commit = makeCommit('abc123');
    el.commitOid = 'abc123';
    el.view = 'diff';
    // Same path, different commit: the listed commit’s file must NOT light up
    // over a diff the shell opened for another commit.
    el.diffCommitFile = { commitOid: 'other999', filePath: 'a.ts' };
    document.body.appendChild(el);
    await el.updateComplete;
    await waitUntil(() => el.shadowRoot!.querySelectorAll('.rp-file').length === 1);

    expect(
      el.shadowRoot!.querySelectorAll('.rp-file.selected').length,
      'a foreign diff selects nothing'
    ).to.equal(0);
    el.remove();
  });

  it('highlights the working-mode row whose diff is open', async () => {
    statusEntries = [
      { path: 'src/a.ts', status: 'modified', isStaged: false, isConflicted: false },
      { path: 'src/b.ts', status: 'modified', isStaged: false, isConflicted: false },
    ];
    const el = makePane();
    el.repositoryPath = '/repo';
    el.mode = 'working';
    el.view = 'diff';
    el.diffFile = statusEntries[1];
    document.body.appendChild(el);
    await el.updateComplete;
    await waitUntil(() => el.shadowRoot!.querySelectorAll('.rp-file').length === 2);

    const selected = Array.from(el.shadowRoot!.querySelectorAll('.rp-file')).filter((r) =>
      r.classList.contains('selected')
    );
    expect(selected.length, 'exactly one row highlighted').to.equal(1);
    expect(selected[0].textContent).to.include('src/b.ts');
    el.remove();
  });

  it('highlights nothing while the diff is closed', async () => {
    statusEntries = [{ path: 'src/a.ts', status: 'modified', isStaged: false, isConflicted: false }];
    const el = makePane();
    el.repositoryPath = '/repo';
    el.mode = 'working';
    el.view = 'none';
    el.diffFile = statusEntries[0];
    document.body.appendChild(el);
    await el.updateComplete;
    await waitUntil(() => el.shadowRoot!.querySelectorAll('.rp-file').length === 1);

    expect(
      el.shadowRoot!.querySelectorAll('.rp-file.selected').length,
      'the highlight tracks the OPEN diff, not a remembered selection'
    ).to.equal(0);
    el.remove();
  });
});

describe('ui-right-pane commit-details resize handle', () => {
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

  it('renders a row handle between the header and the split in commit mode', async () => {
    const el = makePane();
    el.repositoryPath = '/repo';
    el.mode = 'commit';
    el.commit = makeCommit('abc123');
    document.body.appendChild(el);
    await el.updateComplete;

    const handle = el.shadowRoot!.querySelector('.rp-row-handle');
    expect(handle, 'the split is draggable').to.exist;
    // Order: header, handle, split — the handle sits ON the boundary.
    const kids = Array.from(el.shadowRoot!.children);
    const headerIdx = kids.findIndex((k) => k.classList.contains('rp-commit-header'));
    const handleIdx = kids.findIndex((k) => k.classList.contains('rp-row-handle'));
    const splitIdx = kids.findIndex((k) => k.classList.contains('rp-split'));
    expect(headerIdx).to.be.lessThan(handleIdx);
    expect(handleIdx).to.be.lessThan(splitIdx);
    el.remove();
  });

  it('hides the handle when the header is collapsed or absent', async () => {
    const el = makePane();
    el.repositoryPath = '/repo';
    el.mode = 'commit';
    el.commit = makeCommit('abc123');
    document.body.appendChild(el);
    await el.updateComplete;
    await waitUntil(() => el.shadowRoot!.querySelector('.rp-row-handle') !== null);

    el.shadowRoot!.querySelector<HTMLElement>('.rp-commit-bar')!.dispatchEvent(
      new MouseEvent('click', { bubbles: true, composed: true })
    );
    await el.updateComplete;
    expect(
      el.shadowRoot!.querySelector('.rp-row-handle') === null,
      'a collapsed header has nothing to resize'
    ).to.be.true;
    el.remove();

    const bare = makePane();
    bare.repositoryPath = '/repo';
    bare.mode = 'working';
    document.body.appendChild(bare);
    await bare.updateComplete;
    expect(
      bare.shadowRoot!.querySelector('.rp-row-handle') === null,
      'no commit header, no handle'
    ).to.be.true;
    bare.remove();
  });

  it('mousedown hands the pointer Y and the measured header height to the shell', async () => {
    const el = makePane();
    el.repositoryPath = '/repo';
    el.mode = 'commit';
    el.commit = makeCommit('abc123');
    document.body.appendChild(el);
    await el.updateComplete;
    await waitUntil(() => el.shadowRoot!.querySelector('.rp-row-handle') !== null);

    let payload: { clientY: number; headerHeight: number } | null = null;
    el.addEventListener('dock-header-resize-start', (e) => {
      payload = (e as CustomEvent).detail;
    });
    el.shadowRoot!.querySelector('.rp-row-handle')!.dispatchEvent(
      new MouseEvent('mousedown', { bubbles: true, composed: true, clientY: 321 })
    );
    expect(payload, 'the shell takes the drag over').to.exist;
    expect(payload!.clientY).to.equal(321);
    expect(typeof payload!.headerHeight).to.equal('number');
    el.remove();
  });

  it('dblclick dispatches dock-header-reset', async () => {
    const el = makePane();
    el.repositoryPath = '/repo';
    el.mode = 'commit';
    el.commit = makeCommit('abc123');
    document.body.appendChild(el);
    await el.updateComplete;
    await waitUntil(() => el.shadowRoot!.querySelector('.rp-row-handle') !== null);

    let reset = false;
    el.addEventListener('dock-header-reset', () => {
      reset = true;
    });
    el.shadowRoot!.querySelector('.rp-row-handle')!.dispatchEvent(
      new MouseEvent('dblclick', { bubbles: true, composed: true })
    );
    expect(reset, 'double-click forgets the explicit height').to.be.true;
    el.remove();
  });

  it('binds an explicit commitHeaderHeight to the header, auto by default', async () => {
    const el = makePane();
    el.repositoryPath = '/repo';
    el.mode = 'commit';
    el.commit = makeCommit('abc123');
    document.body.appendChild(el);
    await el.updateComplete;

    const header = el.shadowRoot!.querySelector<HTMLElement>('.rp-commit-header')!;
    expect(header.getAttribute('style') ?? '', 'auto mode carries no inline height').to.not.include(
      'height:'
    );

    el.commitHeaderHeight = 240;
    await el.updateComplete;
    const style = header.getAttribute('style') ?? '';
    expect(style).to.include('height: 240px');
    expect(style, 'the explicit height overrides the auto cap').to.include('max-height: none');
    expect(style, 'and yields gracefully when the window shrinks').to.include('flex-shrink: 1');
    el.remove();
  });
});