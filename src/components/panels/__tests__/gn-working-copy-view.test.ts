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