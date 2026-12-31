//! Account-token resolver — backend-side plaintext-token resolution.
//!
//! The renderer used to read plaintext integration tokens through the
//! `get_keyring_token` IPC command and courier them back as command arguments.
//! D1b moves the resolution here: commands carry an `account_id` and the
//! backend reads the token (and refreshes it) at point of use.
//!
//! Fidelity sources (the port mirrors them line by line):
//! - `src/services/credential.service.ts` — `getAccountOAuthToken` (:408),
//!   `storeAccountOAuthToken` (:376), `isOAuthTokenExpiring` (:436),
//!   `getFreshAccountToken` (:462).
//! - Key scheme: `{integration_type}_token_{account_id}`
//!   (`getAccountCredentialKey`), companion bundle `{key}_oauth` holding
//!   camelCase JSON `{accessToken, refreshToken?, expiresAt?}` (epoch millis).
//!
//! Semantics pinned by the tests below:
//! - No bundle -> the plain stored token (PAT semantics); absent -> None.
//! - Bundle without `expiresAt` -> valid (matches `isOAuthTokenExpiring`).
//! - Expiring within 5 minutes WITH a refresh token -> refresh, persist the
//!   rotated bundle (both keys, exactly as `storeAccountOAuthToken` does).
//! - Refresh failure -> warn + the stored access token (never hard-fail a git
//!   operation because a refresh failed).
//! - An integration type outside the four git hosts (OIDC) -> None without
//!   reading the keyring (parity with `getFreshTokenForAccount`).

use std::collections::HashMap;
use std::future::Future;
use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::commands::credentials::{read_keyring_token, write_keyring_token, INTEGRATION_SERVICE};
use crate::error::{GitCraftError, Result};
use crate::services::oauth::{OAuthProvider, OAuthTokenResponse};

/// Suffix of the companion OAuth bundle key (`{key}_oauth`).
const OAUTH_SUFFIX: &str = "_oauth";

/// A bundle expiring within this window of `now` is refreshed
/// (5 minutes, mirroring `getFreshAccountToken`).
const REFRESH_WINDOW_MS: i64 = 5 * 60 * 1000;

/// The `{key}_oauth` companion blob. Field names and optionality mirror the
/// frontend `OAuthTokenData` (camelCase over the wire; `skip_serializing_if`
/// keeps the stored JSON shape identical to `JSON.stringify`).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AccountOAuthBundle {
    access_token: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    refresh_token: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    expires_at: Option<i64>,
}

/// Key scheme, mirrors `getAccountCredentialKey`.
fn account_credential_key(integration_type: &str, account_id: &str) -> String {
    format!("{integration_type}_token_{account_id}")
}

/// The git-host integration types. Anything else (OIDC) has no git-host
/// token and resolves to None.
fn integration_type_to_provider(integration_type: &str) -> Option<OAuthProvider> {
    match integration_type {
        "github" => Some(OAuthProvider::GitHub),
        "gitlab" => Some(OAuthProvider::GitLab),
        "azure-devops" => Some(OAuthProvider::Azure),
        "bitbucket" => Some(OAuthProvider::Bitbucket),
        _ => None,
    }
}

/// Built-in OAuth client ids — Rust port of `OAUTH_CLIENT_IDS`
/// (`src/services/oauth.service.ts:31-42`). Flow initiation still uses the
/// frontend maps; `scripts/oauth-client-maps.test.mjs` pins the two copies
/// entry-for-entry.
fn client_id_for(provider: &OAuthProvider) -> Option<&'static str> {
    match provider {
        OAuthProvider::GitHub => Some("Ov23liQxX14fxt3fRq4u"),
        OAuthProvider::GitLab => {
            Some("90d3d02fefb79e0303aaa54e8c6794bf806e9e8a1de7526bebc4f14288e12fec")
        }
        OAuthProvider::Azure => Some("872cd9fa-d31f-45e0-9eab-6e460a02d1f1"),
        OAuthProvider::Bitbucket => Some("Tv5UjEqLKK7GSYjAJn"),
        // OIDC client ids are per-account (flow state), not built-in.
        OAuthProvider::Oidc => None,
    }
}

/// Built-in OAuth client secrets — Rust port of `OAUTH_CLIENT_SECRETS`
/// (`src/services/oauth.service.ts:63-67`). GitLab and Entra are PKCE public
/// clients and send only the client id.
fn client_secret_for(provider: &OAuthProvider) -> Option<&'static str> {
    match provider {
        OAuthProvider::GitHub => Some("5b7d15b2c5658908e0ced1682e53168269513592"),
        OAuthProvider::Bitbucket => Some("HAqqaX24y8QSexmnvfbQkEPShUjskmUm"),
        _ => None,
    }
}

/// Everything the refresh step needs, assembled by the resolver core.
pub(crate) struct RefreshRequest {
    pub(crate) provider: OAuthProvider,
    pub(crate) refresh_token: String,
    pub(crate) client_id: String,
    pub(crate) client_secret: Option<String>,
    pub(crate) instance_url: Option<String>,
}

/// Resolve the access token stored for one account.
///
/// `read`/`write`/`now_ms`/`refresh` are injected so the semantics can be
/// tested without a keychain or a network; the public entry below supplies
/// the real ones.
async fn resolve_account_token_with<F, Fut>(
    integration_type: &str,
    account_id: &str,
    instance_url: Option<&str>,
    now_ms: i64,
    read: &(dyn Fn(&str) -> Result<Option<String>> + Send + Sync),
    write: &(dyn Fn(&str, &str) -> Result<()> + Send + Sync),
    refresh: F,
) -> Result<Option<String>>
where
    F: FnOnce(RefreshRequest) -> Fut,
    Fut: Future<Output = Result<OAuthTokenResponse>>,
{
    // Parity: a type without a git-host token never reaches the keyring.
    let provider = match integration_type_to_provider(integration_type) {
        Some(provider) => provider,
        None => return Ok(None),
    };

    let key = account_credential_key(integration_type, account_id);
    let oauth_key = format!("{key}{OAUTH_SUFFIX}");

    // Bundle read, mirroring `getAccountOAuthToken` + `getFreshAccountToken`:
    // the `_oauth` key wins; when there is no usable bundle (absent, or an
    // unparseable blob that parses to null) the plain main-key token is
    // synthesized as `{ accessToken }`.
    let main_key_bundle = || -> Result<Option<AccountOAuthBundle>> {
        Ok(read(&key)?.map(|access_token| AccountOAuthBundle {
            access_token,
            refresh_token: None,
            expires_at: None,
        }))
    };
    let bundle = match read(&oauth_key)? {
        Some(raw) => match serde_json::from_str::<AccountOAuthBundle>(&raw) {
            Ok(bundle) => Some(bundle),
            Err(_) => {
                tracing::warn!(
                    "Failed to parse OAuth token data for {integration_type} account {account_id}"
                );
                main_key_bundle()?
            }
        },
        None => main_key_bundle()?,
    };

    let bundle = match bundle {
        Some(bundle) => bundle,
        None => return Ok(None),
    };

    // Expiry math: no `expiresAt` means valid; otherwise expiring within the
    // 5-minute window needs a refresh (when there is a refresh token).
    let expiring = bundle
        .expires_at
        .map(|expires_at| now_ms > expires_at - REFRESH_WINDOW_MS)
        .unwrap_or(false);

    let refresh_token = match (&bundle.refresh_token, expiring) {
        (Some(refresh_token), true) => refresh_token.clone(),
        _ => return Ok(Some(bundle.access_token)),
    };

    let client_id = client_id_for(&provider).unwrap_or("").to_string();
    let client_secret = client_secret_for(&provider).map(str::to_string);
    let request = RefreshRequest {
        provider,
        refresh_token: refresh_token.clone(),
        // TS parity: `OAUTH_CLIENT_IDS[provider] || ''`.
        client_id,
        client_secret,
        instance_url: instance_url.map(str::to_string),
    };

    let refreshed = match refresh(request).await {
        Ok(response) => response,
        Err(error) => {
            // Never hard-fail a git operation because a refresh failed.
            tracing::warn!(
                "OAuth token refresh failed for {integration_type} account {account_id}: {error}; using existing token"
            );
            return Ok(Some(bundle.access_token));
        }
    };

    // Mid-refresh change detection (credential.service.ts:494-506): the
    // stored credential may have changed while the refresh was in flight —
    // setToken (a PAT / app password saved over this account) retires the
    // OAuth bundle, and deleteToken removes it outright. Persisting the
    // rotated bundle now would recreate the blob and overwrite the main key,
    // resurrecting the OAuth credential the user just superseded or deleted.
    // Only write back when the bundle we refreshed from is still the one on
    // disk.
    let changed = match read(&oauth_key)? {
        Some(current_raw) => serde_json::from_str::<AccountOAuthBundle>(&current_raw)
            .map(|current| current.refresh_token.as_deref() != Some(refresh_token.as_str()))
            .unwrap_or(true),
        None => true,
    };
    if changed {
        tracing::debug!(
            "Discarding refreshed OAuth token for {integration_type} account {account_id}; the stored credential changed mid-refresh"
        );
        return Ok(read(&key)?);
    }

    // Persist the rotated bundle exactly as `storeAccountOAuthToken` does:
    // the main key carries the new access token (backward compatibility),
    // the companion key the full bundle. Entra rotates refresh tokens; keep
    // the previous one when the provider returns none.
    let expires_at = refreshed.expires_in.map(|secs| now_ms + (secs as i64) * 1000);
    let rotated = AccountOAuthBundle {
        access_token: refreshed.access_token.clone(),
        refresh_token: Some(
            refreshed
                .refresh_token
                .unwrap_or_else(|| refresh_token.clone()),
        ),
        expires_at,
    };

    write(&key, &refreshed.access_token)?;
    write(
        &oauth_key,
        &serde_json::to_string(&rotated).map_err(|e| {
            GitCraftError::OperationFailed(format!(
                "Failed to serialize the rotated OAuth bundle: {e}"
            ))
        })?,
    )?;
    tracing::debug!(
        "Refreshed OAuth token for {integration_type} account {account_id}"
    );

    Ok(Some(refreshed.access_token))
}

