/**
 * Reveal in History (Tower layout G2): the branch context menu gains a
 * "Reveal in History" item that dispatches `reveal-in-history` with the
 * branch's identity so the shell can switch to the graph and select the
 * branch-tip commit.
 *
 * The item is disabled when the branch carries no target oid — there is no
 * commit to reveal, and dispatching an empty oid would toast a false miss.
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
type MockInvoke = (command: string, args?: unknown) => Promise<unknown>;

let cbId = 0;
let mockInvoke: MockInvoke = () => Promise.resolve(null);

(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: unknown) => mockInvoke(command, args),
  transformCallback: () => cbId++,
};

// ── Imports (after Tauri mock) ─────────────────────────────────────────────
import { expect, fixture, html } from '@open-wc/testing';
import type { UiBranchList } from '../ui-branch-list.ts';
import type { UiContextMenu } from '../../common/ui-context-menu.ts';
import '../ui-branch-list.ts';

const REPO_PATH = '/test/repo';

interface BranchFixture {
  name: string;
  shorthand: string;
  isHead: boolean;
  isRemote: boolean;
  upstream: string | null;
  targetOid: string;
  isStale: boolean;
}

/** Seed ONE branch (oid configurable); everything else resolves empty. */
async function createComponent(branch: BranchFixture): Promise<UiBranchList> {
  mockInvoke = (command: string) => {
    if (command === 'get_branches') return Promise.resolve([branch]);
    if (command === 'get_remotes') return Promise.resolve([]);
    if (command === 'get_hidden_branches') return Promise.resolve([]);
    if (command === 'get_branch_sort_mode') return Promise.resolve('name');
    if (command === 'get_stacks' || command === 'get_worktrees') return Promise.resolve([]);
    return Promise.resolve(null);
  };

  const el = await fixture<UiBranchList>(
    html`<ui-branch-list .repositoryPath=${REPO_PATH}></ui-branch-list>`
  );
  await el.updateComplete;
  return el;
}

/** Right-click the single branch row and wait for the menu to paint. */
async function openMenu(el: UiBranchList): Promise<void> {
  for (let i = 0; i < 60; i++) {
    const row = el.shadowRoot!.querySelector('li.branch-item');
    if (row) {
      row.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
      );
      await el.updateComplete;
      // The items live in the ui-context-menu primitive's OWN shadow root;
      // wait for the primitive to render them.
      await (el.shadowRoot!.querySelector('ui-context-menu') as UiContextMenu).updateComplete;
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('branch row never rendered');
}

function revealItem(el: UiBranchList): HTMLButtonElement | undefined {
  const menu = el.shadowRoot!.querySelector('ui-context-menu') as UiContextMenu;
  return Array.from(menu.shadowRoot!.querySelectorAll('.menu-item'))
    .map((b) => b as HTMLButtonElement)
    .find((b) => b.textContent!.trim() === 'Reveal in History');
}

describe('ui-branch-list Reveal in History (G2)', () => {
  const branch: BranchFixture = {
    name: 'main',
    shorthand: 'main',
    isHead: false,
    isRemote: false,
    upstream: null,
    targetOid: 'abc123def4567890',
    isStale: false,
  };

  it('context menu offers Reveal in History for a branch', async () => {
    const el = await createComponent(branch);
    await openMenu(el);
    expect(revealItem(el), 'the menu item exists').to.exist;
  });

  it('clicking Reveal in History dispatches reveal-in-history with the branch identity', async () => {
    const el = await createComponent(branch);
    await openMenu(el);

    let detail: { refType: string; refName: string; oid: string } | null = null;
    const handler = (e: Event): void => {
      detail = (e as CustomEvent<typeof detail>).detail;
    };
    el.addEventListener('reveal-in-history', handler);
    try {
      revealItem(el)!.click();
      await el.updateComplete;
    } finally {
      el.removeEventListener('reveal-in-history', handler);
    }

    expect(detail, 'the event fired').to.exist;
    expect(detail!.refType).to.equal('branch');
    expect(detail!.refName).to.equal('main');
    expect(detail!.oid).to.equal('abc123def4567890');
    expect(
      (el.shadowRoot!.querySelector('ui-context-menu') as UiContextMenu).open,
      'the menu closes on reveal'
    ).to.be.false;
  });

  it('item is disabled for a branch without a target oid', async () => {
    const el = await createComponent({ ...branch, targetOid: '' });
    await openMenu(el);
    const item = revealItem(el);
    expect(item, 'the item still renders').to.exist;
    expect(item!.disabled, 'nothing to reveal — the item is disabled').to.be.true;
  });
});