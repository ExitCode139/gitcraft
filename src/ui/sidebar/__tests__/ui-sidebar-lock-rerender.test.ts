/**
 * The sidebar lists must RE-RENDER when the shared working-tree lock changes.
 *
 * `isRefOpRunning` is plain module state Lit cannot observe. Three of these
 * components carried the whole machinery — a `refOpsVersion` state field, a
 * getter that reads it, an unsubscribe handle, teardown in
 * `disconnectedCallback` — but never called `subscribeRefOps`, so the counter
 * never moved. A context menu opened before an operation started stayed fully
 * enabled through it, and one opened during an operation stayed disabled after
 * it finished: a dead control with no explanation until the menu was reopened.
 *
 * Every assertion below is on RENDERED DOM, deliberately. The private
 * `operationInProgress` getter calls `isRefOpRunning` on every access, so it
 * reports the truth whether or not the component ever subscribed — a test that
 * reads the getter passes with the subscription deleted, which is exactly how
 * the first version of this file managed to guard nothing.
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
import '../ui-branch-list.ts';
import '../ui-tag-list.ts';
import '../ui-stash-list.ts';
import { tryAcquireRefOp, releaseRefOp, resetRefOpLocks } from '../../../utils/ref-lock.ts';

const REPO_PATH = '/test/repo';

interface Updatable extends HTMLElement {
  updateComplete: Promise<unknown>;
}

function defaultMockInvoke(command: string): Promise<unknown> {
  switch (command) {
    case 'get_branches':
      return Promise.resolve([
        {
          name: 'feature/test',
          shorthand: 'feature/test',
          isHead: false,
          isRemote: false,
          upstream: null,
          targetOid: 'abc123',
          isStale: false,
        },
      ]);
    case 'get_tags':
      return Promise.resolve([
        {
          name: 'v1.0.0',
          targetOid: 'abc123',
          message: null,
          tagger: null,
          isAnnotated: false,
        },
      ]);
    case 'get_stashes':
      return Promise.resolve([{ index: 0, message: 'WIP on main', oid: 'abc123' }]);
    case 'get_remotes':
    case 'get_hidden_branches':
    case 'get_cleanup_candidates':
      return Promise.resolve([]);
    case 'get_branch_sort_mode':
    case 'get_tag_sort_mode':
      return Promise.resolve('name');
    default:
      return Promise.resolve(null);
  }
}

/** Wait for an async load to put `selector` in the shadow root. */
async function waitForRendered(el: Updatable, selector: string): Promise<Element> {
  for (let i = 0; i < 100; i++) {
    await el.updateComplete;
    const found = el.shadowRoot!.querySelector(selector);
    if (found) return found;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`${selector} never rendered`);
}

/** Right-click a row to open the context menu, as the user does. */
async function openContextMenu(el: Updatable, rowSelector: string): Promise<void> {
  const row = await waitForRendered(el, rowSelector);
  row.dispatchEvent(
    new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true }),
  );
  await el.updateComplete;
}

/**
 * Wait for the menu item labelled `label` and return its button. The sidebar
 * lists render their menu through the ui-context-menu primitive, whose items
 * live in the primitive's OWN shadow root; the inline `.context-menu`
 * locations are checked too, for any list that has not migrated yet.
 */
async function waitForMenuItem(
  el: Updatable,
  label: string,
): Promise<HTMLButtonElement> {
  for (let i = 0; i < 100; i++) {
    await el.updateComplete;
    for (const root of [
      el.shadowRoot as unknown as ShadowRoot | null,
      (el.shadowRoot!.querySelector('ui-context-menu') as unknown as { shadowRoot?: ShadowRoot })
        ?.shadowRoot ?? null,
    ]) {
      const found = Array.from(root?.querySelectorAll('button') ?? []).find(
        (b) => b.textContent?.trim() === label,
      );
      if (found) return found as HTMLButtonElement;
    }
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`menu item "${label}" never rendered`);
}

/**
 * Assert `read()` tracks the lock across a claim taken by ANOTHER surface,
 * with no further gesture in between — no reopening the menu, no re-render
 * triggered by the test itself.
 */
async function expectTracksLock(
  el: Updatable,
  read: () => boolean,
  what: string,
): Promise<void> {
  expect(read(), `${what}: enabled while the repo is idle`).to.equal(false);

  tryAcquireRefOp(REPO_PATH);
  await el.updateComplete;
  expect(read(), `${what}: a claim from another surface must disable it`).to.equal(true);

  releaseRefOp(REPO_PATH);
  await el.updateComplete;
  expect(read(), `${what}: the release must revive it, or the control stays dead`).to.equal(
    false,
  );
}

describe('sidebar lists re-render on a working-tree lock transition', () => {
  beforeEach(() => {
    resetRefOpLocks();
    mockInvoke = defaultMockInvoke;
  });

  afterEach(() => {
    resetRefOpLocks();
  });

  it('ui-branch-list stops branch rows being draggable', async () => {
    const el = await fixture<Updatable>(
      html`<ui-branch-list .repositoryPath=${REPO_PATH}></ui-branch-list>`,
    );
    await el.updateComplete;

    const row = await waitForRendered(el, 'li.branch-item');

    await expectTracksLock(
      el,
      () => row.getAttribute('draggable') === 'false',
      'branch row draggable',
    );
  });

  it('ui-tag-list disables an already-open context menu', async () => {
    const el = await fixture<Updatable>(
      html`<ui-tag-list .repositoryPath=${REPO_PATH}></ui-tag-list>`,
    );
    await el.updateComplete;
    await openContextMenu(el, 'li.tag-item');

    // The migrated menu is the ui-context-menu primitive; Delete lost its
    // danger class with the inline markup, so the item is found by label.
    const del = await waitForMenuItem(el, 'Delete');

    await expectTracksLock(el, () => del.disabled, 'tag Delete');
  });

  it('ui-stash-list disables an already-open context menu', async () => {
    const el = await fixture<Updatable>(
      html`<ui-stash-list .repositoryPath=${REPO_PATH}></ui-stash-list>`,
    );
    await el.updateComplete;
    await openContextMenu(el, 'li.stash-item');

    // The migrated menu is the ui-context-menu primitive; Drop lost its
    // danger class with the inline markup, so the item is found by label.
    const drop = await waitForMenuItem(el, 'Drop');

    await expectTracksLock(el, () => drop.disabled, 'stash Drop');
  });
});
