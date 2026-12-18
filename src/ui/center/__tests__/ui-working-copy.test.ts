/**
 * ui-working-copy (Tower UI rewrite, Task 6) — the center working-copy pane.
 *
 * Ports gn-working-copy-view's contract and pins onto the prototype's
 * anatomy (docs/prototypes/2026-12-13-tower-replica.html workingCopyHtml):
 * sticky `.wc-group-label` groups (Staged Changes / Changes / Untracked)
 * over `.wc-file` rows with colored `.st-badge` chips and hover file-actions
 * (Stage/Unstage + Discard), and the bottom `#wc-composer` (summary input,
 * description textarea, "on <branch>" hint, Commit with the prototype's
 * disabled gating).
 *
 * The diff no longer lives in this pane: a row click announces
 * `wc-file-selected`, which the shell routes to the detail dock (far right).
 * These tests pin the file list, the row actions, the event, and the
 * composer — not a diff surface.
 *
 * Shell contract (pinned by app-shell-right-panel-retirement.test.ts):
 * public async stageAll()/unstageAll() — the `s`/`u` shortcuts call them
 * directly; the window `stage-all`/`unstage-all` broadcast stays DEAD.
 * After a successful commit the view fires window `wc-committed` +
 * `status-refresh`; it listens for `status-refresh` to stay honest when
 * other surfaces stage/discard.
 *
 * Guardrail (same rule as the dock): the component NEVER dispatches
 * window events except the two post-commit refresh channels.
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
type MockInvoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;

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
import { dragDropService } from '../../../services/drag-drop.service.ts';
import { uiStore } from '../../../stores/ui.store.ts';
import '../ui-working-copy.ts';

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
    <ui-working-copy .repositoryPath=${REPO_PATH}></ui-working-copy>
  `);
  // Let the initial get_status round-trip land.
  await new Promise((r) => setTimeout(r, 50));
  await el.updateComplete;
  return el;
}

function commitButton(el: LitElement): HTMLButtonElement {
  return el.shadowRoot!.querySelector<HTMLButtonElement>('.wc-commit-btn')!;
}

function summaryInput(el: LitElement): HTMLInputElement {
  return el.shadowRoot!.querySelector<HTMLInputElement>('.wc-summary')!;
}

function descArea(el: LitElement): HTMLTextAreaElement {
  return el.shadowRoot!.querySelector<HTMLTextAreaElement>('.wc-desc')!;
}

function fileRows(el: LitElement): HTMLElement[] {
  return Array.from(el.shadowRoot!.querySelectorAll<HTMLElement>('.wc-file'));
}

function rowFor(el: LitElement, path: string): HTMLElement {
  return el.shadowRoot!.querySelector(`.wc-file[data-path='${path}']`)!;
}

function actionButton(el: LitElement, path: string, action: string): HTMLElement | null {
  return rowFor(el, path).querySelector(`.file-actions [data-action='${action}']`);
}

function groupCount(el: LitElement, group: string): number | null {
  const count = el.shadowRoot!.querySelector(`[data-group='${group}'] .wc-group-count`);
  return count ? Number(count.textContent) : null;
}

function typeInto(el: LitElement, selector: string, value: string): void {
  const field = el.shadowRoot!.querySelector(selector) as
    | HTMLInputElement
    | HTMLTextAreaElement;
  field.value = value;
  field.dispatchEvent(new Event('input', { bubbles: true }));
}

const COMMIT_OK = {
  oid: 'abc123',
  shortId: 'abc1234',
  message: 'x',
  summary: 'x',
  body: null,
  author: { name: 'T', email: 't@t.com', timestamp: 1 },
  committer: { name: 'T', email: 't@t.com', timestamp: 1 },
  parentIds: [],
  timestamp: 1,
};

describe('ui-working-copy (composer)', () => {
  beforeEach(() => {
    invokeCalls.length = 0;
    resetRefOpLocks();
    mockInvoke = (command: string) => {
      if (command === 'get_status') return Promise.resolve([]);
      return Promise.resolve(null);
    };
  });

  it('disables Commit when the summary is empty', async () => {
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        return Promise.resolve([entry('s.txt', 'modified', true)]);
      }
      return Promise.resolve(null);
    };
    const el = await mountView();
    expect(commitButton(el).disabled, 'staged present, summary empty').to.be.true;
  });

  it('disables Commit when the summary is whitespace only', async () => {
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        return Promise.resolve([entry('s.txt', 'modified', true)]);
      }
      return Promise.resolve(null);
    };
    const el = await mountView();
    typeInto(el, '.wc-summary', '   ');
    await el.updateComplete;
    expect(commitButton(el).disabled, 'whitespace summary').to.be.true;
  });

  it('disables Commit when nothing is staged (prototype gating)', async () => {
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        return Promise.resolve([entry('dirty.txt', 'modified', false)]);
      }
      return Promise.resolve(null);
    };
    const el = await mountView();
    typeInto(el, '.wc-summary', 'x');
    await el.updateComplete;
    expect(commitButton(el).disabled, 'unstaged-only repo cannot commit').to.be.true;
  });

  it('Commit invokes create_commit with the summary message', async () => {
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        return Promise.resolve([entry('s.txt', 'modified', true)]);
      }
      if (command === 'create_commit') return Promise.resolve(COMMIT_OK);
      return Promise.resolve(null);
    };
    const el = await mountView();
    typeInto(el, '.wc-summary', 'x');
    await el.updateComplete;
    expect(commitButton(el).disabled, 'staged + summary enables Commit').to.be.false;

    commitButton(el).click();
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;

    const call = invokeCalls.find((c) => c.command === 'create_commit');
    expect(call, 'create_commit was invoked').to.exist;
    expect(call!.args.message).to.equal('x');
  });

  it('Commit joins the description below the summary', async () => {
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        return Promise.resolve([entry('s.txt', 'modified', true)]);
      }
      if (command === 'create_commit') return Promise.resolve(COMMIT_OK);
      return Promise.resolve(null);
    };
    const el = await mountView();
    typeInto(el, '.wc-summary', 'x');
    typeInto(el, '.wc-desc', 'body line');
    await el.updateComplete;

    commitButton(el).click();
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;

    const call = invokeCalls.find((c) => c.command === 'create_commit');
    expect(call!.args.message, 'summary + blank line + body').to.equal('x\n\nbody line');
  });

  it('clears the composer and dispatches wc-committed on success', async () => {
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        return Promise.resolve([entry('s.txt', 'modified', true)]);
      }
      if (command === 'create_commit') return Promise.resolve(COMMIT_OK);
      return Promise.resolve(null);
    };
    const el = await mountView();
    let committed = 0;
    let statusRefreshed = 0;
    const onCommitted = (): void => {
      committed++;
    };
    const onStatusRefresh = (): void => {
      statusRefreshed++;
    };
    window.addEventListener('wc-committed', onCommitted);
    window.addEventListener('status-refresh', onStatusRefresh);

    typeInto(el, '.wc-summary', 'hello');
    typeInto(el, '.wc-desc', 'body');
    await el.updateComplete;
    commitButton(el).click();
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;

    expect(summaryInput(el).value, 'summary cleared').to.equal('');
    expect(descArea(el).value, 'description cleared').to.equal('');
    expect(committed, 'wc-committed dispatched').to.equal(1);
    expect(statusRefreshed, 'status-refresh dispatched').to.equal(1);
    window.removeEventListener('wc-committed', onCommitted);
    window.removeEventListener('status-refresh', onStatusRefresh);
  });

  it('hides Stage all when there are no unstaged entries', async () => {
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        return Promise.resolve([entry('s.txt', 'modified', true)]);
      }
      return Promise.resolve(null);
    };
    const el = await mountView();
    expect(
      el.shadowRoot!.querySelector('.wc-stage-all-btn') === null,
      'no Stage all button with nothing to stage'
    ).to.be.true;
  });

  it('Stage all invokes stage_files with unstaged non-conflicted paths only', async () => {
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
    const btn = el.shadowRoot!.querySelector<HTMLButtonElement>('.wc-stage-all-btn');
    expect(btn, 'Stage all button present').to.exist;

    btn!.click();
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;

    const call = invokeCalls.find((c) => c.command === 'stage_files');
    expect(call, 'stage_files was invoked').to.exist;
    expect(call!.args.paths).to.deep.equal(['dirty.txt', 'new.txt']);
  });

  it('hides Unstage all when nothing is staged', async () => {
    const el = await mountView(); // empty repo
    expect(
      el.shadowRoot!.querySelector('.wc-unstage-all-btn') === null,
      'no Unstage all button with an empty staged group'
    ).to.be.true;
  });

  it('Unstage all invokes unstage_files with the whole staged set', async () => {
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        return Promise.resolve([
          entry('a.txt', 'modified', true),
          entry('b.txt', 'deleted', true),
        ]);
      }
      if (command === 'unstage_files') return Promise.resolve(undefined);
      return Promise.resolve(null);
    };
    const el = await mountView();
    const btn = el.shadowRoot!.querySelector<HTMLButtonElement>('.wc-unstage-all-btn');
    expect(btn, 'Unstage all button present').to.exist;

    btn!.click();
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;

    const call = invokeCalls.find((c) => c.command === 'unstage_files');
    expect(call, 'unstage_files was invoked').to.exist;
    expect(call!.args.paths).to.deep.equal(['a.txt', 'b.txt']);
  });

  it('the public stageAll() re-reads the working tree before staging', async () => {
    // The list the shortcut sees may be stale (watcher burst / repo switch):
    // the FIRST load is empty, the re-read inside stageAll() lands the files.
    let calls = 0;
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        calls++;
        return Promise.resolve(
          calls === 1 ? [] : [entry('dirty.txt', 'modified', false)]
        );
      }
      if (command === 'stage_files') return Promise.resolve(undefined);
      return Promise.resolve(null);
    };
    const el = await mountView();
    await (el as unknown as { stageAll: () => Promise<void> }).stageAll();

    const call = invokeCalls.find((c) => c.command === 'stage_files');
    expect(call, 'stage_files was invoked off the FRESH list').to.exist;
    expect(call!.args.paths).to.deep.equal(['dirty.txt']);
  });

  it('the public unstageAll() includes conflicted staged entries', async () => {
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        return Promise.resolve([
          entry('a.txt', 'modified', true),
          entry('bad.txt', 'conflicted', true, true), // staged AND conflicted
        ]);
      }
      if (command === 'unstage_files') return Promise.resolve(undefined);
      return Promise.resolve(null);
    };
    const el = await mountView();
    await (el as unknown as { unstageAll: () => Promise<void> }).unstageAll();

    const call = invokeCalls.find((c) => c.command === 'unstage_files');
    expect(call, 'unstage_files was invoked').to.exist;
    expect(call!.args.paths, 'the conflicted staged side still unstages').to.deep.equal([
      'a.txt',
      'bad.txt',
    ]);
  });
});

describe('ui-working-copy (file table)', () => {
  beforeEach(() => {
    invokeCalls.length = 0;
    resetRefOpLocks();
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
    expect(groupCount(el, 'staged')).to.equal(1);
    expect(groupCount(el, 'changes')).to.equal(2);
    expect(groupCount(el, 'untracked')).to.equal(1);
    expect(fileRows(el).length, 'one row per entry').to.equal(4);
  });

  it('hides the Untracked group when there are no untracked files', async () => {
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        return Promise.resolve([entry('c1.txt', 'modified', false)]);
      }
      return Promise.resolve(null);
    };
    const el = await mountView();
    expect(
      el.shadowRoot!.querySelector("[data-group='untracked']") === null,
      'empty Untracked group renders nothing'
    ).to.be.true;
  });

  it('shows the staged empty state', async () => {
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        return Promise.resolve([entry('c1.txt', 'modified', false)]);
      }
      return Promise.resolve(null);
    };
    const el = await mountView();
    const empty = el.shadowRoot!.querySelector('.side-empty');
    expect(empty, 'the staged empty state renders').to.exist;
    expect(empty!.textContent).to.contain('Nothing staged');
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
    // Rows render grouped, so assert the letter per path rather than by index.
    const lettersByPath = new Map<string, string>();
    for (const row of fileRows(el)) {
      lettersByPath.set(
        row.getAttribute('data-path') ?? '',
        row.querySelector('.st-badge')!.textContent!.trim()
      );
    }
    for (let i = 0; i < cases.length; i++) {
      const [status, , , letter] = cases[i];
      expect(lettersByPath.get(`f${i}.txt`), `letter for ${status}`).to.equal(letter);
    }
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

  it('the clicked row carries the selected class', async () => {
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

    rowFor(el, 'b.txt').click();
    await el.updateComplete;

    expect(rowFor(el, 'a.txt').classList.contains('selected'), 'plain').to.be.false;
    expect(rowFor(el, 'b.txt').classList.contains('selected'), 'tinted').to.be.true;
  });

  it('a window status-refresh reloads the list', async () => {
    let calls = 0;
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        calls++;
        return Promise.resolve([]);
      }
      return Promise.resolve(null);
    };
    const el = await mountView();
    const before = calls;
    window.dispatchEvent(new CustomEvent('status-refresh'));
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;
    expect(calls, 'the list re-read after the refresh channel').to.be.greaterThan(before);
  });
});

describe('ui-working-copy (hover file actions)', () => {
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

  it('an unstaged row offers Stage and Discard — not Unstage', async () => {
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        statusCalls++;
        return Promise.resolve([entry('a.txt', 'modified', false)]);
      }
      return Promise.resolve(null);
    };
    const el = await mountView();
    expect(actionButton(el, 'a.txt', 'stage'), 'Stage present').to.exist;
    expect(actionButton(el, 'a.txt', 'discard'), 'Discard present').to.exist;
    expect(actionButton(el, 'a.txt', 'unstage') === null, 'Unstage absent').to.be.true;
  });

  it('a staged row offers Unstage only — not Stage or Discard', async () => {
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        statusCalls++;
        return Promise.resolve([entry('a.txt', 'modified', true)]);
      }
      return Promise.resolve(null);
    };
    const el = await mountView();
    expect(actionButton(el, 'a.txt', 'unstage'), 'Unstage present').to.exist;
    expect(actionButton(el, 'a.txt', 'stage') === null, 'Stage absent').to.be.true;
    expect(
      actionButton(el, 'a.txt', 'discard') === null,
      'Discard absent (old Review Focus ruling)'
    ).to.be.true;
  });

  it('a conflicted row offers no row actions', async () => {
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        statusCalls++;
        return Promise.resolve([entry('bad.txt', 'conflicted', false, true)]);
      }
      return Promise.resolve(null);
    };
    const el = await mountView();
    const row = rowFor(el, 'bad.txt');
    expect(
      row.querySelector('.file-actions button') === null,
      'the merge editor owns conflict resolution'
    ).to.be.true;
  });

  it('row Stage invokes stage_files with the single path, reloads, and does not select the row', async () => {
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        statusCalls++;
        return Promise.resolve([entry('a.txt', 'modified', false)]);
      }
      if (command === 'stage_files') return Promise.resolve(undefined);
      return Promise.resolve(null);
    };
    const el = await mountView();
    let selectedFired = 0;
    el.addEventListener('wc-file-selected', () => selectedFired++);
    const before = statusCalls;

    actionButton(el, 'a.txt', 'stage')!.click();
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;

    const call = invokeCalls.find((c) => c.command === 'stage_files');
    expect(call, 'stage_files was invoked').to.exist;
    expect(call!.args.paths).to.deep.equal(['a.txt']);
    expect(statusCalls, 'the list reloaded').to.be.greaterThan(before);
    expect(selectedFired, 'the action click does not re-target the diff').to.equal(0);
    expect(rowFor(el, 'a.txt').classList.contains('selected'), 'row stays unselected').to
      .be.false;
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

    actionButton(el, 'a.txt', 'unstage')!.click();
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;

    const call = invokeCalls.find((c) => c.command === 'unstage_files');
    expect(call, 'unstage_files was invoked').to.exist;
    expect(call!.args.paths).to.deep.equal(['a.txt']);
  });

  it('cancelling the discard confirm leaves discard_changes uncalled', async () => {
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

    actionButton(el, 'a.txt', 'discard')!.click();
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;

    // `find` misses with `undefined`, not `null` — assert via some() so the
    // boolean stays honest.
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
    const before = statusCalls;

    actionButton(el, 'a.txt', 'discard')!.click();
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;

    const call = invokeCalls.find((c) => c.command === 'discard_changes');
    expect(call, 'discard_changes was invoked').to.exist;
    expect(call!.args.paths).to.deep.equal(['a.txt']);
    expect(statusCalls, 'the list reloaded').to.be.greaterThan(before);
  });
});

describe('ui-working-copy (diff moved to the dock)', () => {
  beforeEach(() => {
    invokeCalls.length = 0;
    resetRefOpLocks();
    mockInvoke = (command: string) => {
      if (command === 'get_status') return Promise.resolve([]);
      return Promise.resolve(null);
    };
  });

  function oneFile(): void {
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        return Promise.resolve([entry('m.txt', 'modified', false)]);
      }
      return Promise.resolve(null);
    };
  }

  async function clickFirstRow(el: LitElement): Promise<void> {
    fileRows(el)[0].click();
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;
  }

  it('renders no embedded diff surface (the diff lives in the dock)', async () => {
    oneFile();
    const el = await mountView();
    await clickFirstRow(el);
    // The working-tree diff moved to the shell's detail dock, so the pane owns
    // no diff column, placeholder, or ui-diff-view any more — and it no longer
    // fetches hunks for an inline surface.
    expect(
      el.shadowRoot!.querySelector('.wc-diff-column'),
      'no embedded diff column'
    ).to.be.null;
    expect(
      el.shadowRoot!.querySelector('.wc-diff-placeholder'),
      'no embedded placeholder'
    ).to.be.null;
    expect(
      el.shadowRoot!.querySelector('ui-diff-view'),
      'no embedded diff view'
    ).to.be.null;
    expect(
      invokeCalls.some((c) => c.command === 'get_file_hunks'),
      'no inline hunk fetch'
    ).to.be.false;
  });

  it('row click highlights the row and announces the file for the dock', async () => {
    oneFile();
    const el = await mountView();
    const announced: string[] = [];
    el.addEventListener('wc-file-selected', (e: Event) => {
      announced.push((e as CustomEvent<StatusEntry>).detail.path);
    });

    await clickFirstRow(el);

    expect(announced, 'the file is announced for the dock').to.deep.equal(['m.txt']);
    expect(
      fileRows(el)[0].classList.contains('selected'),
      'the clicked row is highlighted'
    ).to.be.true;
  });
});

describe('ui-working-copy (optimistic stage/unstage)', () => {
  beforeEach(() => {
    invokeCalls.length = 0;
    resetRefOpLocks();
    mockInvoke = (command: string) => {
      if (command === 'get_status') return Promise.resolve([]);
      return Promise.resolve(null);
    };
  });

  // A stateful staging mock: stage_files/unstage_files move entries between
  // pools the way the real index does, and get_status returns the union. The
  // status adjustments mirror what the backend status scan reports for the
  // resulting state (a staged new file is 'new', an unstaged new file is
  // 'untracked'), and dual-state paths collapse the way git collapses them
  // (MM stages to one entry, MM unstages to the worktree delta).
  function statefulStaging(initial: StatusEntry[]) {
    let staged = initial.filter((e) => e.isStaged);
    let unstaged = initial.filter((e) => !e.isStaged);
    let stageDelayMs = 0;
    let unstageDelayMs = 0;
    let failMutations = false;

    const runWithDelay = (delayMs: number, run: () => void) =>
      delayMs > 0
        ? new Promise<void>((resolve) =>
            setTimeout(() => {
              run();
              resolve();
            }, delayMs)
          )
        : Promise.resolve().then(run);

    return {
      withStageDelay(ms: number) {
        stageDelayMs = ms;
        return this;
      },
      withUnstageDelay(ms: number) {
        unstageDelayMs = ms;
        return this;
      },
      fail() {
        failMutations = true;
        return this;
      },
      mock: ((command: string, args?: Record<string, unknown>) => {
        if (command === 'get_status') {
          return Promise.resolve([...staged, ...unstaged]);
        }
        if (command === 'stage_files') {
          const paths = (args?.paths as string[]) ?? [];
          return runWithDelay(stageDelayMs, () => {
            if (failMutations) return;
            const moving = unstaged.filter((f) => paths.includes(f.path));
            unstaged = unstaged.filter((f) => !paths.includes(f.path));
            for (const f of moving) {
              const existing = staged.findIndex((s) => s.path === f.path);
              const next = {
                ...f,
                isStaged: true,
                status: f.status === 'untracked' ? ('new' as const) : f.status,
              };
              if (existing >= 0) {
                // git collapses MM to a single staged entry: the worktree side
                // merges into the index side (a staged-NEW path stays 'new').
                const prev = staged[existing];
                staged = staged.map((s, i) =>
                  i === existing
                    ? { ...next, status: prev.status === 'new' ? 'new' : f.status }
                    : s
                );
              } else {
                staged = [...staged, next];
              }
            }
          });
        }
        if (command === 'unstage_files') {
          const paths = (args?.paths as string[]) ?? [];
          return runWithDelay(unstageDelayMs, () => {
            if (failMutations) return;
            const moving = staged.filter((f) => paths.includes(f.path));
            staged = staged.filter((f) => !paths.includes(f.path));
            for (const f of moving) {
              const existing = unstaged.findIndex((u) => u.path === f.path);
              if (existing >= 0) {
                // git reset collapses MM back to the worktree delta; a staged
                // NEW path falls out of the index entirely (→ untracked).
                unstaged = unstaged.map((u, i) =>
                  i === existing
                    ? { ...u, status: f.status === 'new' ? ('untracked' as const) : u.status }
                    : u
                );
              } else {
                unstaged = [
                  ...unstaged,
                  {
                    ...f,
                    isStaged: false,
                    status: f.status === 'new' ? ('untracked' as const) : f.status,
                  },
                ];
              }
            }
          });
        }
        return Promise.resolve(null);
      }) as MockInvoke,
    };
  }

  function groupCounts(el: LitElement): {
    staged: number;
    changes: number;
    untracked: number;
  } {
    return {
      staged: groupCount(el, 'staged') ?? 0,
      changes: groupCount(el, 'changes') ?? 0,
      untracked: groupCount(el, 'untracked') ?? 0,
    };
  }

  // A dual-state path (MM) renders TWO rows sharing data-path — pick the one
  // carrying the given action, not just the first match.
  function clickRowAction(el: LitElement, path: string, action: string): void {
    for (const row of fileRows(el)) {
      if (row.getAttribute('data-path') !== path) continue;
      const btn = row.querySelector<HTMLElement>(`[data-action='${action}']`);
      if (btn) {
        btn.click();
        return;
      }
    }
    throw new Error(`no row for ${path} with action ${action}`);
  }

  it('row Stage moves the file to Staged before stage_files resolves', async () => {
    const sm = statefulStaging([entry('a.txt', 'modified', false)]).withStageDelay(300);
    mockInvoke = sm.mock;
    const el = await mountView();
    expect(groupCounts(el).staged, 'nothing staged initially').to.equal(0);

    actionButton(el, 'a.txt', 'stage')!.click();
    // stage_files is still in flight (300 ms) — the row must ALREADY have moved.
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;

    const counts = groupCounts(el);
    expect(counts.staged, 'optimistically staged').to.equal(1);
    expect(counts.changes, 'left the Changes group').to.equal(0);
  });

  it('row Stage failure reverts the optimistic move', async () => {
    const sm = statefulStaging([entry('a.txt', 'modified', false)]).fail();
    mockInvoke = sm.mock;
    const el = await mountView();

    actionButton(el, 'a.txt', 'stage')!.click();
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;

    const counts = groupCounts(el);
    expect(counts.changes, 'the row is back in Changes').to.equal(1);
    expect(counts.staged, 'nothing stayed staged').to.equal(0);
  });

  it('row Unstage moves a staged file to Changes before unstage_files resolves', async () => {
    const sm = statefulStaging([entry('a.txt', 'modified', true)]).withUnstageDelay(300);
    mockInvoke = sm.mock;
    const el = await mountView();

    actionButton(el, 'a.txt', 'unstage')!.click();
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;

    const counts = groupCounts(el);
    expect(counts.changes, 'optimistically unstaged').to.equal(1);
    expect(counts.staged).to.equal(0);
  });

  it('unstaging a staged-new file lands it in Untracked', async () => {
    const sm = statefulStaging([entry('n.txt', 'new', true)]);
    mockInvoke = sm.mock;
    const el = await mountView();

    actionButton(el, 'n.txt', 'unstage')!.click();
    await new Promise((r) => setTimeout(r, 80));
    await el.updateComplete;

    const counts = groupCounts(el);
    expect(counts.untracked, 'the Untracked group appeared').to.equal(1);
    expect(counts.staged).to.equal(0);
  });

  it('staging the unstaged side of a dual-state file collapses to one Staged row', async () => {
    // MM: a.txt is staged AND carries a further worktree edit. Staging the
    // worktree side must not duplicate the path — git collapses MM to a single
    // staged entry, and so must the optimistic move.
    const sm = statefulStaging([
      entry('a.txt', 'modified', true),
      entry('a.txt', 'modified', false),
    ]);
    mockInvoke = sm.mock;
    const el = await mountView();
    expect(fileRows(el), 'two rows share the path').to.have.length(2);

    clickRowAction(el, 'a.txt', 'stage');
    await new Promise((r) => setTimeout(r, 80));
    await el.updateComplete;

    const counts = groupCounts(el);
    expect(counts.staged, 'one staged row remains').to.equal(1);
    expect(counts.changes, 'the worktree row collapsed into it').to.equal(0);
    expect(fileRows(el), 'no duplicate row').to.have.length(1);
  });

  it('Stage all moves every unstaged row to Staged before the mutation resolves', async () => {
    const sm = statefulStaging([
      entry('a.txt', 'modified', false),
      entry('b.txt', 'untracked', false),
      entry('c.txt', 'modified', true),
    ]).withStageDelay(300);
    mockInvoke = sm.mock;
    const el = await mountView();

    el.shadowRoot!.querySelector<HTMLButtonElement>('.wc-stage-all-btn')!.click();
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;

    const counts = groupCounts(el);
    expect(counts.staged, 'all three optimistically staged').to.equal(3);
    expect(counts.changes).to.equal(0);
    expect(counts.untracked).to.equal(0);
  });

  it('Stage all failure reverts every optimistic move', async () => {
    const sm = statefulStaging([
      entry('a.txt', 'modified', false),
      entry('b.txt', 'untracked', false),
    ]).fail();
    mockInvoke = sm.mock;
    const el = await mountView();

    el.shadowRoot!.querySelector<HTMLButtonElement>('.wc-stage-all-btn')!.click();
    await new Promise((r) => setTimeout(r, 80));
    await el.updateComplete;

    const counts = groupCounts(el);
    expect(counts.changes, 'the row is back').to.equal(1);
    expect(counts.untracked, 'the row is back').to.equal(1);
    expect(counts.staged).to.equal(0);
  });

  it('Unstage all flips the clean staged rows but never a conflicted one', async () => {
    const sm = statefulStaging([
      entry('bad.txt', 'conflicted', true, true),
      entry('ok.txt', 'modified', true),
    ]).withUnstageDelay(300);
    mockInvoke = sm.mock;
    const el = await mountView();

    el.shadowRoot!.querySelector<HTMLButtonElement>('.wc-unstage-all-btn')!.click();
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;

    // unstage_files is still in flight: ok.txt moved, bad.txt must NOT have —
    // the merge editor owns conflicted paths, and pretending otherwise would
    // show a conflict as resolved before the backend answered.
    const counts = groupCounts(el);
    expect(counts.staged, 'the conflicted row did not flip').to.equal(1);
    expect(counts.changes, 'the clean staged row did flip').to.equal(1);
  });

  it('the background reconcile adopts the backend truth after a successful stage', async () => {
    const sm = statefulStaging([
      entry('a.txt', 'modified', false),
      entry('b.txt', 'modified', true),
    ]).withStageDelay(150);
    mockInvoke = sm.mock;
    const el = await mountView();

    actionButton(el, 'a.txt', 'stage')!.click();
    // Past the stage resolution AND the reconcile's get_status round trip.
    await new Promise((r) => setTimeout(r, 400));
    await el.updateComplete;

    const counts = groupCounts(el);
    expect(counts.staged, 'both files staged per the backend').to.equal(2);
    expect(counts.changes).to.equal(0);
  });
});

// ── P2b slice 3: file → stage drag (working-copy mode) ──────────────────────
// Changes/Untracked rows are drag sources ({type:'file', data:{path}}); the
// Staged group is the drop zone; execution reuses the optimistic stage path
// (S3-R6). Staged and conflicted rows are NOT sources (S3-R4, no reverse
// direction — L33 non-goal).
describe('file drag → stage (P2b slice 3)', () => {
  beforeEach(() => {
    invokeCalls.length = 0;
    resetRefOpLocks();
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        return Promise.resolve([
          entry('a.txt', 'modified', false),
          entry('n.txt', 'untracked', false),
          entry('s.txt', 'modified', true),
          entry('c.txt', 'modified', false, true), // conflicted, in Changes
        ]);
      }
      return Promise.resolve(null);
    };
  });

  afterEach(() => {
    dragDropService.endDrag();
  });

  function fireDrag(el: LitElement, type: string, target: HTMLElement, dt: DataTransfer): void {
    target.dispatchEvent(
      new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }),
    );
  }

  it('a Changes row is a drag source announcing its path', async () => {
    const el = await mountView();
    const row = rowFor(el, 'a.txt');
    expect(row.draggable, 'the row is a drag source').to.be.true;
    const dt = new DataTransfer();
    fireDrag(el, 'dragstart', row, dt);
    expect(
      dragDropService.getCurrentDrag(),
      'the session carries the file payload',
    ).to.deep.equal({ type: 'file', data: { path: 'a.txt' } });
  });

  it('an Untracked row is a drag source too', async () => {
    const el = await mountView();
    const row = rowFor(el, 'n.txt');
    expect(row.draggable).to.be.true;
    const dt = new DataTransfer();
    fireDrag(el, 'dragstart', row, dt);
    expect(dragDropService.getCurrentDrag()).to.deep.equal({
      type: 'file',
      data: { path: 'n.txt' },
    });
  });

  it('a Staged row is NOT a drag source (the reverse direction does not exist)', async () => {
    const el = await mountView();
    expect(rowFor(el, 's.txt').draggable, 'staged rows stay put').to.be.false;
  });

  it('a conflicted row is NOT a drag source (the merge editor owns it)', async () => {
    const el = await mountView();
    expect(rowFor(el, 'c.txt').draggable, 'conflicted rows are excluded').to.be.false;
  });

  it('dragend ends the session and clears the dragging class', async () => {
    const el = await mountView();
    const row = rowFor(el, 'a.txt');
    const dt = new DataTransfer();
    fireDrag(el, 'dragstart', row, dt);
    expect(row.classList.contains('dragging'), 'the source shows its drag state').to.be.true;
    fireDrag(el, 'dragend', row, dt);
    expect(dragDropService.getCurrentDrag(), 'the session ended').to.be.null;
    expect(row.classList.contains('dragging'), 'the drag state cleared').to.be.false;
  });

  // ── drop zone: the Staged group (S3-R2, S3-R7) ────────────────────────────

  function stagedGroup(el: LitElement): HTMLElement {
    return el.shadowRoot!.querySelector('.wc-group[data-group="staged"]')!;
  }

  function armFileDrag(el: LitElement, path: string): DataTransfer {
    const dt = new DataTransfer();
    fireDrag(el, 'dragstart', rowFor(el, path), dt);
    return dt;
  }

  it('a file drag over the Staged group is accepted with the drop indicator', async () => {
    const el = await mountView();
    armFileDrag(el, 'a.txt');
    const group = stagedGroup(el);
    // The guard reads the SERVICE session (component self-wiring pattern):
    // dataTransfer.getData() is empty during dragover by spec, so the armed
    // session is the realistic probe — no dataTransfer on the event.
    const e = new DragEvent('dragover', { bubbles: true, cancelable: true });
    group.dispatchEvent(e);
    expect(e.defaultPrevented, 'the group accepts the drop').to.be.true;
    await el.updateComplete;
    expect(
      group.classList.contains('drop-target'),
      'the group lights up',
    ).to.be.true;
  });

  it('a file drag over the Changes group is refused (no reverse direction)', async () => {
    const el = await mountView();
    armFileDrag(el, 'a.txt');
    const changes = el.shadowRoot!.querySelector('.wc-group[data-group="changes"]')!;
    const e = new DragEvent('dragover', { bubbles: true, cancelable: true });
    changes.dispatchEvent(e);
    expect(e.defaultPrevented, 'the group stays forbidden').to.be.false;
    await el.updateComplete;
    expect(changes.classList.contains('drop-target'), 'no indicator').to.be.false;
  });

  it('a file drag over the Untracked group is refused', async () => {
    const el = await mountView();
    armFileDrag(el, 'n.txt');
    const untracked = el.shadowRoot!.querySelector('.wc-group[data-group="untracked"]')!;
    const e = new DragEvent('dragover', { bubbles: true, cancelable: true });
    untracked.dispatchEvent(e);
    expect(e.defaultPrevented, 'the group stays forbidden').to.be.false;
  });

  it('a branch drag over the Staged group is silently refused', async () => {
    const el = await mountView();
    // A branch session (slice 1's drag-merge source) must not light the wc pane.
    dragDropService.startDrag({ type: 'branch', data: { name: 'main' } });
    const group = stagedGroup(el);
    const e = new DragEvent('dragover', { bubbles: true, cancelable: true });
    group.dispatchEvent(e);
    expect(e.defaultPrevented, 'non-file sessions are refused').to.be.false;
    await el.updateComplete;
    expect(group.classList.contains('drop-target'), 'no indicator').to.be.false;
  });

  it('dragleave clears the Staged group indicator', async () => {
    const el = await mountView();
    armFileDrag(el, 'a.txt');
    const group = stagedGroup(el);
    const enter = new DragEvent('dragover', { bubbles: true, cancelable: true });
    group.dispatchEvent(enter);
    await el.updateComplete;
    expect(group.classList.contains('drop-target'), 'lit first').to.be.true;
    const leave = new DragEvent('dragleave', { bubbles: true, cancelable: true });
    group.dispatchEvent(leave);
    await el.updateComplete;
    expect(group.classList.contains('drop-target'), 'cleared on leave').to.be.false;
  });

  // ── execution: drop → optimistic stage (S3-R6) ────────────────────────────

  /**
   * A stateful status mock: stage_files actually moves entries, so the
   * background reconcile (loadStatus → get_status) confirms the flip instead
   * of reverting it. (The describe-level mock is stateless and would.)
   */
  function statefulDrop(initial: StatusEntry[]) {
    let entries = [...initial];
    return {
      mock: ((command: string, args?: Record<string, unknown>) => {
        if (command === 'get_status') return Promise.resolve([...entries]);
        if (command === 'stage_files') {
          const paths = (args?.paths as string[]) ?? [];
          entries = entries.map((e) =>
            paths.includes(e.path) && !e.isStaged
              ? {
                  ...e,
                  isStaged: true,
                  status: e.status === 'untracked' ? ('new' as const) : e.status,
                }
              : e,
          );
        }
        return Promise.resolve(null);
      }) as MockInvoke,
    };
  }

  const DROP_FIXTURE: StatusEntry[] = [
    entry('a.txt', 'modified', false),
    entry('n.txt', 'untracked', false),
    entry('s.txt', 'modified', true),
    entry('c.txt', 'modified', false, true), // conflicted, stays in Changes
  ];

  function dropOn(el: LitElement, target: HTMLElement, payload: unknown): void {
    const dt = new DataTransfer();
    dt.setData('application/json', JSON.stringify(payload));
    target.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  }

  function counts(el: LitElement): { staged: number; changes: number } {
    const read = (g: string): number =>
      Number(
        el.shadowRoot!.querySelector(`.wc-group[data-group="${g}"] .wc-group-count`)
          ?.textContent ?? 0,
      );
    return { staged: read('staged'), changes: read('changes') };
  }

  it('a drop on the Staged group stages the file optimistically', async () => {
    mockInvoke = statefulDrop(DROP_FIXTURE).mock;
    const el = await mountView();
    armFileDrag(el, 'a.txt');
    const group = stagedGroup(el);
    dropOn(el, group, { type: 'file', data: { path: 'a.txt' } });
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;

    const call = invokeCalls.find((c) => c.command === 'stage_files');
    expect(call, 'stage_files ran').to.exist;
    expect(call!.args.paths).to.deep.equal(['a.txt']);
    expect(call!.args.path).to.equal(REPO_PATH);
    // a.txt joined s.txt in Staged; the conflicted c.txt stays in Changes.
    expect(counts(el).staged, 'the row joined Staged').to.equal(2);
    expect(counts(el).changes, 'only the conflicted row remains').to.equal(1);
    expect(dragDropService.getCurrentDrag(), 'the session ended').to.be.null;
    expect(group.classList.contains('drop-target'), 'the indicator cleared').to.be.false;
  });

  it('a drop on a row inside the Staged group stages too (container coverage)', async () => {
    mockInvoke = statefulDrop(DROP_FIXTURE).mock;
    const el = await mountView();
    armFileDrag(el, 'n.txt');
    // Drop on a Staged ROW (s.txt) — the wrapper zone covers its rows.
    const group = stagedGroup(el);
    const target = (group.querySelector('.wc-file') as HTMLElement | null) ?? group;
    dropOn(el, target, { type: 'file', data: { path: 'n.txt' } });
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;
    const call = invokeCalls.find((c) => c.command === 'stage_files');
    expect(call, 'the drop bubbled into the zone').to.exist;
    expect(call!.args.paths).to.deep.equal(['n.txt']);
  });

  it('a drop with a non-file payload is refused silently', async () => {
    const el = await mountView();
    armFileDrag(el, 'a.txt');
    const group = stagedGroup(el);
    dropOn(el, group, { type: 'branch', data: { name: 'main' } });
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;
    expect(
      invokeCalls.some((c) => c.command === 'stage_files'),
      'no command ran',
    ).to.be.false;
  });

  it('a stage_files failure reverts the flip and toasts (existing contract)', async () => {
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        return Promise.resolve([entry('a.txt', 'modified', false)]);
      }
      if (command === 'stage_files') {
        return Promise.reject({ code: 'OPERATION_FAILED', message: 'index locked' });
      }
      return Promise.resolve(null);
    };
    const el = await mountView();
    armFileDrag(el, 'a.txt');
    const group = stagedGroup(el);
    dropOn(el, group, { type: 'file', data: { path: 'a.txt' } });
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;

    expect(counts(el).changes, 'the row is back in Changes').to.equal(1);
    expect(counts(el).staged, 'nothing stayed staged').to.equal(0);
    const toast = uiStore.getState().toasts.find((t) => t.type === 'error');
    expect(toast, 'the failure surfaced').to.exist;
    expect(toast!.message).to.contain('index locked');
  });
});
// ���� P3-b: keyboard staging (selection-aware s/u + arrow navigation) ������������������
// The list container is a local keyboard-nav surface (data-keyboard-nav):
// ArrowUp/Down move the selection (and focus) down the rendered rows, and
// s/u act on the SELECTED row �� falling back to the all-files semantics when
// nothing is selected or the selection went stale (S5B-R1/R4). The public
// stageAll()/unstageAll() contract is untouched.
describe('keyboard staging (P3-b)', () => {
  const threeChanges = [
    entry('a.txt', 'modified', false),
    entry('b.txt', 'modified', false),
    entry('c.txt', 'modified', false),
  ];

  function statusMock(entries: StatusEntry[]): void {
    mockInvoke = (command: string) => {
      if (command === 'get_status') return Promise.resolve(entries);
      return Promise.resolve(null);
    };
  }

  function pressKey(el: LitElement, key: string, on?: HTMLElement): void {
    const target = on ?? el.shadowRoot!.querySelector('.view-body')!;
    target.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
    );
  }

  function selectedPath(el: LitElement): string | null {
    const sel = el.shadowRoot!.querySelector('.wc-file.selected');
    return sel?.getAttribute('data-path') ?? null;
  }

  beforeEach(() => {
    invokeCalls.length = 0;
    resetRefOpLocks();
    uiStore.setState({ toasts: [] });
  });

  it('the list container is a local keyboard-nav surface', async () => {
    statusMock(threeChanges);
    const el = await mountView();
    expect(
      el.shadowRoot!.querySelector('.view-body[data-keyboard-nav]'),
      'the carve-out contract attribute is present',
    ).to.exist;
  });

  it('ArrowDown selects the first row, then walks down; focus follows', async () => {
    statusMock(threeChanges);
    const el = await mountView();
    expect(selectedPath(el), 'nothing selected initially').to.be.null;

    pressKey(el, 'ArrowDown');
    await el.updateComplete;
    expect(selectedPath(el), 'first press selects the first row').to.equal('a.txt');

    pressKey(el, 'ArrowDown', rowFor(el, 'a.txt'));
    await el.updateComplete;
    expect(selectedPath(el), 'second press moves to the second row').to.equal('b.txt');
    expect(
      el.shadowRoot!.activeElement === rowFor(el, 'b.txt'),
      'focus follows the selection',
    ).to.be.true;
  });

  it('ArrowUp on the first row keeps the selection at the boundary', async () => {
    statusMock(threeChanges);
    const el = await mountView();
    pressKey(el, 'ArrowDown');
    await el.updateComplete;
    pressKey(el, 'ArrowUp', rowFor(el, 'a.txt'));
    await el.updateComplete;
    expect(selectedPath(el), 'the boundary holds').to.equal('a.txt');
  });

  it('s stages the selected row only', async () => {
    statusMock(threeChanges);
    const el = await mountView();
    pressKey(el, 'ArrowDown');
    await el.updateComplete;
    invokeCalls.length = 0;

    pressKey(el, 's', rowFor(el, 'a.txt'));
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;

    const stageCalls = invokeCalls.filter((c) => c.command === 'stage_files');
    expect(stageCalls, 'stage_files ran once').to.have.lengthOf(1);
    expect((stageCalls[0].args as { paths?: string[] }).paths).to.deep.equal(['a.txt']);
  });

  it('u unstages the selected staged row only', async () => {
    statusMock([entry('a.txt', 'modified', true), entry('b.txt', 'modified', false)]);
    const el = await mountView();
    pressKey(el, 'ArrowDown'); // first rendered row = the staged a.txt
    await el.updateComplete;
    invokeCalls.length = 0;

    pressKey(el, 'u', rowFor(el, 'a.txt'));
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;

    const unstageCalls = invokeCalls.filter((c) => c.command === 'unstage_files');
    expect(unstageCalls, 'unstage_files ran once').to.have.lengthOf(1);
    expect((unstageCalls[0].args as { paths?: string[] }).paths).to.deep.equal(['a.txt']);
  });

  it('s on a conflicted selection warns and stages nothing', async () => {
    statusMock([entry('c.txt', 'modified', false, true)]);
    const el = await mountView();
    pressKey(el, 'ArrowDown');
    await el.updateComplete;
    invokeCalls.length = 0;

    pressKey(el, 's', rowFor(el, 'c.txt'));
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;

    expect(
      invokeCalls.some((c) => c.command === 'stage_files'),
      'no command ran',
    ).to.be.false;
    const warning = uiStore.getState().toasts.find((t) => t.type === 'warning');
    expect(warning, 'the conflicted refusal surfaced').to.exist;
    expect(warning!.message).to.contain('merge editor');
  });

  it('s with a selection that went stale falls back to the full set', async () => {
    // a.txt was selected, then vanished from the working tree externally.
    let live = [...threeChanges];
    mockInvoke = (command: string) => {
      if (command === 'get_status') return Promise.resolve(live);
      return Promise.resolve(null);
    };
    const el = await mountView();
    pressKey(el, 'ArrowDown');
    await el.updateComplete;

    live = [entry('b.txt', 'modified', false), entry('c.txt', 'modified', false)];
    invokeCalls.length = 0;
    pressKey(el, 's');
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;

    const stageCalls = invokeCalls.filter((c) => c.command === 'stage_files');
    expect(stageCalls, 'the fallback ran').to.have.lengthOf(1);
    expect((stageCalls[0].args as { paths?: string[] }).paths).to.deep.equal([
      'b.txt',
      'c.txt',
    ]);
  });

  it('s without a selection stages everything (global-path parity)', async () => {
    statusMock(threeChanges);
    const el = await mountView();
    invokeCalls.length = 0;

    pressKey(el, 's');
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;

    const stageCalls = invokeCalls.filter((c) => c.command === 'stage_files');
    expect(stageCalls, 'the full-set path ran').to.have.lengthOf(1);
    expect((stageCalls[0].args as { paths?: string[] }).paths).to.deep.equal([
      'a.txt',
      'b.txt',
      'c.txt',
    ]);
  });
});
