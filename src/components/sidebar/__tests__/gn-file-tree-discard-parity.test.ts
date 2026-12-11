/**
 * The Working Copy tree (gn-file-tree) and the right-panel changes list
 * (gn-file-status) are two surfaces over the SAME git operations. Their
 * discard logic had drifted:
 *
 *   - During a ref operation (a pull, a checkout…) the right panel DISABLES
 *     its Discard item; the left panel left it clickable, so the click died
 *     on the shared working-tree lock with a refusal toast — the dead control
 *     the ref-lock mechanism exists to remove.
 *   - A CONFLICTED file: the right panel routes discard/stage to the merge
 *     editor; the left one discarded raw — the backend either silently
 *     no-ops on an unmerged path or DELETES the merged working file — and
 *     staged raw it put conflict markers into the index.
 *   - The confirm: the right panel honours "Confirm Before Discard" and says
 *     "Permanently delete" for untracked files; the left one always prompted
 *     with the tracked-file copy, understating an unrecoverable deletion.
 *
 * These tests pin the left panel to the right panel's semantics.
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
type MockInvoke = (command: string, args?: unknown) => Promise<unknown>;

let mockInvoke: MockInvoke = () => Promise.resolve(null);
const invokeHistory: Array<{ command: string; args?: unknown }> = [];
/** Args of the last showConfirm(): plugin-dialog routes confirm() through it. */
let lastConfirm: { title?: string; message?: string } | null = null;

(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: unknown) => {
    invokeHistory.push({ command, args });
    if (command === 'plugin:dialog|message') {
      const a = args as { title?: string; message?: string };
      lastConfirm = { title: a?.title, message: a?.message };
      return Promise.resolve('Ok');
    }
    return mockInvoke(command, args);
  },
  transformCallback: () => 1,
};

// ── Imports (after Tauri mock) ─────────────────────────────────────────────
import { expect, fixture, html } from '@open-wc/testing';
import '../gn-file-tree.ts';
import type { GnFileTree } from '../gn-file-tree.ts';
import type { StatusEntry } from '../../../types/git.types.ts';
import { settingsStore } from '../../../stores/settings.store.ts';
import { uiStore } from '../../../stores/ui.store.ts';
import {
  tryAcquireRefOp,
  releaseRefOp,
  resetRefOpLocks,
} from '../../../utils/ref-lock.ts';

const REPO = '/test/repo';

function entries(): StatusEntry[] {
  return [
    { path: 'src/a/deep.ts', status: 'modified', isStaged: false, isConflicted: false },
    { path: 'docs/new.md', status: 'untracked', isStaged: false, isConflicted: false },
    { path: 'src/conflicted.ts', status: 'conflicted', isStaged: false, isConflicted: true },
  ];
}

async function renderTree(): Promise<GnFileTree> {
  mockInvoke = async (command: string) => {
    switch (command) {
      case 'get_status':
        return entries();
      case 'stage_files':
      case 'unstage_files':
      case 'discard_changes':
        return null;
      default:
        return null;
    }
  };
  const el = await fixture<GnFileTree>(
    html`<gn-file-tree .repositoryPath=${REPO}></gn-file-tree>`
  );
  await el.updateComplete;
  await new Promise((r) => setTimeout(r, 50));
  await el.updateComplete;
  return el;
}

/** Open the context menu on the row whose text contains `fragment`. */
async function rightClick(el: GnFileTree, fragment: string): Promise<void> {
  const rows = Array.from(
    el.shadowRoot!.querySelectorAll('.file-row')
  ) as HTMLElement[];
  const row = rows.find((r) => r.textContent!.includes(fragment));
  expect(row, `row for ${fragment}`).to.exist;
  row!.dispatchEvent(
    new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })
  );
  await el.updateComplete;
}

function discardButton(el: GnFileTree): HTMLButtonElement {
  const btn = el.shadowRoot!.querySelector('.context-menu-item.danger') as HTMLButtonElement;
  expect(btn, 'Discard item rendered').to.exist;
  return btn;
}

function calls(command: string): Array<{ command: string; args?: unknown }> {
  return invokeHistory.filter((h) => h.command === command);
}

