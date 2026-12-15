/**
 * Regression tests: the tag context menu must stay inside the viewport.
 *
 * Tower layout (G3) moved the tag list from the wide center pane into the
 * narrow sidebar tree — the same geometry that made the BRANCH list's raw
 * position:fixed menus fall off-screen near the window edges (see
 * ui-branch-list-context-menu-viewport.test.ts). A tag row near the bottom
 * of the sidebar would produce a menu whose lower items (Delete, …) are
 * unreachable by mouse.
 *
 * Contract (mirrors the branch list): after the menu renders, its bounding
 * box must be fully within the window (an 8px safety margin), and a click
 * well inside the viewport must NOT be moved.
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
import type { UiTagList } from '../ui-tag-list.ts';
import '../ui-tag-list.ts';

const REPO_PATH = '/test/repo';

function defaultMockInvoke(command: string): Promise<unknown> {
  if (command === 'get_tags') {
    return Promise.resolve([
      { name: 'v1.0.0', targetOid: 'abc123', message: null, tagger: null, isAnnotated: false },
    ]);
  }
  if (command === 'get_tag_sort_mode') return Promise.resolve('name');
  if (command === 'get_remotes') return Promise.resolve([]);
  return Promise.resolve(null);
}

async function createComponent(): Promise<UiTagList> {
  mockInvoke = defaultMockInvoke;
  const el = await fixture<UiTagList>(
    html`<ui-tag-list .repositoryPath=${REPO_PATH}></ui-tag-list>`
  );
  await el.updateComplete;
  return el;
}

/** connectedCallback kicks off an async IPC load; wait for the row to land. */
async function waitForTagRow(el: UiTagList): Promise<HTMLElement> {
  for (let i = 0; i < 60; i++) {
    const row = el.shadowRoot!.querySelector('.tag-item') as HTMLElement | null;
    if (row) return row;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('tag row never rendered');
}

/** Right-click the single tag row at the given viewport coordinates. */
async function rightClickTag(el: UiTagList, x: number, y: number): Promise<HTMLElement> {
  const row = await waitForTagRow(el);
  expect(row, 'tag row rendered').to.exist;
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

describe('ui-tag-list context menu viewport clamping', () => {
  it('keeps the menu fully visible when right-clicked near the bottom edge', async () => {
    const el = await createComponent();
    const menu = await rightClickTag(el, 60, window.innerHeight - 10);

    const box = menu.getBoundingClientRect();
    expect(
      box.bottom,
      `menu bottom (${box.bottom}) must not pass the viewport bottom (${window.innerHeight})`
    ).to.be.at.most(window.innerHeight);
    expect(box.top, 'menu top stays on screen').to.be.at.least(0);
  });

  it('keeps the menu fully visible when right-clicked near the right edge', async () => {
    const el = await createComponent();
    const menu = await rightClickTag(el, window.innerWidth - 20, 120);

    const box = menu.getBoundingClientRect();
    expect(
      box.right,
      `menu right (${box.right}) must not pass the viewport right (${window.innerWidth})`
    ).to.be.at.most(window.innerWidth);
    expect(box.left, 'menu left stays on screen').to.be.at.least(0);
  });

  it('does not move a menu opened well inside the viewport', async () => {
    const el = await createComponent();
    const menu = await rightClickTag(el, 100, 100);

    expect(menu.style.left, 'x unchanged').to.equal('100px');
    expect(menu.style.top, 'y unchanged').to.equal('100px');
  });
});