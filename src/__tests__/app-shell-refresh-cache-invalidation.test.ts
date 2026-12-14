/**
 * S5b (P1-3): every state-mutating operation ends in handleRefresh, which is
 * where the tracked-files cache for the affected repo must be dropped — the
 * next command-palette open then re-reads the file list instead of serving a
 * pre-checkout/pre-commit snapshot. The invalidation is repo-scoped: other
 * open tabs keep their cached lists.
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
const invokeCallArgs: Array<{ command: string; args: Record<string, unknown> }> = [];
const mockResponses: Record<string, (args: Record<string, unknown>) => unknown> = {};

let cbId = 0;
(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: Record<string, unknown>) => {
    invokeCallArgs.push({ command, args: args || {} });
    const handler = mockResponses[command];
    return Promise.resolve(handler ? handler(args || {}) : null);
  },
  transformCallback: () => cbId++,
};

// ── Imports (after Tauri mock) ─────────────────────────────────────────────
import { expect } from '@open-wc/testing';
import type { AppShell } from '../ui/chrome/ui-shell.ts';
import '../ui/chrome/ui-shell.ts';
import { uiStore, repositoryStore } from '../stores/index.ts';
import {
  trackedFilesCache,
  createCacheKey,
  clearAllCaches,
} from '../services/cache.service.ts';
import type { Repository } from '../types/git.types.ts';

function mockRepo(path: string, name: string): Repository {
  return {
    path,
    name,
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

/* eslint-disable @typescript-eslint/no-explicit-any */

describe('app-shell handleRefresh: tracked-files cache invalidation', () => {
  beforeEach(() => {
    invokeCallArgs.length = 0;
    for (const k of Object.keys(mockResponses)) delete mockResponses[k];
    uiStore.setState({ toasts: [] });
    repositoryStore.getState().reset();
    clearAllCaches();
  });

  afterEach(() => {
    repositoryStore.getState().reset();
  });

  it('handleRefresh invalidates the active repo’s tracked-files cache', async () => {
    trackedFilesCache.set(createCacheKey('/repo/one', 'tracked-files'), ['a.txt']);

    const el = document.createElement('ui-shell') as AppShell;
    (el as any).activeRepository = { repository: mockRepo('/repo/one', 'one') };

    await (el as any).handleRefresh();

    expect(
      trackedFilesCache.get(createCacheKey('/repo/one', 'tracked-files')),
      'the refresh must drop this repo’s cached file list',
    ).to.be.undefined;
  });

  it('handleRefresh without an active repo is a no-op and does not throw', async () => {
    trackedFilesCache.set(createCacheKey('/repo/one', 'tracked-files'), ['a.txt']);

    const el = document.createElement('ui-shell') as AppShell;

    await (el as any).handleRefresh();

    expect(
      trackedFilesCache.get(createCacheKey('/repo/one', 'tracked-files')),
      'with no repo to attribute the refresh to, nothing is invalidated',
    ).to.deep.equal(['a.txt']);
  });

  it('handleRefresh leaves other repos’ caches intact', async () => {
    trackedFilesCache.set(createCacheKey('/repo/one', 'tracked-files'), ['a.txt']);
    trackedFilesCache.set(createCacheKey('/repo/two', 'tracked-files'), ['b.txt']);

    const el = document.createElement('ui-shell') as AppShell;
    (el as any).activeRepository = { repository: mockRepo('/repo/one', 'one') };

    await (el as any).handleRefresh();

    expect(
      trackedFilesCache.get(createCacheKey('/repo/one', 'tracked-files')),
    ).to.be.undefined;
    expect(
      trackedFilesCache.get(createCacheKey('/repo/two', 'tracked-files')),
      'a background tab’s cache must survive the active repo’s refresh',
    ).to.deep.equal(['b.txt']);
  });
});
