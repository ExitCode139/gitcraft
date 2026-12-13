/**
 * Lazy cleanup-scan contract (startup performance fix):
 *
 *  - Mounting the branch list must NOT fire `get_cleanup_candidates` — on
 *    large repos that scan burned hours of CPU per repo open.
 *  - The Clean up badge instead reflects the LAST scan result published for
 *    the repo (by the cleanup dialog), via cleanup-scan.service.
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
import type { GnBranchList } from '../gn-branch-list.ts';
import '../gn-branch-list.ts';
import {
  publishCleanupScanResult,
  clearCleanupScanResult,
} from '../../../services/cleanup-scan.service.ts';

const REPO_PATH = '/test/repo-lazy-cleanup';

function makeBranch(name: string, isHead = false) {
  return {
    name,
    shorthand: name,
    isHead,
    isRemote: false,
    upstream: null,
    targetOid: 'abc123',
    aheadBehind: null,
    isStale: false,
  };
}

async function mount(): Promise<GnBranchList> {
  mockInvoke = (command: string) => {
    if (command === 'get_branches') {
      return Promise.resolve([makeBranch('main', true)]);
    }
    if (command === 'get_remotes') return Promise.resolve([]);
    if (command === 'get_hidden_branches') return Promise.resolve([]);
    if (command === 'get_branch_sort_mode') return Promise.resolve('name');
    if (command === 'get_cleanup_candidates') return Promise.resolve([]);
    if (command === 'plugin:dialog|message') return Promise.resolve('Ok');
    return Promise.resolve(null);
  };
  const el = await fixture<GnBranchList>(
    html`<gn-branch-list .repositoryPath=${REPO_PATH}></gn-branch-list>`
  );
  await el.updateComplete;
  await new Promise((r) => setTimeout(r, 0));
  await el.updateComplete;
  return el;
}

describe('gn-branch-list lazy cleanup scan', () => {
  beforeEach(() => {
    invokeCalls.length = 0;
    clearCleanupScanResult(REPO_PATH);
  });

  afterEach(() => {
    clearCleanupScanResult(REPO_PATH);
  });

  it('does not scan cleanup candidates on load', async () => {
    const el = await mount();

    const scan = invokeCalls.find((c) => c.command === 'get_cleanup_candidates');
    expect(scan === undefined, 'get_cleanup_candidates must not fire on branch-list load').to.be
      .true;
    // No scan result -> no badge, no failure indicator.
    expect(
      el.shadowRoot!.querySelector('.cleanup-btn') === null,
      'Clean up button hidden until a scan has published results'
    ).to.be.true;
  });

  it('shows the badge from a published scan result without reloading', async () => {
    const el = await mount();

    publishCleanupScanResult(REPO_PATH, {
      names: new Set(['feature/a', 'feature/b']),
      failed: false,
    });
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;

    const badge = el.shadowRoot!.querySelector('.cleanup-btn .badge');
    expect(badge !== null, 'Clean up badge rendered after publish').to.be.true;
    expect(badge!.textContent!.trim()).to.equal('2');
  });

  it('shows the failure indicator from a published failed scan', async () => {
    const el = await mount();

    publishCleanupScanResult(REPO_PATH, {
      names: new Set(),
      failed: true,
    });
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;

    const btn = el.shadowRoot!.querySelector('.cleanup-btn');
    expect(btn !== null, 'Clean up button rendered after a failed publish').to.be.true;
    expect(btn!.getAttribute('title')!.includes('Could not check')).to.be.true;
    expect(el.shadowRoot!.querySelector('.cleanup-btn .badge') === null).to.be.true;
  });

  it('restores the last published result when a repo is reloaded', async () => {
    publishCleanupScanResult(REPO_PATH, {
      names: new Set(['feature/x']),
      failed: false,
    });

    const el = await mount();

    const badge = el.shadowRoot!.querySelector('.cleanup-btn .badge');
    expect(badge !== null, 'badge restored from the published result').to.be.true;
    expect(badge!.textContent!.trim()).to.equal('1');
  });
});