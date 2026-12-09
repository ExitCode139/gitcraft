/**
 * gn-file-tree (P1-S2 Task 2): the Working Copy group — changed files only
 * (Tower behaviour, NOT a full repo tree), grouped Staged / Changes /
 * Untracked, hierarchical directory nodes, right-click stage/unstage/discard.
 *
 * Grouping semantics (pinned by the plan):
 *   staged   = isStaged && !isConflicted
 *   untracked = !isStaged && status === 'untracked'
 *   changes  = everything else (conflicted included, 'C' badge)
 */

type MockInvoke = (command: string, args?: unknown) => Promise<unknown>;

let invokeHistory: Array<{ command: string; args?: unknown }> = [];
let mockInvoke: MockInvoke = () => Promise.resolve(null);

(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: unknown) => {
    invokeHistory.push({ command, args });
    return mockInvoke(command, args);
  },
  transformCallback: () => 1,
};

import { expect, fixture, html } from '@open-wc/testing';
import '../gn-file-tree.ts';
import type { GnFileTree } from '../gn-file-tree.ts';
import type { StatusEntry } from '../../../types/git.types.ts';
import { dispatchForTests } from '../../../services/watcher.service.ts';

const REPO = '/test/repo';

function entries(): StatusEntry[] {
  return [
    { path: 'src/a/staged.ts', status: 'modified', isStaged: true, isConflicted: false },
    { path: 'src/a/b/deep.ts', status: 'modified', isStaged: false, isConflicted: false },
    { path: 'docs/new.md', status: 'untracked', isStaged: false, isConflicted: false },
    { path: 'src/conflicted.ts', status: 'conflicted', isStaged: false, isConflicted: true },
  ];
}

function setupDefaultMocks(): void {
  mockInvoke = async (command: string) => {
    switch (command) {
      case 'get_status':
        return entries();
      case 'stage_files':
      case 'unstage_files':
      case 'discard_changes':
        return null;
      case 'plugin:dialog|confirm':
      case 'plugin:dialog|message':
        return 'Ok';
      default:
        return null;
    }
  };
}

async function renderTree(): Promise<GnFileTree> {
  const el = await fixture<GnFileTree>(
    html`<gn-file-tree .repositoryPath=${REPO}></gn-file-tree>`
  );
  await el.updateComplete;
  await new Promise((r) => setTimeout(r, 50));
  await el.updateComplete;
  return el;
}

function groupOf(el: GnFileTree, headerText: string): Element | null {
  const headers = Array.from(
    el.shadowRoot!.querySelectorAll('.group-header')
  ) as HTMLElement[];
  // startsWith, not includes: 'Changes' must not match 'Staged Changes'.
  const header = headers.find((h) =>
    h.textContent!.trim().startsWith(headerText)
  );
  // The .group container holds the header AND all rows; nextElementSibling
  // would only be the first row.
  return header?.parentElement ?? null;
}

