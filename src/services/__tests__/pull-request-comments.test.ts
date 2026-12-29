// ── Tauri mock (must be set before any imports) ────────────────────────────
type MockInvoke = (command: string, args?: unknown) => Promise<unknown>;
let cbId = 0;
let mockInvoke: MockInvoke = () => Promise.resolve(null);
const calls: Array<{ command: string; args: Record<string, unknown> }> = [];
(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: unknown) => {
    calls.push({ command, args: (args ?? {}) as Record<string, unknown> });
    return mockInvoke(command, args);
  },
  transformCallback: () => cbId++,
};

import { expect } from '@open-wc/testing';
import type { PullRequestProviderTarget } from '../pull-request.service.ts';
import {
  getPrCommentsFor,
  postPrCommentFor,
} from '../pull-request.service.ts';

const GITHUB: PullRequestProviderTarget = {
  provider: 'github', providerName: 'GitHub', itemNoun: 'pull request', itemNounPlural: 'pull requests',
  itemNounTitle: 'Pull Requests', repoLabel: 'octo/gitcraft',
  github: { owner: 'octo', repo: 'gitcraft' } as PullRequestProviderTarget['github'],
};
const GITLAB: PullRequestProviderTarget = {
  provider: 'gitlab', providerName: 'GitLab', itemNoun: 'merge request', itemNounPlural: 'merge requests',
  itemNounTitle: 'Merge Requests', repoLabel: 'octo/gitcraft',
  gitlab: { instanceUrl: 'https://gitlab.com', projectPath: 'octo/gitcraft' } as PullRequestProviderTarget['gitlab'],
};
const BITBUCKET: PullRequestProviderTarget = {
  provider: 'bitbucket', providerName: 'Bitbucket', itemNoun: 'pull request', itemNounPlural: 'pull requests',
  itemNounTitle: 'Pull Requests', repoLabel: 'octo/gitcraft',
  bitbucket: { workspace: 'octo', repoSlug: 'gitcraft' } as PullRequestProviderTarget['bitbucket'],
};
const ADO: PullRequestProviderTarget = {
  provider: 'azure-devops', providerName: 'Azure DevOps', itemNoun: 'pull request', itemNounPlural: 'pull requests',
  itemNounTitle: 'Pull Requests', repoLabel: 'proj/repo',
  ado: { organization: 'proj', project: 'repo' } as unknown as PullRequestProviderTarget['ado'],
};

const COMMENT = {
  id: 'c1', author: 'alice', avatarUrl: null, body: 'looks good',
  createdAt: '2026-12-18T00:00:00Z', filePath: 'src/main.ts', line: 4,
};

describe('provider-agnostic PR comment facade (P3-c)', () => {
  beforeEach(() => {
    calls.length = 0;
  });

  it('github fetch goes to get_github_pr_comments with owner/repo/number/account', async () => {
    mockInvoke = async () => [COMMENT];
    const result = await getPrCommentsFor(GITHUB, 'tok', 7);
    expect(result.success, 'success').to.be.true;
    const call = calls.find((c) => c.command === 'get_github_pr_comments');
    expect(call, 'the command ran').to.exist;
    expect(call!.args).to.include({ owner: 'octo', repo: 'gitcraft', pullNumber: 7, accountId: 'tok' });
    expect(
      (call!.args as { token: unknown }).token,
      'the backend resolves the account; no credential rides along',
    ).to.equal(undefined);
  });

  it('each provider maps to its own fetch command and identifier args', async () => {
    mockInvoke = async () => [];

    await getPrCommentsFor(GITLAB, 'gl-tok', 12);
    expect(calls.find((c) => c.command === 'get_gitlab_mr_comments')!.args).to.include({
      instanceUrl: 'https://gitlab.com',
      projectPath: 'octo/gitcraft',
      mrIid: 12,
      accountId: 'gl-tok',
    });

    await getPrCommentsFor(BITBUCKET, 'bb-tok', 3);
    expect(calls.find((c) => c.command === 'get_bitbucket_pr_comments')!.args).to.include({
      workspace: 'octo', repoSlug: 'gitcraft', prId: 3, accountId: 'bb-tok',
    });

    await getPrCommentsFor(ADO, 'ado-tok', 9);
    expect(calls.find((c) => c.command === 'get_ado_pr_comments')!.args).to.include({
      organization: 'proj', project: 'repo', pullRequestId: 9, accountId: 'ado-tok',
    });
  });

  it('passes provider comments through unchanged (already the shared type)', async () => {
    mockInvoke = async () => [COMMENT];
    const result = await getPrCommentsFor(GITHUB, 'tok', 7);
    expect(result.data).to.deep.equal([COMMENT]);
  });

  it('github post sends the body; optional path/line pass through', async () => {
    mockInvoke = async () => COMMENT;
    await postPrCommentFor(GITHUB, 'tok', 7, { body: 'nice' });
    expect(calls.find((c) => c.command === 'add_github_pr_comment')!.args).to.include({
      owner: 'octo', repo: 'gitcraft', pullNumber: 7, body: 'nice', accountId: 'tok',
    });

    await postPrCommentFor(GITHUB, 'tok', 7, { body: 'x', filePath: 'a.ts', line: 2 });
    const last = calls[calls.length - 1];
    expect(last.command, 'the second post ran').to.equal('add_github_pr_comment');
    expect(last.args).to.include({ path: 'a.ts', line: 2 });
  });

  it('bitbucket and ado post map the body to the content parameter', async () => {
    mockInvoke = async () => COMMENT;

    await postPrCommentFor(BITBUCKET, 'bb-tok', 3, { body: 'hi' });
    expect(calls.find((c) => c.command === 'add_bitbucket_pr_comment')!.args).to.include({
      workspace: 'octo', repoSlug: 'gitcraft', prId: 3, content: 'hi', accountId: 'bb-tok',
    });

    await postPrCommentFor(ADO, 'ado-tok', 9, { body: 'yo' });
    expect(calls.find((c) => c.command === 'add_ado_pr_comment')!.args).to.include({
      organization: 'proj', project: 'repo', pullRequestId: 9, content: 'yo', accountId: 'ado-tok',
    });
  });

  it('gitlab post sends the body (no path/line on that API)', async () => {
    mockInvoke = async () => COMMENT;
    await postPrCommentFor(GITLAB, 'gl-tok', 12, { body: 'gl comment' });
    expect(calls.find((c) => c.command === 'add_gitlab_mr_comment')!.args).to.include({
      instanceUrl: 'https://gitlab.com',
      projectPath: 'octo/gitcraft',
      mrIid: 12,
      body: 'gl comment',
      accountId: 'gl-tok',
    });
  });

  it('a failing command surfaces as a CommandResult error', async () => {
    mockInvoke = async () => { throw 'boom'; };
    const result = await getPrCommentsFor(GITHUB, 'tok', 7);
    expect(result.success, 'failure').to.be.false;
    expect(result.error, 'the error carried through').to.exist;
  });
});