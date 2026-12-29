/**
 * Credential Service
 *
 * Provides secure credential storage using the OS system keyring
 * (macOS Keychain, Windows Credential Manager, Linux Secret Service).
 * Accessed via Tauri backend commands that use the `keyring` crate.
 */

import { msg, str } from '@lit/localize';
import { invokeCommand } from './tauri-api.ts';
import { checkOutboundHostAllowed } from './git.service.ts';
import { loggers } from '../utils/logger.ts';

const log = loggers.credential;

// Credential keys (used for legacy single-account storage)
export const CredentialKeys = {
  GITHUB_TOKEN: 'github_token',
  GITLAB_TOKEN: 'gitlab_token',
  BITBUCKET_USERNAME: 'bitbucket_username',
  BITBUCKET_PASSWORD: 'bitbucket_password',
  AZURE_DEVOPS_TOKEN: 'azure_devops_token',
} as const;

export type CredentialKey = (typeof CredentialKeys)[keyof typeof CredentialKeys];

/**
 * Sentinel prefix for a per-account token slot that stores a Bitbucket
 * app-password credential (as opposed to an OAuth access token). The stored
 * value has the form `bbapp:<username>:<appPassword>`. App passwords must be
 * sent to Bitbucket via HTTP Basic auth, not as a Bearer token, so the backend
 * detects this prefix and switches auth schemes accordingly.
 *
 * Must stay in sync with `APP_PASSWORD_PREFIX` in
 * `src-tauri/src/commands/bitbucket.rs`.
 */
export const BITBUCKET_APP_PASSWORD_PREFIX = 'bbapp:';

/**
 * Format a Bitbucket username + app password into the prefixed credential
 * stored in a per-account token slot. See {@link BITBUCKET_APP_PASSWORD_PREFIX}.
 */
export function formatBitbucketAppPasswordCredential(
  username: string,
  appPassword: string
): string {
  return `${BITBUCKET_APP_PASSWORD_PREFIX}${username}:${appPassword}`;
}

// =============================================================================
// Core keyring operations (via Tauri backend)
// =============================================================================

async function keyringStore(key: string, value: string): Promise<void> {
  const result = await invokeCommand<void>('store_keyring_token', { key, value });
  if (!result.success) {
    throw new Error(result.error?.message ?? msg('Failed to store credential'));
  }
  log.debug(`Stored credential: ${key}`);
}

async function keyringDelete(key: string): Promise<void> {
  const result = await invokeCommand<void>('delete_keyring_token', { key });
  if (result.success) {
    log.debug(`Deleted credential: ${key}`);
  } else {
    log.debug(`Credential not found for deletion: ${key}`);
  }
}

// =============================================================================
// Legacy single-credential functions (now backed by keyring)
// =============================================================================

/**
 * Store a credential
 */
export async function storeCredential(
  key: CredentialKey,
  value: string
): Promise<void> {
  return keyringStore(key, value);
}

/**
 * Delete a credential
 */
export async function deleteCredential(key: CredentialKey): Promise<void> {
  return keyringDelete(key);
}

// Convenience functions for specific integrations

export const GitHubCredentials = {
  async setToken(token: string): Promise<void> {
    return storeCredential(CredentialKeys.GITHUB_TOKEN, token);
  },
  async deleteToken(): Promise<void> {
    return deleteCredential(CredentialKeys.GITHUB_TOKEN);
  },
};

export const GitLabCredentials = {
  async setToken(token: string): Promise<void> {
    return storeCredential(CredentialKeys.GITLAB_TOKEN, token);
  },
  async deleteToken(): Promise<void> {
    return deleteCredential(CredentialKeys.GITLAB_TOKEN);
  },
};

export const BitbucketCredentials = {
  async setCredentials(username: string, password: string): Promise<void> {
    await storeCredential(CredentialKeys.BITBUCKET_USERNAME, username);
    await storeCredential(CredentialKeys.BITBUCKET_PASSWORD, password);
  },
  async deleteCredentials(): Promise<void> {
    await deleteCredential(CredentialKeys.BITBUCKET_USERNAME);
    await deleteCredential(CredentialKeys.BITBUCKET_PASSWORD);
  },
};

