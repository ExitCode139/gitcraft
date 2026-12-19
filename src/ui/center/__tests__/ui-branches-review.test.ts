/**
 * ui-branches-review — the center-pane Branches Review mode (§12 wrap-up).
 *
 * Pins the component's wiring: the branch list fills both pickers with the
 * HEAD / first-other defaults, the mode auto-compares once on load, the summary
 * + ahead/behind/files render from compare_branches, a commit row routes out via
 * the composed show-commit contract, swap and ref-change clear the stale result,
 * both failure paths surface inline, the identical-refs empty state renders, and
 * a repository switch reloads.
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
import type { Branch } from '../../../types/git.types.ts';
import '../ui-branches-review.ts';
import type { UiBranchesReview } from '../ui-branches-review.ts';

const REPO_PATH = '/test/repo';

function branch(name: string, isHead = false): Branch {
  return {
    name,
    shorthand: name,
    isHead,
    isRemote: name.includes('/'),
    upstream: null,
    targetOid: `oid-${name}`,
    isStale: false,
  };
}

const BRANCHES: Branch[] = [branch('main', true), branch('feature'), branch('fix')];

const COMPARISON = {
  baseRef: 'main',
  compareRef: 'feature',
  ahead: 2,
  behind: 1,
  mergeBase: 'abcdef1234567890',
  commitsAhead: [
    {
      oid: 'aaa111bbb222',
      shortOid: 'aaa111b',
      message: 'Add the thing',
      authorName: 'Ada',
      authorDate: 1700000000,
    },
    {
      oid: 'ccc333ddd444',
      shortOid: 'ccc333d',
      message: 'Fix the thing',
      authorName: 'Ada',
      authorDate: 1700000100,
    },
  ],
  commitsBehind: [
    {
      oid: 'eee555fff666',
      shortOid: 'eee555f',
      message: 'Unrelated work',
      authorName: 'Grace',
      authorDate: 1700000200,
    },
  ],
  filesChanged: [
    { path: 'src/a.ts', status: 'modified', additions: 10, deletions: 3, oldPath: null },
  ],
  totalAdditions: 15,
  totalDeletions: 3,
};

const IDENTICAL = {
  baseRef: 'main',
  compareRef: 'feature',
  ahead: 0,
  behind: 0,
  mergeBase: 'abcdef1234567890',
  commitsAhead: [],
  commitsBehind: [],
  filesChanged: [],
  totalAdditions: 0,
  totalDeletions: 0,
};

/** Backend default: branches load, comparison succeeds. Overrides reject/resolve. */
function installMock(overrides: Record<string, unknown> = {}, branches: Branch[] = BRANCHES): void {
  mockInvoke = (command: string) => {
    if (command in overrides) {
      const value = overrides[command];
      if (value instanceof Error) return Promise.reject(value);
      return Promise.resolve(value);
    }
    if (command === 'get_branches') return Promise.resolve(branches);
    if (command === 'compare_branches') return Promise.resolve(COMPARISON);
    return Promise.resolve(null);
  };
}

/** The load (get_branches) + auto-compare (compare_branches) are async hops;
 *  drain them with updateComplete + macrotask turns. */
async function settle(el: UiBranchesReview): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await el.updateComplete;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

async function makeReview(): Promise<UiBranchesReview> {
  const el = await fixture<UiBranchesReview>(
    html`<ui-branches-review .repositoryPath=${REPO_PATH}></ui-branches-review>`,
  );
  await settle(el);
  return el;
}

function shadow(el: UiBranchesReview): ShadowRoot {
  return el.shadowRoot!;
}

function click(el: HTMLElement): void {
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
}