describe('gn-file-tree', () => {
  beforeEach(() => {
    invokeHistory = [];
    setupDefaultMocks();
  });

  afterEach(() => {
    window.dispatchEvent(new CustomEvent('repository-refresh', { detail: {} }));
  });

  it('groups entries into Staged / Changes / Untracked with a conflict badge', async () => {
    const el = await renderTree();

    const staged = groupOf(el, 'Staged');
    expect(staged, 'Staged group rendered').to.not.equal(null);
    expect(staged!.textContent).to.contain('staged.ts');
    expect(staged!.textContent).to.not.contain('deep.ts');

    const changes = groupOf(el, 'Changes');
    expect(changes!.textContent).to.contain('deep.ts');
    // Conflicted file lands in Changes with its badge.
    expect(changes!.textContent).to.contain('conflicted.ts');
    expect(changes!.querySelector('.badge-conflict'), 'conflict badge').to.exist;

    const untracked = groupOf(el, 'Untracked');
    expect(untracked!.textContent).to.contain('new.md');
  });

  it('renders a collapsible directory hierarchy (expanded by default)', async () => {
    const el = await renderTree();
    const changes = groupOf(el, 'Changes');

    // 'src/a/b/deep.ts' produces directory nodes src/ and a/ (b/ too).
    expect(changes!.textContent).to.contain('src/');
    expect(changes!.textContent).to.contain('a/');
    expect(changes!.textContent).to.contain('b/');
    expect(changes!.querySelector('.file-row'), 'file visible while expanded').to.exist;

    // Collapse the top-level 'src/' directory: its files disappear.
    const dirRow = Array.from(changes!.querySelectorAll('.dir-row')).find(
      (d) => d.textContent!.includes('src/')
    ) as HTMLElement;
    expect(dirRow, 'src/ directory node').to.exist;
    dirRow.click();
    await el.updateComplete;
    expect(
      changes!.querySelector('.file-row'),
      'file hidden after collapsing src/'
    ).to.equal(null);
  });

  it('keeps the group headers with a "No changes" placeholder when the tree is clean', async () => {
    mockInvoke = async (command: string) =>
      command === 'get_status' ? [] : null;
    const el = await renderTree();

    expect(
      el.shadowRoot!.querySelectorAll('.group-header').length,
      'all group headers still rendered'
    ).to.be.greaterThan(0);
    expect(el.shadowRoot!.textContent).to.contain('No changes');
    expect(el.shadowRoot!.querySelector('.file-row')).to.equal(null);
  });

  it('emits file-selected with the StatusEntry on file click', async () => {
    const el = await renderTree();
    let selected: { file: StatusEntry } | null = null;
    el.addEventListener('file-selected', (e) => {
      selected = (e as CustomEvent).detail;
    });

    const row = Array.from(el.shadowRoot!.querySelectorAll('.file-row')).find(
      (f) => f.textContent!.includes('deep.ts')
    ) as HTMLElement;
    expect(row, 'file row rendered').to.exist;
    row.click();
    await el.updateComplete;

    expect(selected, 'file-selected emitted').to.not.equal(null);
    expect(selected!.file.path).to.equal('src/a/b/deep.ts');
    expect(selected!.file.isStaged).to.be.false;
  });

  it('stages a file: invokes stage_files, reloads status, refreshes with sidebar source', async () => {
    const el = await renderTree();

    const row = Array.from(el.shadowRoot!.querySelectorAll('.file-row')).find(
      (f) => f.textContent!.includes('deep.ts')
    ) as HTMLElement;
    row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true }));
    await el.updateComplete;

    const menuItems = Array.from(
      el.shadowRoot!.querySelectorAll('.context-menu-item')
    ) as HTMLElement[];
    const stageItem = menuItems.find((m) => m.textContent!.includes('Stage'));
    expect(stageItem, 'Stage menu item').to.exist;

    let refreshSource: string | null = null;
    const onRefresh = (e: Event) => {
      refreshSource = (e as CustomEvent).detail?.source ?? null;
    };
    window.addEventListener('repository-refresh', onRefresh);

    stageItem!.click();
    await new Promise((r) => setTimeout(r, 80));
    await el.updateComplete;
    window.removeEventListener('repository-refresh', onRefresh);

    const stageCalls = invokeHistory.filter((h) => h.command === 'stage_files');
    expect(stageCalls.length, 'stage_files invoked').to.equal(1);
    expect((stageCalls[0].args as { paths: string[] }).paths).to.deep.equal([
      'src/a/b/deep.ts',
    ]);
    // Status was re-read after the mutation.
    const statusCalls = invokeHistory.filter((h) => h.command === 'get_status');
    expect(statusCalls.length, 'status reloaded').to.be.greaterThan(1);
    // Guardrail 5: the refresh carries the sidebar source tag (no loop).
    expect(refreshSource).to.equal('sidebar-panel');
  });

  it('discards only after the confirm dialog approves', async () => {
    const el = await renderTree();

    const row = Array.from(el.shadowRoot!.querySelectorAll('.file-row')).find(
      (f) => f.textContent!.includes('deep.ts')
    ) as HTMLElement;
    row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true }));
    await el.updateComplete;

    const discardItem = Array.from(
      el.shadowRoot!.querySelectorAll('.context-menu-item')
    ).find((m) => m.textContent!.includes('Discard')) as HTMLElement;
    expect(discardItem, 'Discard menu item').to.exist;
    discardItem.click();
    await new Promise((r) => setTimeout(r, 80));
    await el.updateComplete;

    // plugin-dialog's confirm() routes through the message command with
    // OkCancel buttons — there is no 'plugin:dialog|confirm' IPC.
    const confirmCalls = invokeHistory.filter(
      (h) => h.command === 'plugin:dialog|message'
    );
    expect(confirmCalls.length, 'confirm asked').to.be.greaterThan(0);
    const discardCalls = invokeHistory.filter(
      (h) => h.command === 'discard_changes'
    );
    expect(discardCalls.length, 'discard executed after confirm').to.equal(1);
    expect((discardCalls[0].args as { paths: string[] }).paths).to.deep.equal([
      'src/a/b/deep.ts',
    ]);
  });

  it('renders an error placeholder when get_status fails', async () => {
    // invokeCommand treats a RESOLVED invoke as success (it wraps the value
    // in {success:true, data}), so a backend failure must REJECT.
    mockInvoke = async (command: string) => {
      if (command === 'get_status') {
        throw { code: 'X', message: 'boom' };
      }
      return null;
    };
    const el = await renderTree();
    // The backend message is surfaced verbatim inside the error placeholder.
    const hint = el.shadowRoot!.querySelector('.error-hint');
    expect(hint, 'error placeholder rendered').to.exist;
    expect(hint!.textContent).to.contain('boom');
  });

  describe('watcher refresh (external editor changes)', () => {
    // Regression: editing files outside GitCraft (VSCode etc.) left the
    // Working Copy group stale until the repo was reopened — the tree only
    // loaded on connect and on repositoryPath changes, and nothing in the
    // watcher path reached it.
    function countStatusCalls(): number {
      return invokeHistory.filter((h) => h.command === 'get_status').length;
    }

    it('reloads the tree when a workdir-changed event arrives for THIS repo', async () => {
      const el = await renderTree();
      expect(el.shadowRoot!.textContent).to.not.contain('external-edit.ts');

      // The external editor saves a new file; the next status gains it.
      mockInvoke = async (command: string) => {
        if (command === 'get_status') {
          return [
            ...entries(),
            { path: 'src/external-edit.ts', status: 'modified', isStaged: false, isConflicted: false },
          ];
        }
        return null;
      };

      dispatchForTests({
        repoPath: REPO,
        eventType: 'workdir-changed',
        paths: [`${REPO}/src/external-edit.ts`],
      });
      // Past the debounce (300ms) plus the IPC round trip.
      await new Promise((r) => setTimeout(r, 450));
      await el.updateComplete;

      const changes = groupOf(el, 'Changes');
      expect(changes!.textContent, 'new external edit appears').to.contain('external-edit.ts');
    });

    it('reloads on index-changed too (external staging)', async () => {
      const el = await renderTree();
      const before = countStatusCalls();

      dispatchForTests({ repoPath: REPO, eventType: 'index-changed', paths: [] });
      await new Promise((r) => setTimeout(r, 450));
      await el.updateComplete;

      expect(countStatusCalls(), 'index-changed triggers a reload').to.be.greaterThan(before);
    });

    it('ignores watcher events for OTHER repos', async () => {
      await renderTree();
      const before = countStatusCalls();

      dispatchForTests({
        repoPath: '/some/other/repo',
        eventType: 'workdir-changed',
        paths: [],
      });
      await new Promise((r) => setTimeout(r, 450));

      expect(countStatusCalls(), 'foreign repo event does not reload').to.equal(before);
    });

    it('ignores refs-changed (no working-copy impact)', async () => {
      await renderTree();
      const before = countStatusCalls();

      dispatchForTests({ repoPath: REPO, eventType: 'refs-changed', paths: [] });
      await new Promise((r) => setTimeout(r, 450));

      expect(countStatusCalls(), 'refs-changed does not reload').to.equal(before);
    });

    it('coalesces a burst of watcher events into ONE reload', async () => {
      const el = await renderTree();
      const before = countStatusCalls();

      for (let i = 0; i < 5; i++) {
        dispatchForTests({ repoPath: REPO, eventType: 'workdir-changed', paths: [] });
      }
      await new Promise((r) => setTimeout(r, 450));
      await el.updateComplete;

      expect(
        countStatusCalls() - before,
        'burst collapses to a single debounced reload'
      ).to.equal(1);
    });
  });
});