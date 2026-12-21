/**
 * Tests for ui-keyboard-shortcuts-dialog's key-recording mode.
 *
 * KeyboardService registers its `document` keydown listener at MODULE
 * evaluation, so it always runs before this dialog's (registered in
 * connectedCallback) — and stopPropagation() cannot suppress a listener on the
 * same node. So the key being recorded was executed first: pressing "s" to
 * rebind a shortcut staged the whole working tree, Ctrl+Shift+S stashed
 * including untracked files, Ctrl+Shift+U pushed. It also swallowed the
 * "Esc to cancel" the dialog advertises, closing the entire dialog instead.
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
type MockInvoke = (command: string, args?: unknown) => Promise<unknown>;

let cbId = 0;
const mockInvoke: MockInvoke = () => Promise.resolve(null);

(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: unknown) => mockInvoke(command, args),
  transformCallback: () => cbId++,
};

// ── Imports (after Tauri mock) ─────────────────────────────────────────────
import { expect, fixture, html } from '@open-wc/testing';
import { keyboardService } from '../../../services/keyboard.service.ts';
import { resetOverlayStack } from '../../../utils/overlay-stack.ts';
import type { UiKeyboardShortcutsDialog } from '../ui-keyboard-shortcuts-dialog.ts';
import '../ui-keyboard-shortcuts-dialog.ts';

interface Internal {
  editingId: string | null;
  startEditing: (id: string) => void;
  cancelEditing: () => void;
}

function internalOf(el: UiKeyboardShortcutsDialog): Internal {
  return el as unknown as Internal;
}

async function openDialog(): Promise<UiKeyboardShortcutsDialog> {
  const el = await fixture<UiKeyboardShortcutsDialog>(
    html`<ui-keyboard-shortcuts-dialog ?open=${true}></ui-keyboard-shortcuts-dialog>`
  );
  await el.updateComplete;
  return el;
}

describe('ui-keyboard-shortcuts-dialog recording mode', () => {
  afterEach(() => {
    // Never leave the service disabled — or an overlay registered — for the
    // next test.
    keyboardService.setEnabled(true);
    resetOverlayStack();
  });

  it('does not run a shortcut while capturing its replacement', async () => {
    let fired = 0;
    keyboardService.register('test-destructive', {
      key: 'y',
      action: () => { fired++; },
      description: () => 'destructive probe',
      category: 'Test',
    });

    const el = await openDialog();
    try {
      internalOf(el).startEditing('test-destructive');
      await el.updateComplete;

      // The key the user is recording must be captured, NOT executed. This is
      // the whole bug: "s" staged the working tree before being recorded.
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'y' }));

      expect(fired, 'the shortcut must not run while being rebound').to.equal(0);
    } finally {
      keyboardService.unregister('test-destructive');
    }
  });

  it('re-enables shortcuts once recording is cancelled', async () => {
    let fired = 0;
    keyboardService.register('test-restore', {
      key: 'y',
      action: () => { fired++; },
      description: () => 'restore probe',
      category: 'Test',
    });

    const el = await openDialog();
    try {
      internalOf(el).startEditing('test-restore');
      await el.updateComplete;
      internalOf(el).cancelEditing();
      await el.updateComplete;

      // The assertion is that cancelEditing re-enabled the service. The dialog
      // has to be closed to see it: an open dialog now blocks plain keys on
      // purpose, so that reading "S — Stage all changes" and pressing S does
      // not stage the working tree.
      el.open = false;
      await el.updateComplete;

      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'y' }));

      expect(fired, 'shortcuts work again after cancelling').to.equal(1);
    } finally {
      keyboardService.unregister('test-restore');
    }
  });

  // The inverse failure: leaving the service disabled kills every shortcut in
  // the app with no way back.
  it('re-enables shortcuts if torn down mid-recording', async () => {
    let fired = 0;
    keyboardService.register('test-teardown', {
      key: 'y',
      action: () => { fired++; },
      description: () => 'teardown probe',
      category: 'Test',
    });

    const el = await openDialog();
    try {
      internalOf(el).startEditing('test-teardown');
      await el.updateComplete;

      el.remove();
      await new Promise((r) => setTimeout(r, 0));

      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'y' }));

      expect(fired, 'shortcuts must survive a mid-recording teardown').to.equal(1);
    } finally {
      keyboardService.unregister('test-teardown');
    }
  });

  // The finding: the dialog silenced the service only while RECORDING. Merely
  // reading the shortcut list and trying a key ran it — on the one screen
  // built for pressing keys to see what they do.
  it('does not run a plain-key shortcut while the dialog is merely open', async () => {
    let fired = 0;
    keyboardService.register('test-merely-open', {
      key: 'y',
      action: () => { fired++; },
      description: () => 'destructive probe',
      category: 'Test',
    });

    const el = await openDialog();
    try {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'y' }));
      expect(fired, 'no shortcut may run behind the open dialog').to.equal(0);

      el.open = false;
      await el.updateComplete;

      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'y' }));
      expect(fired, 'and it works again once the dialog closes').to.equal(1);
    } finally {
      keyboardService.unregister('test-merely-open');
    }
  });
});

/**
 * P3-d K8/K9: the dialog was a bare overlay — no role, no aria-modal, no Tab
 * trap, no focus save/restore, mouse-only rebind targets (a <div>), and a
 * reset button visible only on hover. It also documented none of the keys
 * that work INSIDE a view (hunk navigation, hunk stage/unstage, Ctrl+C SHA),
 * so those keys were invisible to every user who never guessed to try them.
 */
