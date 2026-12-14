/**
 * ui-commit-detail (Tower UI rewrite, Task 5) — the commit drill-down.
 *
 * Ports gn-commit-detail-view's contract and pins to the prototype's
 * detail anatomy (docs/prototypes/2026-12-13-tower-replica.html
 * detailViewHtml): a `.view-head` with the back button, subject/author/date
 * and the oid chip, then the file rows with status badge, path and +/-
 * stats. A file click routes the diff to the dock
 * (`commit-file-selected`); the back button returns to the list
 * (`back-to-history`).
 *
 * Guardrail (same rule as the dock): the component NEVER dispatches window
 * events — composed custom events only.
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
let cbId = 0;
const invokeHistory: Array<{ command: string; args?: unknown }> = [];

let commitFiles: Array<{
  path: string;
  oldPath: string | null;
  status: string;
  additions: number;
  deletions: number;
}> = [];

(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: unknown) => {
    invokeHistory.push({ command, args });
    if (command === 'get_commit_files') return Promise.resolve(commitFiles);
    return Promise.resolve(null);
  },
  transformCallback: () => cbId++,
};

// ── Imports (after Tauri mock) ─────────────────────────────────────────────
import { expect } from '@open-wc/testing';
import type { Commit } from '../../../types/git.types.ts';
import '../ui-commit-detail.ts';
import type { UiCommitDetail } from '../ui-commit-detail.ts';

const REPO_PATH = '/test/repo';
const OID_A = 'a'.repeat(40);
const OID_B = 'b'.repeat(40);

function makeCommit(overrides: Partial<Commit> = {}): Commit {
  return {
    oid: OID_A,
    shortId: 'aaaaaaa',
    message: 'Fix the widget\n\nLong body',
    summary: 'Fix the widget',
    body: 'Long body',
    author: { name: 'Jane Doe', email: 'jane@example.com', timestamp: 1700000000 },
    committer: { name: 'Jane Doe', email: 'jane@example.com', timestamp: 1700000000 },
    parentIds: [],
    timestamp: 1700000000,
    ...overrides,
  };
}

async function mountView(opts: {
  commitOid?: string | null;
  commit?: Commit | null;
} = {}): Promise<UiCommitDetail> {
  const el = document.createElement('ui-commit-detail') as UiCommitDetail;
  el.repositoryPath = REPO_PATH;
  el.commitOid = opts.commitOid ?? OID_A;
  el.commit = opts.commit ?? null;
  document.body.appendChild(el);
  await el.updateComplete;
  await new Promise((r) => setTimeout(r, 30));
  await el.updateComplete;
  return el;
}

async function waitFor<T extends Element>(
  el: UiCommitDetail,
  sel: string
): Promise<T> {
  for (let i = 0; i < 60; i++) {
    const found = el.shadowRoot!.querySelector(sel) as T | null;
    if (found) return found;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`never found ${sel}`);
}

function fileRows(el: UiCommitDetail): Element[] {
  return Array.from(el.shadowRoot!.querySelectorAll('.file-row'));
}

beforeEach(() => {
  invokeHistory.length = 0;
  commitFiles = [];
});

describe('ui-commit-detail (Tower Task 5)', () => {
  it('lists files with add/delete stats and the file count label', async () => {
    commitFiles = [
      { path: 'a.ts', oldPath: null, status: 'modified', additions: 3, deletions: 1 },
      { path: 'b.ts', oldPath: null, status: 'new', additions: 10, deletions: 0 },
    ];
    const el = await mountView();

    const label = await waitFor(el, '.files-label');
    expect(label.textContent).to.contain('Files changed (2)');
    const rows = fileRows(el);
    expect(rows, 'one row per file').to.have.length(2);
    expect(rows[0].textContent).to.include('a.ts');
    expect(rows[0].textContent).to.include('+3');
    expect(rows[0].textContent).to.include('-1');
    expect(rows[1].textContent).to.include('b.ts');
    expect(rows[1].textContent).to.include('+10');
    // Zero deletions are omitted (the convention the old view pinned).
    expect(rows[1].textContent).to.not.include('-0');
    el.remove();
  });

  it('status badges carry the file status', async () => {
    commitFiles = [
      { path: 'a.ts', oldPath: null, status: 'modified', additions: 1, deletions: 0 },
      { path: 'gone.ts', oldPath: null, status: 'deleted', additions: 0, deletions: 4 },
    ];
    const el = await mountView();
    const rows = fileRows(el);
    expect(rows[0].querySelector('.st-badge')?.textContent).to.equal('M');
    expect(rows[1].querySelector('.st-badge')?.textContent).to.equal('D');
    el.remove();
  });

  it('rename rows show old → new path', async () => {
    commitFiles = [
      { path: 'new.ts', oldPath: 'old.ts', status: 'renamed', additions: 0, deletions: 0 },
    ];
    const el = await mountView();
    const row = await waitFor(el, '.file-row');
    expect(row.textContent).to.include('old.ts');
    expect(row.textContent).to.include('new.ts');
    el.remove();
  });

  it('file click dispatches commit-file-selected with the oid and path', async () => {
    commitFiles = [
      { path: 'a.ts', oldPath: null, status: 'modified', additions: 3, deletions: 1 },
    ];
    const el = await mountView();
    const row = await waitFor(el, '.file-row');

    const events: Array<{ commitOid: string; filePath: string }> = [];
    el.addEventListener('commit-file-selected', (e) => {
      events.push((e as CustomEvent<{ commitOid: string; filePath: string }>).detail);
    });

    (row as HTMLElement).click();
    expect(events, 'one commit-file-selected').to.have.length(1);
    expect(events[0]).to.deep.equal({ commitOid: OID_A, filePath: 'a.ts' });
    el.remove();
  });

  it('back button dispatches back-to-history', async () => {
    commitFiles = [
      { path: 'a.ts', oldPath: null, status: 'modified', additions: 1, deletions: 0 },
    ];
    const el = await mountView();
    const back = await waitFor(el, '.cdv-back');
    expect(back.textContent, 'the back button is labeled').to.include('Back to history');

    let fired = 0;
    el.addEventListener('back-to-history', () => {
      fired++;
    });

    (back as HTMLElement).click();
    expect(fired, 'back-to-history dispatched once').to.equal(1);
    el.remove();
  });

  it('refetches when commitOid changes', async () => {
    commitFiles = [
      { path: 'a.ts', oldPath: null, status: 'modified', additions: 1, deletions: 0 },
    ];
    const el = await mountView({ commitOid: OID_A });
    await waitFor(el, '.file-row');

    el.commitOid = OID_B;
    await el.updateComplete;
    await new Promise((r) => setTimeout(r, 30));
    await el.updateComplete;

    const oids = invokeHistory
      .filter((h) => h.command === 'get_commit_files')
      .map((h) => (h.args as { commitOid?: string }).commitOid);
    expect(oids, 'fetched once per oid, in order').to.deep.equal([OID_A, OID_B]);
    el.remove();
  });

  it('header shows subject, author, date and short oid', async () => {
    commitFiles = [];
    const el = await mountView({ commit: makeCommit() });

    const header = await waitFor(el, '.view-head');
    expect(header.textContent).to.include('Fix the widget');
    expect(header.textContent).to.include('Jane Doe');
    expect(header.textContent).to.include('aaaaaaa');
    const date = header.querySelector('.cdv-date');
    expect(date, 'a date is rendered').to.exist;
    expect(date!.textContent!.trim().length, 'date text is non-empty').to.be.greaterThan(0);
    el.remove();
  });

  it('header falls back to the truncated oid when commit is null', async () => {
    commitFiles = [
      { path: 'a.ts', oldPath: null, status: 'modified', additions: 1, deletions: 0 },
    ];
    const el = await mountView({ commitOid: 'f'.repeat(40), commit: null });

    const header = await waitFor(el, '.view-head');
    expect(header.textContent).to.include('fffffff');
    // The file list still works without commit metadata.
    expect(fileRows(el), 'files still listed').to.have.length(1);
    el.remove();
  });

  it('empty state for a commit with no files', async () => {
    commitFiles = [];
    const el = await mountView({ commit: makeCommit() });

    const empty = await waitFor(el, '.cdv-empty');
    expect(empty.textContent).to.include('No files');
    expect(fileRows(el), 'no file rows').to.have.length(0);
    el.remove();
  });
});