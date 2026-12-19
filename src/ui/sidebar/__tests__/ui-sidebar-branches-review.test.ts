/**
 * ui-sidebar — the Branches Review mode row (§12 sidebar wrap-up).
 *
 * Pins the host-side contract: the Workspace mode block carries a Branches
 * Review row after Pull Requests, clicking it announces `mode-change`
 * 'branches-review' (the shell switches the center pane to the comparison
 * surface), and the row shows the active state when the shell reports that mode.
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
import { repositoryStore } from '../../../stores/repository.store.ts';
import '../ui-sidebar.ts';
import type { UiSidebar } from '../ui-sidebar.ts';

const REPO_PATH = '/test/repo';

function setupDefaultMocks(): void {
  mockInvoke = async (command: string) => {
    switch (command) {
      case 'get_submodules':
        return [];
      case 'get_worktrees':
        return [
          {
            path: REPO_PATH,
            headOid: 'abc123',
            branch: 'main',
            isMain: true,
            isLocked: false,
            lockReason: null,
            isBare: false,
            isPrunable: false,
            isCurrent: true,
          },
        ];
      case 'get_branches':
        return [
          { name: 'main', shorthand: 'main', isHead: true, isRemote: false, upstream: null, targetOid: 'abc', isStale: false },
        ];
      case 'get_stashes':
        return [];
      case 'get_tags':
        return [];
      case 'get_remotes':
        return [];
      case 'get_status':
        return [];
      case 'get_branch_sort_mode':
      case 'get_tag_sort_mode':
        return 'name';
      default:
        return null;
    }
  };
}

function setupStore(): void {
  repositoryStore.getState().addRepository({
    path: REPO_PATH,
    name: 'test-repo',
    isValid: true,
    isBare: false,
    headRef: null,
    detachedHeadOid: null,
    state: 'clean',
    isShallow: false,
    isPartialClone: false,
    cloneFilter: null,
  });
}

async function renderPanel(): Promise<UiSidebar> {
  const el = await fixture<UiSidebar>(html`<ui-sidebar></ui-sidebar>`);
  await new Promise((r) => setTimeout(r, 50));
  await el.updateComplete;
  return el;
}

function modeRow(el: UiSidebar): HTMLElement | null {
  return el.shadowRoot!.querySelector(".side-row[data-view='branches-review']") as HTMLElement | null;
}

describe('ui-sidebar Branches Review mode row', () => {
  beforeEach(() => {
    localStorage.clear();
    repositoryStore.getState().reset();
    setupDefaultMocks();
    setupStore();
  });

  it('renders the Branches Review row in the Workspace mode block', async () => {
    const el = await renderPanel();
    const row = modeRow(el);
    expect(row, 'mode row present').to.exist;
    expect(row?.textContent ?? '').to.contain('Branches Review');
  });

  it('places Branches Review after Pull Requests in the mode block', async () => {
    const el = await renderPanel();
    const rows = Array.from(el.shadowRoot!.querySelectorAll('.side-row[data-view]')) as HTMLElement[];
    const prIdx = rows.findIndex((r) => r.getAttribute('data-view') === 'pull-requests');
    const brIdx = rows.findIndex((r) => r.getAttribute('data-view') === 'branches-review');
    expect(prIdx, 'Pull Requests row present').to.be.greaterThan(-1);
    expect(brIdx, 'Branches Review after Pull Requests').to.be.greaterThan(prIdx);
  });

  it('clicking the row announces mode-change branches-review', async () => {
    const el = await renderPanel();
    let detail: string | undefined;
    const listener = (e: Event): void => {
      detail = (e as CustomEvent<string>).detail;
    };
    el.addEventListener('mode-change', listener);
    try {
      (modeRow(el) as HTMLElement).dispatchEvent(
        new MouseEvent('click', { bubbles: true, composed: true }),
      );
    } finally {
      el.removeEventListener('mode-change', listener);
    }
    expect(detail, 'mode-change announced').to.equal('branches-review');
  });

  it('shows the active state when the shell reports branches-review mode', async () => {
    const el = await renderPanel();
    expect(modeRow(el)?.classList.contains('active'), 'inactive by default').to.be.false;
    el.centerMode = 'branches-review';
    await el.updateComplete;
    expect(modeRow(el)?.classList.contains('active'), 'active in branches-review mode').to.be.true;
  });
});