export const AzureDevOpsCredentials = {
  async setToken(token: string): Promise<void> {
    return storeCredential(CredentialKeys.AZURE_DEVOPS_TOKEN, token);
  },
  async deleteToken(): Promise<void> {
    return deleteCredential(CredentialKeys.AZURE_DEVOPS_TOKEN);
  },
};

// =============================================================================
// Multi-Account Credential Support
// =============================================================================

import type { IntegrationType } from '../types/integration-accounts.types.ts';
import type { GitHubConnectionStatus } from './git.service.ts';

/**
 * Generate a namespaced credential key for an account
 */
export function getAccountCredentialKey(
  integrationType: IntegrationType,
  accountId: string
): string {
  return `${integrationType}_token_${accountId}`;
}

/**
 * Account-based credential management
 * Use these for the new multi-account system
 */
export const AccountCredentials = {
  /**
   * Store a token for a specific account.
   *
   * Also removes the `${key}_oauth` companion blob written by
   * storeAccountOAuthToken: this token supersedes any earlier OAuth sign-in for
   * the account (e.g. the user switched it to a PAT / app password), and a
   * leftover bundle would keep a superseded OAuth credential alive next to the
   * new token.
   */
  async setToken(
    integrationType: IntegrationType,
    accountId: string,
    token: string
  ): Promise<void> {
    const key = getAccountCredentialKey(integrationType, accountId);
    await keyringStore(key, token);
    await keyringDelete(`${key}_oauth`);
  },

  /**
   * Delete a token for a specific account.
   *
   * Removes BOTH the main credential key and the `${key}_oauth` companion blob
   * written by storeAccountOAuthToken. Deleting only the main key would orphan
   * the refresh-token blob in the keyring, accumulating stale secrets on every
   * disconnect/delete for OAuth providers.
   */
  async deleteToken(integrationType: IntegrationType, accountId: string): Promise<void> {
    const key = getAccountCredentialKey(integrationType, accountId);
    await keyringDelete(key);
    await keyringDelete(`${key}_oauth`);
  },
};

// =============================================================================
// Convenience Exports for Account Tokens
// =============================================================================

/**
 * Store a token for a specific integration account
 */
export async function storeAccountToken(
  integrationType: IntegrationType,
  accountId: string,
  token: string
): Promise<void> {
  return AccountCredentials.setToken(integrationType, accountId, token);
}

/**
 * Delete a token for a specific integration account
 */
export async function deleteAccountToken(
  integrationType: IntegrationType,
  accountId: string
): Promise<void> {
  return AccountCredentials.deleteToken(integrationType, accountId);
}

/**
 * Does this integration account have a stored credential?
 *
 * The renderer's presence read after the keyring read layer died: the
 * background validator's OIDC leg and the ADO dialog's stored-token hint ask
 * WITHOUT fetching the value. The backend reads the keyring and answers a
 * boolean, so the presence question never puts a token on the IPC surface; a
 * locked keychain surfaces as the read error rather than a silent "no".
 */
export async function accountHasCredential(
  integrationType: IntegrationType,
  accountId: string
): Promise<boolean> {
  const result = await invokeCommand<boolean>('account_has_credential', {
    integrationType,
    accountId,
  });
  if (!result.success) {
    throw new Error(result.error?.message ?? msg('Failed to check stored credential'));
  }
  return result.data === true;
}

// =============================================================================
// OAuth Token Support
// =============================================================================

interface OAuthTokenData {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
}

/**
 * Store an OAuth token for a specific integration account.
 * Stores access token, refresh token, and calculates expiry time.
 */
export async function storeAccountOAuthToken(
  integrationType: IntegrationType,
  accountId: string,
  accessToken: string,
  refreshToken?: string,
  expiresIn?: number
): Promise<void> {
  // Calculate expiry timestamp if expiresIn is provided
  const expiresAt = expiresIn ? Date.now() + expiresIn * 1000 : undefined;

  // Store as JSON with all OAuth data
  const tokenData: OAuthTokenData = {
    accessToken,
    refreshToken,
    expiresAt,
  };

  const key = getAccountCredentialKey(integrationType, accountId);
  const oauthKey = `${key}_oauth`;

  // Store the access token as the main credential (for backward compatibility)
  await keyringStore(key, accessToken);

  // Store the full OAuth data separately for refresh handling
  await keyringStore(oauthKey, JSON.stringify(tokenData));

  log.debug(` Stored OAuth token for ${integrationType} account ${accountId}`);
}

