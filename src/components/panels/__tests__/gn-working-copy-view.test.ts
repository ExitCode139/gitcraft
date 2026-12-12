/**
 * gn-working-copy-view — the S4b center-pane working copy.
 *
 * Task 6 covers the composer bar: subject input gating, create_commit
 * wiring, success cleanup + event fan-out, and Stage All gating/paths.
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
type MockInvoke = (command: string, args?: unknown) => Promise<unknown>;

let mockInvoke: MockInvoke = () => Promise.resolve(null);
const invokeCalls: Array<{ command: string; args: Record<string, unknown> }> = [];
let cbId = 0;

(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: Record<string, unknown>) => {
    invokeCalls.push({ command, args: args || {} });
    return mockInvoke(command, args);
  },
  transformCallback: () => cbId++,
};

// ── Imports (after Tauri mock) ─────────────────────────────────────────────
import { expect, fixture, html } from '@open-wc/testing';
import type { LitElement } from 'lit';
import type { StatusEntry } from '../../../types/git.types.ts';
import { resetRefOpLocks } from '../../../utils/ref-lock.ts';
import '../gn-working-copy-view.ts';

const REPO_PATH = '/test/repo';

function entry(
  path: string,
  status: StatusEntry['status'],
  isStaged: boolean,
  isConflicted = false
): StatusEntry {
  return { path, status, isStaged, isConflicted };
}

async function mountView(): Promise<LitElement> {
  const el = await fixture<LitElement>(html`
    <gn-working-copy-view .repositoryPath=${REPO_PATH}></gn-working-copy-view>
  `);
  // Let the initial get_status round-trip land.
  await new Promise((r) => setTimeout(r, 50));
  await el.updateComplete;
  return el;
}

function commitButton(el: LitElement): HTMLButtonElement {
  return el.shadowRoot!.querySelector<HTMLButtonElement>('.wc-commit-btn')!;
}

function stageAllButton(el: LitElement): HTMLButtonElement {
  return el.shadowRoot!.querySelector<HTMLButtonElement>('.wc-stage-all-btn')!;
}

function subjectInput(el: LitElement): HTMLInputElement {
  return el.shadowRoot!.querySelector<HTMLInputElement>('.wc-subject')!;
}

describe('gn-working-copy-view (composer)', () => {
  beforeEach(() => {
    invokeCalls.length = 0;
    mockInvoke = (command: string) => {
      if (command === 'get_status') return Promise.resolve([]);
      return Promise.resolve(null);
    };
  });

  it('disables Commit when the subject is empty', async () => {
    const el = await mountView();
    expect(commitButton(el).disabled).to.be.true;
  });

  it('disables Commit when the subject is whitespace only', async () => {
    const el = await mountView();
    const input = subjectInput(el);
    input.value = '   ';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await el.updateComplete;
    expect(commitButton(el).disabled).to.be.true;
  });

  it('Commit invokes create_commit with the message', async () => {
    const el = await mountView();
    const input = subjectInput(el);
    input.value = 'x';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await el.updateComplete;
    expect(commitButton(el).disabled).to.be.false;

    mockInvoke = (command: string) => {
      if (command === 'create_commit') {
        return Promise.resolve({
          oid: 'abc123',
          shortId: 'abc1234',
          message: 'x',
          summary: 'x',
          body: null,
          author: { name: 'T', email: 't@t.com', timestamp: 1 },
          committer: { name: 'T', email: 't@t.com', timestamp: 1 },
          parentIds: [],
          timestamp: 1,
        });
      }
      if (command === 'get_status') return Promise.resolve([]);
      return Promise.resolve(null);
    };

    commitButton(el).click();
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;

    const call = invokeCalls.find((c) => c.command === 'create_commit');
    expect(call, 'create_commit was invoked').to.exist;
    expect(call!.args.message).to.equal('x');
  });

  it('clears the subject and dispatches wc-committed on success', async () => {
    const el = await mountView();
    let committed = 0;
    let statusRefreshed = 0;
    const onCommitted = () => committed++;
    const onStatusRefresh = () => statusRefreshed++;
    window.addEventListener('wc-committed', onCommitted);
    window.addEventListener('status-refresh', onStatusRefresh);

    const input = subjectInput(el);
    input.value = 'hello';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await el.updateComplete;

    mockInvoke = (command: string) => {
      if (command === 'create_commit') {
        return Promise.resolve({
          oid: 'abc123',
          shortId: 'abc1234',
          message: 'hello',
          summary: 'hello',
          body: null,
          author: { name: 'T', email: 't@t.com', timestamp: 1 },
          committer: { name: 'T', email: 't@t.com', timestamp: 1 },
          parentIds: [],
          timestamp: 1,
        });
      }
      if (command === 'get_status') return Promise.resolve([]);
      return Promise.resolve(null);
    };

    commitButton(el).click();
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;

    expect(subjectInput(el).value, 'subject cleared').to.equal('');
    expect(committed, 'wc-committed dispatched').to.equal(1);
    expect(statusRefreshed, 'status-refresh dispatched').to.equal(1);
    window.removeEventListener('wc-committed', onCommitted);
    window.removeEventListener('status-refresh', onStatusRefresh);
  });

  it('disables Stage All when there are no unstaged entries', async () => {
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        return Promise.resolve([entry('a.txt', 'modified', true)]);
      }
      return Promise.resolve(null);
    };
    const el = await mountView();
    expect(stageAllButton(el).disabled).to.be.true;
  });

  it('Stage All invokes stage_files with only unstaged non-conflicted paths', async () => {
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        return Promise.resolve([
          entry('staged.txt', 'modified', true), // staged → excluded
          entry('dirty.txt', 'modified', false), // unstaged → included
          entry('conflict.txt', 'conflicted', false, true), // conflicted → excluded
          entry('new.txt', 'untracked', false), // untracked → included
        ]);
      }
      if (command === 'stage_files') return Promise.resolve(undefined);
      return Promise.resolve(null);
    };
    const el = await mountView();
    expect(stageAllButton(el).disabled).to.be.false;

    stageAllButton(el).click();
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;

    const call = invokeCalls.find((c) => c.command === 'stage_files');
    expect(call, 'stage_files was invoked').to.exist;
    expect(call!.args.paths).to.deep.equal(['dirty.txt', 'new.txt']);
  });
});

// ── Task 7: file table + checkbox bulk actions ─────────────────────────────

function fileRows(el: LitElement): HTMLElement[] {
  return Array.from(el.shadowRoot!.querySelectorAll<HTMLElement>('.wc-file-row'));
}

function groupHeaderCount(el: LitElement, group: string): number | null {
  const header = el.shadowRoot!.querySelector(`[data-group='${group}'] .wc-group-count`);
  return header ? Number(header.textContent) : null;
}

describe('gn-working-copy-view (file table)', () => {
  beforeEach(() => {
    invokeCalls.length = 0;
    mockInvoke = (command: string) => {
      if (command === 'get_status') return Promise.resolve([]);
      return Promise.resolve(null);
    };
  });

  it('renders the three groups with counts', async () => {
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        return Promise.resolve([
          entry('s.txt', 'modified', true),
          entry('c1.txt', 'modified', false),
          entry('c2.txt', 'deleted', false),
          entry('u.txt', 'untracked', false),
        ]);
      }
      return Promise.resolve(null);
    };
    const el = await mountView();
    expect(groupHeaderCount(el, 'staged')).to.equal(1);
    expect(groupHeaderCount(el, 'changes')).to.equal(2);
    expect(groupHeaderCount(el, 'untracked')).to.equal(1);
    expect(fileRows(el).length).to.equal(4);
  });

  it('maps each status to its letter badge', async () => {
    const cases: Array<[StatusEntry['status'], boolean, boolean, string]> = [
      ['new', false, false, 'A'],
      ['modified', false, false, 'M'],
      ['deleted', false, false, 'D'],
      ['renamed', false, false, 'R'],
      ['copied', false, false, 'C'],
      ['typechange', false, false, 'T'],
      ['untracked', false, false, 'U'],
      ['conflicted', false, true, '!'],
    ];
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        return Promise.resolve(
          cases.map(([status, staged, conflicted], i) =>
            entry(`f${i}.txt`, status, staged, conflicted)
          )
        );
      }
      return Promise.resolve(null);
    };
    const el = await mountView();
    // Rows render grouped (CHANGES before UNTRACKED), so assert the letter
    // per path rather than in insertion order.
    const lettersByPath = new Map<string, string>();
    for (const row of fileRows(el)) {
      lettersByPath.set(
        row.getAttribute('data-path') ?? '',
        row.querySelector('.wc-status-letter')!.textContent!.trim()
      );
    }
    for (let i = 0; i < cases.length; i++) {
      const [status, , , letter] = cases[i];
      expect(lettersByPath.get(`f${i}.txt`), `letter for ${status}`).to.equal(letter);
    }
  });

  it('shows bulk Stage when rows are checked and stages exactly the selection', async () => {
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        return Promise.resolve([
          entry('a.txt', 'modified', false),
          entry('b.txt', 'modified', false),
        ]);
      }
      if (command === 'stage_files') return Promise.resolve(undefined);
      return Promise.resolve(null);
    };
    const el = await mountView();

    const bulkStage = () =>
      el.shadowRoot!.querySelector<HTMLButtonElement>('.wc-bulk-stage-btn');
    expect(bulkStage(), 'no bulk buttons before selection').to.be.null;

    const checks = Array.from(
      el.shadowRoot!.querySelectorAll<HTMLInputElement>('.wc-file-check')
    );
    checks[0].checked = true;
    checks[0].dispatchEvent(new Event('change', { bubbles: true }));
    checks[1].checked = true;
    checks[1].dispatchEvent(new Event('change', { bubbles: true }));
    await el.updateComplete;

    expect(bulkStage(), 'bulk Stage appears with a selection').to.exist;
    bulkStage()!.click();
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;

    const call = invokeCalls.find((c) => c.command === 'stage_files');
    expect(call, 'stage_files was invoked').to.exist;
    expect(call!.args.paths).to.deep.equal(['a.txt', 'b.txt']);
  });

  it('bulk Stage drops conflicted entries from the selection (Review Focus #4)', async () => {
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        return Promise.resolve([
          entry('ok.txt', 'modified', false),
          entry('bad.txt', 'conflicted', false, true),
        ]);
      }
      if (command === 'stage_files') return Promise.resolve(undefined);
      return Promise.resolve(null);
    };
    const el = await mountView();

    const rows = fileRows(el);
    const checks = Array.from(
      el.shadowRoot!.querySelectorAll<HTMLInputElement>('.wc-file-check')
    );
    // Check both rows (conflicted included in the UI selection).
    for (const check of checks) {
      check.checked = true;
      check.dispatchEvent(new Event('change', { bubbles: true }));
    }
    await el.updateComplete;

    const bulkStage = el.shadowRoot!.querySelector<HTMLButtonElement>('.wc-bulk-stage-btn')!;
    bulkStage.click();
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;

    const call = invokeCalls.find((c) => c.command === 'stage_files');
    expect(call, 'stage_files was invoked').to.exist;
    expect(call!.args.paths).to.deep.equal(['ok.txt']);
    expect(rows.length).to.equal(2);
  });

  it('row click dispatches wc-file-selected with the entry', async () => {
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        return Promise.resolve([entry('target.txt', 'modified', false)]);
      }
      return Promise.resolve(null);
    };
    const el = await mountView();

    let selected: StatusEntry | null = null;
    el.addEventListener('wc-file-selected', (e: Event) => {
      selected = (e as CustomEvent).detail;
    });

    fileRows(el)[0].click();
    await el.updateComplete;

    expect(selected, 'wc-file-selected dispatched').to.exist;
    expect((selected as unknown as StatusEntry).path).to.equal('target.txt');
  });

  it('selected row carries the accent-tint class (S4a ruling carry-over)', async () => {
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        return Promise.resolve([
          entry('a.txt', 'modified', false),
          entry('b.txt', 'modified', false),
        ]);
      }
      return Promise.resolve(null);
    };
    const el = await mountView();

    fileRows(el)[1].click();
    await el.updateComplete;

    const rows = fileRows(el);
    expect(rows[0].classList.contains('selected'), 'unselected row plain').to.be
      .false;
    expect(rows[1].classList.contains('selected'), 'selected row tinted').to.be
      .true;
  });
});

// ── Task 8: diff column + chunk meta line ──────────────────────────────────

describe('gn-working-copy-view (diff column)', () => {
  beforeEach(() => {
    invokeCalls.length = 0;
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        return Promise.resolve([entry('m.txt', 'modified', false)]);
      }
      if (command === 'get_file_hunks') {
        return Promise.resolve({ hunks: [], totalAdditions: 0, totalDeletions: 0 });
      }
      return Promise.resolve(null);
    };
  });

  function metaText(el: LitElement): string {
    const meta = el.shadowRoot!.querySelector('.wc-diff-meta');
    return meta ? meta.textContent!.trim().replace(/\s+/g, ' ') : '';
  }

  async function clickFileRow(el: LitElement): Promise<void> {
    fileRows(el)[0].click();
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;
  }

  it('shows the diff column for the clicked file', async () => {
    const el = await mountView();
    expect(el.shadowRoot!.querySelector('gn-diff-view'), 'no diff before selection').to.be.null;

    await clickFileRow(el);

    const diffView = el.shadowRoot!.querySelector<HTMLElement>('gn-diff-view');
    expect(diffView, 'diff column appears for the selected file').to.exist;
    expect(
      (diffView as unknown as { file: StatusEntry | null }).file?.path
    ).to.equal('m.txt');
  });

  it('renders the plural chunk meta line', async () => {
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        return Promise.resolve([entry('m.txt', 'modified', false)]);
      }
      if (command === 'get_file_hunks') {
        return Promise.resolve({
          hunks: [{}, {}],
          totalAdditions: 5,
          totalDeletions: 0,
        });
      }
      return Promise.resolve(null);
    };
    const el = await mountView();
    await clickFileRow(el);
    expect(metaText(el)).to.equal('2 chunks, 5 insertions, 0 deletions');
  });

  it('renders the singular chunk meta line', async () => {
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        return Promise.resolve([entry('m.txt', 'modified', false)]);
      }
      if (command === 'get_file_hunks') {
        return Promise.resolve({
          hunks: [{}],
          totalAdditions: 0,
          totalDeletions: 1,
        });
      }
      return Promise.resolve(null);
    };
    const el = await mountView();
    await clickFileRow(el);
    expect(metaText(el)).to.equal('1 chunk, 0 insertions, 1 deletion');
  });
});

// ── S5b Task 7: per-row actions (⋮ overflow menu) ──────────────────────────

describe('gn-working-copy-view (row actions)', () => {
  /**
   * What the discard confirm answers. plugin-dialog's confirm() routes
   * through `plugin:dialog|message` and resolves `(result === 'Ok')` —
   * so the mock answers with the BUTTON LABELS, not booleans (scratch-
   * verified; mocking a nonexistent `plugin:dialog|confirm` silently
   * resolves the confirm to false and inverts both discard tests).
   */
  let confirmResponse: 'Ok' | 'Cancel' = 'Ok';
  let statusCalls = 0;

  beforeEach(() => {
    invokeCalls.length = 0;
    statusCalls = 0;
    confirmResponse = 'Ok';
    resetRefOpLocks();
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        statusCalls++;
        return Promise.resolve([]);
      }
      if (command === 'plugin:dialog|message') {
        return Promise.resolve(confirmResponse);
      }
      return Promise.resolve(null);
    };
  });

  function rowMenuButton(el: LitElement, path: string): HTMLButtonElement {
    const row = el.shadowRoot!.querySelector(`.wc-file-row[data-path='${path}']`);
    return row!.querySelector<HTMLButtonElement>('.wc-row-menu-btn')!;
  }

  function rowMenu(el: LitElement): HTMLElement | null {
    return el.shadowRoot!.querySelector<HTMLElement>('.wc-row-menu');
  }

  function menuItem(el: LitElement, cls: string): HTMLElement | null {
    return el.shadowRoot!.querySelector<HTMLElement>(`.wc-row-menu .${cls}`);
  }

  async function openMenu(el: LitElement, path: string): Promise<void> {
    rowMenuButton(el, path).click();
    await el.updateComplete;
  }

  it('the ⋮ button opens the menu without selecting the row; a second click closes it', async () => {
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        statusCalls++;
        return Promise.resolve([entry('a.txt', 'modified', false)]);
      }
      return Promise.resolve(null);
    };
    const el = await mountView();

    await openMenu(el, 'a.txt');
    expect(rowMenu(el) !== null, 'the menu opens').to.be.true;
    const row = el.shadowRoot!.querySelector(`.wc-file-row[data-path='a.txt']`);
    expect(
      row!.classList.contains('selected'),
      'the ⋮ click does not re-target the diff column'
    ).to.be.false;

    await openMenu(el, 'a.txt');
    expect(rowMenu(el) === null, 'a second ⋮ click closes the menu').to.be.true;
  });

  it('an outside click and Escape both close the open menu', async () => {
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        statusCalls++;
        return Promise.resolve([entry('a.txt', 'modified', false)]);
      }
      return Promise.resolve(null);
    };
    const el = await mountView();

    await openMenu(el, 'a.txt');
    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await el.updateComplete;
    expect(rowMenu(el) === null, 'an outside click closes the menu').to.be.true;

    await openMenu(el, 'a.txt');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await el.updateComplete;
    expect(rowMenu(el) === null, 'Escape closes the menu').to.be.true;
  });

  it('an unstaged row offers Stage, Discard, Open and Reveal — not Unstage', async () => {
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        statusCalls++;
        return Promise.resolve([entry('a.txt', 'modified', false)]);
      }
      return Promise.resolve(null);
    };
    const el = await mountView();
    await openMenu(el, 'a.txt');

    expect(menuItem(el, 'wc-menu-stage') !== null, 'Stage present').to.be.true;
    expect(menuItem(el, 'wc-menu-discard') !== null, 'Discard present').to.be.true;
    expect(menuItem(el, 'wc-menu-open') !== null, 'Open present').to.be.true;
    expect(menuItem(el, 'wc-menu-reveal') !== null, 'Reveal present').to.be.true;
    expect(menuItem(el, 'wc-menu-unstage') === null, 'Unstage absent').to.be.true;
  });

  it('a staged row offers Unstage — not Stage or Discard', async () => {
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        statusCalls++;
        return Promise.resolve([entry('a.txt', 'modified', true)]);
      }
      return Promise.resolve(null);
    };
    const el = await mountView();
    await openMenu(el, 'a.txt');

    expect(menuItem(el, 'wc-menu-unstage') !== null, 'Unstage present').to.be.true;
    expect(menuItem(el, 'wc-menu-stage') === null, 'Stage absent').to.be.true;
    expect(menuItem(el, 'wc-menu-discard') === null, 'Discard absent').to.be.true;
    expect(menuItem(el, 'wc-menu-open') !== null, 'Open present').to.be.true;
    expect(menuItem(el, 'wc-menu-reveal') !== null, 'Reveal present').to.be.true;
  });

  it('a conflicted row offers neither Stage nor Discard', async () => {
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        statusCalls++;
        return Promise.resolve([entry('bad.txt', 'conflicted', false, true)]);
      }
      return Promise.resolve(null);
    };
    const el = await mountView();
    await openMenu(el, 'bad.txt');

    expect(menuItem(el, 'wc-menu-stage') === null, 'Stage absent').to.be.true;
    expect(menuItem(el, 'wc-menu-discard') === null, 'Discard absent').to.be.true;
    expect(menuItem(el, 'wc-menu-open') !== null, 'Open present').to.be.true;
    expect(menuItem(el, 'wc-menu-reveal') !== null, 'Reveal present').to.be.true;
  });

  it('row Stage invokes stage_files with the single path, closes the menu and reloads', async () => {
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        statusCalls++;
        return Promise.resolve([entry('a.txt', 'modified', false)]);
      }
      if (command === 'stage_files') return Promise.resolve(undefined);
      return Promise.resolve(null);
    };
    const el = await mountView();
    await openMenu(el, 'a.txt');
    const before = statusCalls;

    menuItem(el, 'wc-menu-stage')!.click();
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;

    const call = invokeCalls.find((c) => c.command === 'stage_files');
    expect(call, 'stage_files was invoked').to.exist;
    expect(call!.args.paths).to.deep.equal(['a.txt']);
    expect(rowMenu(el) === null, 'the menu closes').to.be.true;
    expect(statusCalls, 'the list reloaded').to.be.greaterThan(before);
  });

  it('row Unstage invokes unstage_files with the single path', async () => {
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        statusCalls++;
        return Promise.resolve([entry('a.txt', 'modified', true)]);
      }
      if (command === 'unstage_files') return Promise.resolve(undefined);
      return Promise.resolve(null);
    };
    const el = await mountView();
    await openMenu(el, 'a.txt');

    menuItem(el, 'wc-menu-unstage')!.click();
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;

    const call = invokeCalls.find((c) => c.command === 'unstage_files');
    expect(call, 'unstage_files was invoked').to.exist;
    expect(call!.args.paths).to.deep.equal(['a.txt']);
  });

  it('cancelling the discard confirm leaves discard_changes uncalled (Review Focus #4)', async () => {
    confirmResponse = 'Cancel';
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        statusCalls++;
        return Promise.resolve([entry('a.txt', 'modified', false)]);
      }
      if (command === 'plugin:dialog|message') {
        return Promise.resolve(confirmResponse);
      }
      return Promise.resolve(null);
    };
    const el = await mountView();
    await openMenu(el, 'a.txt');

    menuItem(el, 'wc-menu-discard')!.click();
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;

    // `find` misses with `undefined`, not `null` — assert via some() so the
    // boolean stays honest (Ruling 1's trap, second edition).
    expect(
      invokeCalls.some((c) => c.command === 'discard_changes'),
      'no discard ran after the cancel'
    ).to.be.false;
    expect(
      invokeCalls.some((c) => c.command === 'plugin:dialog|message'),
      'the confirm was actually asked'
    ).to.be.true;
  });

  it('confirming the discard invokes discard_changes with the path and reloads', async () => {
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        statusCalls++;
        return Promise.resolve([entry('a.txt', 'modified', false)]);
      }
      if (command === 'plugin:dialog|message') {
        return Promise.resolve(confirmResponse);
      }
      if (command === 'discard_changes') return Promise.resolve(undefined);
      return Promise.resolve(null);
    };
    const el = await mountView();
    await openMenu(el, 'a.txt');
    const before = statusCalls;

    menuItem(el, 'wc-menu-discard')!.click();
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;

    const call = invokeCalls.find((c) => c.command === 'discard_changes');
    expect(call, 'discard_changes was invoked').to.exist;
    expect(call!.args.paths).to.deep.equal(['a.txt']);
    expect(statusCalls, 'the list reloaded').to.be.greaterThan(before);
  });

  it('Open in Editor invokes open_in_configured_editor with the repo and file path', async () => {
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        statusCalls++;
        return Promise.resolve([entry('a.txt', 'modified', false)]);
      }
      return Promise.resolve(null);
    };
    const el = await mountView();
    await openMenu(el, 'a.txt');

    menuItem(el, 'wc-menu-open')!.click();
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;

    const call = invokeCalls.find((c) => c.command === 'open_in_configured_editor');
    expect(call, 'open_in_configured_editor was invoked').to.exist;
    expect(call!.args.path).to.equal(REPO_PATH);
    expect(call!.args.filePath).to.equal('a.txt');
  });

  it('Reveal joins the repo and file path, then invokes reveal_in_file_manager', async () => {
    mockInvoke = (command: string, args?: unknown) => {
      if (command === 'get_status') {
        statusCalls++;
        return Promise.resolve([entry('a.txt', 'modified', false)]);
      }
      if (command === 'plugin:path|join') {
        const parts = (args as { paths?: string[] } | undefined)?.paths ?? [];
        return Promise.resolve(parts.join('/'));
      }
      return Promise.resolve(null);
    };
    const el = await mountView();
    await openMenu(el, 'a.txt');

    menuItem(el, 'wc-menu-reveal')!.click();
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;

    const call = invokeCalls.find((c) => c.command === 'reveal_in_file_manager');
    expect(call, 'reveal_in_file_manager was invoked').to.exist;
    expect(call!.args.path).to.equal(`${REPO_PATH}/a.txt`);
  });

  it('keeps the menu inside the viewport when its row sits at the bottom-right corner', async () => {
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        return Promise.resolve([entry('a.txt', 'modified', false)]);
      }
      return Promise.resolve(null);
    };
    const el = await mountView();
    const btn = rowMenuButton(el, 'a.txt');
    const real = btn.getBoundingClientRect();
    // Park the ⋮ button at the viewport's bottom-right corner: the raw anchor
    // (rect.right/rect.bottom) would drop the menu off-screen below.
    btn.getBoundingClientRect = () => ({
      ...real,
      right: window.innerWidth - 2,
      bottom: window.innerHeight - 2,
    });
    btn.click();
    await el.updateComplete;
    const menu = rowMenu(el);
    expect(menu, 'the menu opens').to.exist;
    const r = menu!.getBoundingClientRect();
    expect(r.top >= 0, 'the clamp keeps the menu off the top edge').to.be.true;
    expect(r.bottom <= window.innerHeight, 'the clamp keeps the menu off the bottom edge').to.be.true;
    expect(r.left >= 0, 'the clamp keeps the menu off the left edge').to.be.true;
    expect(r.right <= window.innerWidth, 'the clamp keeps the menu off the right edge').to.be.true;
    // Exact clamp targets: with the button parked at innerWidth − 2 /
    // innerHeight − 2, the right edge must land on innerWidth − 8 and the
    // bottom edge on innerHeight − 8 (±1px). Containment alone cannot tell a
    // correct clamp from one that slides the menu a whole width away from its
    // anchor: translateX(-100%) makes the rendered right edge equal style.left,
    // so writing style.left + dx under-shifts the box by the menu width.
    expect(
      Math.abs(r.right - (window.innerWidth - 8)),
      'the right edge clamps to innerWidth - 8'
    ).to.be.at.most(1);
    expect(
      Math.abs(r.bottom - (window.innerHeight - 8)),
      'the bottom edge clamps to innerHeight - 8'
    ).to.be.at.most(1);
  });
});