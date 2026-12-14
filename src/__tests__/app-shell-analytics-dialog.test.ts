/**
 * P1-S5b Task 4: repository analytics is no longer a permanent right-panel
 * tab — it lives behind the 'analytics' dialog, reachable from the command
 * palette and the View menu. The panel mounts ONLY while the dialog is open
 * and receives .active=true (Review Focus 5: closing it must stop the
 * background statistics walk, not just hide it).
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
let cbId = 0;
(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: () => Promise.resolve(null),
  transformCallback: () => cbId++,
};

// ── Imports (after Tauri mock) ─────────────────────────────────────────────
import { expect } from '@open-wc/testing';
import type { AppShell } from '../ui/chrome/ui-shell.ts';
import '../ui/chrome/ui-shell.ts';
import { uiStore } from '../stores/ui.store.ts';
import { repositoryStore } from '../stores/repository.store.ts';
import { dialogs } from '../stores/dialog.store.ts';
import type { Repository } from '../types/git.types.ts';
import type { GnAnalyticsPanel } from '../components/panels/gn-analytics-panel.ts';
import { collectUnhandledRejections } from '../test-utils/unhandled-rejections.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */

interface PaletteCommandLike {
  id: string;
  label: string;
  action: () => void;
}

function mockRepo(): Repository {
  return {
    path: '/repo/one',
    name: 'one',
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

function createAppShell(withRepo = false): AppShell {
  const el = document.createElement('ui-shell') as AppShell;
  if (withRepo) {
    (el as any).activeRepository = { repository: mockRepo() };
  }
  return el;
}

function analyticsPanel(el: AppShell): GnAnalyticsPanel | null {
  return el.shadowRoot!.querySelector('gn-analytics-panel');
}

function getPaletteCommands(el: AppShell): PaletteCommandLike[] {
  return (el as any).getPaletteCommands();
}

describe('app-shell analytics dialog', () => {
  beforeEach(() => {
    dialogs.reset();
    uiStore.setState({ toasts: [] });
    repositoryStore.getState().reset();
  });

  it('exposes a Show Repository Analytics palette command', () => {
    const el = createAppShell();
    const cmd = getPaletteCommands(el).find((c) => c.id === 'show-analytics');
    expect(cmd, 'palette entry').to.exist;
    expect(cmd!.label).to.equal('Show Repository Analytics');
  });

  it('the palette action refuses with no repository open', () => {
    const el = createAppShell();
    const cmd = getPaletteCommands(el).find((c) => c.id === 'show-analytics');
    expect(cmd, 'palette entry').to.exist;
    cmd!.action();
    expect(dialogs.isOpen('analytics'), 'requiresRepository guard').to.be.false;
  });

  it('the View menu item opens the dialog', () => {
    const el = createAppShell(true);
    document.body.appendChild(el);
    try {
      expect(
        dialogs.isOpen('analytics'),
        'closed before the menu action'
      ).to.be.false;
      (el as any).handleAppMenuAction('show-analytics');
      expect(dialogs.isOpen('analytics'), 'menu action opens the dialog').to.be.true;
    } finally {
      el.remove();
    }
  });

  it('the menu action refuses with no repository open', () => {
    const el = createAppShell();
    (el as any).handleAppMenuAction('show-analytics');
    expect(dialogs.isOpen('analytics'), 'requiresRepository guard').to.be.false;
  });

  it('mounts the panel active and repo-pinned when open, unmounts on close', async () => {
    const el = createAppShell(true);
    document.body.appendChild(el);
    try {
      const rejections = await collectUnhandledRejections(async () => {
        await el.updateComplete;

        expect(analyticsPanel(el) === null, 'closed by default').to.be.true;

        const cmd = getPaletteCommands(el).find((c) => c.id === 'show-analytics')!;
        cmd.action();
        expect(dialogs.isOpen('analytics')).to.be.true;
        await el.updateComplete;

        const panel = analyticsPanel(el);
        expect(panel, 'panel mounted inside the center pane').to.exist;
        expect(panel!.active, 'active while open').to.be.true;
        expect(panel!.repositoryPath).to.equal('/repo/one');

        dialogs.close('analytics');
        await el.updateComplete;
        expect(
          analyticsPanel(el) === null,
          'unmounted on close — no background walk (Review Focus 5)'
        ).to.be.true;
      });
      expect(rejections, 'no unhandled rejections').to.deep.equal([]);
    } finally {
      el.remove();
    }
  });
});
/* eslint-enable @typescript-eslint/no-explicit-any */
