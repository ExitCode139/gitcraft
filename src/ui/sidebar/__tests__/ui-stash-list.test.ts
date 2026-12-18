/**
 * Comprehensive tests for ui-stash-list component.
 *
 * These render the REAL ui-stash-list component, mock only the Tauri invoke
 * layer, and verify the actual component code calls the right commands in the
 * right order.
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
type MockInvoke = (command: string, args?: unknown) => Promise<unknown>;

let cbId = 0;
const invokeHistory: Array<{ command: string; args?: unknown }> = [];
let mockInvoke: MockInvoke = () => Promise.resolve(null);

(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: unknown) => {
    invokeHistory.push({ command, args });
    return mockInvoke(command, args);
  },
  transformCallback: () => cbId++,
};

// ── Imports (after Tauri mock) ─────────────────────────────────────────────
import { expect, fixture, html } from '@open-wc/testing';
import type { UiStashList } from '../ui-stash-list.ts';
import '../ui-stash-list.ts';
// Side-effect import so showPrompt finds the singleton already in the DOM.
import '../../../ui/dialogs/ui-prompt-dialog.ts';
import type { UiPromptDialog } from '../../../ui/dialogs/ui-prompt-dialog.ts';
import { resetRefOpLocks } from '../../../utils/ref-lock.ts';
import { dragDropService } from '../../../services/drag-drop.service.ts';
import { uiStore } from '../../../stores/ui.store.ts';

/**
 * handleCreateStash now asks for an optional stash message, so these tests
 * install a stub that answers it immediately. '' is "OK with nothing typed",
 * which keeps git's default naming and the exact behaviour asserted below.
 */
function setupMockPrompt(value: string | null): void {
  let dialog = document.querySelector<UiPromptDialog>('ui-prompt-dialog');
  if (!dialog) {
    dialog = document.createElement('ui-prompt-dialog') as UiPromptDialog;
    document.body.appendChild(dialog);
  }
  dialog.open = async () => value;
}

function cleanupMockPrompt(): void {
  const dialog = document.querySelector('ui-prompt-dialog');
  if (dialog) dialog.remove();
}

// ── Test data ──────────────────────────────────────────────────────────────
const REPO_PATH = '/test/repo';

const mockStashes = [
  { index: 0, message: 'WIP on main: abc123 first commit', branchName: 'main' },
  { index: 1, message: 'WIP on feature: def456 second commit', branchName: 'feature' },
];

// ── Helpers ────────────────────────────────────────────────────────────────
function clearHistory(): void {
  invokeHistory.length = 0;
}

function findCommands(name: string): Array<{ command: string; args?: unknown }> {
  return invokeHistory.filter((h) => h.command === name);
}

/** The context menu primitive inside the component's shadow root. */
function menuOf(el: UiStashList): HTMLElement & { open: boolean } {
  return el.shadowRoot!.querySelector('ui-context-menu') as unknown as HTMLElement & {
    open: boolean;
  };
}

/** The menu's item buttons, from the primitive's OWN shadow root. */
function menuButtons(el: UiStashList): HTMLButtonElement[] {
  return Array.from(
    (menuOf(el).shadowRoot as unknown as ShadowRoot).querySelectorAll('.menu-item')
  ) as HTMLButtonElement[];
}

function setupDefaultMocks(stashes = mockStashes): void {
  mockInvoke = async (command: string) => {
    switch (command) {
      case 'get_stashes':
        return stashes;
      case 'create_stash':
        // A real stash is created (non-null) when the tree has changes; null is
        // reserved for the clean-tree no-op case covered by its own test.
        return { index: 0, message: 'WIP on main: abc123 first commit', oid: 'abc123' };
      case 'apply_stash':
        return null;
      case 'pop_stash':
        return null;
      case 'drop_stash':
        return null;
      // plugin-dialog 2.7 routes confirm() through `message` and returns the
      // clicked button label; 'Ok' means the user confirmed.
      case 'plugin:dialog|message':
        return 'Ok';
      default:
        return null;
    }
  };
}