describe('ui-keyboard-shortcuts-dialog a11y & local-key help (P3-d)', () => {
  afterEach(() => {
    keyboardService.setEnabled(true);
    resetOverlayStack();
  });

  it('renders through ui-modal, so it has role=dialog and aria-modal', async () => {
    const el = await openDialog();
    const modal = el.shadowRoot?.querySelector('ui-modal');
    expect(modal, 'the dialog must adopt the ui-modal primitive').to.exist;
    const inner = modal?.shadowRoot?.querySelector('.modal') as HTMLElement | null;
    expect(inner?.getAttribute('role'), 'role=dialog').to.equal('dialog');
    expect(inner?.getAttribute('aria-modal'), 'aria-modal=true').to.equal('true');
  });

  it('exposes a real button as the rebind target (keyboard reachable)', async () => {
    // The dialog renders one row per REGISTERED binding; the shell registers
    // the real shortcuts, a bare test fixture has none — register a probe so
    // there is a row to inspect.
    keyboardService.register('test-rebind-target', {
      key: 'y',
      action: () => undefined,
      description: () => 'rebind target probe',
      category: 'Test',
    });
    const el = await openDialog();
    try {
      const btn = el.shadowRoot?.querySelector('button.shortcut-keys.editable');
      // String comparison, never the element: a failing chai assertion holding
      // a live DOM node hangs mocha's error formatter (circular refs).
      expect(btn !== null, 'the rebind target must be a <button>, not a <div>').to.be.true;
      expect(btn?.tagName, 'it really is a BUTTON').to.equal('BUTTON');
    } finally {
      keyboardService.unregister('test-rebind-target');
    }
  });

  it('documents the keys that work inside a view (K9)', async () => {
    const el = await openDialog();
    const text = el.shadowRoot?.textContent ?? '';
    expect(text.includes('Within views'), 'a Within views section').to.be.true;
    expect(text.includes('Next hunk'), 'hunk navigation documented').to.be.true;
    expect(text.includes('Copy commit SHA'), 'Ctrl+C documented').to.be.true;
  });

  it('documents the vim local keys / and o when vim mode is on (K9)', async () => {
    const el = await openDialog();
    (el as unknown as { vimMode: boolean }).vimMode = true;
    await el.updateComplete;
    const text = el.shadowRoot?.textContent ?? '';
    expect(text.includes('Search'), 'vim / search documented').to.be.true;
    expect(text.includes('Open selection'), 'vim o select documented').to.be.true;
  });

  it('Escape during recording cancels the recording but keeps the dialog open', async () => {
    keyboardService.register('test-esc-recording', {
      key: 'y',
      action: () => undefined,
      description: () => 'recording-escape probe',
      category: 'Test',
    });
    const el = await openDialog();
    try {
      internalOf(el).startEditing('test-esc-recording');
      await el.updateComplete;

      // Escape means "cancel the capture" while recording — it must NOT fall
      // through to ui-modal's Escape-close. The dialog's listener registers
      // first (connectedCallback before the nested ui-modal exists) and shields
      // with stopImmediatePropagation.
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      await el.updateComplete;

      expect(internalOf(el).editingId, 'recording cancelled').to.be.null;
      expect(el.open, 'the dialog must stay open').to.be.true;
    } finally {
      keyboardService.unregister('test-esc-recording');
    }
  });

  it('closes through the modal close button and dispatches close', async () => {
    const el = await openDialog();
    let closed = 0;
    el.addEventListener('close', () => closed++);

    const modal = el.shadowRoot?.querySelector('ui-modal');
    const closeBtn = modal?.shadowRoot?.querySelector('.close-btn') as HTMLButtonElement | null;
    expect(closeBtn !== null, 'ui-modal renders a close button').to.be.true;
    closeBtn?.click();
    await el.updateComplete;

    expect(el.open, 'the dialog closed').to.be.false;
    expect(closed, 'the host close event fired once').to.equal(1);
  });
});