describe('gn-file-tree discard parity with the right panel', () => {
  beforeEach(() => {
    invokeHistory.length = 0;
    lastConfirm = null;
    resetRefOpLocks();
    settingsStore.setState({ confirmBeforeDiscard: true });
  });

  afterEach(() => {
    resetRefOpLocks();
    settingsStore.setState({ confirmBeforeDiscard: true });
    window.dispatchEvent(new CustomEvent('repository-refresh', { detail: {} }));
  });

  // ── Busy-state parity ────────────────────────────────────────────────────

  it('disables the Discard item while a ref operation holds the lock', async () => {
    const el = await renderTree();
    await rightClick(el, 'deep.ts');

    tryAcquireRefOp(REPO);
    await el.updateComplete;

    expect(
      discardButton(el).disabled,
      'a pull holding the working tree must grey the item out, like the right panel',
    ).to.be.true;
  });

  it('re-enables the Discard item when the lock is released', async () => {
    const el = await renderTree();
    await rightClick(el, 'deep.ts');

    tryAcquireRefOp(REPO);
    await el.updateComplete;
    releaseRefOp(REPO);
    await el.updateComplete;

    expect(discardButton(el).disabled, 'the subscription must re-render on release').to.be.false;
  });

  it('still refuses with a toast if the lock is claimed between render and click', async () => {
    // The disabled binding covers the observed state; the claim inside
    // handleDiscard covers the race window. Pin the refusal stays audible.
    const el = await renderTree();
    await rightClick(el, 'deep.ts');
    tryAcquireRefOp(REPO);
    invokeHistory.length = 0;
    uiStore.setState({ toasts: [] });

    await (el as unknown as { handleDiscard: () => Promise<void> }).handleDiscard();

    expect(calls('discard_changes'), 'the lock must still gate the mutation').to.have.lengthOf(0);
    const warnings = (uiStore.getState().toasts as Array<{ type: string; message: string }>).filter(
      (t) => t.type === 'warning',
    );
    expect(warnings, 'the race-window refusal speaks').to.have.lengthOf(1);
    expect(warnings[0].message).to.contain('Another operation is already running');
  });

  // ── Conflict routing parity ──────────────────────────────────────────────

  it('routes a conflicted file to the merge editor instead of discarding it', async () => {
    const el = await renderTree();
    let opened: { filePath?: string } | null = null;
    el.addEventListener('open-conflict-dialog', ((e: CustomEvent) => {
      opened = e.detail;
    }) as EventListener);
    await rightClick(el, 'conflicted.ts');
    invokeHistory.length = 0;

    discardButton(el).click();
    await new Promise((r) => setTimeout(r, 50));

    expect(opened, 'open-conflict-dialog dispatched').to.not.equal(null);
    expect(opened!.filePath).to.equal('src/conflicted.ts');
    expect(
      calls('discard_changes'),
      'a conflicted path has no stage-0 entry — discarding it no-ops or deletes the merged file',
    ).to.have.lengthOf(0);
  });

  it('routes a conflicted file to the merge editor instead of staging markers', async () => {
    const el = await renderTree();
    let opened: { filePath?: string } | null = null;
    el.addEventListener('open-conflict-dialog', ((e: CustomEvent) => {
      opened = e.detail;
    }) as EventListener);
    await rightClick(el, 'conflicted.ts');
    invokeHistory.length = 0;

    const stageBtn = Array.from(
      el.shadowRoot!.querySelectorAll('.context-menu-item')
    ).find((b) => b.textContent!.trim() === 'Stage') as HTMLButtonElement;
    expect(stageBtn, 'Stage item rendered').to.exist;
    stageBtn!.click();
    await new Promise((r) => setTimeout(r, 50));

    expect(opened, 'open-conflict-dialog dispatched').to.not.equal(null);
    expect(
      calls('stage_files'),
      'staging a conflicted file would mark it resolved with markers in it',
    ).to.have.lengthOf(0);
  });

  // ── Confirm-copy parity ──────────────────────────────────────────────────

  it('skips the confirm for a tracked file when the setting is off', async () => {
    settingsStore.setState({ confirmBeforeDiscard: false });
    const el = await renderTree();
    await rightClick(el, 'deep.ts');
    invokeHistory.length = 0;

    discardButton(el).click();
    await new Promise((r) => setTimeout(r, 50));

    expect(
      calls('plugin:dialog|message'),
      'the tracked-file restore is recoverable — the setting suppresses the prompt',
    ).to.have.lengthOf(0);
    expect(calls('discard_changes'), 'the discard itself still runs').to.have.lengthOf(1);
  });

  it('still confirms an untracked file with the setting off, saying delete', async () => {
    settingsStore.setState({ confirmBeforeDiscard: false });
    const el = await renderTree();
    await rightClick(el, 'new.md');
    invokeHistory.length = 0;

    discardButton(el).click();
    await new Promise((r) => setTimeout(r, 50));

    const confirms = calls('plugin:dialog|message');
    expect(confirms, 'an unrecoverable deletion always prompts').to.have.lengthOf(1);
    expect(lastConfirm!.title).to.equal('Delete Untracked File');
    expect(calls('discard_changes'), 'confirmed (mock returns Ok), so it runs').to.have.lengthOf(1);
  });

  it('uses the shared tracked-file copy when confirming', async () => {
    const el = await renderTree();
    await rightClick(el, 'deep.ts');
    invokeHistory.length = 0;

    discardButton(el).click();
    await new Promise((r) => setTimeout(r, 50));

    expect(calls('plugin:dialog|message'), 'confirmed once').to.have.lengthOf(1);
    expect(lastConfirm!.title).to.equal('Discard Changes');
    expect(lastConfirm!.message).to.equal(
      'Discard changes to "src/a/deep.ts"? This cannot be undone.',
    );
    const discard = calls('discard_changes')[0];
    expect((discard.args as { paths: string[] }).paths).to.deep.equal(['src/a/deep.ts']);
  });
});