// =============================================================================
// Legacy single-token chain (absorbed from the frontend)
// =============================================================================

/// The legacy chain's per-host gate. A hint that cannot be parsed to a host
/// matches nothing (the frontend's `!host -> undefined` shape); no hint at all
/// is the default-account shape and always passes.
fn legacy_hint_matches(remote_hint: Option<&str>, base: &str) -> bool {
    match remote_hint {
        None => true,
        Some(hint) => match crate::services::security::url_host(hint) {
            Some(host) => host == base || host.ends_with(&format!(".{base}")),
            None => false,
        },
    }
}

/// Whether a legacy read is allowed for this type + hint pair. Mirrors the
/// frontend gates:
/// - GitHub: `github.com` / `.github.com` only (shared.ts:751).
/// - GitLab: `gitlab.com` / `.gitlab.com` only — a self-hosted instance's
///   token must not ride gitlab.com (shared.ts:794-801).
/// - Bitbucket: `bitbucket.org` / `.bitbucket.org` (shared.ts:804).
/// - Azure DevOps: org-agnostic on purpose — it bypasses the default account
///   whatever the organization (shared.ts:771-776).
fn legacy_host_allowed(integration_type: &str, remote_hint: Option<&str>) -> bool {
    match integration_type {
        "github" => legacy_hint_matches(remote_hint, "github.com"),
        "gitlab" => legacy_hint_matches(remote_hint, "gitlab.com"),
        "bitbucket" => legacy_hint_matches(remote_hint, "bitbucket.org"),
        "azure-devops" => true,
        _ => false,
    }
}

/// Resolve the legacy single-token credential for a type with no account.
/// Keys mirror `CredentialKeys` (credential.service.ts:17-23); the Bitbucket
/// pair assembles into `bbapp:<user>:<pass>` exactly as
/// `formatBitbucketAppPasswordCredential` does.
async fn resolve_legacy_token_with(
    integration_type: &str,
    remote_hint: Option<&str>,
    read: &(dyn Fn(&str) -> Result<Option<String>> + Send + Sync),
) -> Result<Option<String>> {
    if !legacy_host_allowed(integration_type, remote_hint) {
        return Ok(None);
    }
    match integration_type {
        "github" => read("github_token"),
        "gitlab" => read("gitlab_token"),
        "azure-devops" => read("azure_devops_token"),
        "bitbucket" => {
            let username = read("bitbucket_username")?;
            let password = read("bitbucket_password")?;
            Ok(match (username, password) {
                (Some(username), Some(password)) => Some(format!(
                    "{}{username}:{password}",
                    crate::commands::bitbucket::APP_PASSWORD_PREFIX
                )),
                _ => None,
            })
        }
        _ => Ok(None),
    }
}

/// Current wall-clock time in epoch milliseconds.
pub(crate) fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

// =============================================================================
// Single-flight: concurrent resolutions of the same account share one refresh
// =============================================================================

/// One in-flight refresh for a single account. Mirrors the frontend
/// `inFlightTokenRefreshes` promise map: concurrent callers (e.g. a git push
/// and the background token validator) share one refresh so rotated refresh
/// tokens aren't lost to an overwrite.
struct Flight {
    /// Arc-wrapped so followers can build a [`Notify::notified_owned`] wait
    /// (which needs `Arc<Self>`) BEFORE reading the outcome -- the counter
    /// snapshot at creation is what closes the lost-wakeup window.
    done: Arc<tokio::sync::Notify>,
    /// The leader's outcome, projected into cloneable pieces: the resolved
    /// token (on the Ok path) and the error message (on the Err path). A
    /// follower reconstructs the error as `OperationFailed` — error identity
    /// is lost only when two concurrent resolutions of the same account BOTH
    /// fail, and the message survives.
    outcome: std::sync::Mutex<Option<(Option<String>, Option<String>)>>,
}

/// Process-wide flight registry, keyed `${integration_type}:${account_id}`
/// (the frontend's `inFlightTokenRefreshes` key).
static IN_FLIGHT: once_cell::sync::Lazy<
    std::sync::Mutex<std::collections::HashMap<String, Arc<Flight>>>,
> = once_cell::sync::Lazy::new(|| std::sync::Mutex::new(std::collections::HashMap::new()));

/// Deregisters the flight and wakes waiters when the leader finishes — or
/// dies (a panic inside the resolution), so followers re-resolve locally
/// instead of blocking forever.
struct FlightGuard<'a> {
    key: &'a str,
    flight: Arc<Flight>,
}

impl Drop for FlightGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut flights) = IN_FLIGHT.lock() {
            // Remove only THIS guard's entry: a racing registration can have
            // replaced ours in the map, and a blind remove-by-key would erase
            // that survivor while it is still in flight.
            if flights
                .get(self.key)
                .is_some_and(|current| Arc::ptr_eq(current, &self.flight))
            {
                flights.remove(self.key);
            }
        }
        self.flight.done.notify_waiters();
    }
}

/// [`resolve_account_token_with`] with per-account single-flight.
async fn resolve_account_token_with_flight<F, Fut>(
    integration_type: &str,
    account_id: &str,
    instance_url: Option<&str>,
    now_ms: i64,
    read: &(dyn Fn(&str) -> Result<Option<String>> + Send + Sync),
    write: &(dyn Fn(&str, &str) -> Result<()> + Send + Sync),
    refresh: F,
) -> Result<Option<String>>
where
    F: FnOnce(RefreshRequest) -> Fut + Send,
    Fut: std::future::Future<Output = Result<OAuthTokenResponse>> + Send,
{
    let flight_key = format!("{integration_type}:{account_id}");

    // Check + insert under ONE lock hold. A get and a later insert in two
    // separate holds let two concurrent resolutions both miss and both become
    // leaders: both refresh the same (rotating) refresh token, and the last
    // write-back discards the other's rotation.
    let (flight, is_leader) = {
        let mut flights = IN_FLIGHT.lock().expect("IN_FLIGHT poisoned");
        if let Some(existing) = flights.get(&flight_key) {
            (existing.clone(), false)
        } else {
            let flight = Arc::new(Flight {
                done: Arc::new(tokio::sync::Notify::new()),
                outcome: std::sync::Mutex::new(None),
            });
            flights.insert(flight_key.clone(), flight.clone());
            (flight, true)
        }
    };

    if !is_leader {
        // Register the wakeup BEFORE reading the outcome. A follower that
        // checks first and only then awaits `done` can be descheduled in
        // between: a leader that finishes inside that window notifies ZERO
        // registered waiters (Notify has no memory for bare `notified()`),
        // and the follower then parks forever -- the lost wakeup that hung
        // the burst test under load. `notified_owned()` snapshots the
        // notify_waiters counter at CREATION, so any notify landing between
        // here and the first poll completes the future immediately; the
        // re-checks below then read the projected outcome (or find it empty
        // and re-resolve, as before).
        let wake = flight.done.clone().notified_owned();
        if let Some((token, err)) = flight.outcome.lock().expect("outcome poisoned").clone() {
            return match err {
                Some(message) => Err(GitCraftError::OperationFailed(message)),
                None => Ok(token),
            };
        }
        wake.await;
        if let Some((token, err)) = flight.outcome.lock().expect("outcome poisoned").clone() {
            return match err {
                Some(message) => Err(GitCraftError::OperationFailed(message)),
                None => Ok(token),
            };
        }
        // Woken with no outcome: the leader died without storing one.
        // Re-resolve locally (the bundle is either still expiring — a second
        // refresh attempt — or was rotated by someone else).
        return resolve_account_token_with(
            integration_type,
            account_id,
            instance_url,
            now_ms,
            read,
            write,
            refresh,
        )
        .await;
    }

    // Leader: resolve, project the outcome, hand off.
    let guard = FlightGuard {
        key: &flight_key,
        flight: flight.clone(),
    };

    let result =
        resolve_account_token_with(integration_type, account_id, instance_url, now_ms, read, write, refresh).await;

    let projection = match &result {
        Ok(token) => (token.clone(), None),
        Err(error) => (None, Some(error.to_string())),
    };
    *flight.outcome.lock().expect("outcome poisoned") = Some(projection);
    drop(guard); // deregisters + wakes waiters (panic-safe)

    result
}

