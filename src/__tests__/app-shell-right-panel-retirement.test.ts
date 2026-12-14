/**
 * P1-S5b Task 8: the right panel retires. What is pinned here is the half
 * that must NOT regress with it:
 *
 * - the shell renders no `gn-right-panel` / `aside.right-panel` at all;
 * - the `s`/`u` staging shortcuts and their palette entries still stage —
 *   they now route to the working-copy view, which the dispatcher mounts by
 *   switching the center mode when needed, and call directly (no window
 *   broadcast — the gn-file-status channel died with the panel);
 * - the dock takes over the commit-browsing binding: selecting a commit in
 *   the graph puts the dock into commit mode (header + that commit's files),
 *   the surface the right panel's Details tab used to own (Task 6 flag,
 *   ruled landed here).
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
type MockInvoke = (command: string, args?: unknown) => Promise<unknown>;

let cbId = 0;
const invokeCalls: Array<{ command: string; args: Record<string, unknown> }> = [];
let mockInvoke: MockInvoke = () => Promise.resolve(null);

(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: Record<string, unknown>) => {
    invokeCalls.push({ command, args: args ?? {} });
    return mockInvoke(command, args);
  },
  transformCallback: () => cbId++,
};

// ── Imports (after Tauri mock) ─────────────────────────────────────────────
import { expect, fixture, html, waitUntil } from '@open-wc/testing';
import type { AppShell } from '../ui/chrome/ui-shell.ts';
import '../ui/chrome/ui-shell.ts';
import { uiStore, repositoryStore } from '../stores/index.ts';
import type { Commit, RefInfo, StatusEntry } from '../types/git.types.ts';

const MODE_KEY = 'gitcraft-center-mode';
const REPO = '/repo/active';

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

function entry(
  path: string,
  status: StatusEntry['status'],
  isStaged: boolean,
  isConflicted = false
): StatusEntry {
  return { path, status, isStaged, isConflicted };
}

function makeCommit(oid: string): Commit {
  const sig = { name: 'Test User', email: 'test@example.com', timestamp: 0 };
  return {
    oid,
    shortId: oid.slice(0, 7),
    message: 'summary\n',
    summary: 'summary',
    body: null,
    author: sig,
    committer: sig,
    parentIds: [],
    timestamp: 0,
  };
}

async function mountShell(): Promise<AppShell> {
  const el = await fixture<AppShell>(html`<ui-shell></ui-shell>`);
  // The main layout only renders with an active repository, so seed one.
  (el as any).activeRepository = { repository: mockRepo(REPO, 'active') };
  await new Promise((r) => setTimeout(r, 50));
  await el.updateComplete;
  return el;
}

function callsFor(command: string): Array<Record<string, unknown>> {
  return invokeCalls.filter((c) => c.command === command).map((c) => c.args);
}

describe('app-shell right-panel retirement (S5b Task 8)', () => {
  beforeEach(() => {
    localStorage.clear();
    invokeCalls.length = 0;
    uiStore.setState({ toasts: [] });
    repositoryStore.getState().reset();
    mockInvoke = (command: string) => {
      if (command === 'get_status') return Promise.resolve([]);
      return Promise.resolve(null);
    };
  });

  // ── The panel itself is gone ──────────────────────────────────────────────

  it('renders no right panel', async () => {
    const el = await mountShell();
    expect(
      el.shadowRoot!.querySelector('gn-right-panel') === null,
      'the retired panel component must not mount'
    ).to.be.true;
    expect(
      el.shadowRoot!.querySelector('aside.right-panel') === null,
      'the retired panel aside must not render'
    ).to.be.true;
  });

  it('leaves the left panel and detail-dock resize handles only', async () => {
    const el = await mountShell();
    // Tower layout (G1): the dock's resize handle renders in every mode now
    // (left panel + dock = 2); the retired right panel's handle is still gone.
    expect(
      el.shadowRoot!.querySelectorAll('.resize-handle-h').length,
      'left panel + detail dock; the right panel handle retired with it'
    ).to.equal(2);
  });

  // ── Staging shortcuts reroute to the working-copy view ────────────────────

  it('stage-all switches to working-copy mode and stages every non-conflicted unstaged file', async () => {
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        return Promise.resolve([
          entry('a.txt', 'modified', false), // unstaged, stageable
          entry('b.txt', 'modified', true), // already staged — not in the stage set
          entry('c.txt', 'modified', false, true), // conflicted — Review Focus #4 exclusion
        ]);
      }
      return Promise.resolve(null);
    };
    const el = await mountShell();

    // Startup is pinned to working-copy (Tower-focus ruling), so seed a stored
    // mode no longer produces a non-wc starting state. Move into graph mode
    // in-session instead: the dispatcher persists only on an actual switch, so
    // this is what gives it a real switch to perform and persist.
    (el as any).handleModeChange(
      new CustomEvent('mode-change', { detail: 'graph' })
    );
    await el.updateComplete;

    (el as any).handleStageAll();

    await waitUntil(
      () => callsFor('stage_files').length > 0,
      'stage_files must land via the WC view'
    );

    expect((el as any).centerMode, 'the dispatcher mounted the WC view by switching mode').to.equal(
      'working-copy'
    );
    expect(localStorage.getItem(MODE_KEY), 'the mode switch persisted').to.equal('working-copy');
    expect(
      el.shadowRoot!.querySelector('gn-working-copy-view') === null,
      'the WC view is mounted'
    ).to.be.false;
    const call = callsFor('stage_files')[0];
    expect(call!.paths, 'conflicted and already-staged paths stay out').to.deep.equal(['a.txt']);
  });

  it('unstage-all switches to working-copy mode and unstages every staged file', async () => {
    mockInvoke = (command: string) => {
      if (command === 'get_status') {
        return Promise.resolve([
          entry('b.txt', 'modified', true),
          entry('a.txt', 'modified', false),
        ]);
      }
      return Promise.resolve(null);
    };
    const el = await mountShell();

    (el as any).handleUnstageAll();

    await waitUntil(
      () => callsFor('unstage_files').length > 0,
      'unstage_files must land via the WC view'
    );

    expect((el as any).centerMode).to.equal('working-copy');
    expect(callsFor('unstage_files')[0]!.paths).to.deep.equal(['b.txt']);
  });

  it('stage-all with the WC view already mounted calls it directly — no window broadcast', async () => {
    localStorage.setItem(MODE_KEY, 'working-copy');
    mockInvoke = (command: string) => {
      if (command === 'get_status') return Promise.resolve([entry('a.txt', 'modified', false)]);
      return Promise.resolve(null);
    };
    const el = await mountShell();
    const wc = el.shadowRoot!.querySelector('gn-working-copy-view') as any;
    expect(wc === null, 'the WC view mounts in working-copy mode').to.be.false;
    expect(
      typeof wc.stageAll === 'function',
      'the WC view is UPGRADED (the tag must be registered, not an inert element)'
    ).to.be.true;

    let stageAllCalls = 0;
    const real = wc.stageAll.bind(wc);
    wc.stageAll = (): Promise<void> => {
      stageAllCalls++;
      return real();
    };
    let broadcast = 0;
    const onStageAll = (): void => {
      broadcast++;
    };
    window.addEventListener('stage-all', onStageAll);

    (el as any).handleStageAll();
    await waitUntil(
      () => stageAllCalls > 0,
      'the already-mounted WC view consumes the shortcut directly'
    );
    window.removeEventListener('stage-all', onStageAll);

    expect(
      broadcast,
      'the gn-file-status window channel is dead — no broadcast may come back'
    ).to.equal(0);
    expect((el as any).centerMode, 'no mode round-trip when already mounted').to.equal(
      'working-copy'
    );
    expect(localStorage.getItem(MODE_KEY)).to.equal('working-copy');
  });

  // ── The dock takes over commit browsing (Task 6 flag, ruled landed) ───────

  it('graph commit selection puts the dock into commit mode with that commit', async () => {
    const el = await mountShell();
    const commit = makeCommit('abc123def4567890');

    (el as any).handleCommitSelected(
      new CustomEvent('commit-selected', {
        detail: { commit, refs: [] as RefInfo[], commits: [commit] },
      })
    );
    await el.updateComplete;

    const dock = el.shadowRoot!.querySelector('gn-detail-dock') as any;
    expect(dock === null, 'the dock is mounted').to.be.false;
    expect(dock.mode, 'commit selection is commit-browsing context').to.equal('commit');
    expect(dock.commitOid, 'the dock loads THAT commit file list').to.equal('abc123def4567890');
    expect(dock.commit?.oid, 'the header hosts the selected commit').to.equal('abc123def4567890');
  });

  it('deselecting the commit returns the dock to the mode idle state', async () => {
    const el = await mountShell();
    const commit = makeCommit('abc123def4567890');

    (el as any).handleCommitSelected(
      new CustomEvent('commit-selected', {
        detail: { commit, refs: [] as RefInfo[], commits: [commit] },
      })
    );
    await el.updateComplete;
    (el as any).handleCommitSelected(
      new CustomEvent('commit-selected', {
        detail: { commit: null, refs: [] as RefInfo[], commits: [] },
      })
    );
    await el.updateComplete;

    const dock = el.shadowRoot!.querySelector('gn-detail-dock') as any;
    // Tower layout (G1): the shell lands on working-copy, where the idle dock
    // is the empty-state prompt; graph mode keeps the live status list.
    expect(dock.mode, 'no commit selected in wc mode — the G1 empty prompt').to.equal('empty');
    expect(dock.commitOid).to.equal(null);
  });
});
/* eslint-enable @typescript-eslint/no-explicit-any */