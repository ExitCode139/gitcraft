/**
 * Tower UI rewrite, Task 4: the toolbar's Back/Forward buttons drive a real
 * nav stack in the shell (the prototype's pushHistory/hIndex, generalized to
 * the shell's nav-relevant state: center mode, drill-down, ref filter).
 *
 * What is pinned:
 * - the toolbar starts with both buttons disabled (empty stacks);
 * - a mode switch makes Back available and Back restores the previous mode;
 * - opening the commit drill-down is a nav entry; Back un-drills, Forward
 *   re-drills;
 * - a repo switch resets both stacks (the old view is another repo's).
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
let cbId = 0;
(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: () => Promise.resolve(null),
  transformCallback: () => cbId++,
};

// ── Imports (after Tauri mock) ─────────────────────────────────────────────
import { expect, fixture, html } from '@open-wc/testing';
import type { AppShell } from '../ui/chrome/ui-shell.ts';
import '../ui/chrome/ui-shell.ts';
import { repositoryStore } from '../stores/index.ts';
import type { Repository } from '../types/git.types.ts';

const REPO = '/repo/active';

/* eslint-disable @typescript-eslint/no-explicit-any */

function mockRepo(path: string, name: string): Repository {
  return {
    path,
    name,
    isValid: true,
    isBare: false,
    headRef: 'main',
    detachedHeadOid: null,
    state: 'clean',
    isShallow: false,
    isPartialClone: false,
    cloneFilter: null,
  };
}

async function mountShell(): Promise<AppShell> {
  const el = await fixture<AppShell>(html`<ui-shell></ui-shell>`);
  (el as any).activeRepository = { repository: mockRepo(REPO, 'active') };
  await new Promise((r) => setTimeout(r, 50));
  await el.updateComplete;
  return el;
}

const settle = async (el: AppShell): Promise<void> => {
  await el.updateComplete;
  await new Promise((r) => setTimeout(r, 20));
  await el.updateComplete;
};

function navButton(el: AppShell, dir: 'back' | 'forward'): HTMLButtonElement {
  const toolbar = el.shadowRoot!.querySelector('ui-toolbar')!;
  return toolbar.shadowRoot!.querySelector(`.tb-btn[data-nav="${dir}"]`) as HTMLButtonElement;
}

describe('app-shell nav stack (Tower Task 4)', () => {
  beforeEach(() => {
    localStorage.clear();
    repositoryStore.getState().reset();
  });

  it('both nav buttons start disabled with an empty stack', async () => {
    const el = await mountShell();
    expect(navButton(el, 'back').disabled, 'nothing to go back to').to.be.true;
    expect(navButton(el, 'forward').disabled, 'nothing to redo').to.be.true;
  });

  it('a mode switch is a nav entry; Back restores the previous mode', async () => {
    const el = await mountShell();
    (el as any).handleModeChange(new CustomEvent('mode-change', { detail: 'graph' }));
    await settle(el);

    expect(navButton(el, 'back').disabled, 'back is available').to.be.false;
    expect((el as any).centerMode, 'now on graph').to.equal('graph');

    navButton(el, 'back').click();
    await settle(el);
    expect((el as any).centerMode, 'Back lands on the previous mode').to.equal('working-copy');
    expect(navButton(el, 'forward').disabled, 'forward is available').to.be.false;

    navButton(el, 'forward').click();
    await settle(el);
    expect((el as any).centerMode, 'Forward redoes the switch').to.equal('graph');
  });

  it('the drill-down is a nav entry; Back un-drills and Forward re-drills', async () => {
    const el = await mountShell();
    (el as any).handleModeChange(new CustomEvent('mode-change', { detail: 'graph' }));
    await settle(el);

    const list = el.shadowRoot!.querySelector('ui-commit-list')!;
    list.dispatchEvent(
      new CustomEvent('commit-open', {
        detail: { oid: 'd'.repeat(40) },
        bubbles: true,
        composed: true,
      }),
    );
    await settle(el);
    expect((el as any).openCommitOid, 'drilled').to.equal('d'.repeat(40));

    navButton(el, 'back').click();
    await settle(el);
    expect((el as any).openCommitOid, 'Back closes the drill-down').to.be.null;

    navButton(el, 'forward').click();
    await settle(el);
    expect((el as any).openCommitOid, 'Forward re-opens it').to.equal('d'.repeat(40));
  });

  it('a mode switch that repeats the current mode does not push an entry', async () => {
    const el = await mountShell();
    (el as any).handleModeChange(new CustomEvent('mode-change', { detail: 'working-copy' }));
    await settle(el);
    expect(navButton(el, 'back').disabled, 'a no-op switch pushes nothing').to.be.true;
  });

  it('a repo switch resets both stacks', async () => {
    const el = await mountShell();
    (el as any).handleModeChange(new CustomEvent('mode-change', { detail: 'graph' }));
    await settle(el);
    expect(navButton(el, 'back').disabled, 'back available before the switch').to.be.false;

    repositoryStore.getState().addRepository(mockRepo('/repo/two', 'two') as any);
    repositoryStore.getState().setActiveByPath('/repo/two');
    await settle(el);

    expect(navButton(el, 'back').disabled, 'the old view is not this repo\'s').to.be.true;
    expect(navButton(el, 'forward').disabled, 'forward too').to.be.true;
  });
});
/* eslint-enable @typescript-eslint/no-explicit-any */