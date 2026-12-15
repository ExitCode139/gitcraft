/**
 * Divider-drag jank fix regression tests.
 *
 * Real-environment diagnostics (diagnostic-resize-drag.log, round 2) showed
 * every frame of a divider drag spending 26-97ms in forced layout while all
 * app-level stages (apply/update/graph) stayed under 6ms: the vscode repo
 * carries 6,394 remote branches and ui-branch-list auto-expands every one of
 * them, so each panel-width change reflows thousands of <li> rows. The fix
 * marks branch rows `content-visibility: auto` with a contain-intrinsic-size
 * estimate so the browser skips layout for off-screen rows. These tests pin
 * that contract on the REAL component (only the Tauri invoke layer is mocked).
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
type MockInvoke = (command: string, args?: unknown) => Promise<unknown>;

let cbId = 0;
let mockInvoke: MockInvoke = () => Promise.resolve(null);

(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: unknown) => mockInvoke(command, args),
  transformCallback: () => cbId++,
};

// ── Imports (after Tauri mock) ─────────────────────────────────────────────
import { expect, fixture, html } from '@open-wc/testing';
import type { Branch } from '../../../types/git.types.ts';
import type { UiBranchList } from '../ui-branch-list.ts';

// Import the actual component — registers <ui-branch-list> custom element
import '../ui-branch-list.ts';

// ── Test data ──────────────────────────────────────────────────────────────
const REPO_PATH = '/test/repo';
const NOW_SECONDS = Math.floor(Date.now() / 1000);

function makeBranch(overrides: Partial<Branch> = {}): Branch {
  return {
    name: 'feature-x',
    shorthand: 'feature-x',
    isHead: false,
    isRemote: false,
    upstream: null,
    targetOid: 'abc123',
    isStale: false,
    lastCommitTimestamp: NOW_SECONDS,
    ...overrides,
  };
}

const branches: Branch[] = [
  makeBranch({ name: 'main', shorthand: 'main', isHead: true }),
  makeBranch({ name: 'feature-x', shorthand: 'feature-x' }),
  makeBranch({
    name: 'origin/develop',
    shorthand: 'develop',
    isRemote: true,
  }),
  makeBranch({
    name: 'origin/release/1.85',
    shorthand: 'release/1.85',
    isRemote: true,
  }),
];

async function renderBranchList(): Promise<UiBranchList> {
  mockInvoke = async (command: string) => {
    switch (command) {
      case 'get_branches':
        return branches;
      case 'get_remotes':
        return [];
      default:
        return null;
    }
  };
  const el = await fixture<UiBranchList>(
    html`<ui-branch-list .repositoryPath=${REPO_PATH}></ui-branch-list>`
  );
  await el.updateComplete;
  await new Promise((r) => setTimeout(r, 50));
  await el.updateComplete;
  return el;
}

describe('ui-branch-list render-skipping (divider-drag jank fix)', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('marks branch rows content-visibility auto so offscreen rows skip layout', async () => {
    const el = await renderBranchList();
    const items = el.shadowRoot!.querySelectorAll('.branch-item');
    expect(items.length).to.be.greaterThanOrEqual(2);
    for (const item of items) {
      const cs = getComputedStyle(item as Element);
      expect(cs.contentVisibility).to.equal('auto');
    }
  });

  it('gives branch rows a contain-intrinsic-size estimate matching row height', async () => {
    const el = await renderBranchList();
    const item = el.shadowRoot!.querySelector('.branch-item') as Element;
    // containIntrinsicSize is not in the TS DOM lib; read it defensively.
    const cs = getComputedStyle(item) as CSSStyleDeclaration & {
      containIntrinsicSize?: string;
    };
    expect(cs.containIntrinsicSize ?? '').to.include('26px');
  });

  it('keeps every row in the DOM (skipping is render-only, not virtualization)', async () => {
    const el = await renderBranchList();
    const items = el.shadowRoot!.querySelectorAll('.branch-item');
    // Owner list is local-only now: 2 local (main, feature-x). Remote rows
    // render in the REMOTE block's view-mode instances, same .branch-item CSS.
    expect(items.length).to.equal(2);
    // Rows stay clickable targets: the HEAD row carries .active.
    expect(el.shadowRoot!.querySelector('.branch-item.active')).to.not.be.null;
  });
});