/**
 * ui-working-copy (Tower UI rewrite, Task 6) — the center working-copy pane.
 *
 * Ports gn-working-copy-view's contract and pins onto the prototype's
 * anatomy (docs/prototypes/2026-12-13-tower-replica.html workingCopyHtml):
 * sticky `.wc-group-label` groups (Staged Changes / Changes / Untracked)
 * over `.wc-file` rows with colored `.st-badge` chips and hover file-actions
 * (Stage/Unstage + Discard), the embedded diff column (the detail dock is
 * graph-mode-only, so this view keeps its own diff surface), and the
 * bottom `#wc-composer` (summary input, description textarea, "on <branch>"
 * hint, Commit with the prototype's disabled gating).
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

describe('ui-working-copy (diff column)', () => {
  beforeEach(() => {
    invokeCalls.length = 0;
    resetRefOpLocks();
    mockInvoke = (command: string) => {
      if (command === 'get_status') return Promise.resolve([]);
      return Promise.resolve(null);
    };
  });

  function metaText(el: LitElement): string {
    const meta = el.shadowRoot!.querySelector('.wc-diff-meta');
    return meta ? meta.textContent!.trim().replace(/\s+/g, ' ') : '';
  }

  async function clickFirstRow(el: LitElement): Promise<void> {
    fileRows(el)[0].click();
    await new Promise((r) => setTimeout(r, 50));
    await el.updateComplete;
  }

  it('shows the placeholder before any selection', async () => {
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        return Promise.resolve([entry('m.txt', 'modified', false)]);
      }
      return Promise.resolve(null);
    };
    const el = await mountView();
    expect(
      el.shadowRoot!.querySelector('ui-diff-view') === null,
      'no diff before selection'
    ).to.be.true;
    const placeholder = el.shadowRoot!.querySelector('.wc-diff-placeholder');
    expect(placeholder, 'the placeholder renders').to.exist;
    expect(placeholder!.textContent).to.contain('Select a file');
  });

  it('shows the diff column for the clicked file', async () => {
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        return Promise.resolve([entry('m.txt', 'modified', false)]);
      }
      if (command === 'get_file_hunks') {
        return Promise.resolve({ hunks: [], totalAdditions: 0, totalDeletions: 0 });
      }
      return Promise.resolve(null);
    };
    const el = await mountView();
    await clickFirstRow(el);

    const diffView = el.shadowRoot!.querySelector<HTMLElement>('ui-diff-view');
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
    await clickFirstRow(el);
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
    await clickFirstRow(el);
    expect(metaText(el)).to.equal('1 chunk, 0 insertions, 1 deletion');
  });
});