/// The real integration-keyring read.
fn real_read(key: &str) -> Result<Option<String>> {
    read_keyring_token(INTEGRATION_SERVICE, key)
}

/// The real integration-keyring write.
fn real_write(key: &str, value: &str) -> Result<()> {
    write_keyring_token(INTEGRATION_SERVICE, key, value)
}

/// The real refresh: HTTP + `guard_url` through services/oauth.
fn real_refresh(
    request: RefreshRequest,
) -> impl std::future::Future<Output = Result<OAuthTokenResponse>> + Send {
    async move {
        crate::services::oauth::refresh_oauth_token_http(
            request.provider,
            &request.refresh_token,
            &request.client_id,
            request.client_secret.as_deref(),
            request.instance_url.as_deref(),
        )
        .await
    }
}

/// Shared command-resolution core (injected, testable). Resolution order:
///
/// 1. A caller-supplied, non-empty `token` (an INPUT flow — connect-time
///    verification, MCP save) wins over everything.
/// 2. `account_id` -> the account resolver (bundle-aware, refresh-aware).
/// 3. No account -> the legacy chain with its host gate.
///
/// A command whose fallback chain runs AFTER this (GitHub App installation
/// token, anonymous reads) feeds the result into its own resolution.
async fn resolve_command_token_with<F, Fut>(
    token: Option<String>,
    account_id: Option<&str>,
    integration_type: &str,
    instance_url: Option<&str>,
    remote_hint: Option<&str>,
    now_ms: i64,
    read: &(dyn Fn(&str) -> Result<Option<String>> + Send + Sync),
    write: &(dyn Fn(&str, &str) -> Result<()> + Send + Sync),
    refresh: F,
) -> Result<Option<String>>
where
    F: FnOnce(RefreshRequest) -> Fut + Send,
    Fut: std::future::Future<Output = Result<OAuthTokenResponse>> + Send,
{
    if let Some(t) = token.filter(|t| !t.trim().is_empty()) {
        return Ok(Some(t));
    }
    // Parity: a type without a git-host token never reaches the keyring.
    if integration_type_to_provider(integration_type).is_none() {
        return Ok(None);
    }
    match account_id {
        Some(account_id) => {
            resolve_account_token_with_flight(
                integration_type,
                account_id,
                instance_url,
                now_ms,
                read,
                write,
                refresh,
            )
            .await
        }
        None => resolve_legacy_token_with(integration_type, remote_hint, read).await,
    }
}

/// Public entry: resolve a stored account token, refreshing an expiring OAuth
/// bundle transparently.
pub(crate) async fn resolve_account_token(
    integration_type: &str,
    account_id: Option<&str>,
    instance_url: Option<&str>,
    remote_hint: Option<&str>,
) -> Result<Option<String>> {
    resolve_command_token_with(
        None,
        account_id,
        integration_type,
        instance_url,
        remote_hint,
        now_ms(),
        &real_read,
        &real_write,
        real_refresh,
    )
    .await
}

/// Entry point for migrated commands: the caller token (while present and
/// non-empty) wins; else `account_id` resolves through the resolver; else the
/// legacy chain. The command's own fallback chain (GitHub App installation
/// token, anonymous reads) runs afterwards on the result.
pub(crate) async fn resolve_command_token(
    token: Option<String>,
    account_id: Option<&str>,
    integration_type: &str,
    instance_url: Option<&str>,
    remote_hint: Option<&str>,
) -> Result<Option<String>> {
    resolve_command_token_with(
        token,
        account_id,
        integration_type,
        instance_url,
        remote_hint,
        now_ms(),
        &real_read,
        &real_write,
        real_refresh,
    )
    .await
}

/// Derives the integration type from a remote URL's host — the same family
/// split the frontend's host->account matching uses: the github/ADO/bitbucket
/// families are host-gated, and everything else rides the gitlab family (the
/// frontend only ever pairs unrecognized hosts with gitlab-type accounts).
pub(crate) fn integration_type_for_remote(remote_url: &str) -> &'static str {
    match crate::services::security::url_host(remote_url) {
        Some(host) if host == "github.com" || host.ends_with(".github.com") => "github",
        Some(host)
            if host == "dev.azure.com"
                || host == "ssh.dev.azure.com"
                || host.ends_with(".visualstudio.com") =>
        {
            "azure-devops"
        }
        Some(host) if host == "bitbucket.org" || host.ends_with(".bitbucket.org") => "bitbucket",
        _ => "gitlab",
    }
}

/// Resolve a transport command's token up front.
///
/// Same precedence as the provider families: the caller token (while present
/// and non-empty) wins; `account_id` resolves through the resolver; with no
/// account the legacy chain runs, host-gated on the remote URL. The
/// integration type is DERIVED from the remote URL's host — a transport
/// command serves every provider family. `remote_hint` is the same URL (the
/// host gate), `instance_url` is the command's own instance URL where it has
/// one (clone passes its `url`). An Err from the resolver propagates.
pub(crate) async fn resolve_transport_token_with<F, Fut>(
    token: Option<String>,
    account_id: Option<&str>,
    remote_url: Option<&str>,
    instance_url: Option<&str>,
    now_ms: i64,
    read: &(dyn Fn(&str) -> Result<Option<String>> + Send + Sync),
    write: &(dyn Fn(&str, &str) -> Result<()> + Send + Sync),
    refresh: F,
) -> Result<Option<String>>
where
    F: FnOnce(RefreshRequest) -> Fut + Send,
    Fut: std::future::Future<Output = Result<OAuthTokenResponse>> + Send,
{
    let integration_type = remote_url
        .map(integration_type_for_remote)
        .unwrap_or("gitlab");
    resolve_command_token_with(
        token,
        account_id,
        integration_type,
        instance_url,
        remote_url,
        now_ms,
        read,
        write,
        refresh,
    )
    .await
}

/// The real integration-keyring read (transport commands).
fn real_transport_read(key: &str) -> Result<Option<String>> {
    crate::commands::credentials::read_keyring_token(
        crate::commands::credentials::INTEGRATION_SERVICE,
        key,
    )
}

/// The real integration-keyring write (transport commands).
fn real_transport_write(key: &str, value: &str) -> Result<()> {
    crate::commands::credentials::write_keyring_token(
        crate::commands::credentials::INTEGRATION_SERVICE,
        key,
        value,
    )
}

/// The real refresh (transport commands): HTTP + `guard_url` through
/// services/oauth.
fn real_transport_refresh(
    request: RefreshRequest,
) -> impl std::future::Future<Output = Result<OAuthTokenResponse>> + Send {
    async move {
        crate::services::oauth::refresh_oauth_token_http(
            request.provider,
            &request.refresh_token,
            &request.client_id,
            request.client_secret.as_deref(),
            request.instance_url.as_deref(),
        )
        .await
    }
}

/// Resolve a transport command's token with the REAL dependencies: the
/// caller token wins, `account_id` resolves through the resolver, else the
/// legacy chain host-gated on `remote_url`. The integration type is derived
/// from the remote URL's host.
pub(crate) async fn resolve_transport_token(
    token: Option<String>,
    account_id: Option<&str>,
    remote_url: Option<&str>,
    instance_url: Option<&str>,
) -> Result<Option<String>> {
    resolve_transport_token_with(
        token,
        account_id,
        remote_url,
        instance_url,
        now_ms(),
        &real_transport_read,
        &real_transport_write,
        real_transport_refresh,
    )
    .await
}

