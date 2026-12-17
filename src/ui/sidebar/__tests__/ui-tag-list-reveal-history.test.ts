/**
 * Reveal in History (Tower layout G2): the tag context menu gains a
 * "Reveal in History" item that dispatches `reveal-in-history` with the
 * tag's identity so the shell can switch to the graph and select the
 * tag-target commit.
 *
 * The item is disabled when the tag carries no target oid — there is no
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
import type { UiTagList } from '../ui-tag-list.ts';
import '../ui-tag-list.ts';

const REPO_PATH = '/test/repo';

interface TagFixture {
  name: string;
  targetOid: string;
  message: string | null;
  tagger: null;
  isAnnotated: boolean;
}

/** Seed ONE tag (oid configurable); everything else resolves empty. */
async function createComponent(tag: TagFixture): Promise<UiTagList> {
  mockInvoke = (command: string) => {
    if (command === 'get_tags') return Promise.resolve([tag]);
    if (command === 'get_tag_sort_mode') return Promise.resolve('name');
    if (command === 'get_remotes') return Promise.resolve([]);
    return Promise.resolve(null);
  };

  const el = await fixture<UiTagList>(
    html`<ui-tag-list .repositoryPath=${REPO_PATH}></ui-tag-list>`
  );
  await el.updateComplete;
  return el;
}

/** Right-click the single tag row and wait for the menu to paint. */
async function openMenu(el: UiTagList): Promise<void> {
  for (let i = 0; i < 60; i++) {
    const row = el.shadowRoot!.querySelector('.tag-item');
    if (row) {
      row.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
      );
      await el.updateComplete;
      // The items live in the primitive's OWN shadow root and paint in its
      // own update cycle.
      await (
        el.shadowRoot!.querySelector('ui-context-menu') as unknown as {
          updateComplete: Promise<unknown>;
        }
      ).updateComplete;
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('tag row never rendered');
}

/** The menu primitive inside the component's shadow root. */
function menuOf(el: UiTagList): HTMLElement & { open: boolean } {
  return el.shadowRoot!.querySelector('ui-context-menu') as unknown as HTMLElement & {
    open: boolean;
  };
}

function revealItem(el: UiTagList): HTMLButtonElement | undefined {
  return Array.from(
    (menuOf(el).shadowRoot as unknown as ShadowRoot).querySelectorAll('.menu-item')
  )
    .map((b) => b as HTMLButtonElement)
    .find((b) => b.textContent!.trim() === 'Reveal in History');
}

describe('ui-tag-list Reveal in History (G2)', () => {
  const tag: TagFixture = {
    name: 'v1.0.0',
    targetOid: 'abc123def4567890',
    message: null,
    tagger: null,
    isAnnotated: false,
  };

  it('context menu offers Reveal in History for a tag', async () => {
    const el = await createComponent(tag);
    await openMenu(el);
    expect(revealItem(el), 'the menu item exists').to.exist;
  });

  it('clicking Reveal in History dispatches reveal-in-history with the tag identity', async () => {
    const el = await createComponent(tag);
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
    expect(detail!.refType).to.equal('tag');
    expect(detail!.refName).to.equal('v1.0.0');
    expect(detail!.oid).to.equal('abc123def4567890');
    // The primitive hides itself on an item click; the old inline menu
    // simply unmounted.
    expect(menuOf(el).open, 'the menu closes on reveal').to.be.false;
  });

  it('item is disabled for a tag without a target oid', async () => {
    const el = await createComponent({ ...tag, targetOid: '' });
    await openMenu(el);
    const item = revealItem(el);
    expect(item, 'the item still renders').to.exist;
    expect(item!.disabled, 'nothing to reveal — the item is disabled').to.be.true;
  });
});