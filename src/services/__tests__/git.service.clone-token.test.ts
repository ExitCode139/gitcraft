import { expect } from '@open-wc/testing';
import { cloneRepository } from '../git.service.ts';
import { unifiedProfileStore } from '../../stores/unified-profile.store.ts';
import { createEmptyIntegrationAccount } from '../../types/unified-profile.types.ts';
import type { IntegrationAccount } from '../../types/unified-profile.types.ts';

/**
 * Clone happens before a repository exists on disk, so the remote-based
 * account detection fetch/pull/push use cannot run. These cover the URL-host
 * account lookup that stands in for it: the renderer names the account and
 * the backend resolves the credential at the point of use.
 */

type MockInvoke = (command: string, args?: unknown) => Promise<unknown>;

const keyring = new Map<string, string>();
const invokedCommands: string[] = [];
let cloneArgs: Record<string, unknown> | null = null;
let keyringFails = false;
/** Set to make `oauth_refresh_token` succeed with this access token. */
let refreshedAccessToken: string | null = null;

const repositoryStub = {
  path: '/dest/repo',
  name: 'repo',
  currentBranch: 'main',
  isBare: false,
  headCommit: null,
};

const mockInvoke: MockInvoke = async (command: string, args?: unknown) => {
  const a = args as Record<string, unknown> | undefined;
  if (command === 'get_keyring_token') {
    if (keyringFails) throw new Error('keyring unavailable');
    return keyring.get(a!.key as string) ?? null;
  }
  if (command === 'store_keyring_token') {
    keyring.set(a!.key as string, a!.value as string);
    return null;
  }
  if (command === 'oauth_refresh_token') {
    if (!refreshedAccessToken) throw new Error('refresh rejected');
    return { accessToken: refreshedAccessToken, refreshToken: 'r2', expiresIn: 7200 };
  }
  if (command === 'clone_repository') return repositoryStub;
  return null;
};

(globalThis as unknown as { __TAURI_INTERNALS__: { invoke: MockInvoke } }).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: unknown) => {
    invokedCommands.push(command);
    if (command === 'clone_repository') {
      cloneArgs = { ...(args as Record<string, unknown>) };
    }
    return mockInvoke(command, args);
  },
};

type TokenProvider = 'github' | 'gitlab' | 'azure-devops' | 'bitbucket';

function account(
  integrationType: TokenProvider,
  id: string,
  instanceOrOrg?: string,
  isDefault = true,
): IntegrationAccount {
  return {
    ...createEmptyIntegrationAccount(integrationType, instanceOrOrg),
    id,
    name: id,
    isDefault,
  };
}

/** Seed a per-account keyring token, plus the OAuth bundle ADO refreshes from. */
function seedAccountToken(
  integrationType: TokenProvider,
  accountId: string,
  token: string,
  withOAuthBundle = false,
) {
  const key = `${integrationType}_token_${accountId}`;
  keyring.set(key, token);
  if (withOAuthBundle) {
    // Expiry an hour out — well past the 5-minute refresh threshold, so
    // getFreshAccountToken returns the stored token without attempting a
    // refresh grant.
    keyring.set(
      `${key}_oauth`,
      JSON.stringify({ accessToken: token, refreshToken: 'r', expiresAt: Date.now() + 3_600_000 }),
    );
  }
}

async function cloneAndReadArgs(
  url: string,
  extra: Record<string, unknown> = {},
  options?: Parameters<typeof cloneRepository>[1],
) {
  const result = await cloneRepository({ url, path: '/dest/repo', ...extra }, options);
  expect(result.success, 'clone resolved').to.be.true;
  return (cloneArgs ?? {}) as { token?: string; accountId?: string };
}