describe('ui-branches-review', () => {
  beforeEach(() => {
    invoked.length = 0;
    installMock();
  });

  it('fills both pickers from get_branches with HEAD + first-other defaults', async () => {
    const el = await makeReview();
    const base = shadow(el).querySelector('[data-testid="base-select"]') as HTMLSelectElement;
    const compare = shadow(el).querySelector('[data-testid="compare-select"]') as HTMLSelectElement;
    expect(base.value, 'base defaults to HEAD').to.equal('main');
    expect(compare.value, 'compare defaults to the first other branch').to.equal('feature');
    expect(invoked.some((c) => c.command === 'get_branches')).to.be.true;
  });

  it('auto-compares on load and renders summary + ahead/behind + files', async () => {
    const el = await makeReview();
    expect(invoked.some((c) => c.command === 'compare_branches'), 'auto-compared on load').to.be.true;
    expect(shadow(el).querySelector('[data-testid="comparison-summary"]')).to.exist;
    expect(shadow(el).querySelector('[data-testid="commits-ahead"]')).to.exist;
    expect(shadow(el).querySelector('[data-testid="commits-behind"]')).to.exist;
    expect(shadow(el).querySelector('[data-testid="files-changed"]')).to.exist;
    expect(shadow(el).querySelectorAll('[data-testid="commits-ahead"] .row').length).to.equal(2);
    expect(shadow(el).querySelectorAll('[data-testid="files-changed"] .row').length).to.equal(1);
  });

  it('passes the selected refs and the include flags to compare_branches', async () => {
    await makeReview();
    const call = invoked.find((c) => c.command === 'compare_branches');
    expect(call, 'compare_branches was invoked').to.exist;
    const args = call?.args as {
      path: string;
      base: string;
      compare: string;
      includeCommits: boolean;
      includeFiles: boolean;
    };
    expect(args.path).to.equal(REPO_PATH);
    expect(args.base).to.equal('main');
    expect(args.compare).to.equal('feature');
    expect(args.includeCommits, 'commits included').to.be.true;
    expect(args.includeFiles, 'files included').to.be.true;
  });

  it('a commit row click dispatches the composed show-commit contract', async () => {
    const el = await makeReview();
    let detail: { oid: string; repositoryPath?: string } | undefined;
    const listener = (e: Event): void => {
      detail = (e as CustomEvent<{ oid: string; repositoryPath?: string }>).detail;
    };
    el.addEventListener('show-commit', listener);
    try {
      click(shadow(el).querySelector('[data-testid="commits-ahead"] .row') as HTMLElement);
    } finally {
      el.removeEventListener('show-commit', listener);
    }
    expect(detail?.oid, 'the clicked commit oid').to.equal('aaa111bbb222');
    expect(detail?.repositoryPath, 'pinned to the active repo').to.equal(REPO_PATH);
  });

  it('shows the identical-refs state and no lists when ahead/behind/files are zero', async () => {
    installMock({ compare_branches: IDENTICAL });
    const el = await makeReview();
    expect(shadow(el).querySelector('[data-testid="identical"]')).to.exist;
    expect(shadow(el).querySelector('[data-testid="commits-ahead"]')).to.not.exist;
    expect(shadow(el).querySelector('[data-testid="commits-behind"]')).to.not.exist;
    expect(shadow(el).querySelector('[data-testid="files-changed"]')).to.not.exist;
  });

  it('surfaces a compare failure inline without a summary', async () => {
    installMock({ compare_branches: new Error('no merge base') });
    const el = await makeReview();
    const err = shadow(el).querySelector('[data-testid="review-error"]');
    expect(err, 'error surfaced').to.exist;
    expect(err?.textContent).to.contain('no merge base');
    expect(shadow(el).querySelector('[data-testid="comparison-summary"]'), 'no summary').to.not.exist;
  });

  it('surfaces a branch-load failure inline', async () => {
    installMock({ get_branches: new Error('not a repository') });
    const el = await makeReview();
    expect(shadow(el).querySelector('[data-testid="review-error"]')?.textContent).to.contain(
      'not a repository',
    );
  });

  it('swap exchanges the refs and clears the stale result', async () => {
    const el = await makeReview();
    expect(shadow(el).querySelector('[data-testid="comparison-summary"]')).to.exist;
    click(shadow(el).querySelector('[data-testid="swap-btn"]') as HTMLElement);
    await settle(el);
    const base = shadow(el).querySelector('[data-testid="base-select"]') as HTMLSelectElement;
    const compare = shadow(el).querySelector('[data-testid="compare-select"]') as HTMLSelectElement;
    expect(base.value, 'base is now the old compare').to.equal('feature');
    expect(compare.value, 'compare is now the old base').to.equal('main');
    expect(shadow(el).querySelector('[data-testid="comparison-summary"]'), 'result cleared').to.not.exist;
  });

  it('changing a ref clears the stale result', async () => {
    const el = await makeReview();
    expect(shadow(el).querySelector('[data-testid="comparison-summary"]')).to.exist;
    const compare = shadow(el).querySelector('[data-testid="compare-select"]') as HTMLSelectElement;
    compare.value = 'fix';
    compare.dispatchEvent(new Event('change', { bubbles: true }));
    await settle(el);
    expect(shadow(el).querySelector('[data-testid="comparison-summary"]'), 'stale result cleared').to.not.exist;
  });

  it('the Compare button re-runs the comparison after a ref change', async () => {
    const el = await makeReview();
    const compare = shadow(el).querySelector('[data-testid="compare-select"]') as HTMLSelectElement;
    compare.value = 'fix';
    compare.dispatchEvent(new Event('change', { bubbles: true }));
    await settle(el);
    const before = invoked.filter((c) => c.command === 'compare_branches').length;
    click(shadow(el).querySelector('[data-testid="compare-btn"]') as HTMLElement);
    await settle(el);
    const after = invoked.filter((c) => c.command === 'compare_branches').length;
    expect(after, 'the Compare button invoked compare_branches').to.be.greaterThan(before);
    expect(shadow(el).querySelector('[data-testid="comparison-summary"]')).to.exist;
  });

  it('shows an empty state and does not compare when there are no branches', async () => {
    installMock({}, []);
    const el = await makeReview();
    expect(shadow(el).textContent ?? '').to.contain('No branches to compare');
    expect(
      invoked.some((c) => c.command === 'compare_branches'),
      'no comparison without branches',
    ).to.be.false;
  });

  it('reloads against the new repo when repositoryPath changes', async () => {
    const el = await makeReview();
    const before = invoked.filter((c) => c.command === 'get_branches').length;
    el.repositoryPath = '/other/repo';
    await settle(el);
    const calls = invoked.filter((c) => c.command === 'get_branches');
    expect(calls.length, 'reloaded on the repo switch').to.be.greaterThan(before);
    expect((calls[calls.length - 1]?.args as { path?: string })?.path).to.equal('/other/repo');
  });
});