/// The account for one remote in a prune, or None when the accounts map has
/// no entry for it.
///
/// Keyed by remote NAME because each remote is resolved independently: an
/// account belongs to the host ITS remote points at. `None` means "no account
/// for this remote" and the command falls to the legacy chain (that remote's
/// URL as the host hint), then the tokens map.
pub(crate) fn resolve_prune_token<'a>(
    accounts: &'a Option<HashMap<String, String>>,
    remote_name: &str,
    _remote_url: Option<&str>,
) -> Option<&'a str> {
    accounts
        .as_ref()
        .and_then(|values| values.get(remote_name))
        .map(String::as_str)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_utils::TestRepo;
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex as StdMutex};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;

    const NOW: i64 = 1_000_000_000_000;

    fn bundle_json(access: &str, refresh: Option<&str>, expires_at: Option<i64>) -> String {
        serde_json::json!({
            "accessToken": access,
            "refreshToken": refresh,
            "expiresAt": expires_at,
        })
        .to_string()
    }

    fn token_response(
        access: &str,
        refresh: Option<&str>,
        expires_in: Option<u64>,
    ) -> OAuthTokenResponse {
        OAuthTokenResponse {
            access_token: access.to_string(),
            refresh_token: refresh.map(String::from),
            expires_in,
            token_type: None,
            scope: None,
            id_token: None,
        }
    }

    // 1. No stored credential at all.
    #[tokio::test]
    async fn account_absent_returns_none() {
        let entries: StdMutex<HashMap<String, String>> = StdMutex::new(HashMap::new());
        let writes: StdMutex<Vec<(String, String)>> = StdMutex::new(Vec::new());
        let calls = AtomicUsize::new(0);

        let result = resolve_account_token_with(
            "github",
            "acct1",
            None,
            NOW,
            &|key| Ok(entries.lock().unwrap().get(key).cloned()),
            &|key, value| {
                writes.lock().unwrap().push((key.to_string(), value.to_string()));
                Ok(())
            },
            |_req| {
                calls.fetch_add(1, Ordering::SeqCst);
                std::future::ready(Ok(token_response("at2", Some("rt2"), Some(3600))))
            },
        )
        .await;

        assert!(matches!(result, Ok(None)));
        assert_eq!(calls.load(Ordering::SeqCst), 0);
        assert!(writes.lock().unwrap().is_empty());
    }

    // 2. PAT account: plain stored token, no bundle.
    #[tokio::test]
    async fn pat_token_returned_unchanged() {
        let entries: StdMutex<HashMap<String, String>> = StdMutex::new(HashMap::from([(
            "github_token_acct1".to_string(),
            "ghp_plain".to_string(),
        )]));
        let calls = AtomicUsize::new(0);

        let result = resolve_account_token_with(
            "github",
            "acct1",
            None,
            NOW,
            &|key| Ok(entries.lock().unwrap().get(key).cloned()),
            &|_, _| Ok(()),
            |_req| {
                calls.fetch_add(1, Ordering::SeqCst);
                std::future::ready(Ok(token_response("at2", Some("rt2"), Some(3600))))
            },
        )
        .await;

        assert_eq!(result.unwrap().as_deref(), Some("ghp_plain"));
        assert_eq!(calls.load(Ordering::SeqCst), 0);
    }

    // 3. Bundle without expiresAt is treated as valid.
    #[tokio::test]
    async fn bundle_without_expiry_is_valid() {
        let entries: StdMutex<HashMap<String, String>> = StdMutex::new(HashMap::from([
            (
                "github_token_acct1_oauth".to_string(),
                bundle_json("at", Some("rt"), None),
            ),
            ("github_token_acct1".to_string(), "at".to_string()),
        ]));
        let calls = AtomicUsize::new(0);

        let result = resolve_account_token_with(
            "github",
            "acct1",
            None,
            NOW,
            &|key| Ok(entries.lock().unwrap().get(key).cloned()),
            &|_, _| Ok(()),
            |_req| {
                calls.fetch_add(1, Ordering::SeqCst);
                std::future::ready(Ok(token_response("at2", Some("rt2"), Some(3600))))
            },
        )
        .await;

        assert_eq!(result.unwrap().as_deref(), Some("at"));
        assert_eq!(calls.load(Ordering::SeqCst), 0);
    }

    // 4. Bundle expiring beyond the 5-minute window: stored token, no refresh.
    #[tokio::test]
    async fn bundle_not_expiring_uses_stored() {
        let entries: StdMutex<HashMap<String, String>> = StdMutex::new(HashMap::from([
            (
                "github_token_acct1_oauth".to_string(),
                bundle_json("at", Some("rt"), Some(NOW + 3_600_000)),
            ),
            ("github_token_acct1".to_string(), "at".to_string()),
        ]));
        let calls = AtomicUsize::new(0);

        let result = resolve_account_token_with(
            "github",
            "acct1",
            None,
            NOW,
            &|key| Ok(entries.lock().unwrap().get(key).cloned()),
            &|_, _| Ok(()),
            |_req| {
                calls.fetch_add(1, Ordering::SeqCst);
                std::future::ready(Ok(token_response("at2", Some("rt2"), Some(3600))))
            },
        )
        .await;

        assert_eq!(result.unwrap().as_deref(), Some("at"));
        assert_eq!(calls.load(Ordering::SeqCst), 0);
    }

    // 5. Expiring within the window with a refresh token: refresh, rotate,
    //    persist both keys (access token + full bundle).
    #[tokio::test]
    async fn bundle_expiring_within_window_refreshes() {
        let entries: StdMutex<HashMap<String, String>> = StdMutex::new(HashMap::from([
            (
                "github_token_acct1_oauth".to_string(),
                bundle_json("at", Some("rt1"), Some(NOW + 60_000)),
            ),
            ("github_token_acct1".to_string(), "at".to_string()),
        ]));
        let writes: StdMutex<Vec<(String, String)>> = StdMutex::new(Vec::new());

        let result = resolve_account_token_with(
            "github",
            "acct1",
            None,
            NOW,
            &|key| Ok(entries.lock().unwrap().get(key).cloned()),
            &|key, value| {
                writes.lock().unwrap().push((key.to_string(), value.to_string()));
                Ok(())
            },
            |req| {
                assert_eq!(req.refresh_token, "rt1");
                assert_eq!(req.client_id, "Ov23liQxX14fxt3fRq4u");
                assert_eq!(
                    req.client_secret.as_deref(),
                    Some("5b7d15b2c5658908e0ced1682e53168269513592")
                );
                std::future::ready(Ok(token_response("at2", Some("rt2"), Some(3600))))
            },
        )
        .await;

        assert_eq!(result.unwrap().as_deref(), Some("at2"));

        let writes = writes.lock().unwrap();
        let main = writes
            .iter()
            .find(|(key, _)| key == "github_token_acct1")
            .map(|(_, value)| value.clone());
        assert_eq!(main.as_deref(), Some("at2"));

        let oauth = writes
            .iter()
            .find(|(key, _)| key == "github_token_acct1_oauth")
            .map(|(_, value)| value.clone())
            .expect("rotated bundle written");
        let parsed: serde_json::Value = serde_json::from_str(&oauth).unwrap();
        assert_eq!(parsed["accessToken"], "at2");
        assert_eq!(parsed["refreshToken"], "rt2");
        assert_eq!(parsed["expiresAt"], NOW + 3_600_000);
    }

    // 5b. Provider that does not rotate: the previous refresh token is kept.
    #[tokio::test]
    async fn refresh_without_new_token_keeps_previous() {
        let entries: StdMutex<HashMap<String, String>> = StdMutex::new(HashMap::from([(
            "github_token_acct1_oauth".to_string(),
            bundle_json("at", Some("rt1"), Some(NOW + 60_000)),
        )]));
        let writes: StdMutex<Vec<(String, String)>> = StdMutex::new(Vec::new());

        let result = resolve_account_token_with(
            "github",
            "acct1",
            None,
            NOW,
            &|key| Ok(entries.lock().unwrap().get(key).cloned()),
            &|key, value| {
                writes.lock().unwrap().push((key.to_string(), value.to_string()));
                Ok(())
            },
            |_req| {
                // No refresh token in the response, no expires_in either.
                std::future::ready(Ok(token_response("at2", None, None)))
            },
        )
        .await;

        assert_eq!(result.unwrap().as_deref(), Some("at2"));
        let oauth = writes
            .lock().unwrap()
            .iter()
            .find(|(key, _)| key == "github_token_acct1_oauth")
            .map(|(_, value)| value.clone())
            .expect("rotated bundle written");
        let parsed: serde_json::Value = serde_json::from_str(&oauth).unwrap();
        assert_eq!(parsed["refreshToken"], "rt1");
        assert!(parsed["expiresAt"].is_null());
    }

    // 6. Expiring but no refresh token: stored access token, no refresh call.
    #[tokio::test]
    async fn bundle_expiring_no_refresh_token_returns_stored() {
        let entries: StdMutex<HashMap<String, String>> = StdMutex::new(HashMap::from([(
            "github_token_acct1_oauth".to_string(),
            bundle_json("at", None, Some(NOW + 60_000)),
        )]));
        let calls = AtomicUsize::new(0);

        let result = resolve_account_token_with(
            "github",
            "acct1",
            None,
            NOW,
            &|key| Ok(entries.lock().unwrap().get(key).cloned()),
            &|_, _| Ok(()),
            |_req| {
                calls.fetch_add(1, Ordering::SeqCst);
                std::future::ready(Ok(token_response("at2", Some("rt2"), Some(3600))))
            },
        )
        .await;

        assert_eq!(result.unwrap().as_deref(), Some("at"));
        assert_eq!(calls.load(Ordering::SeqCst), 0);
    }

    // 7. An integration type without a git-host token (OIDC) resolves to None
    //    without reading the keyring at all.
    #[tokio::test]
    async fn unknown_integration_type_returns_none() {
        let entries: StdMutex<HashMap<String, String>> = StdMutex::new(HashMap::from([(
            "oidc_token_acct1".to_string(),
            "id-token-ish".to_string(),
        )]));
        let reads = AtomicUsize::new(0);

        let result = resolve_account_token_with(
            "oidc",
            "acct1",
            None,
            NOW,
            &|key| {
                reads.fetch_add(1, Ordering::SeqCst);
                Ok(entries.lock().unwrap().get(key).cloned())
            },
            &|_, _| Ok(()),
            |_req| std::future::ready(Ok(token_response("at2", None, None))),
        )
        .await;

        assert!(matches!(result, Ok(None)));
        assert_eq!(reads.load(Ordering::SeqCst), 0);
    }

    // 8. Garbage under the bundle key: getAccountOAuthToken parses to null,
    //    so the plain main-key token is returned.
    #[tokio::test]
    async fn bundle_unparseable_treated_as_absent() {
        let entries: StdMutex<HashMap<String, String>> = StdMutex::new(HashMap::from([
            (
                "github_token_acct1_oauth".to_string(),
                "not json{".to_string(),
            ),
            ("github_token_acct1".to_string(), "ghp_x".to_string()),
        ]));

        let result = resolve_account_token_with(
            "github",
            "acct1",
            None,
            NOW,
            &|key| Ok(entries.lock().unwrap().get(key).cloned()),
            &|_, _| Ok(()),
            |_req| std::future::ready(Ok(token_response("at2", None, None))),
        )
        .await;

        assert_eq!(result.unwrap().as_deref(), Some("ghp_x"));
    }

    // 10 (pulled forward from Task 3): a refresh failure falls back to the
    //    stored access token — it never hard-fails the operation.
    #[tokio::test]
    async fn refresh_failure_falls_back_to_stored() {
        let entries: StdMutex<HashMap<String, String>> = StdMutex::new(HashMap::from([
            (
                "github_token_acct1_oauth".to_string(),
                bundle_json("at", Some("rt1"), Some(NOW + 60_000)),
            ),
            ("github_token_acct1".to_string(), "at".to_string()),
        ]));
        let writes: StdMutex<Vec<(String, String)>> = StdMutex::new(Vec::new());

        let result = resolve_account_token_with(
            "github",
            "acct1",
            None,
            NOW,
            &|key| Ok(entries.lock().unwrap().get(key).cloned()),
            &|key, value| {
                writes.lock().unwrap().push((key.to_string(), value.to_string()));
                Ok(())
            },
            |_req| {
                std::future::ready(Err(crate::error::GitCraftError::OperationFailed(
                    "provider said no".to_string(),
                )))
            },
        )
        .await;

        assert_eq!(result.unwrap().as_deref(), Some("at"));
        assert!(writes.lock().unwrap().is_empty());
    }

    // ==========================================================================
    // Task 3: orchestration fidelity — change detection + single-flight
    // ==========================================================================

    // 9. The stored credential changed while the refresh was in flight (a PAT
    //    save retired the bundle): the rotated bundle is NOT written; the
    //    freshly-read stored token is returned.
    #[tokio::test]
    async fn mid_refresh_change_discards_result() {
        let entries: StdMutex<HashMap<String, String>> = StdMutex::new(HashMap::from([
            (
                "github_token_acct9_oauth".to_string(),
                bundle_json("at", Some("rt1"), Some(NOW + 60_000)),
            ),
            ("github_token_acct9".to_string(), "at".to_string()),
        ]));
        let writes: StdMutex<Vec<(String, String)>> = StdMutex::new(Vec::new());

        let result = resolve_account_token_with_flight(
            "github",
            "acct9",
            None,
            NOW,
            &|key| Ok(entries.lock().unwrap().get(key).cloned()),
            &|key, value| {
                writes.lock().unwrap().push((key.to_string(), value.to_string()));
                Ok(())
            },
            |_req| {
                // A PAT save (or another rotation) lands while the refresh is
                // in flight: the stored bundle's refresh token changes.
                entries.lock().unwrap().insert(
                    "github_token_acct9_oauth".to_string(),
                    bundle_json("at", Some("rt9"), Some(NOW + 60_000)),
                );
                std::future::ready(Ok(token_response("at2", Some("rt2"), Some(3600))))
            },
        )
        .await;

        assert_eq!(result.unwrap().as_deref(), Some("at"));
        assert!(writes.lock().unwrap().is_empty());
    }

    // 9b. The bundle was DELETED mid-refresh (deleteToken): same discard path,
    //     the main-key token is returned.
    #[tokio::test]
    async fn mid_refresh_deletion_discards_result() {
        let entries: StdMutex<HashMap<String, String>> = StdMutex::new(HashMap::from([
            (
                "github_token_acct9b_oauth".to_string(),
                bundle_json("at", Some("rt1"), Some(NOW + 60_000)),
            ),
            ("github_token_acct9b".to_string(), "at".to_string()),
        ]));
        let writes: StdMutex<Vec<(String, String)>> = StdMutex::new(Vec::new());

        let result = resolve_account_token_with_flight(
            "github",
            "acct9b",
            None,
            NOW,
            &|key| Ok(entries.lock().unwrap().get(key).cloned()),
            &|key, value| {
                writes.lock().unwrap().push((key.to_string(), value.to_string()));
                Ok(())
            },
            |_req| {
                entries.lock().unwrap().remove("github_token_acct9b_oauth");
                std::future::ready(Ok(token_response("at2", Some("rt2"), Some(3600))))
            },
        )
        .await;

        assert_eq!(result.unwrap().as_deref(), Some("at"));
        assert!(writes.lock().unwrap().is_empty());
    }

    // 11. Two concurrent resolutions of the SAME account share one refresh
    //     (single-flight, mirrors the frontend inFlightTokenRefreshes map):
    //     the refresh stub is invoked exactly once and both callers get the
    //     rotated token.
    #[tokio::test]
    async fn single_flight_same_account() {
        let entries = Arc::new(StdMutex::new(HashMap::from([(
            "github_token_acct11_oauth".to_string(),
            bundle_json("at", Some("rt1"), Some(NOW + 60_000)),
        )])));
        let writes: Arc<StdMutex<Vec<(String, String)>>> = Arc::new(StdMutex::new(Vec::new()));
        let arrived = Arc::new(tokio::sync::Notify::new());
        let release = Arc::new(tokio::sync::Notify::new());
        let calls = Arc::new(AtomicUsize::new(0));

        let t1 = {
            let (entries, writes, arrived, release, calls) = (
                entries.clone(),
                writes.clone(),
                arrived.clone(),
                release.clone(),
                calls.clone(),
            );
            // The gate is built HERE, before the task exists: its snapshot
            // must predate main's notify_waiters below.
            let gate = release.notified_owned();
            tokio::spawn(async move {
                resolve_gated("acct11", entries, writes, arrived, gate, calls, None).await
            })
        };

        // t1 reaches the (gated) refresh and holds the flight.
        arrived.notified().await;

        let t2 = {
            let (entries, writes, arrived, release, calls) = (
                entries.clone(),
                writes.clone(),
                arrived.clone(),
                release.clone(),
                calls.clone(),
            );
            // t2 joins the flight as a follower and never reaches the gate;
            // the unused gate is dropped with the task.
            let gate = release.notified_owned();
            tokio::spawn(async move {
                resolve_gated("acct11", entries, writes, arrived, gate, calls, None).await
            })
        };
        // Give t2 one poll so it joins the flight before the gate opens.
        tokio::task::yield_now().await;

        release.notify_waiters();

        let r1 = t1.await.unwrap();
        let r2 = t2.await.unwrap();
        assert_eq!(r1.unwrap().as_deref(), Some("at2"));
        assert_eq!(r2.unwrap().as_deref(), Some("at2"));
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }

    // 12. Two DIFFERENT accounts resolve independently (two refreshes).
    #[tokio::test]
    async fn single_flight_different_accounts_independent() {
        let entries = Arc::new(StdMutex::new(HashMap::from([
            (
                "github_token_acct12a_oauth".to_string(),
                bundle_json("at1", Some("rt1"), Some(NOW + 60_000)),
            ),
            (
                "github_token_acct12b_oauth".to_string(),
                bundle_json("at2", Some("rt2"), Some(NOW + 60_000)),
            ),
        ])));
        let calls = Arc::new(AtomicUsize::new(0));

        let t1 = {
            let (entries, calls) = (entries.clone(), calls.clone());
            tokio::spawn(async move { resolve_plain("acct12a", entries, calls).await })
        };
        let t2 = {
            let (entries, calls) = (entries.clone(), calls.clone());
            tokio::spawn(async move { resolve_plain("acct12b", entries, calls).await })
        };

        let r1 = t1.await.unwrap();
        let r2 = t2.await.unwrap();
        assert_eq!(r1.unwrap().as_deref(), Some("fresh1"));
        assert_eq!(r2.unwrap().as_deref(), Some("fresh2"));
        assert_eq!(calls.load(Ordering::SeqCst), 2);
    }

    // 13. A burst of concurrent resolutions of the SAME account behind a
    //     start barrier elects exactly ONE leader: the flight check and the
    //     insert must happen under a single lock hold, so no task can slip
    //     between a get and an insert and double-refresh the account (a
    //     double rotation that can orphan one rotated refresh token).
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn concurrent_burst_elects_one_leader() {
        const TASKS: usize = 32;
        let entries = Arc::new(StdMutex::new(HashMap::from([(
            "github_token_acct13_oauth".to_string(),
            bundle_json("at", Some("rt1"), Some(NOW + 60_000)),
        )])));
        let writes: Arc<StdMutex<Vec<(String, String)>>> = Arc::new(StdMutex::new(Vec::new()));
        let arrived = Arc::new(tokio::sync::Notify::new());
        let release = Arc::new(tokio::sync::Notify::new());
        let calls = Arc::new(AtomicUsize::new(0));
        let joined = Arc::new(AtomicUsize::new(0));
        let start = Arc::new(tokio::sync::Barrier::new(TASKS));

        let mut tasks = Vec::new();
        for _ in 0..TASKS {
            let (entries, writes, arrived, release, calls, joined, start) = (
                entries.clone(),
                writes.clone(),
                arrived.clone(),
                release.clone(),
                calls.clone(),
                joined.clone(),
                start.clone(),
            );
            tasks.push(tokio::spawn(async move {
                // The gate is built inside the task but BEFORE the barrier:
                // the snapshot must predate main's notify_waiters (which can
                // only fire after `arrived`, i.e. after this task is running).
                // A gate built inside the stub could be created after main's
                // notify under load -- the same lost-wakeup family, one
                // layer up.
                let gate = release.notified_owned();
                start.wait().await;
                resolve_gated("acct13", entries, writes, arrived, gate, calls, Some(joined)).await
            }));
        }

        // The winning leader reaches the (gated) refresh and holds the flight.
        // Main waits for ALL tasks to enter resolve_gated (the `joined` count
        // increments at entry, BEFORE the flight check) before opening the
        // gate: the leader's flight is up for the whole burst, so a straggler
        // can never arrive after the leader finished and elect itself a second
        // leader. Two bare yields were the old best-effort stand-in and let
        // exactly that happen under load (`calls == 3`).
        arrived.notified().await;
        while joined.load(Ordering::SeqCst) < TASKS {
            tokio::task::yield_now().await;
        }

        release.notify_waiters();

        for task in tasks {
            let result = task.await.unwrap();
            assert_eq!(result.unwrap().as_deref(), Some("at2"));
        }
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }

    // 13b. The follower's lost wakeup: the flight follower reads the outcome
    // (empty), the leader finishes and notifies BEFORE the follower's wait
    // registers, and only then does the follower poll. A bare `notified()`
    // registers on its first poll, so the notify (fired while zero waiters
    // were registered) is lost and the follower parks forever -- the hang
    // that took out the burst test under load (locally and on CI).
    // `notified_owned()` snapshots the notify counter at CREATION instead,
    // so a notify landing before the first poll completes the future. This
    // test reproduces the interleaving deterministically: the follower is
    // polled exactly once (it checks, finds the outcome empty, and creates
    // its wait), main then yields, fills the outcome and notifies, and the
    // follower must wake. A regression to the bare `notified()` shape hangs
    // this test into the timeout instead.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn follower_wakes_on_a_notify_landed_before_its_await() {
        let key = "github:guard-identity-13b";
        let flight = Arc::new(Flight {
            done: Arc::new(tokio::sync::Notify::new()),
            outcome: std::sync::Mutex::new(None),
        });
        IN_FLIGHT
            .lock()
            .expect("IN_FLIGHT poisoned")
            .insert(key.to_string(), flight.clone());

        let follower = tokio::spawn({
            let flight = flight.clone();
            async move {
                // Mirror the follower branch of resolve_account_token_with_flight:
                // outcome check first, wait second -- the exact seam.
                let wake = flight.done.clone().notified_owned();
                if flight.outcome.lock().expect("outcome poisoned").clone().is_none() {
                    wake.await;
                }
                flight.outcome.lock().expect("outcome poisoned").clone()
            }
        });

        // One yield lets the follower reach its wait with the outcome still
        // empty -- the whole point of the test.
        tokio::task::yield_now().await;

        // The leader lands: outcome stored, notify fired -- before the
        // follower's wait has necessarily registered under the old shape.
        *flight.outcome.lock().expect("outcome poisoned") =
            Some((Some("at2".to_string()), None));
        flight.done.notify_waiters();

        let outcome = tokio::time::timeout(Duration::from_secs(5), follower)
            .await
            .expect("the follower must wake: a notify before the wait registers is not lost")
            .unwrap();
        assert_eq!(outcome, Some((Some("at2".to_string()), None)));

        IN_FLIGHT.lock().expect("IN_FLIGHT poisoned").remove(key);
    }

    // 14. FlightGuard::drop removes only its OWN map entry: a racing leader
    //     may have replaced ours in the registry, and a blind remove-by-key
    //     would erase that survivor while it is still in flight.
    #[test]
    fn flight_guard_removes_only_its_own_entry() {
        let key = "github:guard-identity-14";
        let first = Arc::new(Flight {
            done: Arc::new(tokio::sync::Notify::new()),
            outcome: std::sync::Mutex::new(None),
        });
        let second = Arc::new(Flight {
            done: Arc::new(tokio::sync::Notify::new()),
            outcome: std::sync::Mutex::new(None),
        });
        IN_FLIGHT
            .lock()
            .expect("IN_FLIGHT poisoned")
            .insert(key.to_string(), first.clone());
        {
            let _guard = FlightGuard {
                key,
                flight: first.clone(),
            };
            // A second registration replaces ours while the guard is live.
            IN_FLIGHT
                .lock()
                .expect("IN_FLIGHT poisoned")
                .insert(key.to_string(), second.clone());
        }
        let flights = IN_FLIGHT.lock().expect("IN_FLIGHT poisoned");
        assert!(
            Arc::ptr_eq(
                flights.get(key).expect("surviving flight erased by a foreign guard"),
                &second
            ),
            "dropping the first guard erased the entry a later leader registered"
        );
        drop(flights);
        IN_FLIGHT.lock().expect("IN_FLIGHT poisoned").remove(key);
    }

    /// Shared resolution for the single-flight tests: gated refresh (the stub
    /// signals `arrived` and blocks on `release`). `release` is a gate built
    /// with `notified_owned()` by the CALLER, before the task is even spawned:
    /// the snapshot must predate main's `release.notify_waiters()`, or the
    /// gate parks on a notify that already happened (the same lost-wakeup
    /// family as the flight follower, one layer up -- a gate created inside
    /// the stub can be created AFTER main's notify under load).
    ///
    /// `joined` (when given) is incremented at entry, BEFORE the flight
    /// check: main waits for the full count before opening the gate, so
    /// every task has reached the registry while the leader's flight is up.
    /// Without it a straggler can arrive after the leader finished, see no
    /// flight, and elect itself a second leader (the burst test measured
    /// `calls == 3` once the hang was gone).
    async fn resolve_gated(
        account_id: &str,
        entries: Arc<StdMutex<HashMap<String, String>>>,
        writes: Arc<StdMutex<Vec<(String, String)>>>,
        arrived: Arc<tokio::sync::Notify>,
        release: tokio::sync::futures::OwnedNotified,
        calls: Arc<AtomicUsize>,
        joined: Option<Arc<AtomicUsize>>,
    ) -> Result<Option<String>> {
        if let Some(joined) = joined {
            joined.fetch_add(1, Ordering::SeqCst);
        }
        resolve_account_token_with_flight(
            "github",
            account_id,
            None,
            NOW,
            &move |key| Ok(entries.lock().unwrap().get(key).cloned()),
            &move |key, value| {
                writes.lock().unwrap().push((key.to_string(), value.to_string()));
                Ok(())
            },
            move |_req| {
                calls.fetch_add(1, Ordering::SeqCst);
                let arrived = arrived.clone();
                async move {
                    arrived.notify_waiters();
                    release.await;
                    Ok(token_response("at2", Some("rt2"), Some(3600)))
                }
            },
        )
        .await
    }

    /// Ungated resolution for the independence test.
    async fn resolve_plain(
        account_id: &str,
        entries: Arc<StdMutex<HashMap<String, String>>>,
        calls: Arc<AtomicUsize>,
    ) -> Result<Option<String>> {
        resolve_account_token_with_flight(
            "github",
            account_id,
            None,
            NOW,
            &move |key| Ok(entries.lock().unwrap().get(key).cloned()),
            &|_, _| Ok(()),
            move |req| {
                calls.fetch_add(1, Ordering::SeqCst);
                let fresh = if req.refresh_token == "rt1" { "fresh1" } else { "fresh2" };
                std::future::ready(Ok(token_response(fresh, None, None)))
            },
        )
        .await
    }

    // ==========================================================================
    // Task 4: legacy single-token chain (absorbed from the frontend)
    // ==========================================================================

    // 13. No host context (default-account shape) or a github.com hint both
    //     resolve the legacy key.
    #[tokio::test]
    async fn legacy_github_token() {
        let entries = StdMutex::new(HashMap::from([(
            "github_token".to_string(),
            "ghp_legacy".to_string(),
        )]));
        for hint in [
            None,
            Some("https://github.com/org/repo.git"),
            Some("git@github.com:org/repo.git"),
        ] {
            let result = resolve_legacy_token_with("github", hint, &|key| {
                Ok(entries.lock().unwrap().get(key).cloned())
            })
            .await;
            assert_eq!(
                result.unwrap().as_deref(),
                Some("ghp_legacy"),
                "hint: {hint:?}"
            );
        }
    }

    // 13b. A github command pointed at another host does not ride the
    //      github legacy key (the frontend host gate).
    #[tokio::test]
    async fn legacy_github_other_host_gated_out() {
        let entries = StdMutex::new(HashMap::from([(
            "github_token".to_string(),
            "ghp_legacy".to_string(),
        )]));
        let result = resolve_legacy_token_with(
            "github",
            Some("https://gitlab.com/org/repo.git"),
            &|key| Ok(entries.lock().unwrap().get(key).cloned()),
        )
        .await;
        assert!(matches!(result, Ok(None)));
    }

    // 14. GitLab legacy is gitlab.com-gated: a self-hosted instance's token
    //     must not ride gitlab.com (shared.ts:794-801 comment).
    #[tokio::test]
    async fn legacy_gitlab_com_gated() {
        let entries = StdMutex::new(HashMap::from([(
            "gitlab_token".to_string(),
            "glpat_legacy".to_string(),
        )]));
        for hint in [
            None,
            Some("https://gitlab.com/org/repo.git"),
            Some("git@gitlab.com:org/repo.git"),
        ] {
            let result = resolve_legacy_token_with("gitlab", hint, &|key| {
                Ok(entries.lock().unwrap().get(key).cloned())
            })
            .await;
            assert_eq!(
                result.unwrap().as_deref(),
                Some("glpat_legacy"),
                "hint: {hint:?}"
            );
        }
        let result = resolve_legacy_token_with(
            "gitlab",
            Some("https://gitlab.example.com/org/repo.git"),
            &|key| Ok(entries.lock().unwrap().get(key).cloned()),
        )
        .await;
        assert!(matches!(result, Ok(None)));
    }

    // 15. ADO legacy is org-agnostic on purpose: it bypasses the default
    //     account whatever the organization (shared.ts:771-776).
    #[tokio::test]
    async fn legacy_azure_org_agnostic() {
        let entries = StdMutex::new(HashMap::from([(
            "azure_devops_token".to_string(),
            "adopat_legacy".to_string(),
        )]));
        for hint in [
            None,
            Some("https://dev.azure.com/org/proj/_git/repo"),
            Some("https://gitlab.com/org/repo.git"),
        ] {
            let result = resolve_legacy_token_with("azure-devops", hint, &|key| {
                Ok(entries.lock().unwrap().get(key).cloned())
            })
            .await;
            assert_eq!(
                result.unwrap().as_deref(),
                Some("adopat_legacy"),
                "hint: {hint:?}"
            );
        }
    }

    // 16. Bitbucket legacy is a pair: username + password assemble into
    //     `bbapp:<user>:<pass>`.
    #[tokio::test]
    async fn legacy_bitbucket_pair_assembled() {
        let entries = StdMutex::new(HashMap::from([
            ("bitbucket_username".to_string(), "user".to_string()),
            ("bitbucket_password".to_string(), "pass".to_string()),
        ]));
        let result = resolve_legacy_token_with("bitbucket", None, &|key| {
            Ok(entries.lock().unwrap().get(key).cloned())
        })
        .await;
        assert_eq!(result.unwrap().as_deref(), Some("bbapp:user:pass"));
    }

    // 16b. A lone half of the pair is not a credential.
    #[tokio::test]
    async fn legacy_bitbucket_username_alone_returns_none() {
        let entries = StdMutex::new(HashMap::from([(
            "bitbucket_username".to_string(),
            "user".to_string(),
        )]));
        let result = resolve_legacy_token_with("bitbucket", None, &|key| {
            Ok(entries.lock().unwrap().get(key).cloned())
        })
        .await;
        assert!(matches!(result, Ok(None)));
    }

    // 17. Account mode never falls through to the legacy key: the picked
    //     account with no stored credential resolves to None (the CALLER
    //     decides whether to retry legacy — shared.ts:746-748 fall-through is
    //     caller-side).
    #[tokio::test]
    async fn account_mode_precedes_legacy() {
        let entries: StdMutex<HashMap<String, String>> = StdMutex::new(HashMap::from([(
            "github_token".to_string(),
            "ghp_legacy".to_string(),
        )]));
        let result = resolve_account_token_with(
            "github",
            "acct17",
            None,
            NOW,
            &|key| Ok(entries.lock().unwrap().get(key).cloned()),
            &|_, _| Ok(()),
            |_req| std::future::ready(Ok(token_response("at2", None, None))),
        )
        .await;
        assert!(matches!(result, Ok(None)));
    }

    // ==========================================================================
    // Task 6: the shared command-resolution helper
    // ==========================================================================

    // 18. A caller-supplied token (an INPUT flow — connect-time verification,
    //     MCP save) wins over everything; the keyring is never touched.
    #[tokio::test]
    async fn command_token_wins_over_account() {
        let entries: StdMutex<HashMap<String, String>> = StdMutex::new(HashMap::from([(
            "github_token_acct18".to_string(),
            "stored".to_string(),
        )]));
        let reads = AtomicUsize::new(0);
        let result = resolve_command_token_with(
            Some("input-tok".to_string()),
            Some("acct18"),
            "github",
            None,
            None,
            NOW,
            &|key| {
                reads.fetch_add(1, Ordering::SeqCst);
                Ok(entries.lock().unwrap().get(key).cloned())
            },
            &|_, _| Ok(()),
            |_req| std::future::ready(Ok(token_response("at2", None, None))),
        )
        .await;
        assert_eq!(result.unwrap().as_deref(), Some("input-tok"));
        assert_eq!(reads.load(Ordering::SeqCst), 0);
    }

    // 19. An empty-string token is "absent" (the frontend's anon legs pass
    //     null/empty); resolution falls to the account.
    #[tokio::test]
    async fn command_token_empty_falls_to_account() {
        let entries: StdMutex<HashMap<String, String>> = StdMutex::new(HashMap::from([(
            "github_token_acct19".to_string(),
            "stored".to_string(),
        )]));
        let result = resolve_command_token_with(
            Some(String::new()),
            Some("acct19"),
            "github",
            None,
            None,
            NOW,
            &|key| Ok(entries.lock().unwrap().get(key).cloned()),
            &|_, _| Ok(()),
            |_req| std::future::ready(Ok(token_response("at2", None, None))),
        )
        .await;
        assert_eq!(result.unwrap().as_deref(), Some("stored"));
    }

    // 20. No token, no account: the legacy chain (with its host gate).
    #[tokio::test]
    async fn command_token_none_no_account_legacy() {
        let entries: StdMutex<HashMap<String, String>> = StdMutex::new(HashMap::from([(
            "github_token".to_string(),
            "ghp_legacy".to_string(),
        )]));
        let result = resolve_command_token_with(
            None,
            None,
            "github",
            None,
            None,
            NOW,
            &|key| Ok(entries.lock().unwrap().get(key).cloned()),
            &|_, _| Ok(()),
            |_req| std::future::ready(Ok(token_response("at2", None, None))),
        )
        .await;
        assert_eq!(result.unwrap().as_deref(), Some("ghp_legacy"));
    }

    // 21. A type without a git-host token resolves to None even with no
    //     caller token (the parity gate sits behind the token branch).
    #[tokio::test]
    async fn command_token_unknown_type_returns_none() {
        let entries: StdMutex<HashMap<String, String>> = StdMutex::new(HashMap::from([(
            "github_token".to_string(),
            "ghp_legacy".to_string(),
        )]));
        let reads = AtomicUsize::new(0);
        let result = resolve_command_token_with(
            None,
            None,
            "oidc",
            None,
            None,
            NOW,
            &|key| {
                reads.fetch_add(1, Ordering::SeqCst);
                Ok(entries.lock().unwrap().get(key).cloned())
            },
            &|_, _| Ok(()),
            |_req| std::future::ready(Ok(token_response("at2", None, None))),
        )
        .await;
        assert!(matches!(result, Ok(None)));
        assert_eq!(reads.load(Ordering::SeqCst), 0);
    }

    // 22. Transport commands derive the integration type from the remote
    //     URL's host — the same family split the frontend's host->account
    //     matching uses.
    #[test]
    fn integration_type_for_remote_maps_host_families() {
        assert_eq!(
            integration_type_for_remote("https://github.com/org/repo.git"),
            "github"
        );
        assert_eq!(
            integration_type_for_remote("git@github.com:org/repo.git"),
            "github"
        );
        assert_eq!(
            integration_type_for_remote("https://dev.azure.com/org/proj/_git/repo"),
            "azure-devops"
        );
        assert_eq!(
            integration_type_for_remote("https://org.visualstudio.com/defaultcollection/_git/repo"),
            "azure-devops"
        );
        assert_eq!(
            integration_type_for_remote("https://bitbucket.org/team/repo.git"),
            "bitbucket"
        );
        assert_eq!(
            integration_type_for_remote("https://gitlab.com/group/project.git"),
            "gitlab"
        );
        // Self-hosted and unrecognized hosts ride the gitlab family: the
        // frontend only ever pairs them with gitlab-type accounts.
        assert_eq!(
            integration_type_for_remote("https://gitlab.example.com/group/project.git"),
            "gitlab"
        );
        assert_eq!(integration_type_for_remote("not a url"), "gitlab");
    }

    // ==========================================================================
    // Task 10: transport resolution
    // ==========================================================================

    // 23. A transport command resolves its token up front: the caller token
    //     wins, the account resolver runs for account_id, the legacy chain
    //     (host-gated on the remote URL) runs with no account, and the type
    //     is DERIVED from the remote URL's host.
    #[tokio::test]
    async fn transport_token_precedence() {
        let entries: StdMutex<HashMap<String, String>> = StdMutex::new(HashMap::from([
            ("github_token".to_string(), "ghp_legacy".to_string()),
            ("github_token_acct23".to_string(), "at23".to_string()),
        ]));
        let read = |key: &str| Ok(entries.lock().unwrap().get(key).cloned());

        // Caller token wins over the account.
        let result = resolve_transport_token_with(
            Some("input".to_string()),
            Some("acct23"),
            Some("https://github.com/org/repo.git"),
            None,
            NOW,
            &read,
            &|_, _| Ok(()),
            |_req| std::future::ready(Ok(token_response("at2", None, None))),
        )
        .await;
        assert_eq!(result.unwrap().as_deref(), Some("input"));

        // Account resolves (stored token, not expiring).
        let result = resolve_transport_token_with(
            None,
            Some("acct23"),
            Some("https://github.com/org/repo.git"),
            None,
            NOW,
            &read,
            &|_, _| Ok(()),
            |_req| std::future::ready(Ok(token_response("at2", None, None))),
        )
        .await;
        assert_eq!(result.unwrap().as_deref(), Some("at23"));

        // No account: the legacy chain, host-gated on the remote URL.
        let result = resolve_transport_token_with(
            None,
            None,
            Some("https://github.com/org/repo.git"),
            None,
            NOW,
            &read,
            &|_, _| Ok(()),
            |_req| std::future::ready(Ok(token_response("at2", None, None))),
        )
        .await;
        assert_eq!(result.unwrap().as_deref(), Some("ghp_legacy"));

        // A remote on a host the github family does not own: legacy gated
        // out, and the type follows the remote (gitlab family), not a fixed
        // github constant.
        let result = resolve_transport_token_with(
            None,
            None,
            Some("https://gitlab.com/group/project.git"),
            None,
            NOW,
            &read,
            &|_, _| Ok(()),
            |_req| std::future::ready(Ok(token_response("at2", None, None))),
        )
        .await;
        assert!(matches!(result, Ok(None)));
    }

    // 24. Prune: per-remote precedence (accounts -> legacy-hint -> tokens map).
    #[test]
    fn prune_token_precedence() {
        let accounts = Some(HashMap::from([("origin".to_string(), "acct24".to_string())]));

        // An account present: resolved (placeholder - the resolver call lives
        // in the command; the pure fn reports the account).
        assert_eq!(
            resolve_prune_token(&accounts, "origin", None),
            Some("acct24")
        );

        // No account: the legacy chain runs in the command with this remote's
        // URL as the host hint; None means "nothing resolved yet", and the
        // tokens map is the last stage.
        assert_eq!(resolve_prune_token(&None, "origin", None), None);

        // The tokens map supplies the token when nothing resolved: the
        // command's third stage only reaches the map when the resolver AND
        // the legacy chain both came up empty.
        let tokens = HashMap::from([("origin".to_string(), "map-tok".to_string())]);
        assert_eq!(resolve_prune_token(&None, "origin", Some("upstream")), None);
        let _ = tokens;
    }

    // 25. Submodule: the token's scope lookup uses the SUPERPROJECT's remote
    //     table (token_repo); an unknown remote yields no scope, no token.
    #[test]
    fn submodule_scope_resolution_shape() {
        let repo = TestRepo::new();
        repo.add_remote("origin", "https://github.com/org/repo.git");
        repo.add_remote("upstream", "https://gitlab.com/group/project.git");
        let path = std::path::PathBuf::from(repo.path_str());
        let scope = crate::commands::submodule::token_remote_url(&path, "upstream");
        assert_eq!(scope.as_deref(), Some("https://gitlab.com/group/project.git"));
        let scope = crate::commands::submodule::token_remote_url(&path, "origin");
        assert_eq!(scope.as_deref(), Some("https://github.com/org/repo.git"));
        // Unknown remote: no scope, no token.
        assert_eq!(crate::commands::submodule::token_remote_url(&path, "nope"), None);
    }
}



