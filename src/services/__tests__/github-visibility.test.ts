/**
 * Tests for the GitHub repository visibility probe service.
 *
 * The probe decides whether an unauthenticated user may read a repository's
 * lists anonymously: only a `public` verdict unlocks that path, and the
 * verdict is cached per repository for the session. `unreachable` and command
 * errors must NOT be cached — the next probe retries instead of pinning a
 * transient failure.
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
type MockInvoke = (command: string, args?: unknown) => Promise<unknown>;

let mockInvoke: MockInvoke = () => Promise.resolve(null);
let invokedCommands: string[] = [];

(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: unknown) => {
    invokedCommands.push(command);
    return mockInvoke(command, args);
  },
  transformCallback: () => 0,
};

// ── Imports (after Tauri mock) ─────────────────────────────────────────────
import { expect, waitUntil } from '@open-wc/testing';
import {
  probeRepoVisibility,
  probeGitHubRepoVisibility,
} from '../github-visibility.service.ts';
import type { PullRequestProviderTarget } from '../pull-request.service.ts';

function githubTarget(owner: string, repo: string): PullRequestProviderTarget {
  return {
    provider: 'github',
    providerName: 'GitHub',
    itemNoun: 'pull request',
    itemNounPlural: 'pull requests',
    itemNounTitle: 'Pull Requests',
    repoLabel: `${owner}/${repo}`,
    github: { owner, repo, remoteName: 'origin' },
  };
}

describe('probeRepoVisibility', () => {
  beforeEach(() => {
    invokedCommands = [];
  });

  it('caches a public verdict: the second probe reuses the first answer', async () => {
    mockInvoke = (command) =>
      command === 'detect_github_repo_visibility'
        ? Promise.resolve('public')
        : Promise.resolve(null);

    const first = await probeRepoVisibility(githubTarget('octo', 'cache-hit'));
    const second = await probeRepoVisibility(githubTarget('octo', 'cache-hit'));

    expect(first).to.equal('public');
    expect(second).to.equal('public');
    const probes = invokedCommands.filter((c) => c === 'detect_github_repo_visibility');
    expect(probes.length).to.equal(1, 'one probe per repo per session');
  });

  it('does not cache an unreachable verdict: the next probe retries', async () => {
    mockInvoke = (command) =>
      command === 'detect_github_repo_visibility'
        ? Promise.resolve('unreachable')
        : Promise.resolve(null);

    const first = await probeRepoVisibility(githubTarget('octo', 'retry-me'));
    const second = await probeRepoVisibility(githubTarget('octo', 'retry-me'));

    expect(first).to.equal(null, 'unreachable settles as null, not a verdict');
    expect(second).to.equal(null);
    const probes = invokedCommands.filter((c) => c === 'detect_github_repo_visibility');
    expect(probes.length).to.equal(2, 'a transient failure must not be pinned');
  });

  it('does not cache a command error: the next probe retries', async () => {
    mockInvoke = () => Promise.reject(new Error('boom'));

    const first = await probeRepoVisibility(githubTarget('octo', 'error-me'));
    const second = await probeRepoVisibility(githubTarget('octo', 'error-me'));

    expect(first).to.equal(null);
    expect(second).to.equal(null);
    const probes = invokedCommands.filter((c) => c === 'detect_github_repo_visibility');
    expect(probes.length).to.equal(2);
  });

  it('returns null without probing for a non-github target', async () => {
    mockInvoke = () => Promise.resolve('public');

    const target: PullRequestProviderTarget = {
      provider: 'gitlab',
      providerName: 'GitLab',
      itemNoun: 'merge request',
      itemNounPlural: 'merge requests',
      itemNounTitle: 'Merge Requests',
      repoLabel: 'grp/proj',
    };

    const verdict = await probeRepoVisibility(target);
    expect(verdict).to.equal(null);
    expect(invokedCommands.length).to.equal(0, 'no probe for other providers');
  });

  it('passes the private_or_missing verdict through uncached-but-reusable', async () => {
    mockInvoke = (command) =>
      command === 'detect_github_repo_visibility'
        ? Promise.resolve('private_or_missing')
        : Promise.resolve(null);

    const first = await probeRepoVisibility(githubTarget('octo', 'private-x'));
    const second = await probeRepoVisibility(githubTarget('octo', 'private-x'));

    expect(first).to.equal('private_or_missing');
    expect(second).to.equal('private_or_missing');
    const probes = invokedCommands.filter((c) => c === 'detect_github_repo_visibility');
    expect(probes.length).to.equal(1, 'the gate verdict is a session fact, cached like public');
  });

  it('dedupes concurrent probes for the same repo into one request', async () => {
    let releaseProbe: (verdict: unknown) => void = () => {};
    mockInvoke = (command) =>
      command === 'detect_github_repo_visibility'
        ? new Promise((resolve) => {
            releaseProbe = resolve;
          })
        : Promise.resolve(null);

    // Both calls start while the first request is still in flight: the verdict
    // is not cached yet, so without the pending-probe map both would send.
    const first = probeGitHubRepoVisibility('octo', 'dedupe-x');
    const second = probeGitHubRepoVisibility('octo', 'dedupe-x');
    // The request only reaches the mock after the gate check's microtasks;
    // release must wait until the mock actually ran, or it resolves nothing.
    await waitUntil(() => invokedCommands.includes('detect_github_repo_visibility'));
    releaseProbe('public');

    expect(await first).to.equal('public');
    expect(await second).to.equal('public');
    const probes = invokedCommands.filter((c) => c === 'detect_github_repo_visibility');
    expect(probes.length, 'one request for two overlapping probes').to.equal(1);
  });
});