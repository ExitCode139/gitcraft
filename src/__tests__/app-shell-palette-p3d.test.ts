/**
 * P3-d: the four specialized command palette entries — interactive rebase,
 * blame toggle, pull-requests mode, conflict wizard. The entries are thin
 * forwarders to shell host methods; what needs pinning is the routing and the
 * two guards (no selected commit → guidance toast; no pinned diff file →
 * guidance toast instead of a file-less blame).
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
type MockInvoke = (command: string, args?: unknown) => Promise<unknown>;

let cbId = 0;
const invokeCalls: string[] = [];
const mockInvoke: MockInvoke = () => Promise.resolve(null);

(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string) => {
    invokeCalls.push(command);
    return mockInvoke(command);
  },
  transformCallback: () => cbId++,
};

// ── Imports (after Tauri mock) ─────────────────────────────────────────────
import { expect, fixture, html } from '@open-wc/testing';
import type { AppShell } from '../ui/chrome/ui-shell.ts';
import '../ui/chrome/ui-shell.ts';
import { uiStore, repositoryStore } from '../stores/index.ts';
import { dialogs } from '../stores/dialog.store.ts';
import { searchIndexService } from '../services/search-index.service.ts';
import { clearAllCaches } from '../services/cache.service.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */

function mockRepo(path: string, name: string) {
  return {
    path,
    name,
    isValid: true,
    isBare: false,
    headRef: 'main',
    detachedHeadOid: null,
    state: 'clean' as const,
    isShallow: false,
    isPartialClone: false,
    cloneFilter: null,
  };
}

async function mountShell(): Promise<AppShell> {
  const el = await fixture<AppShell>(html`<ui-shell></ui-shell>`);
  (el as any).activeRepository = { repository: mockRepo('/repo/active', 'active') };
  await new Promise((r) => setTimeout(r, 50));
  await el.updateComplete;
  return el;
}

function command(el: AppShell, id: string) {
  return (el as any).getPaletteCommands().find((c: { id: string }) => c.id === id);
}

function toasts(): Array<{ message: string; type: string }> {
  return uiStore.getState().toasts;
}

describe('palette specialized entries (P3-d)', () => {
  beforeEach(() => {
    localStorage.clear();
    uiStore.setState({ toasts: [] });
    repositoryStore.getState().reset();
    dialogs.close('blame');
    dialogs.close('conflict');
    searchIndexService.invalidate();
    clearAllCaches();
    invokeCalls.length = 0;
  });

  it('the four specialized entries exist', async () => {
    const el = await mountShell();
    expect(command(el, 'interactive-rebase'), 'rebase entry').to.exist;
    expect(command(el, 'toggle-blame'), 'blame entry').to.exist;
    expect(command(el, 'open-pull-requests'), 'PR entry').to.exist;
    expect(command(el, 'resolve-conflicts'), 'conflict entry').to.exist;
  });

  it('interactive-rebase without a selected commit guides instead of opening', async () => {
    const el = await mountShell();
    (el as any).selectedCommit = null;
    command(el, 'interactive-rebase')!.action();
    await el.updateComplete;

    expect(
      toasts().some((t) => /select a commit/i.test(t.message)),
      'the guidance toast',
    ).to.equal(true);
  });

  it('interactive-rebase with a selected commit opens the dialog on that commit', async () => {
    const el = await mountShell();
    let openedWith: unknown = null;
    Object.defineProperty(el, 'interactiveRebaseDialog', {
      configurable: true,
      get: () => ({ open: (onto: string) => { openedWith = onto; } }),
    });
    (el as any).selectedCommit = { oid: 'abc1234567890', summary: 'A commit' };

    command(el, 'interactive-rebase')!.action();
    await el.updateComplete;

    expect(openedWith, 'the dialog opened on the selected commit').to.equal('abc1234567890');
  });

  it('toggle-blame closes the blame view when it is open', async () => {
    const el = await mountShell();
    dialogs.open('blame');
    (el as any).blameFile = 'src/main.ts';

    command(el, 'toggle-blame')!.action();
    await el.updateComplete;

    expect(dialogs.isOpen('blame'), 'the view closed').to.equal(false);
  });

  it('toggle-blame without a pinned diff file guides instead of opening file-less', async () => {
    const el = await mountShell();
    (el as any).diffFile = null;

    command(el, 'toggle-blame')!.action();
    await el.updateComplete;

    expect(dialogs.isOpen('blame'), 'no file-less blame').to.equal(false);
    expect(
      toasts().some((t) => /file diff/i.test(t.message)),
      'the guidance toast',
    ).to.equal(true);
  });

  it('open-pull-requests switches the center mode', async () => {
    const el = await mountShell();
    command(el, 'open-pull-requests')!.action();
    await el.updateComplete;

    expect((el as any).centerMode, 'the mode switched').to.equal('pull-requests');
    expect(el.shadowRoot!.querySelector('ui-pr-list'), 'and the list mounted').to.exist;
  });

  it('resolve-conflicts forwards to the shell handler', async () => {
    const el = await mountShell();
    let called = false;
    Object.defineProperty(el, 'handleOpenConflictDialog', {
      configurable: true,
      value: () => { called = true; },
    });

    command(el, 'resolve-conflicts')!.action();
    await el.updateComplete;

    expect(called, 'the handler ran').to.equal(true);
  });
});