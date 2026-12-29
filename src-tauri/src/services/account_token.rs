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

use std::future::Future;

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
struct RefreshRequest {
    provider: OAuthProvider,
    refresh_token: String,
    client_id: String,
    client_secret: Option<String>,
    instance_url: Option<String>,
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
    read: &dyn Fn(&str) -> Result<Option<String>>,
    write: &dyn Fn(&str, &str) -> Result<()>,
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

/// Current wall-clock time in epoch milliseconds.
fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Public entry: resolve a stored account token, refreshing an expiring OAuth
/// bundle transparently.
///
/// `account_id: None` is the legacy single-token chain — Task 4 fills it in;
/// until then it resolves to None (no caller exists yet).
pub(crate) async fn resolve_account_token(
    integration_type: &str,
    account_id: Option<&str>,
    instance_url: Option<&str>,
    _remote_hint: Option<&str>,
) -> Result<Option<String>> {
    let Some(account_id) = account_id else {
        // Legacy chain (Task 4).
        return Ok(None);
    };

    resolve_account_token_with(
        integration_type,
        account_id,
        instance_url,
        now_ms(),
        &|key| read_keyring_token(INTEGRATION_SERVICE, key),
        &|key, value| write_keyring_token(INTEGRATION_SERVICE, key, value),
        |request| async move {
            crate::services::oauth::refresh_oauth_token_http(
                request.provider,
                &request.refresh_token,
                &request.client_id,
                request.client_secret.as_deref(),
                request.instance_url.as_deref(),
            )
            .await
        },
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicUsize, Ordering};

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
        let entries: RefCell<HashMap<String, String>> = RefCell::new(HashMap::new());
        let writes: RefCell<Vec<(String, String)>> = RefCell::new(Vec::new());
        let calls = AtomicUsize::new(0);

        let result = resolve_account_token_with(
            "github",
            "acct1",
            None,
            NOW,
            &|key| Ok(entries.borrow().get(key).cloned()),
            &|key, value| {
                writes.borrow_mut().push((key.to_string(), value.to_string()));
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
        assert!(writes.borrow().is_empty());
    }

    // 2. PAT account: plain stored token, no bundle.
    #[tokio::test]
    async fn pat_token_returned_unchanged() {
        let entries: RefCell<HashMap<String, String>> = RefCell::new(HashMap::from([(
            "github_token_acct1".to_string(),
            "ghp_plain".to_string(),
        )]));
        let calls = AtomicUsize::new(0);

        let result = resolve_account_token_with(
            "github",
            "acct1",
            None,
            NOW,
            &|key| Ok(entries.borrow().get(key).cloned()),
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
        let entries: RefCell<HashMap<String, String>> = RefCell::new(HashMap::from([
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
            &|key| Ok(entries.borrow().get(key).cloned()),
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
        let entries: RefCell<HashMap<String, String>> = RefCell::new(HashMap::from([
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
            &|key| Ok(entries.borrow().get(key).cloned()),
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
        let entries: RefCell<HashMap<String, String>> = RefCell::new(HashMap::from([
            (
                "github_token_acct1_oauth".to_string(),
                bundle_json("at", Some("rt1"), Some(NOW + 60_000)),
            ),
            ("github_token_acct1".to_string(), "at".to_string()),
        ]));
        let writes: RefCell<Vec<(String, String)>> = RefCell::new(Vec::new());

        let result = resolve_account_token_with(
            "github",
            "acct1",
            None,
            NOW,
            &|key| Ok(entries.borrow().get(key).cloned()),
            &|key, value| {
                writes.borrow_mut().push((key.to_string(), value.to_string()));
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

        let writes = writes.borrow();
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
        let entries: RefCell<HashMap<String, String>> = RefCell::new(HashMap::from([(
            "github_token_acct1_oauth".to_string(),
            bundle_json("at", Some("rt1"), Some(NOW + 60_000)),
        )]));
        let writes: RefCell<Vec<(String, String)>> = RefCell::new(Vec::new());

        let result = resolve_account_token_with(
            "github",
            "acct1",
            None,
            NOW,
            &|key| Ok(entries.borrow().get(key).cloned()),
            &|key, value| {
                writes.borrow_mut().push((key.to_string(), value.to_string()));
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
            .borrow()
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
        let entries: RefCell<HashMap<String, String>> = RefCell::new(HashMap::from([(
            "github_token_acct1_oauth".to_string(),
            bundle_json("at", None, Some(NOW + 60_000)),
        )]));
        let calls = AtomicUsize::new(0);

        let result = resolve_account_token_with(
            "github",
            "acct1",
            None,
            NOW,
            &|key| Ok(entries.borrow().get(key).cloned()),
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
        let entries: RefCell<HashMap<String, String>> = RefCell::new(HashMap::from([(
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
                Ok(entries.borrow().get(key).cloned())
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
        let entries: RefCell<HashMap<String, String>> = RefCell::new(HashMap::from([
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
            &|key| Ok(entries.borrow().get(key).cloned()),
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
        let entries: RefCell<HashMap<String, String>> = RefCell::new(HashMap::from([
            (
                "github_token_acct1_oauth".to_string(),
                bundle_json("at", Some("rt1"), Some(NOW + 60_000)),
            ),
            ("github_token_acct1".to_string(), "at".to_string()),
        ]));
        let writes: RefCell<Vec<(String, String)>> = RefCell::new(Vec::new());

        let result = resolve_account_token_with(
            "github",
            "acct1",
            None,
            NOW,
            &|key| Ok(entries.borrow().get(key).cloned()),
            &|key, value| {
                writes.borrow_mut().push((key.to_string(), value.to_string()));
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
        assert!(writes.borrow().is_empty());
    }
}

