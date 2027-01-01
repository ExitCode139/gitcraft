/**
 * ui-forks — the center-pane Forks mode (bulk fork sync).
 *
 * Pins the component's wiring: the listing loads and renders one row per fork
 * with its parent, the behind/ahead status resolves progressively, the Sync All
 * button drives a sequential batch with progress + a final tally, a conflict
 * outcome turns the row into "Resolve on GitHub", and the not-connected /
 * error / empty states render.
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
type MockInvoke = (command: string, args?: unknown) => Promise<unknown>;

let cbId = 0;
let mockInvoke: MockInvoke = () => Promise.resolve(null);
const invoked: { command: string; args?: unknown }[] = [];

(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: unknown) => {
    invoked.push({ command, args });
    return mockInvoke(command, args);
  },
  transformCallback: () => cbId++,
};

// ── Imports (after Tauri mock) ─────────────────────────────────────────────
import { expect, fixture, html } from '@open-wc/testing';
import '../ui-forks.ts';
import type { UiForks } from '../ui-forks.ts';

function fork(name: string, parent = 'up') {
  return {
    owner: 'me',
    name,
    fullName: `me/${name}`,
    defaultBranch: 'main',
    htmlUrl: `https://github.com/me/${name}`,
    pushedAt: '2026-12-01T00:00:00Z',
    parentFullName: `${parent}/${name}`,
    parentOwner: parent,
    parentDefaultBranch: 'main',
  };
}

const FORKS = [fork('tool'), fork('docs')];

/** Default backend: two forks, `tool` is 3 behind + 1 ahead, `docs` identical.
 *  Overrides by command name (value, or Error/object to reject with). */
function installMock(overrides: Record<string, unknown> = {}): void {
  mockInvoke = (command: string, args?: unknown) => {
    if (command in overrides) {
      const value = overrides[command];
      if (value instanceof Error) return Promise.reject(value);
      // A plain `{ code, message }` stands in for a serialized Tauri error:
      // reject so invokeCommand's catch maps it into a failed CommandResult.
      if (typeof value === 'object' && value !== null && 'code' in value) {
        return Promise.reject(value);
      }
      return Promise.resolve(value);
    }
    if (command === 'list_github_forks') {
      return Promise.resolve({ forks: FORKS, hasMore: false });
    }
    if (command === 'get_fork_sync_status') {
      const repo = (args as { repo: string } | undefined)?.repo;
      if (repo === 'tool') {
        return Promise.resolve({ status: 'diverged', behindBy: 3, aheadBy: 1 });
      }
      return Promise.resolve({ status: 'identical', behindBy: 0, aheadBy: 0 });
    }
    if (command === 'sync_fork_branch') {
      return Promise.resolve({ mergeType: 'merge', message: 'Merged', baseBranch: 'main' });
    }
    return Promise.resolve(null);
  };
}