describe('git.service - cloneRepository account lookup', () => {
  beforeEach(() => {
    keyring.clear();
    invokedCommands.length = 0;
    cloneArgs = null;
    keyringFails = false;
    refreshedAccessToken = null;
  });

  afterEach(() => {
    unifiedProfileStore.getState().reset();
  });

  it("names the connected GitLab account when cloning from gitlab.com", async () => {
    unifiedProfileStore.getState().setAccounts([account('gitlab', 'gl-1', 'https://gitlab.com')]);
    seedAccountToken('gitlab', 'gl-1', 'gl-tok');

    const args = await cloneAndReadArgs('https://gitlab.com/group/proj.git');

    expect(args.accountId, "the connected GitLab account").to.equal('gl-1');
  });

  it('uses the GitLab account matching a self-hosted instance host', async () => {
    unifiedProfileStore.getState().setAccounts([
      account('gitlab', 'gl-dotcom', 'https://gitlab.com', true),
      account('gitlab', 'gl-self', 'https://git.acme.dev', false),
    ]);
    seedAccountToken('gitlab', 'gl-dotcom', 'dotcom-tok');
    seedAccountToken('gitlab', 'gl-self', 'selfhosted-tok');

    const args = await cloneAndReadArgs('https://git.acme.dev/group/proj.git');

    expect(args.accountId, "the self-hosted instance's own account, not the default account's")
      .to.equal('gl-self');
  });

  it('names the Azure DevOps account for a dev.azure.com clone', async () => {
    unifiedProfileStore.getState().setAccounts([account('azure-devops', 'ado-1', 'myorg')]);
    seedAccountToken('azure-devops', 'ado-1', 'ado-tok', true);

    const args = await cloneAndReadArgs('https://dev.azure.com/myorg/proj/_git/repo');

    expect(args.accountId, 'the connected Azure DevOps account').to.equal('ado-1');
  });

  it('names the Azure DevOps account for an {org}.visualstudio.com clone', async () => {
    unifiedProfileStore.getState().setAccounts([account('azure-devops', 'ado-1', 'myorg')]);
    seedAccountToken('azure-devops', 'ado-1', 'ado-tok', true);

    const args = await cloneAndReadArgs('https://myorg.visualstudio.com/proj/_git/repo');

    expect(args.accountId, 'the connected Azure DevOps account').to.equal('ado-1');
  });

  it('does not attach the GitHub token to a look-alike host', async () => {
    unifiedProfileStore.getState().setAccounts([account('github', 'gh-1')]);
    seedAccountToken('github', 'gh-1', 'gh-tok');

    const args = await cloneAndReadArgs('https://github.com.evil.example/a/b.git');

    expect(args.token, 'no token for a look-alike host').to.be.undefined;
  });

  it('still names the GitHub account for a github.com clone', async () => {
    unifiedProfileStore.getState().setAccounts([account('github', 'gh-1')]);
    seedAccountToken('github', 'gh-1', 'gh-tok');

    const args = await cloneAndReadArgs('https://github.com/o/r.git');

    expect(args.accountId, 'the connected GitHub account').to.equal('gh-1');
  });

  it('attaches no token for a host with no connected account', async () => {
    unifiedProfileStore.getState().setAccounts([account('gitlab', 'gl-1', 'https://gitlab.com')]);
    seedAccountToken('gitlab', 'gl-1', 'gl-tok');

    const bitbucket = await cloneAndReadArgs('https://bitbucket.org/w/r.git');
    expect(bitbucket.token, 'no credential is resolved for Bitbucket').to.be.undefined;

    invokedCommands.length = 0;
    const other = await cloneAndReadArgs('https://example.com/x/y.git');
    expect(other.token, 'no token for an unknown host').to.be.undefined;
    expect(invokedCommands, 'no keyring read for an unknown host')
      .to.not.include('get_keyring_token');
  });

  it('does not attach a token to a plaintext clone URL', async () => {
    unifiedProfileStore.getState().setAccounts([
      account('gitlab', 'gl-1', 'https://gitlab.com'),
      account('github', 'gh-1'),
    ]);
    seedAccountToken('gitlab', 'gl-1', 'gl-tok');
    seedAccountToken('github', 'gh-1', 'gh-tok');

    const overHttp = await cloneAndReadArgs('http://gitlab.com/group/proj.git');
    expect(overHttp.token, 'a token must not ride plaintext http').to.be.undefined;

    invokedCommands.length = 0;
    const overGitProto = await cloneAndReadArgs('git://github.com/o/r.git');
    expect(overGitProto.token, 'a token must not ride the git:// protocol').to.be.undefined;
    expect(invokedCommands, 'no keyring read for a plaintext transport')
      .to.not.include('get_keyring_token');
  });

  it("uses the Azure DevOps account matching the URL's organization", async () => {
    unifiedProfileStore.getState().setAccounts([
      account('azure-devops', 'ado-default', 'otherorg', true),
      account('azure-devops', 'ado-target', 'myorg', false),
    ]);
    seedAccountToken('azure-devops', 'ado-default', 'other-tok', true);
    seedAccountToken('azure-devops', 'ado-target', 'target-tok', true);

    const https = await cloneAndReadArgs('https://dev.azure.com/myorg/proj/_git/repo');
    expect(https.accountId, "the org's own account, not the default account's").to.equal('ado-target');

    cloneArgs = null;
    const ssh = await cloneAndReadArgs('git@ssh.dev.azure.com:v3/myorg/proj/repo');
    expect(ssh.accountId, 'the v3-prefixed ssh path names the same org').to.equal('ado-target');
  });

  it('attaches no Azure DevOps token when no account owns the URL organization', async () => {
    unifiedProfileStore
      .getState()
      .setAccounts([account('azure-devops', 'ado-default', 'otherorg', true)]);
    seedAccountToken('azure-devops', 'ado-default', 'other-tok', true);

    const args = await cloneAndReadArgs('https://dev.azure.com/myorg/proj/_git/repo');

    expect(args.token, "another org's token must not be handed over").to.be.undefined;
  });

  it('names the account of an expiring OAuth bundle instead of refreshing it here', async () => {
    unifiedProfileStore
      .getState()
      .setAccounts([account('gitlab', 'gl-1', 'https://git.acme.dev')]);
    keyring.set('gitlab_token_gl-1', 'stale-tok');
    keyring.set(
      'gitlab_token_gl-1_oauth',
      JSON.stringify({ accessToken: 'stale-tok', refreshToken: 'r', expiresAt: Date.now() - 1000 }),
    );
    refreshedAccessToken = 'fresh-tok';

    const args = await cloneAndReadArgs('https://git.acme.dev/group/proj.git');

    expect(args.accountId, 'the account is handed over; the backend resolves and renews').to.equal(
      'gl-1',
    );
    expect(invokedCommands, 'the renderer no longer runs the refresh grant').to.not.include(
      'oauth_refresh_token',
    );
  });

  it('still names the account when its stored bundle is expiring and the grant would fail', async () => {
    unifiedProfileStore.getState().setAccounts([account('gitlab', 'gl-1', 'https://gitlab.com')]);
    keyring.set('gitlab_token_gl-1', 'stale-tok');
    keyring.set(
      'gitlab_token_gl-1_oauth',
      JSON.stringify({ accessToken: 'stale-tok', refreshToken: 'r', expiresAt: Date.now() - 1000 }),
    );
    refreshedAccessToken = null; // the grant would be rejected

    const args = await cloneAndReadArgs('https://gitlab.com/group/proj.git');

    expect(args.accountId, 'still an account to resolve rather than nothing').to.equal('gl-1');
  });

  it('does not overwrite a token the caller supplied', async () => {
    unifiedProfileStore.getState().setAccounts([account('gitlab', 'gl-1', 'https://gitlab.com')]);
    seedAccountToken('gitlab', 'gl-1', 'gl-tok');

    const args = await cloneAndReadArgs('https://gitlab.com/group/proj.git', { token: 'explicit' });

    expect(args.token, "the caller's token wins").to.equal('explicit');
  });

  // The clone dialog offers Cancel before the command is sent, and the backend
  // resets its cancellation flag when a clone starts — so a cancel that landed
  // during the token lookup has to be honoured HERE, or the clone runs anyway.
  it('does not send the clone when the caller reports it cancelled', async () => {
    const result = await cloneRepository(
      { url: 'https://github.com/octocat/repo.git', path: '/dest/repo' },
      { isCancelled: () => true },
    );

    expect(result.success).to.be.false;
    expect(result.error?.code).to.equal('OPERATION_CANCELLED');
    expect(invokedCommands).to.not.include('clone_repository');
  });

  it('sends the clone when the caller reports it not cancelled', async () => {
    const result = await cloneRepository(
      { url: 'https://github.com/octocat/repo.git', path: '/dest/repo' },
      { isCancelled: () => false },
    );

    expect(result.success).to.be.true;
    expect(invokedCommands).to.include('clone_repository');
  });

  // ── The account the URL was picked from (clone dialog's account picker) ──

  it("uses the picked account ahead of the host's default account", async () => {
    // Two GitHub accounts: the host lookup lands on the default (work) one,
    // which is the wrong identity for a repository picked from the personal
    // account — a private clone under it fails as "not found".
    const work = account('github', 'gh-work');
    const personal = account('github', 'gh-personal', undefined, false);
    unifiedProfileStore.getState().setAccounts([work, personal]);
    seedAccountToken('github', 'gh-work', 'work-tok');
    seedAccountToken('github', 'gh-personal', 'personal-tok');

    const args = await cloneAndReadArgs('https://github.com/me/private.git', {}, {
      account: personal,
    });

    expect(args.accountId).to.equal('gh-personal');
  });

  it('names the picked account without reading the keyring', async () => {
    // The renderer cannot tell whether the picked account has a usable
    // credential without a keyring read — and must not make one. It names the
    // picked account; a missing credential is the backend resolver's business
    // (account mode with an absent token falls through its legacy chain).
    const work = account('github', 'gh-work');
    const personal = account('github', 'gh-personal', undefined, false);
    unifiedProfileStore.getState().setAccounts([work, personal]);

    const args = await cloneAndReadArgs('https://github.com/me/private.git', {}, {
      account: personal,
    });

    expect(
      args.accountId,
      "the picker wins; the backend decides what the account can authenticate with",
    ).to.equal('gh-personal');
    expect(invokedCommands, 'no keyring read decides the clone identity').to.not.include(
      'get_keyring_token',
    );
  });

  it("names the picked account whose OAuth bundle is expiring", async () => {
    const gl = account('gitlab', 'gl-1', 'https://gitlab.com');
    unifiedProfileStore.getState().setAccounts([gl]);
    keyring.set('gitlab_token_gl-1', 'old-tok');
    keyring.set(
      'gitlab_token_gl-1_oauth',
      JSON.stringify({ accessToken: 'old-tok', refreshToken: 'r', expiresAt: Date.now() - 1 }),
    );
    refreshedAccessToken = 'fresh-tok';

    const args = await cloneAndReadArgs('https://gitlab.com/g/p.git', {}, { account: gl });

    expect(args.accountId).to.equal('gl-1');
    expect(invokedCommands, 'the backend refreshes, not the renderer').to.not.include(
      'oauth_refresh_token',
    );
  });

  it("names the picked self-hosted GitLab account", async () => {
    const hosted = account('gitlab', 'gl-acme', 'https://git.acme.dev', false);
    unifiedProfileStore.getState().setAccounts([
      account('gitlab', 'gl-com', 'https://gitlab.com'),
      hosted,
    ]);
    seedAccountToken('gitlab', 'gl-com', 'com-tok');
    seedAccountToken('gitlab', 'gl-acme', 'acme-tok');

    const args = await cloneAndReadArgs('https://git.acme.dev/g/p.git', {}, { account: hosted });

    expect(args.accountId).to.equal('gl-acme');
  });

  it("names the picked Azure DevOps account", async () => {
    const ado = account('azure-devops', 'ado-1', 'contoso');
    unifiedProfileStore.getState().setAccounts([ado]);
    seedAccountToken('azure-devops', 'ado-1', 'ado-tok');

    const args = await cloneAndReadArgs(
      'https://dev.azure.com/contoso/proj/_git/repo',
      {},
      { account: ado },
    );

    expect(args.accountId).to.equal('ado-1');
  });

  it("names the picked Bitbucket account", async () => {
    // Bitbucket had no clone-account resolution at all, so a private repository
    // picked from a Bitbucket account cloned unauthenticated and failed. The
    // one token slot carries either an OAuth access token or the prefixed
    // app-password credential; the backend resolver tells them apart.
    const bb = account('bitbucket', 'bb-1', 'team');
    unifiedProfileStore.getState().setAccounts([bb]);
    seedAccountToken('bitbucket', 'bb-1', 'bbapp:alice:app-pass');

    const args = await cloneAndReadArgs('https://alice@bitbucket.org/team/repo.git', {}, {
      account: bb,
    });

    expect(args.accountId).to.equal('bb-1');
  });

  it('does not attach the picked account token to a plaintext clone URL', async () => {
    const personal = account('github', 'gh-personal');
    unifiedProfileStore.getState().setAccounts([personal]);
    seedAccountToken('github', 'gh-personal', 'personal-tok');

    const args = await cloneAndReadArgs('http://github.com/me/private.git', {}, {
      account: personal,
    });

    expect(args.token, 'a token must not go over http in clear').to.equal(undefined);
  });

  it('ignores the picked account when the caller supplied a token', async () => {
    const personal = account('github', 'gh-personal');
    unifiedProfileStore.getState().setAccounts([personal]);
    seedAccountToken('github', 'gh-personal', 'personal-tok');

    const args = await cloneAndReadArgs(
      'https://github.com/me/private.git',
      { token: 'explicit' },
      { account: personal },
    );

    expect(args.token).to.equal('explicit');
    expect(invokedCommands).to.not.include('get_keyring_token');
  });

  // ── Bitbucket by host ────────────────────────────────────────────────────

  it("names the default Bitbucket account for a bitbucket.org clone", async () => {
    unifiedProfileStore.getState().setAccounts([account('bitbucket', 'bb-1', 'team')]);
    seedAccountToken('bitbucket', 'bb-1', 'bb-oauth-tok');

    const args = await cloneAndReadArgs('https://bitbucket.org/team/repo.git');

    expect(args.accountId).to.equal('bb-1');
  });

  it('leaves the legacy Bitbucket credential to the backend resolver', async () => {
    keyring.set('bitbucket_username', 'alice');
    keyring.set('bitbucket_password', 'app-pass');

    const args = await cloneAndReadArgs('https://bitbucket.org/team/repo.git');

    // No connected account: the renderer names nobody, and the command's
    // resolver legacy mode (account_id absent + the clone URL as remote hint)
    // assembles the prefixed credential backend-side.
    expect(args.accountId, 'no account for the renderer to name').to.equal(undefined);
    expect(args.token, 'no credential rides along from the renderer').to.equal(undefined);
    expect(invokedCommands, 'the clone still runs').to.include('clone_repository');
  });

  it('attaches no Bitbucket credential to a look-alike host', async () => {
    unifiedProfileStore.getState().setAccounts([account('bitbucket', 'bb-1', 'team')]);
    seedAccountToken('bitbucket', 'bb-1', 'bb-oauth-tok');

    const args = await cloneAndReadArgs('https://bitbucket.org.evil.test/team/repo.git');

    expect(args.token).to.equal(undefined);
  });

  it('clones without a token when the credential lookup fails', async () => {
    unifiedProfileStore.getState().setAccounts([account('gitlab', 'gl-1', 'https://gitlab.com')]);
    seedAccountToken('gitlab', 'gl-1', 'gl-tok');
    keyringFails = true;

    const args = await cloneAndReadArgs('https://gitlab.com/group/proj.git');

    expect(invokedCommands, 'the clone still ran').to.include('clone_repository');
    expect(args.token, 'unauthenticated rather than blocked').to.be.undefined;
  });
});