async function renderStashList(): Promise<UiStashList> {
  const el = await fixture<UiStashList>(
    html`<ui-stash-list .repositoryPath=${REPO_PATH}></ui-stash-list>`
  );
  await el.updateComplete;
  await new Promise((r) => setTimeout(r, 50));
  await el.updateComplete;
  return el;
}

// ── Tests ──────────────────────────────────────────────────────────────────
describe('ui-stash-list', () => {
  beforeEach(() => {
    resetRefOpLocks();
    clearHistory();
    setupDefaultMocks();
    setupMockPrompt('');
  });

  afterEach(() => {
    cleanupMockPrompt();
  });

  // ── 1. Rendering ──────────────────────────────────────────────────────
  describe('rendering', () => {
    it('renders stash items with correct count', async () => {
      const el = await renderStashList();

      const stashItems = el.shadowRoot!.querySelectorAll('.stash-item');
      expect(stashItems.length).to.equal(mockStashes.length);
    });

    it('each stash shows .stash-message and .stash-index', async () => {
      const el = await renderStashList();

      const messages = el.shadowRoot!.querySelectorAll('.stash-message');
      const indices = el.shadowRoot!.querySelectorAll('.stash-index');
      expect(messages.length).to.equal(mockStashes.length);
      expect(indices.length).to.equal(mockStashes.length);

      expect(messages[0].textContent?.trim()).to.include('first commit');
      expect(indices[0].textContent?.trim()).to.include('stash@{0}');
    });
  });

  // ── 2. Empty state ──────────────────────────────────────────────────
  describe('empty state', () => {
    it('no stashes shows .empty element', async () => {
      setupDefaultMocks([]);
      const el = await renderStashList();

      const empty = el.shadowRoot!.querySelector('.empty');
      expect(empty).to.not.be.null;
      expect(empty!.textContent?.trim()).to.equal('No stashes');
    });
  });

  // ── 3. Loading state ────────────────────────────────────────────────
  describe('loading state', () => {
    it('shows .loading during initial fetch', async () => {
      mockInvoke = async (command: string) => {
        if (command === 'get_stashes') {
          await new Promise((r) => setTimeout(r, 500));
          return mockStashes;
        }
        return null;
      };

      const el = await fixture<UiStashList>(
        html`<ui-stash-list .repositoryPath=${REPO_PATH}></ui-stash-list>`
      );
      await el.updateComplete;

      const loading = el.shadowRoot!.querySelector('.loading');
      expect(loading).to.not.be.null;
      expect(loading!.textContent?.trim()).to.include('Loading');
    });
  });

  // ── 4. Context menu ──────────────────────────────────────────────────
  describe('context menu', () => {
    it('right-click stash opens the shared context menu', async () => {
      const el = await renderStashList();

      // The primitive is always rendered; it shows only when open.
      expect(menuOf(el).open, 'closed to start').to.be.false;

      const stashItem = el.shadowRoot!.querySelector('.stash-item') as HTMLElement;
      stashItem.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 100, clientY: 100 }));
      await el.updateComplete;

      expect(menuOf(el).open, 'opens on right-click').to.be.true;
    });

    it('menu has Apply, Pop, Drop items', async () => {
      const el = await renderStashList();

      const stashItem = el.shadowRoot!.querySelector('.stash-item') as HTMLElement;
      stashItem.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 100, clientY: 100 }));
      await el.updateComplete;

      const labels = menuButtons(el).map((item) => item.textContent?.trim());
      expect(labels).to.include('Apply');
      expect(labels).to.include('Pop');
      expect(labels).to.include('Drop');
    });

    it('lists Show Contents, Apply, Pop, Drop in order', async () => {
      const el = await renderStashList();

      const stashItem = el.shadowRoot!.querySelector('.stash-item') as HTMLElement;
      stashItem.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 100, clientY: 100 }));
      await el.updateComplete;

      // Replaces the retired ".danger class" test: the primitive's
      // text-only vocabulary has no danger styling, so the structure the
      // old markup guaranteed (entry set AND order) is what gets pinned.
      expect(menuButtons(el).map((item) => item.textContent?.trim())).to.deep.equal([
        'Show Contents',
        'Apply',
        'Pop',
        'Drop',
      ]);
    });
  });

  // ── 5. Stash operations ─────────────────────────────────────────────
  describe('stash operations', () => {
    it('create stash dispatches stash-created event on success', async () => {
      setupDefaultMocks();
      const el = await renderStashList();
      clearHistory();

      let stashCreatedFired = false;
      el.addEventListener('stash-created', () => { stashCreatedFired = true; });

      // Call the private handleCreateStash method
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (el as any).handleCreateStash();
      await el.updateComplete;

      const createCalls = findCommands('create_stash');
      expect(createCalls.length).to.equal(1);
      expect(stashCreatedFired).to.be.true;
    });

    it('create stash on a clean tree is a no-op: no stash-created event', async () => {
      // Backend returns null when there is nothing to stash (clean tree). This
      // is a benign no-op — no event, no error.
      mockInvoke = async (command: string) => {
        if (command === 'get_stashes') return mockStashes;
        if (command === 'create_stash') return null;
        return null;
      };
      const el = await renderStashList();
      clearHistory();

      let stashCreatedFired = false;
      el.addEventListener('stash-created', () => { stashCreatedFired = true; });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (el as any).handleCreateStash();
      await el.updateComplete;

      expect(findCommands('create_stash').length).to.equal(1);
      expect(stashCreatedFired).to.be.false;
    });

    it('click Apply calls apply_stash with correct index', async () => {
      const el = await renderStashList();

      const stashItem = el.shadowRoot!.querySelector('.stash-item') as HTMLElement;
      stashItem.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 100, clientY: 100 }));
      await el.updateComplete;

      clearHistory();

      const applyBtn = menuButtons(el).find(
        (item) => item.textContent?.trim() === 'Apply'
      ) as HTMLButtonElement;
      applyBtn.click();

      await new Promise((r) => setTimeout(r, 100));
      await el.updateComplete;

      const applyCalls = findCommands('apply_stash');
      expect(applyCalls.length).to.equal(1);
      expect(applyCalls[0].args).to.deep.include({ index: 0, path: REPO_PATH });
    });

    it('click Pop calls pop_stash with correct index', async () => {
      const el = await renderStashList();

      const stashItem = el.shadowRoot!.querySelector('.stash-item') as HTMLElement;
      stashItem.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 100, clientY: 100 }));
      await el.updateComplete;

      clearHistory();

      const popBtn = menuButtons(el).find(
        (item) => item.textContent?.trim() === 'Pop'
      ) as HTMLButtonElement;
      popBtn.click();

      await new Promise((r) => setTimeout(r, 100));
      await el.updateComplete;

      const popCalls = findCommands('pop_stash');
      expect(popCalls.length).to.equal(1);
      expect(popCalls[0].args).to.deep.include({ index: 0, path: REPO_PATH });
    });

    it('click Drop calls drop_stash after confirmation', async () => {
      const el = await renderStashList();

      const stashItem = el.shadowRoot!.querySelector('.stash-item') as HTMLElement;
      stashItem.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 100, clientY: 100 }));
      await el.updateComplete;

      clearHistory();

      const dropBtn = menuButtons(el).find(
        (item) => item.textContent?.trim() === 'Drop'
      ) as HTMLButtonElement;
      dropBtn.click();

      await new Promise((r) => setTimeout(r, 100));
      await el.updateComplete;

      const dropCalls = findCommands('drop_stash');
      expect(dropCalls.length).to.equal(1);
      expect(dropCalls[0].args).to.deep.include({ index: 0, path: REPO_PATH });
    });
  });

  // ── 6. operationInProgress guard ──────────────────────────────────────
  describe('operationInProgress guard', () => {
    it('prevents concurrent stash operations', async () => {
      let applyCallCount = 0;
      let resolveApply: (() => void) | null = null;

      mockInvoke = async (command: string) => {
        switch (command) {
          case 'get_stashes':
            return mockStashes;
          case 'apply_stash':
            applyCallCount++;
            if (applyCallCount === 1) {
              await new Promise<void>((r) => { resolveApply = r; });
            }
            return null;
          default:
            return null;
        }
      };

      const el = await renderStashList();

      // Open context menu and click Apply
      const stashItem = el.shadowRoot!.querySelector('.stash-item') as HTMLElement;
      stashItem.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 100, clientY: 100 }));
      await el.updateComplete;

      const applyBtn = menuButtons(el).find(
        (item) => item.textContent?.trim() === 'Apply'
      ) as HTMLButtonElement;
      applyBtn.click();
      await new Promise((r) => setTimeout(r, 20));

      // Try Apply again — should be blocked
      stashItem.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 100, clientY: 100 }));
      await el.updateComplete;

      const applyBtn2 = menuButtons(el).find(
        (item) => item.textContent?.trim() === 'Apply'
      ) as HTMLButtonElement;
      applyBtn2.click();
      await new Promise((r) => setTimeout(r, 20));

      expect(applyCallCount).to.equal(1);

      // Unblock
      (resolveApply as (() => void) | null)?.();
      await new Promise((r) => setTimeout(r, 100));
      await el.updateComplete;
    });

    it('context menu items are disabled during operation', async () => {
      let resolveApply: (() => void) | null = null;

      mockInvoke = async (command: string) => {
        switch (command) {
          case 'get_stashes':
            return mockStashes;
          case 'apply_stash':
            await new Promise<void>((r) => { resolveApply = r; });
            return null;
          default:
            return null;
        }
      };

      const el = await renderStashList();

      // Open context menu and start Apply
      const stashItem = el.shadowRoot!.querySelector('.stash-item') as HTMLElement;
      stashItem.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 100, clientY: 100 }));
      await el.updateComplete;

      const applyBtn = menuButtons(el).find(
        (item) => item.textContent?.trim() === 'Apply'
      ) as HTMLButtonElement;
      applyBtn.click();
      await new Promise((r) => setTimeout(r, 20));
      await el.updateComplete;

      // Re-open context menu
      stashItem.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 100, clientY: 100 }));
      await el.updateComplete;

      // Check disabled state
      const popBtn = menuButtons(el).find(
        (item) => item.textContent?.trim() === 'Pop'
      ) as HTMLButtonElement;
      expect(popBtn.disabled).to.be.true;

      const dropBtn = menuButtons(el).find(
        (item) => item.textContent?.trim() === 'Drop'
      ) as HTMLButtonElement;
      expect(dropBtn.disabled).to.be.true;

      // Unblock
      (resolveApply as (() => void) | null)?.();
      await new Promise((r) => setTimeout(r, 100));
      await el.updateComplete;
    });
  });
});