async function settle(el: UiForks): Promise<void> {
  for (let i = 0; i < 8; i++) {
    await el.updateComplete;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

async function makeForks(): Promise<UiForks> {
  const el = await fixture<UiForks>(html`<ui-forks></ui-forks>`);
  await settle(el);
  return el;
}

function shadow(el: UiForks): ShadowRoot {
  return el.shadowRoot!;
}

function click(el: HTMLElement): void {
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
}

describe('ui-forks', () => {
  beforeEach(() => {
    invoked.length = 0;
    installMock();
  });

  it('lists the account forks with parents and per-fork status', async () => {
    const el = await makeForks();
    expect(invoked.some((c) => c.command === 'list_github_forks'), 'listing ran').to.be.true;
    expect(invoked.filter((c) => c.command === 'get_fork_sync_status').length).to.equal(2);
    const rows = shadow(el).querySelectorAll('[data-testid="fork-row"]');
    expect(rows.length).to.equal(2);
    const first = rows[0];
    expect(first.querySelector('[data-testid="fork-name"]')?.textContent?.trim()).to.equal('me/tool');
    expect(first.querySelector('.parent')?.textContent).to.contain('up/tool');
    expect(first.querySelector('[data-testid="fork-status"]')?.textContent).to.contain('3 behind');
  });

  it('shows the behind count in the header and enables Sync All', async () => {
    const el = await makeForks();
    expect(shadow(el).querySelector('[data-testid="forks-count"]')?.textContent).to.contain('1 of 2 forks behind');
    const btn = shadow(el).querySelector<HTMLButtonElement>('[data-testid="sync-all-btn"]');
    expect(btn?.disabled, 'behind forks exist → enabled').to.be.false;
    expect(btn?.textContent).to.contain('Sync All (1)');
  });

  it('Sync All syncs only the behind forks and ends with a tally', async () => {
    const el = await makeForks();
    click(shadow(el).querySelector('[data-testid="sync-all-btn"]')!);
    await settle(el);
    const syncs = invoked.filter((c) => c.command === 'sync_fork_branch');
    expect(syncs.length).to.equal(1, 'only the behind fork was synced');
    expect((syncs[0].args as { repo: string }).repo).to.equal('tool');
    expect(shadow(el).querySelector('[data-testid="sync-summary"]')?.textContent).to.contain('1 synced');
    expect(shadow(el).querySelector('[data-testid="sync-outcome"]'), 'the row shows Synced').to.exist;
  });

  it('a MERGE_CONFLICT outcome renders Resolve on GitHub', async () => {
    installMock({
      sync_fork_branch: { code: 'MERGE_CONFLICT', message: 'The fork branch has diverged' },
    });
    const el = await makeForks();
    click(shadow(el).querySelector('[data-testid="sync-all-btn"]')!);
    await settle(el);
    expect(shadow(el).querySelector('[data-testid="resolve-btn"]'), 'resolve affordance').to.exist;
    expect(shadow(el).querySelector('[data-testid="sync-summary"]')?.textContent).to.contain('1 conflicts');
  });

  it('a listing failure with no credentials shows the not-connected state with a Connect button', async () => {
    installMock({
      list_github_forks: { code: 'NO_CREDENTIAL', message: 'GitHub token not configured' },
    });
    const el = await makeForks();
    expect(shadow(el).querySelector('[data-testid="not-connected"]')).to.exist;
    expect(shadow(el).querySelector('[data-testid="fork-row"]')).to.not.exist;

    const btn = shadow(el).querySelector<HTMLButtonElement>('[data-testid="connect-github-btn"]');
    expect(btn, 'a direct Connect GitHub affordance').to.exist;
    let detail: { provider?: string } | undefined;
    el.addEventListener('open-provider-connection', (e: Event) => {
      detail = (e as CustomEvent<{ provider?: string }>).detail;
    });
    click(btn!);
    expect(detail?.provider, 'the connect button asks the host for GitHub').to.equal('github');
  });

  it('other listing failures show the error state with retry', async () => {
    installMock({ list_github_forks: new Error('GitHub API error 502') });
    const el = await makeForks();
    expect(shadow(el).querySelector('[data-testid="forks-error"]')?.textContent).to.contain('502');
    expect(shadow(el).querySelector('[data-testid="retry-btn"]')).to.exist;
  });

  it('an account with no forks shows the empty state', async () => {
    installMock({ list_github_forks: { forks: [], hasMore: false } });
    const el = await makeForks();
    expect(shadow(el).querySelector('[data-testid="empty"]')).to.exist;
  });

  it('a per-row sync button syncs just that fork', async () => {
    const el = await makeForks();
    const rows = shadow(el).querySelectorAll('[data-testid="fork-row"]');
    click(rows[0].querySelector('[data-testid="sync-btn"]')!);
    await settle(el);
    const syncs = invoked.filter((c) => c.command === 'sync_fork_branch');
    expect(syncs.length).to.equal(1);
    expect((syncs[0].args as { repo: string }).repo).to.equal('tool');
    expect(shadow(el).querySelector('[data-testid="sync-outcome"]')).to.exist;
  });
});