// ========================================================================
// GitHub App Installation
// ========================================================================

export interface GitHubAppConfig {
  appId: number;
  installationId: number;
}

export interface AppInstallation {
  id: number;
  account: { login: string; id: number; type: string; avatarUrl: string | null };
  appId: number;
  targetType: string;
}

/**
 * The host the GitHub App endpoints reach — the same one `providerApiHost` in
 * git.service checks the allowlist against, and the same one
 * `services/github_app.rs` guards on the backend.
 */
const GITHUB_API_HOST = 'https://api.github.com';

/**
 * Refuse a GitHub App call that offline mode or the allowlist forbids.
 *
 * Only the two App endpoints that leave the machine use this: reading and
 * removing the stored config are keyring operations, and gating them would
 * make offline mode hide the way to disconnect an App.
 *
 * Silent, matching `invokeProviderCommand` in git.service: every caller here
 * reports a thrown message, and a toast as well would say it twice.
 */
async function guardGitHubAppNetwork(operation: string): Promise<void> {
  const reason = await checkOutboundHostAllowed(GITHUB_API_HOST);
  if (!reason) return;
  throw new Error(
    reason === 'allowlist'
      ? msg(str`${operation} needs api.github.com, which is not in your remote allowlist. Add it in Settings > Security.`)
      : msg(str`${operation} needs api.github.com, and offline mode is enabled. Turn it off in Settings > Security.`),
  );
}

export async function configureGitHubApp(
  appId: number,
  privateKeyPem: string,
  installationId: number,
): Promise<GitHubConnectionStatus> {
  // The command mints an installation token from GitHub before it stores
  // anything, so it is an outbound request even though it reads as "save
  // these settings".
  await guardGitHubAppNetwork(msg('Configuring a GitHub App'));
  const result = await invokeCommand<GitHubConnectionStatus>('configure_github_app', {
    appId,
    privateKeyPem,
    installationId,
  });
  if (!result.success || !result.data) {
    throw new Error(result.error?.message ?? msg('Failed to configure GitHub App'));
  }
  return result.data;
}

export async function getGitHubAppConfig(): Promise<GitHubAppConfig | null> {
  const result = await invokeCommand<GitHubAppConfig | null>('get_github_app_config');
  if (!result.success) {
    throw new Error(result.error?.message ?? msg('Failed to get GitHub App config'));
  }
  return result.data ?? null;
}

export async function removeGitHubAppConfig(): Promise<void> {
  const result = await invokeCommand<void>('remove_github_app_config');
  if (!result.success) {
    throw new Error(result.error?.message ?? msg('Failed to remove GitHub App config'));
  }
}

export async function listGitHubAppInstallations(
  appId: number,
  privateKeyPem: string,
): Promise<AppInstallation[]> {
  await guardGitHubAppNetwork(msg('Listing GitHub App installations'));
  const result = await invokeCommand<AppInstallation[]>('list_github_app_installations', { appId, privateKeyPem });
  if (!result.success) {
    throw new Error(result.error?.message ?? msg('Failed to list GitHub App installations'));
  }
  return result.data ?? [];
}

// ========================================================================
// Git Credential Manager Detection
// ========================================================================

export interface CredentialManagerStatus {
  gcmAvailable: boolean;
  gcmVersion: string | null;
  configuredHelper: string | null;
  usingGitCraftFallback: boolean;
}

export async function detectCredentialManager(
  repoPath: string,
): Promise<CredentialManagerStatus> {
  const result = await invokeCommand<CredentialManagerStatus>('detect_credential_manager', { path: repoPath });
  if (!result.success) {
    throw new Error(result.error?.message ?? msg('Failed to detect credential manager'));
  }
  return result.data!;
}
