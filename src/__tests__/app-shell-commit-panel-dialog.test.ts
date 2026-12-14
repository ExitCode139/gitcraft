/**
 * P1-S5b Task 5: the commit panel leaves the right panel's Changes tab and
 * lives behind the 'commitPanel' dialog, reachable from the command palette
 * and the View menu. The panel mounts ONLY while the dialog is open, and the
 * graph's Amend gesture must mount it BEFORE dispatching trigger-amend — the
 * panel is the event's only listener, so the ordering guard the old
 * right-panel reveal carried still applies.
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
import type { GnCommitPanel } from '../components/sidebar/gn-commit-panel.ts';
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

function commitPanel(el: AppShell): GnCommitPanel | null {
  return el.shadowRoot!.querySelector('gn-commit-panel');
}

function getPaletteCommands(el: AppShell): PaletteCommandLike[] {
  return (el as any).getPaletteCommands();
}

describe('app-shell commit panel dialog', () => {
  beforeEach(() => {
    dialogs.reset();
    uiStore.setState({ toasts: [] });
    repositoryStore.getState().reset();
  });

  it('exposes a Show Commit Details & Amend palette command', () => {
    const el = createAppShell();
    const cmd = getPaletteCommands(el).find((c) => c.id === 'show-commit-panel');
    expect(cmd, 'palette entry').to.exist;
    expect(cmd!.label).to.equal('Show Commit Details & Amend');
  });

  it('the palette action refuses with no repository open', () => {
    const el = createAppShell();
    const cmd = getPaletteCommands(el).find((c) => c.id === 'show-commit-panel');
    expect(cmd, 'palette entry').to.exist;
    cmd!.action();
    expect(dialogs.isOpen('commitPanel'), 'requiresRepository guard').to.be.false;
  });

  it('the View menu item opens the dialog', () => {
    const el = createAppShell(true);
    document.body.appendChild(el);
    try {
      expect(dialogs.isOpen('commitPanel'), 'closed before the menu action').to.be.false;
      (el as any).handleAppMenuAction('show-commit-panel');
      expect(dialogs.isOpen('commitPanel'), 'menu action opens the dialog').to.be.true;
    } finally {
      el.remove();
    }
  });

  it('the menu action refuses with no repository open', () => {
    const el = createAppShell();
    (el as any).handleAppMenuAction('show-commit-panel');
    expect(dialogs.isOpen('commitPanel'), 'requiresRepository guard').to.be.false;
  });

  it('mounts the panel repo-pinned with the store stagedCount, unmounts on close', async () => {
    const el = createAppShell(true);
    (el as any).activeRepository = {
      repository: mockRepo(),
      stagedFiles: [{}, {}],
    };
    document.body.appendChild(el);
    try {
      const rejections = await collectUnhandledRejections(async () => {
        await el.updateComplete;

        expect(commitPanel(el) === null, 'closed by default').to.be.true;

        dialogs.open('commitPanel');
        await el.updateComplete;

        const panel = commitPanel(el);
        expect(panel, 'panel mounted inside the center pane').to.exist;
        expect(panel!.repositoryPath).to.equal('/repo/one');
        expect(panel!.stagedCount, 'live stagedCount from the store').to.equal(2);

        dialogs.close('commitPanel');
        await el.updateComplete;
        expect(
          commitPanel(el) === null,
          'unmounted on close — the panel stops its AI polling with it'
        ).to.be.true;
      });
      expect(rejections, 'no unhandled rejections').to.deep.equal([]);
    } finally {
      el.remove();
    }
  });

  it('commit-created pins the follow-up refresh to the committed repo', async () => {
    // Coverage transfer (S5b Task 8): the retired right panel used to re-broadcast
    // a pinned refresh when the panel announced a commit; the dialog host does
    // the same through handleCommitPanelCreated. Drove it through the mounted
    // panel's own dispatch so the template wiring is part of the proof.
    const el = createAppShell(true);
    document.body.appendChild(el);
    try {
      await el.updateComplete;
      dialogs.open('commitPanel');
      await el.updateComplete;
      const panel = commitPanel(el);
      expect(panel, 'panel mounted inside the dialog').to.exist;

      const refreshes: Array<{ repoPath?: string }> = [];
      const onRefresh = (e: Event): void => {
        refreshes.push((e as CustomEvent).detail);
      };
      window.addEventListener('repository-refresh', onRefresh);
      try {
        panel!.dispatchEvent(
          new CustomEvent('commit-created', {
            detail: {
              commit: { oid: 'abc0000000', shortId: 'abc0000' },
              repositoryPath: '/repo/one',
            },
            bubbles: true,
            composed: true,
          })
        );
      } finally {
        window.removeEventListener('repository-refresh', onRefresh);
      }

      expect(refreshes.length, 'the host re-broadcasts a refresh').to.be.greaterThan(0);
      for (const d of refreshes) {
        expect(d.repoPath, 'pinned to the repo the commit ran in').to.equal('/repo/one');
      }
    } finally {
      el.remove();
    }
  });

  it('amend opens the dialog and mounts the panel before dispatching trigger-amend', async () => {
    const el = createAppShell(true);
    document.body.appendChild(el);
    try {
      const rejections = await collectUnhandledRejections(async () => {
        await el.updateComplete;

        let amendedOid: string | null = null;
        let panelMountedAtDispatch: boolean | null = null;
        const handler = (e: Event): void => {
          amendedOid = (e as CustomEvent<{ commit: { oid: string } }>).detail.commit.oid;
          panelMountedAtDispatch = commitPanel(el) !== null;
        };
        window.addEventListener('trigger-amend', handler);
        try {
          await (el as any).dispatchAmend({ oid: 'headoid', summary: 's', body: null });
        } finally {
          window.removeEventListener('trigger-amend', handler);
        }

        expect(amendedOid, 'the event fired').to.equal('headoid');
        expect(
          panelMountedAtDispatch,
          'the panel that listens was mounted BEFORE the event (ordering guard)'
        ).to.be.true;
        expect(dialogs.isOpen('commitPanel'), 'the dialog stayed open').to.be.true;
        // Review Focus 3 end-to-end: mounted is not enough — the listener must
        // already be REGISTERED. updateComplete resolves the moment the render
        // mounting the panel lands (connectedCallback runs synchronously up to
        // its first await), so amend mode has to be on by the time dispatch
        // returns — no polling, no grace period.
        const panel = commitPanel(el);
        expect(panel, 'panel still mounted after dispatch').to.exist;
        expect((panel as any).amend, 'its listener ran — amend mode is on').to.be.true;
        expect((panel as any).lastCommit?.oid, 'carrying the clicked commit').to.equal('headoid');
      });
      expect(rejections, 'no unhandled rejections').to.deep.equal([]);
    } finally {
      el.remove();
    }
  });
});
/* eslint-enable @typescript-eslint/no-explicit-any */