/**
 * GitHub repository visibility probe — decides whether a repository's read-only
 * lists (pull requests, issues, workflow runs, releases) may load without a
 * connected account.
 *
 * Only a `public` verdict unlocks an anonymous fetch. `private_or_missing` and
 * `rate_limited` keep the existing connect gate; `unreachable` and command
 * errors settle as `null` (the caller shows its error state) and are
 * deliberately NOT cached, so a transient failure retries on the next probe
 * instead of being pinned for the whole session.
 */

import type { PullRequestProviderTarget } from './pull-request.service.ts';
import { getRepoVisibility, type GitHubRepoVisibilityVerdict } from './git/providers.ts';

/** Session-scoped verdict cache, keyed `owner/repo`. */
const visibilityCache = new Map<string, GitHubRepoVisibilityVerdict>();

/**
 * Drop every cached verdict. Only tests need this: the cache is deliberately
 * session-scoped, and a test that pins a verdict would otherwise leak into the
 * next one.
 */
export function clearRepoVisibilityCache(): void {
  visibilityCache.clear();
}

/**
 * Probe (or reuse the cached verdict for) the target's GitHub repository.
 *
 * Returns `null` for non-github targets, unreachable verdicts, and command
 * errors — `null` always means "no usable verdict, keep the gated behaviour".
 */
export async function probeRepoVisibility(
  target: PullRequestProviderTarget | null | undefined,
): Promise<GitHubRepoVisibilityVerdict | null> {
  const github = target?.github;
  if (!github) return null;

  const key = `${github.owner}/${github.repo}`;
  const cached = visibilityCache.get(key);
  if (cached !== undefined) return cached;

  try {
    const result = await getRepoVisibility(github.owner, github.repo);
    if (!result.success || !result.data) return null;
    if (result.data === 'unreachable') return null;
    visibilityCache.set(key, result.data);
    return result.data;
  } catch {
    return null;
  }
}