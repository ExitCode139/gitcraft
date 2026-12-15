/**
 * Sidebar components must reload when the app-level `repository-refresh`
 * window event fires: stash applies/pops complete inside the shared conflict
 * dialog, so the owning sidebar list never sees the completion — without this
 * subscription it shows stale state (dropped stash still listed). Tower
 * rewrite Task 8: the gitflow subscription died with gn-gitflow-panel.
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
type MockInvoke = (command: string, args?: unknown) => Promise<unknown>;

let cbId = 0;
let mockInvoke: MockInvoke = () => Promise.resolve(null);
const invokeCalls: Array<{ command: string; args?: unknown }> = [];

(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: unknown) => {
    invokeCalls.push({ command, args });
    return mockInvoke(command, args);
  },
  transformCallback: () => cbId++,
};

// ── Imports (after Tauri mock) ─────────────────────────────────────────────
import { expect, fixture, html } from '@open-wc/testing';
import '../ui-stash-list.ts';
import '../ui-tag-list.ts';

const REPO_PATH = '/test/repo';

function countCalls(command: string): number {
  return invokeCalls.filter((c) => c.command === command).length;
}

async function fireRefreshAndSettle(): Promise<void> {
  window.dispatchEvent(new CustomEvent('repository-refresh'));
  // Let the async load handlers run
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('sidebar repository-refresh subscriptions', () => {
  beforeEach(() => {
    invokeCalls.length = 0;
    mockInvoke = async (command: string) => {
      switch (command) {
        case 'get_stashes':
          return [];
        case 'get_tags':
          return [];
        default:
          return null;
      }
    };
  });

  it('ui-stash-list reloads stashes on repository-refresh', async () => {
    const el = await fixture(
      html`<ui-stash-list .repositoryPath=${REPO_PATH}></ui-stash-list>`,
    );
    const before = countCalls('get_stashes');

    await fireRefreshAndSettle();
    expect(countCalls('get_stashes')).to.be.greaterThan(before);

    // Unsubscribes on disconnect
    el.remove();
    const after = countCalls('get_stashes');
    await fireRefreshAndSettle();
    expect(countCalls('get_stashes')).to.equal(after);
  });

  it('ui-tag-list reloads tags on repository-refresh', async () => {
    const el = await fixture(
      html`<ui-tag-list .repositoryPath=${REPO_PATH}></ui-tag-list>`,
    );
    const before = countCalls('get_tags');

    await fireRefreshAndSettle();
    expect(countCalls('get_tags')).to.be.greaterThan(before);

    el.remove();
    const after = countCalls('get_tags');
    await fireRefreshAndSettle();
    expect(countCalls('get_tags')).to.equal(after);
  });

  it('ignores repository-refresh events aimed at a different repoPath or from sidebar-panel', async () => {
    await fixture(html`<ui-stash-list .repositoryPath=${REPO_PATH}></ui-stash-list>`);
    await fixture(html`<ui-tag-list .repositoryPath=${REPO_PATH}></ui-tag-list>`);

    const stashesBefore = countCalls('get_stashes');
    const tagsBefore = countCalls('get_tags');

    // Refresh for a different repo must be ignored
    window.dispatchEvent(
      new CustomEvent('repository-refresh', { detail: { repoPath: '/other/repo' } }),
    );
    // Intermediate sidebar-panel refresh must be ignored
    window.dispatchEvent(
      new CustomEvent('repository-refresh', {
        detail: { repoPath: REPO_PATH, source: 'sidebar-panel' },
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(countCalls('get_stashes')).to.equal(stashesBefore);
    expect(countCalls('get_tags')).to.equal(tagsBefore);

    // Refresh for matching repoPath reloads both lists
    window.dispatchEvent(
      new CustomEvent('repository-refresh', {
        detail: { repoPath: REPO_PATH, source: 'app-shell' },
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(countCalls('get_stashes')).to.be.greaterThan(stashesBefore);
    expect(countCalls('get_tags')).to.be.greaterThan(tagsBefore);
  });
});