// ── P2b slice 4: stash drag → branch apply ──────────────────────────────────
// Stash rows are drag sources ({type:'stash', data: Stash}); the HEAD branch
// row (ui-branch-list) is the drop zone; the shell relays the drop to this
// component's applyStashFromDrag, which runs the SAME flow as the context
// menu's Apply (lock, oid-resolved index, apply_stash, conflict dialog).
describe('stash drag → apply (P2b slice 4)', () => {
  const dragStashes = [
    { index: 0, message: 'WIP on main: abc123 first', oid: 'oid0', branchName: 'main' },
    { index: 1, message: 'WIP on feature: def456', oid: 'oid1', branchName: 'feature' },
  ];

  beforeEach(() => {
    resetRefOpLocks();
    clearHistory();
    uiStore.setState({ toasts: [] });
    setupDefaultMocks(dragStashes);
    setupMockPrompt('');
  });

  afterEach(() => {
    cleanupMockPrompt();
    dragDropService.endDrag();
  });

  function rowOf(el: UiStashList, index: number): HTMLElement {
    return el.shadowRoot!.querySelectorAll('.stash-item')[index] as HTMLElement;
  }

  it('a stash row is a drag source announcing the stash', async () => {
    const el = await renderStashList();
    const row = rowOf(el, 0);
    expect(row.draggable, 'the row is a drag source').to.be.true;
    const dt = new DataTransfer();
    row.dispatchEvent(
      new DragEvent('dragstart', { dataTransfer: dt, bubbles: true, cancelable: true }),
    );
    expect(
      dragDropService.getCurrentDrag(),
      'the session carries the stash payload',
    ).to.deep.equal({ type: 'stash', data: dragStashes[0] });
  });

  it('dragend ends the session and clears the dragging class', async () => {
    const el = await renderStashList();
    const row = rowOf(el, 0);
    const dt = new DataTransfer();
    row.dispatchEvent(
      new DragEvent('dragstart', { dataTransfer: dt, bubbles: true, cancelable: true }),
    );
    expect(row.classList.contains('dragging'), 'the source shows its drag state').to.be.true;
    row.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true }));
    expect(dragDropService.getCurrentDrag(), 'the session ended').to.be.null;
    expect(row.classList.contains('dragging'), 'the drag state cleared').to.be.false;
  });

  // ── execution: applyStashFromDrag (S4-R4) ─────────────────────────────────

  it('applyStashFromDrag runs the context-menu apply flow', async () => {
    const el = await renderStashList();
    let applied = false;
    el.addEventListener('stash-applied', () => {
      applied = true;
    });

    await el.applyStashFromDrag(dragStashes[1]);
    await new Promise((r) => setTimeout(r, 100));
    await el.updateComplete;

    const applyCalls = findCommands('apply_stash');
    expect(applyCalls, 'apply_stash ran once').to.have.lengthOf(1);
    // The index comes from the oid-resolved LIVE list (resolveStashIndex),
    // not from the payload's stale index.
    expect(applyCalls[0].args).to.deep.include({
      path: REPO_PATH,
      index: 1,
      dropAfter: false,
    });
    expect(applied, 'stash-applied fired for the refresh channel').to.be.true;
  });

  it('applyStashFromDrag resolves the index from the live list, not the payload', async () => {
    // The dragged stash was renumbered mid-flight (a newer stash pushed in
    // front): oid1 is now at live index 2.
    const live = [
      { index: 0, message: 'NEWEST', oid: 'oidNew', branchName: 'main' },
      { index: 1, message: 'WIP on main: abc123 first', oid: 'oid0', branchName: 'main' },
      { index: 2, message: 'WIP on feature: def456', oid: 'oid1', branchName: 'feature' },
    ];
    let reloaded = false;
    mockInvoke = async (command: string) => {
      if (command === 'get_stashes') {
        reloaded = true;
        return live;
      }
      return null;
    };
    const el = await renderStashList();
    // The component's own list still holds the PRE-renumber entries.
    await el.applyStashFromDrag({ index: 1, message: 'WIP on feature: def456', oid: 'oid1' });
    await new Promise((r) => setTimeout(r, 100));

    const applyCalls = findCommands('apply_stash');
    expect(applyCalls, 'apply_stash ran once').to.have.lengthOf(1);
    expect(
      (applyCalls[0].args as { index?: number })?.index,
      'the live index (2), not the payload index (1)',
    ).to.equal(2);
    expect(reloaded, 'the resolve read the live list').to.be.true;
  });

  it('applyStashFromDrag conflict warns and opens the resolution dialog', async () => {
    mockInvoke = async (command: string) => {
      if (command === 'get_stashes') return dragStashes;
      if (command === 'apply_stash') {
        return Promise.reject({
          code: 'MERGE_CONFLICT',
          message: 'Merge conflict in src/app.ts',
        });
      }
      return null;
    };
    const el = await renderStashList();
    let conflictDetail: Record<string, unknown> | null = null;
    el.addEventListener('open-conflict-dialog', ((e: CustomEvent) => {
      conflictDetail = e.detail as Record<string, unknown>;
    }) as EventListener);

    await el.applyStashFromDrag(dragStashes[0]);
    await new Promise((r) => setTimeout(r, 100));
    await el.updateComplete;

    const toasts = uiStore.getState().toasts;
    const warning = toasts.find((t) => t.type === 'warning');
    expect(warning, 'a warning (not an error) surfaced').to.exist;
    expect(warning!.message).to.contain('conflict');
    expect(conflictDetail, 'the resolution dialog was requested').to.exist;
    expect(conflictDetail!.operationType).to.equal('stash');
    expect(conflictDetail!.stashOid).to.equal('oid0');
    expect(conflictDetail!.dropStashOnComplete).to.be.false;
  });
});
