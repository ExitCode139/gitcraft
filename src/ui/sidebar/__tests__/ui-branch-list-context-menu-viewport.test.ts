/**
 * Regression tests: branch context menu must stay inside the viewport.
 *
 * S2 added the Working Copy group above Branches, pushing branch rows lower
 * in the left panel. The menu is position:fixed at the raw click coordinates,
 * so a right-click near the bottom (or right) edge used to open a menu whose
 * lower items (e.g. Delete) sat outside the viewport — unclickable, and e2e
 * branch-delete specs timed out on them.
 *
 * Contract: after the menu renders, its bounding box must be fully within the
 * window (an 8px safety margin), and a click well inside the viewport must
 * NOT be moved.
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
type MockInvoke = (command: string, args?: unknown) => Promise<unknown>;

let cbId = 0;
let mockInvoke: MockInvoke = () => Promise.resolve(null);

(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: unknown) => {
    return mockInvoke(command, args);
  },
  transformCallback: () => cbId++,
};

// ── Imports (after Tauri mock) ─────────────────────────────────────────────
import { expect, fixture, html } from '@open-wc/testing';
import type { UiBranchList } from '../ui-branch-list.ts';
import { resetRefOpLocks } from '../../../utils/ref-lock.ts';
import '../ui-branch-list.ts';

const REPO_PATH = '/test/repo';

function defaultMockInvoke(command: string): Promise<unknown> {
  if (command === 'get_branches') {
    // One non-HEAD local branch: the menu includes the full item set
    // (Checkout / Rename / Delete …) so its height is realistic.
    return Promise.resolve([
      {
        name: 'feature/near-edge',
        shorthand: 'feature/near-edge',
        isHead: false,
        isRemote: false,
        upstream: null,
        targetOid: 'abc123',
        isStale: false,
      },
    ]);
  }
  if (command === 'get_remotes') return Promise.resolve([]);
  if (command === 'get_hidden_branches') return Promise.resolve([]);
  if (command === 'get_branch_sort_mode') return Promise.resolve('name');
  if (command === 'get_stacks' || command === 'get_worktrees') return Promise.resolve([]);
  return Promise.resolve(null);
}

async function createComponent(): Promise<UiBranchList> {
  mockInvoke = defaultMockInvoke;
  const el = await fixture<UiBranchList>(
    html`<ui-branch-list .repositoryPath=${REPO_PATH}></ui-branch-list>`
  );
  await el.updateComplete;
  return el;
}

/** connectedCallback kicks off an async IPC load; wait for the row to land. */
async function waitForBranchRow(el: UiBranchList): Promise<HTMLElement> {
  for (let i = 0; i < 60; i++) {
    const row = el.shadowRoot!.querySelector('li.branch-item') as HTMLElement | null;
    if (row) return row;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('branch row never rendered');
}

/** Right-click the single branch row at the given viewport coordinates. */
async function rightClickBranch(el: UiBranchList, x: number, y: number): Promise<HTMLElement> {
  const row = await waitForBranchRow(el);
  expect(row, 'branch row rendered').to.exist;
  row.dispatchEvent(
    new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: x,
      clientY: y,
    })
  );
  await el.updateComplete;
  const menu = el.shadowRoot!.querySelector('.context-menu') as HTMLElement;
  expect(menu, 'context menu opened').to.exist;
  return menu;
}

describe('ui-branch-list context menu viewport clamping', () => {
  beforeEach(() => {
    resetRefOpLocks();
  });

  it('keeps the menu fully visible when right-clicked near the bottom edge', async () => {
    const el = await createComponent();
    const menu = await rightClickBranch(el, 60, window.innerHeight - 10);

    const box = menu.getBoundingClientRect();
    expect(
      box.bottom,
      `menu bottom (${box.bottom}) must not pass the viewport bottom (${window.innerHeight})`
    ).to.be.at.most(window.innerHeight);
    expect(box.top, 'menu top stays on screen').to.be.at.least(0);
  });

  it('keeps the menu fully visible when right-clicked near the right edge', async () => {
    const el = await createComponent();
    const menu = await rightClickBranch(el, window.innerWidth - 20, 120);

    const box = menu.getBoundingClientRect();
    expect(
      box.right,
      `menu right (${box.right}) must not pass the viewport right (${window.innerWidth})`
    ).to.be.at.most(window.innerWidth);
    expect(box.left, 'menu left stays on screen').to.be.at.least(0);
  });

  it('does not move a menu opened well inside the viewport', async () => {
    const el = await createComponent();
    const menu = await rightClickBranch(el, 100, 100);

    expect(menu.style.left, 'x unchanged').to.equal('100px');
    expect(menu.style.top, 'y unchanged').to.equal('100px');
  });
});