//! OAuth service for provider authentication
//!
//! This module provides OAuth 2.0 authentication with PKCE support
//! for GitHub, GitLab, Azure DevOps, and Bitbucket.

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use rand::distr::{Alphanumeric, SampleString};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// PKCE challenge for OAuth 2.0 authorization
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PKCEChallenge {
    /// The code verifier (random string, stored client-side)
    pub verifier: String,
    /// The code challenge (SHA256 hash of verifier, sent to auth server)
    pub challenge: String,
}

impl PKCEChallenge {
    /// Generate a new PKCE challenge
    pub fn new() -> Self {
        // Generate a random 43-128 character verifier (RFC 7636)
        let verifier = Alphanumeric.sample_string(&mut rand::rng(), 64);

        // Generate challenge as base64url(SHA256(verifier))
        let mut hasher = Sha256::new();
        hasher.update(verifier.as_bytes());
        let challenge = URL_SAFE_NO_PAD.encode(hasher.finalize());

        Self {
            verifier,
            challenge,
        }
    }
}

impl Default for PKCEChallenge {
    fn default() -> Self {
        Self::new()
    }
}

/// OAuth provider types
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum OAuthProvider {
    GitHub,
    GitLab,
    Azure,
    Bitbucket,
    Oidc,
}

impl std::fmt::Display for OAuthProvider {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            OAuthProvider::GitHub => write!(f, "github"),
            OAuthProvider::GitLab => write!(f, "gitlab"),
            OAuthProvider::Azure => write!(f, "azure"),
            OAuthProvider::Bitbucket => write!(f, "bitbucket"),
            OAuthProvider::Oidc => write!(f, "oidc"),
        }
    }
}

impl std::str::FromStr for OAuthProvider {
    type Err = String;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.to_lowercase().as_str() {
            "github" => Ok(OAuthProvider::GitHub),
            "gitlab" => Ok(OAuthProvider::GitLab),
            "azure" => Ok(OAuthProvider::Azure),
            "bitbucket" => Ok(OAuthProvider::Bitbucket),
            "oidc" => Ok(OAuthProvider::Oidc),
            _ => Err(format!("Unknown OAuth provider: {}", s)),
        }
    }
}

/// OAuth provider configuration
#[derive(Debug, Clone)]
pub struct OAuthConfig {
    /// OAuth client ID
    pub client_id: String,
    /// Authorization endpoint URL
    pub authorize_url: String,
    /// Token endpoint URL
    pub token_url: String,
    /// Required scopes
    pub scopes: Vec<String>,
    /// Redirect URI for this provider
    pub redirect_uri: String,
}

impl OAuthConfig {
    /// Get GitHub OAuth configuration
    pub fn github(client_id: &str, redirect_port: u16) -> Self {
        Self {
            client_id: client_id.to_string(),
            authorize_url: "https://github.com/login/oauth/authorize".to_string(),
            token_url: "https://github.com/login/oauth/access_token".to_string(),
            scopes: vec!["repo".to_string(), "read:user".to_string()],
            redirect_uri: format!("http://127.0.0.1:{}/callback", redirect_port),
        }
    }

    /// Get GitLab OAuth configuration
    pub fn gitlab(client_id: &str, instance_url: Option<&str>, redirect_port: u16) -> Self {
        let base_url = instance_url.unwrap_or("https://gitlab.com");
        Self {
            client_id: client_id.to_string(),
            authorize_url: format!("{}/oauth/authorize", base_url),
            token_url: format!("{}/oauth/token", base_url),
            scopes: vec!["api".to_string(), "read_user".to_string()],
            redirect_uri: format!("http://127.0.0.1:{}/callback", redirect_port),
        }
    }

    /// Get Azure DevOps (Microsoft Entra ID) OAuth configuration for the interactive
    /// authorization-code + loopback flow, using Microsoft's Visual Studio first-party
    /// public client (pre-authorized for Azure DevOps — no admin consent, no app
    /// registration; the same client Git Credential Manager uses).
    ///
    /// The redirect is `http://localhost:{port}/` at the ROOT path — that VS client
    /// registers bare `http://localhost`, and Entra matches the path (so `/callback`
    /// would NOT match) while ignoring the port for `localhost`. Host must be
    /// `localhost` (not `127.0.0.1`): Entra only ignores the port for `localhost`, and
    /// that is what VS registered. The loopback server binds `127.0.0.1` and,
    /// best-effort, `[::1]` (see `LoopbackServer::try_bind_ipv6_loopback`), since
    /// `localhost` can resolve to either family. `tenant_id` (passed as instance_url)
    /// defaults to `organizations` (work/school accounts; personal MSAs are rejected
    /// by this client).
    pub fn azure(client_id: &str, tenant_id: Option<&str>, redirect_port: u16) -> Self {
        let tenant = tenant_id.unwrap_or("organizations");
        Self {
            client_id: client_id.to_string(),
            authorize_url: format!(
                "https://login.microsoftonline.com/{}/oauth2/v2.0/authorize",
                tenant
            ),
            token_url: format!(
                "https://login.microsoftonline.com/{}/oauth2/v2.0/token",
                tenant
            ),
            scopes: vec![
                "499b84ac-1321-427f-aa17-267ca6975798/user_impersonation".to_string(),
                "offline_access".to_string(),
                "openid".to_string(),
                "profile".to_string(),
            ],
            redirect_uri: format!("http://localhost:{}/", redirect_port),
        }
    }

    /// Get Bitbucket OAuth configuration
    /// Bitbucket requires http/https redirect URIs, so we use the loopback server
    pub fn bitbucket(client_id: &str, redirect_port: u16) -> Self {
        Self {
            client_id: client_id.to_string(),
            authorize_url: "https://bitbucket.org/site/oauth2/authorize".to_string(),
            token_url: "https://bitbucket.org/site/oauth2/access_token".to_string(),
            scopes: vec![
                "repository".to_string(),
                "pullrequest".to_string(),
                "account".to_string(),
            ],
            redirect_uri: format!("http://127.0.0.1:{}/callback", redirect_port),
        }
    }

    /// Get OIDC provider configuration from discovery or direct endpoints
    pub fn oidc(
        client_id: &str,
        authorize_url: &str,
        token_url: &str,
        scopes: Vec<String>,
        redirect_port: u16,
    ) -> Self {
        Self {
            client_id: client_id.to_string(),
            authorize_url: authorize_url.to_string(),
            token_url: token_url.to_string(),
            scopes,
            redirect_uri: format!("http://127.0.0.1:{}/callback", redirect_port),
        }
    }

    /// Build the authorization URL with PKCE challenge.
    ///
    /// The browser is pointed at `authorize_url` verbatim, so this is its
    /// choke point: parse it, require an http(s) scheme (fork ruling —
    /// intranet GitLab instances without TLS stay valid; `file:`,
    /// `javascript:`, `data:` and friends are refused), and reject userinfo,
    /// query, and fragment (they would hide the real host or corrupt the
    /// parameter format appended below). Built-in providers are hardcoded
    /// https, so this is defense in depth for them and the real guard for the
    /// OIDC path, where the URL comes from a discovery document.
    pub fn build_authorize_url(
        &self,
        pkce: &PKCEChallenge,
        state: &str,
    ) -> Result<String, crate::error::GitCraftError> {
        let parsed = url::Url::parse(&self.authorize_url).map_err(|e| {
            crate::error::GitCraftError::OAuth(format!(
                "Invalid authorize URL `{}`: {}",
                self.authorize_url, e
            ))
        })?;
        match parsed.scheme() {
            "http" | "https" => {}
            other => {
                return Err(crate::error::GitCraftError::OAuth(format!(
                    "Authorize URL scheme `{other}` is not allowed (http/https only)"
                )))
            }
        }
        if !parsed.username().is_empty() || parsed.password().is_some() {
            return Err(crate::error::GitCraftError::OAuth(
                "Authorize URL must not contain userinfo".to_string(),
            ));
        }
        if parsed.query().is_some() || parsed.fragment().is_some() {
            return Err(crate::error::GitCraftError::OAuth(
                "Authorize URL must not contain a query string or fragment".to_string(),
            ));
        }

        let scopes = self.scopes.join(" ");
        Ok(format!(
            "{}?client_id={}&redirect_uri={}&response_type=code&scope={}&state={}&code_challenge={}&code_challenge_method=S256",
            self.authorize_url,
            urlencoding::encode(&self.client_id),
            urlencoding::encode(&self.redirect_uri),
            urlencoding::encode(&scopes),
            urlencoding::encode(state),
            urlencoding::encode(&pkce.challenge)
        ))
    }
}

/// OAuth token response from provider
/// Note: Uses aliases to accept snake_case from providers but serialize to camelCase for frontend
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuthTokenResponse {
    #[serde(alias = "access_token")]
    pub access_token: String,
    #[serde(default, alias = "refresh_token")]
    pub refresh_token: Option<String>,
    #[serde(default, alias = "expires_in")]
    pub expires_in: Option<u64>,
    #[serde(default, alias = "token_type")]
    pub token_type: Option<String>,
    #[serde(default)]
    pub scope: Option<String>,
    #[serde(default, alias = "id_token")]
    pub id_token: Option<String>,
}

/// Build the Azure (Entra ID) token endpoint for a given tenant. Defaults to
/// `organizations` so the code is redeemed at the SAME authority segment the
/// authorize URL was built with (see `OAuthConfig::azure`) — redeeming under a
/// different segment (e.g. `common`) can be rejected by Entra.
pub(crate) fn azure_token_url(instance_url: Option<&str>) -> String {
    let tenant = instance_url.unwrap_or("organizations");
    format!(
        "https://login.microsoftonline.com/{}/oauth2/v2.0/token",
        tenant
    )
}

/// Build the form body for a `refresh_token` grant. Bitbucket (and GitHub)
/// authenticate the refresh with the client secret, exactly as they do the code
/// exchange; public PKCE clients (GitLab, Entra) send only the client id.
fn refresh_token_params<'a>(
    refresh_token: &'a str,
    client_id: &'a str,
    client_secret: Option<&'a str>,
) -> Vec<(&'static str, &'a str)> {
    let mut params = vec![
        ("grant_type", "refresh_token"),
        ("refresh_token", refresh_token),
        ("client_id", client_id),
    ];
    if let Some(secret) = client_secret {
        params.push(("client_secret", secret));
    }
    params
}

/// Refresh an OAuth access token over HTTP.
///
/// Extracted from the `oauth_refresh_token` command so the account-token
/// resolver can refresh without an IPC round trip. Behavior is identical to
/// the original: same token-URL mapping, network gate, redirect refusal, and
/// 4xx body discard.
pub(crate) async fn refresh_oauth_token_http(
    provider: OAuthProvider,
    refresh_token: &str,
    client_id: &str,
    client_secret: Option<&str>,
    instance_url: Option<&str>,
) -> crate::error::Result<OAuthTokenResponse> {
    // Build token URL based on provider
    let token_url = match provider {
        OAuthProvider::GitHub => "https://github.com/login/oauth/access_token".to_string(),
        OAuthProvider::GitLab => {
            let base = instance_url.unwrap_or("https://gitlab.com");
            format!("{}/oauth/token", base)
        }
        OAuthProvider::Azure => azure_token_url(instance_url),
        OAuthProvider::Bitbucket => "https://bitbucket.org/site/oauth2/access_token".to_string(),
        OAuthProvider::Oidc => {
            let issuer = instance_url.ok_or_else(|| {
                crate::error::GitCraftError::OAuth("OIDC requires issuer URL".to_string())
            })?;
            let discovery = discover_oidc_config(issuer)
                .await
                .map_err(crate::error::GitCraftError::OAuth)?;
            discovery.token_endpoint
        }
    };

    // Build request body
    let params = refresh_token_params(refresh_token, client_id, client_secret);

    // Make token request
    // Offline mode / remote allowlist. An OAuth exchange is an outbound
    // request like any other.
    crate::services::security::guard_url(&token_url)?;
    let client = crate::services::provider_http::build_plain_http_client();
    let response = client
        .post(&token_url)
        .header("Accept", "application/json")
        .form(&params)
        .send()
        .await
        .map_err(|e| {
            crate::error::GitCraftError::OAuth(format!("Refresh request failed: {}", e))
        })?;

    // A redirect is not a valid refresh response, and a 3xx body may echo the
    // submitted refresh_token. Refuse before reading anything.
    if response.status().is_redirection() {
        return Err(crate::error::GitCraftError::OAuth(format!(
            "Refresh request refused a redirect ({})",
            response.status()
        )));
    }

    if !response.status().is_success() {
        let status = response.status();
        // Some IdPs echo the submitted refresh_token back inside 4xx error
        // bodies. Discard the body so it doesn't propagate to user-visible
        // error toasts or logs.
        let body_len = response.text().await.unwrap_or_default().len();
        tracing::debug!(
            "OAuth refresh failed with status {} ({} body bytes discarded)",
            status,
            body_len
        );
        return Err(crate::error::GitCraftError::OAuth(format!(
            "Refresh request failed with status {}",
            status
        )));
    }

    let tokens: OAuthTokenResponse = response
        .json()
        .await
        .map_err(|e| {
            crate::error::GitCraftError::OAuth(format!("Failed to parse token response: {}", e))
        })?;

    Ok(tokens)
}

/// OIDC provider discovery response
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OidcDiscovery {
    pub authorization_endpoint: String,
    pub token_endpoint: String,
    #[serde(default)]
    pub jwks_uri: Option<String>,
    pub issuer: String,
    #[serde(default)]
    pub scopes_supported: Vec<String>,
}

/// User info extracted from an OIDC ID token
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OidcUserInfo {
    pub sub: String,
    pub email: Option<String>,
    pub name: Option<String>,
    pub preferred_username: Option<String>,
    pub picture: Option<String>,
}

/// Validate a user-supplied issuer / instance URL before issuing a network
/// request against it. Prevents SSRF by requiring `https`, rejecting IP
/// literals in the loopback / link-local / RFC-1918 ranges, AND resolving
/// hostnames so that an internal DNS name pointing at a private address is
/// rejected too (e.g. cloud metadata endpoints such as 169.254.169.254).
///
/// Note: DNS rebinding (a host that resolves to a public IP here but a private
/// one at connection time) remains a theoretical residual; fully closing it
/// would require pinning the connection to the validated address.
pub fn validate_issuer_url(issuer_url: &str) -> Result<(), String> {
    use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, ToSocketAddrs};

    let parsed = url::Url::parse(issuer_url).map_err(|e| format!("Invalid issuer URL: {}", e))?;

    // Require HTTPS — reject http://, file://, and any other scheme.
    if parsed.scheme() != "https" {
        return Err(format!(
            "Issuer URL must use https (got scheme '{}')",
            parsed.scheme()
        ));
    }

    // An OIDC issuer identifier must be a canonical https origin + path. Reject
    // userinfo (`user:pass@host`) — it risks embedding secrets in config/logs —
    // and any query string or fragment, which would corrupt the discovery URL
    // once `/.well-known/openid-configuration` is appended.
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Issuer URL must not contain userinfo (user:pass@…)".to_string());
    }
    if parsed.query().is_some() || parsed.fragment().is_some() {
        return Err("Issuer URL must not contain a query string or fragment".to_string());
    }

    let host = parsed
        .host_str()
        .ok_or_else(|| "Issuer URL has no host".to_string())?;

    // Reject obvious loopback hostnames before DNS-style checks.
    let host_lower = host.to_ascii_lowercase();
    if host_lower == "localhost" || host_lower.ends_with(".localhost") {
        return Err("Issuer URL host is not allowed (loopback)".to_string());
    }

    // If the host is an IP literal, reject private / loopback / link-local ranges.
    // Otherwise resolve the hostname and reject if ANY resolved address is
    // blocked — this closes the gap where an internal DNS name points at a
    // private IP.
    let ip_literal = host.trim_start_matches('[').trim_end_matches(']');
    if let Ok(ip) = ip_literal.parse::<IpAddr>() {
        if is_blocked_ip(&ip) {
            return Err(
                "Issuer URL host is not allowed (private, loopback, or link-local address)"
                    .to_string(),
            );
        }
    } else {
        let port = parsed.port_or_known_default().unwrap_or(443);
        // Resolution failure is left to surface naturally when the request runs;
        // we only act on addresses we can actually resolve here.
        if let Ok(addrs) = (host, port).to_socket_addrs() {
            for addr in addrs {
                if is_blocked_ip(&addr.ip()) {
                    return Err(
                        "Issuer URL host resolves to a blocked (private, loopback, or link-local) address"
                            .to_string(),
                    );
                }
            }
        }
    }

    // Helper closures kept inline to avoid leaking std imports.
    #[allow(clippy::let_and_return)]
    fn is_blocked_ip(ip: &IpAddr) -> bool {
        match ip {
            IpAddr::V4(v4) => is_blocked_ipv4(v4),
            IpAddr::V6(v6) => is_blocked_ipv6(v6),
        }
    }

    fn is_blocked_ipv4(ip: &Ipv4Addr) -> bool {
        ip.is_loopback() // 127.0.0.0/8
            || ip.is_private() // 10/8, 172.16/12, 192.168/16
            || ip.is_link_local() // 169.254.0.0/16
            || ip.is_unspecified() // 0.0.0.0
            || ip.is_broadcast()
    }

    fn is_blocked_ipv6(ip: &Ipv6Addr) -> bool {
        if ip.is_loopback() || ip.is_unspecified() {
            return true;
        }
        // IPv4-mapped addresses (::ffff:a.b.c.d) — apply the IPv4 rules.
        if let Some(v4) = ip.to_ipv4_mapped() {
            return is_blocked_ipv4(&v4);
        }
        let seg = ip.segments();
        // Link-local fe80::/10
        if (seg[0] & 0xffc0) == 0xfe80 {
            return true;
        }
        // Unique local fc00::/7
        if (seg[0] & 0xfe00) == 0xfc00 {
            return true;
        }
        false
    }

    Ok(())
}

/// Normalize an issuer URL for comparison: lowercase host (the `url` crate
/// already does), drop the port when it is the scheme default, and trim
/// trailing `/` from the path. IdPs differ on all three, and a legitimate
/// issuer must not fail discovery over cosmetic differences.
fn normalize_issuer_for_match(parsed: &url::Url) -> String {
    let host = parsed.host_str().unwrap_or("");
    let scheme = parsed.scheme();
    let default_port = match scheme {
        "https" => Some(443),
        "http" => Some(80),
        _ => None,
    };
    let hostport = match (parsed.port_or_known_default(), default_port) {
        (Some(p), Some(d)) if p == d => host.to_string(),
        (Some(p), _) => format!("{}:{}", host, p),
        (None, _) => host.to_string(),
    };
    format!(
        "{}://{}{}",
        scheme,
        hostport,
        parsed.path().trim_end_matches('/')
    )
}

/// Validate one endpoint URL from a discovery document: https, no userinfo,
/// no query/fragment, and on the ISSUER's host. A document pointing an
/// endpoint at another host is the injection this closes — the token exchange
/// would otherwise send credentials to a host the issuer check never saw.
fn validate_discovered_endpoint(
    field: &str,
    url_str: &str,
    issuer_host: &str,
    issuer_port: Option<u16>,
) -> Result<(), String> {
    let parsed = url::Url::parse(url_str)
        .map_err(|_| format!("OIDC discovery refused: {field} `{url_str}` is not a valid URL"))?;
    if parsed.scheme() != "https" {
        return Err(format!(
            "OIDC discovery refused: {field} must use https (got '{}')",
            parsed.scheme()
        ));
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(format!(
            "OIDC discovery refused: {field} must not contain userinfo"
        ));
    }
    if parsed.query().is_some() || parsed.fragment().is_some() {
        return Err(format!(
            "OIDC discovery refused: {field} must not contain a query string or fragment"
        ));
    }
    // `url` lowercases hosts for special schemes, so this is case-insensitive.
    let host = parsed.host_str().unwrap_or("");
    if host != issuer_host {
        return Err(format!(
            "OIDC discovery refused: {field} host `{host}` is not the issuer's host `{issuer_host}`"
        ));
    }
    // Port equality, scheme-default normalized: an endpoint on a different port
    // than the issuer is an unjudged hop (audit L5) even on the same host.
    let endpoint_port = parsed.port_or_known_default();
    if endpoint_port != issuer_port {
        return Err(format!(
            "OIDC discovery refused: {field} is on port {} but the issuer `{issuer_host}` is on port {}",
            endpoint_port.map_or_else(|| "none".to_string(), |p| p.to_string()),
            issuer_port.map_or_else(|| "none".to_string(), |p| p.to_string())
        ));
    }
    Ok(())
}

/// Validate a parsed discovery document against the issuer it was requested
/// from: every endpoint must be https on the issuer's host, and the document's
/// own `issuer` field must match the requested issuer (modulo trailing slash,
/// host case, and default port). Called from `discover_oidc_config` — the one
/// choke point every discovery path goes through.
pub fn validate_discovered_endpoints(
    discovery: &OidcDiscovery,
    requested_issuer: &str,
) -> Result<(), String> {
    let issuer = url::Url::parse(requested_issuer)
        .map_err(|e| format!("Invalid issuer URL `{requested_issuer}`: {e}"))?;
    let issuer_host = issuer
        .host_str()
        .ok_or_else(|| "Issuer URL has no host".to_string())?
        .to_string();
    let issuer_port = issuer.port_or_known_default();

    let doc_issuer = url::Url::parse(&discovery.issuer).map_err(|e| {
        format!(
            "OIDC discovery refused: issuer `{}` is not a valid URL: {e}",
            discovery.issuer
        )
    })?;
    // Same bare-origin-plus-path rule validate_issuer_url enforces on the
    // REQUESTED issuer: userinfo hides the real authority, and a query or
    // fragment would corrupt the comparison (normalization drops both).
    if !doc_issuer.username().is_empty()
        || doc_issuer.password().is_some()
        || doc_issuer.query().is_some()
        || doc_issuer.fragment().is_some()
    {
        return Err(format!(
            "OIDC discovery refused: issuer `{}` must be a bare https origin + path (no userinfo, query, or fragment)",
            discovery.issuer
        ));
    }
    if normalize_issuer_for_match(&doc_issuer) != normalize_issuer_for_match(&issuer) {
        return Err(format!(
            "OIDC discovery refused: issuer `{}` does not match the requested issuer `{}`",
            discovery.issuer, requested_issuer
        ));
    }

    validate_discovered_endpoint(
        "authorization_endpoint",
        &discovery.authorization_endpoint,
        &issuer_host,
        issuer_port,
    )?;
    validate_discovered_endpoint(
        "token_endpoint",
        &discovery.token_endpoint,
        &issuer_host,
        issuer_port,
    )?;
    if let Some(jwks) = &discovery.jwks_uri {
        validate_discovered_endpoint("jwks_uri", jwks, &issuer_host, issuer_port)?;
    }
    Ok(())
}

/// Discover OIDC provider configuration from the well-known endpoint
pub async fn discover_oidc_config(issuer_url: &str) -> Result<OidcDiscovery, String> {
    // Offline mode / remote allowlist. Guarded here rather than at the two
    // commands that reach discovery, because `oauth_exchange_code` and
    // `oauth_refresh_token` both come through here BEFORE they know the token
    // endpoint they would otherwise be gated on.
    crate::services::security::guard_url(issuer_url).map_err(|e| e.to_string())?;

    // SSRF guard: validate the user-supplied issuer URL before any network call.
    // validate_issuer_url() does a blocking DNS lookup (ToSocketAddrs), so run it
    // on a blocking thread to avoid stalling an async worker during discovery.
    {
        let issuer = issuer_url.to_string();
        tokio::task::spawn_blocking(move || validate_issuer_url(&issuer))
            .await
            .map_err(|e| format!("Issuer URL validation task failed: {e}"))??;
    }

    let discovery_url = format!(
        "{}/.well-known/openid-configuration",
        issuer_url.trim_end_matches('/')
    );

    let client = crate::services::provider_http::build_plain_http_client();
    let response = client
        .get(&discovery_url)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|e| format!("Failed to fetch OIDC discovery: {}", e))?;

    if response.status().is_redirection() {
        // Policy::none() means a 3xx arrives here as a response. Refuse it
        // with a message that names the source — following it would hand the
        // document (and every endpoint inside it) to a host nobody judged.
        return Err(format!(
            "OIDC discovery refused a redirect ({}) from {}",
            response.status(),
            discovery_url
        ));
    }

    if !response.status().is_success() {
        return Err(format!(
            "OIDC discovery failed (HTTP {})",
            response.status()
        ));
    }

    let discovery: OidcDiscovery = response
        .json()
        .await
        .map_err(|e| format!("Failed to parse OIDC discovery: {}", e))?;

    // The document is only as trustworthy as its contents: endpoints on
    // another host, over http, or with userinfo are refused before the flow
    // can aim credentials at them.
    validate_discovered_endpoints(&discovery, issuer_url)?;

    Ok(discovery)
}

/// Decode an OIDC ID token JWT without signature verification.
/// Safe because the token was received directly from the provider over TLS.
pub fn decode_id_token(id_token: &str) -> Result<OidcUserInfo, String> {
    // Split JWT into parts and decode the payload (middle part)
    let parts: Vec<&str> = id_token.split('.').collect();
    if parts.len() != 3 {
        return Err("Invalid JWT format".to_string());
    }

    // Decode base64url payload
    use base64::Engine;
    let payload = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(parts[1])
        .map_err(|e| format!("Failed to decode JWT payload: {}", e))?;

    let claims: serde_json::Value = serde_json::from_slice(&payload)
        .map_err(|e| format!("Failed to parse JWT claims: {}", e))?;

    Ok(OidcUserInfo {
        sub: claims["sub"].as_str().unwrap_or_default().to_string(),
        email: claims["email"].as_str().map(|s| s.to_string()),
        name: claims["name"].as_str().map(|s| s.to_string()),
        preferred_username: claims["preferred_username"].as_str().map(|s| s.to_string()),
        picture: claims["picture"].as_str().map(|s| s.to_string()),
    })
}

/// Response for authorization URL generation
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuthorizeUrlResponse {
    /// The URL to open in the browser
    pub authorize_url: String,
    /// The PKCE verifier to store (needed for token exchange)
    pub verifier: String,
    /// State parameter for CSRF protection
    pub state: String,
}

/// Generate a random state parameter for CSRF protection
pub fn generate_state() -> String {
    Alphanumeric.sample_string(&mut rand::rng(), 32)
}

#[cfg(test)]
mod tests {
    use super::*;

    // ==========================================================================
    // refresh_token_params Tests
    // ==========================================================================

    #[test]
    fn test_refresh_token_params_includes_client_secret() {
        let params = refresh_token_params("r1", "cid", Some("sek"));
        assert!(params.contains(&("grant_type", "refresh_token")));
        assert!(params.contains(&("refresh_token", "r1")));
        assert!(params.contains(&("client_id", "cid")));
        // Bitbucket rejects a refresh grant without the client secret.
        assert!(params.contains(&("client_secret", "sek")));
    }

    #[test]
    fn test_refresh_token_params_omits_client_secret_when_none() {
        let params = refresh_token_params("r1", "cid", None);
        assert_eq!(params.len(), 3);
        assert!(!params.iter().any(|(k, _)| *k == "client_secret"));
    }

    #[test]
    fn test_azure_token_url_default_tenant_matches_authorize() {
        // The exchange/refresh token endpoint must default to the SAME tenant
        // segment (`organizations`) the authorize URL is built with, or Entra can
        // reject redeeming the code under a mismatched authority.
        let authorize = OAuthConfig::azure("cid", None, 8080).authorize_url;
        assert!(authorize.contains("/organizations/"));
        assert_eq!(
            azure_token_url(None),
            "https://login.microsoftonline.com/organizations/oauth2/v2.0/token"
        );
    }

    #[test]
    fn test_azure_token_url_specific_tenant() {
        assert_eq!(
            azure_token_url(Some("my-tenant-id")),
            "https://login.microsoftonline.com/my-tenant-id/oauth2/v2.0/token"
        );
    }

    // ==========================================================================
    // PKCE Tests
    // ==========================================================================

    #[test]
    fn test_pkce_generation() {
        let pkce = PKCEChallenge::new();
        assert_eq!(pkce.verifier.len(), 64);
        assert!(!pkce.challenge.is_empty());
        // Challenge should be base64url encoded SHA256 (43 characters)
        assert_eq!(pkce.challenge.len(), 43);
    }

    #[test]
    fn test_pkce_unique_generation() {
        let pkce1 = PKCEChallenge::new();
        let pkce2 = PKCEChallenge::new();

        // Each PKCE challenge should be unique
        assert_ne!(pkce1.verifier, pkce2.verifier);
        assert_ne!(pkce1.challenge, pkce2.challenge);
    }

    #[test]
    fn test_pkce_verifier_is_alphanumeric() {
        let pkce = PKCEChallenge::new();
        assert!(pkce.verifier.chars().all(|c| c.is_ascii_alphanumeric()));
    }

    #[test]
    fn test_pkce_challenge_is_valid_base64url() {
        let pkce = PKCEChallenge::new();
        // Base64url characters: A-Z, a-z, 0-9, -, _
        assert!(pkce
            .challenge
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'));
    }

    #[test]
    fn test_pkce_default_implementation() {
        let pkce = PKCEChallenge::default();
        assert_eq!(pkce.verifier.len(), 64);
        assert_eq!(pkce.challenge.len(), 43);
    }

    // ==========================================================================
    // Provider Parsing Tests
    // ==========================================================================

    #[test]
    fn test_provider_parsing() {
        assert_eq!(
            "github".parse::<OAuthProvider>().unwrap(),
            OAuthProvider::GitHub
        );
        assert_eq!(
            "GitLab".parse::<OAuthProvider>().unwrap(),
            OAuthProvider::GitLab
        );
        assert_eq!(
            "AZURE".parse::<OAuthProvider>().unwrap(),
            OAuthProvider::Azure
        );
        assert_eq!(
            "bitbucket".parse::<OAuthProvider>().unwrap(),
            OAuthProvider::Bitbucket
        );
    }

    #[test]
    fn test_provider_parsing_case_insensitive() {
        assert_eq!(
            "GITHUB".parse::<OAuthProvider>().unwrap(),
            OAuthProvider::GitHub
        );
        assert_eq!(
            "Github".parse::<OAuthProvider>().unwrap(),
            OAuthProvider::GitHub
        );
        assert_eq!(
            "gitHUB".parse::<OAuthProvider>().unwrap(),
            OAuthProvider::GitHub
        );
    }

    #[test]
    fn test_provider_parsing_invalid() {
        assert!("invalid".parse::<OAuthProvider>().is_err());
        assert!("".parse::<OAuthProvider>().is_err());
        assert!("git".parse::<OAuthProvider>().is_err());
    }

    #[test]
    fn test_provider_display() {
        assert_eq!(OAuthProvider::GitHub.to_string(), "github");
        assert_eq!(OAuthProvider::GitLab.to_string(), "gitlab");
        assert_eq!(OAuthProvider::Azure.to_string(), "azure");
        assert_eq!(OAuthProvider::Bitbucket.to_string(), "bitbucket");
    }

    // ==========================================================================
    // OAuth Config Tests
    // ==========================================================================

    #[test]
    fn test_github_config() {
        let config = OAuthConfig::github("test-client-id", 12345);

        assert_eq!(config.client_id, "test-client-id");
        assert_eq!(
            config.authorize_url,
            "https://github.com/login/oauth/authorize"
        );
        assert_eq!(
            config.token_url,
            "https://github.com/login/oauth/access_token"
        );
        assert_eq!(config.redirect_uri, "http://127.0.0.1:12345/callback");
        assert!(config.scopes.contains(&"repo".to_string()));
        assert!(config.scopes.contains(&"read:user".to_string()));
    }

    #[test]
    fn test_gitlab_config_default_instance() {
        let config = OAuthConfig::gitlab("test-client-id", None, 8080);

        assert_eq!(config.client_id, "test-client-id");
        assert_eq!(config.authorize_url, "https://gitlab.com/oauth/authorize");
        assert_eq!(config.token_url, "https://gitlab.com/oauth/token");
        assert_eq!(config.redirect_uri, "http://127.0.0.1:8080/callback");
        assert!(config.scopes.contains(&"api".to_string()));
    }

    #[test]
    fn test_gitlab_config_custom_instance() {
        let config =
            OAuthConfig::gitlab("test-client-id", Some("https://gitlab.example.com"), 9000);

        assert_eq!(
            config.authorize_url,
            "https://gitlab.example.com/oauth/authorize"
        );
        assert_eq!(config.token_url, "https://gitlab.example.com/oauth/token");
        assert_eq!(config.redirect_uri, "http://127.0.0.1:9000/callback");
    }

    #[test]
    fn test_bitbucket_config() {
        // Bitbucket uses dedicated port 8085 to avoid conflicts
        let config = OAuthConfig::bitbucket("test-client-id", 8085);

        assert_eq!(config.client_id, "test-client-id");
        assert_eq!(
            config.authorize_url,
            "https://bitbucket.org/site/oauth2/authorize"
        );
        assert_eq!(
            config.token_url,
            "https://bitbucket.org/site/oauth2/access_token"
        );
        assert_eq!(config.redirect_uri, "http://127.0.0.1:8085/callback");
        assert!(config.scopes.contains(&"repository".to_string()));
        assert!(config.scopes.contains(&"pullrequest".to_string()));
    }

    #[test]
    fn test_azure_config_default_tenant() {
        let config = OAuthConfig::azure("cid", None, 8080);

        assert!(config.authorize_url.contains("/organizations/"));
        // MUST be localhost (not 127.0.0.1) at the ROOT path: the Visual Studio
        // client registers bare `http://localhost`; Entra matches the path and
        // ignores the port only for `localhost`.
        assert_eq!(config.redirect_uri, "http://localhost:8080/");
        assert!(config
            .scopes
            .contains(&"499b84ac-1321-427f-aa17-267ca6975798/user_impersonation".to_string()));
        assert!(config.scopes.contains(&"offline_access".to_string()));
    }

    #[test]
    fn test_azure_config_specific_tenant() {
        let config = OAuthConfig::azure("cid", Some("my-tenant"), 8080);
        assert!(config.authorize_url.contains("/my-tenant/"));
    }

    // ==========================================================================
    // Authorization URL Building Tests
    // ==========================================================================

    #[test]
    fn test_authorize_url_building() {
        let config = OAuthConfig::gitlab("test-client-id", None, 8080);
        let pkce = PKCEChallenge::new();
        let url = config
            .build_authorize_url(&pkce, "test-state")
            .expect("valid config");

        assert!(url.starts_with("https://gitlab.com/oauth/authorize?"));
        assert!(url.contains("client_id=test-client-id"));
        assert!(url.contains("response_type=code"));
        assert!(url.contains("code_challenge_method=S256"));
    }

    #[test]
    fn test_authorize_url_contains_state() {
        let config = OAuthConfig::github("client", 8080);
        let pkce = PKCEChallenge::new();
        let url = config
            .build_authorize_url(&pkce, "my-unique-state")
            .expect("valid config");

        assert!(url.contains("state=my-unique-state"));
    }

    #[test]
    fn test_authorize_url_contains_pkce_challenge() {
        let config = OAuthConfig::github("client", 8080);
        let pkce = PKCEChallenge::new();
        let url = config
            .build_authorize_url(&pkce, "state")
            .expect("valid config");

        assert!(url.contains(&format!("code_challenge={}", pkce.challenge)));
    }

    #[test]
    fn test_authorize_url_encodes_special_characters() {
        let config = OAuthConfig::gitlab("client-id-with-special-chars", None, 8080);
        let pkce = PKCEChallenge::new();
        let url = config
            .build_authorize_url(&pkce, "state with spaces")
            .expect("valid config");

        // Spaces should be encoded
        assert!(url.contains("state+with+spaces") || url.contains("state%20with%20spaces"));
    }

    // ==========================================================================
    // Authorize URL validation tests (Batch B choke point)
    // ==========================================================================

    /// The browser is pointed at `authorize_url` verbatim. A scheme that is
    /// not http(s) — file:, javascript:, data: — is a different kind of
    /// resource entirely; the flow must refuse before opening anything.
    #[test]
    fn authorize_url_rejects_dangerous_schemes() {
        for bad in ["file:///etc/passwd", "javascript:alert(1)", "data:text/html,x"] {
            let config = OAuthConfig::oidc(
                "cid",
                bad,
                "https://auth.example.com/token",
                vec![],
                8080,
            );
            let pkce = PKCEChallenge::new();
            let err = config
                .build_authorize_url(&pkce, "state")
                .unwrap_err()
                .to_string();
            let scheme = bad.split(':').next().unwrap();
            assert!(
                err.contains(scheme),
                "message must name the scheme `{scheme}`, got: {err}"
            );
        }
    }

    /// Userinfo can hide the real host (`evil@github.com` reads as github.com
    /// to a human but parses as host `evil`... or as userinfo in some tools);
    /// query/fragment would corrupt the parameter format appended below.
    #[test]
    fn authorize_url_rejects_userinfo_query_fragment() {
        for bad in [
            "https://user:pass@github.com/login/oauth/authorize",
            "https://github.com/login/oauth/authorize?x=1",
            "https://github.com/login/oauth/authorize#frag",
        ] {
            let config = OAuthConfig::oidc(
                "cid",
                bad,
                "https://auth.example.com/token",
                vec![],
                8080,
            );
            let pkce = PKCEChallenge::new();
            assert!(
                config.build_authorize_url(&pkce, "state").is_err(),
                "must refuse: {bad}"
            );
        }
    }

    #[test]
    fn authorize_url_accepts_https() {
        let config = OAuthConfig::gitlab("test-client-id", None, 8080);
        let pkce = PKCEChallenge::new();
        let url = config
            .build_authorize_url(&pkce, "test-state")
            .expect("https config must pass");
        assert!(url.starts_with("https://gitlab.com/oauth/authorize?"));
    }

    /// Fork ruling (Variant B, user 2026-12-26): intranet GitLab instances
    /// without TLS stay usable. The dangerous-scheme surface is closed; only
    /// `file:`/`javascript:`/`data:`/... are refused.
    #[test]
    fn authorize_url_allows_http_for_intranet_instances() {
        let config = OAuthConfig::gitlab("cid", Some("http://gitlab.internal"), 8080);
        let pkce = PKCEChallenge::new();
        let url = config
            .build_authorize_url(&pkce, "state")
            .expect("intranet http must pass under Variant B");
        assert!(url.starts_with("http://gitlab.internal/oauth/authorize?"));
    }

    // ==========================================================================
    // State Generation Tests
    // ==========================================================================

    #[test]
    fn test_state_generation_length() {
        let state = generate_state();
        assert_eq!(state.len(), 32);
    }

    #[test]
    fn test_state_generation_unique() {
        let state1 = generate_state();
        let state2 = generate_state();
        assert_ne!(state1, state2);
    }

    #[test]
    fn test_state_is_alphanumeric() {
        let state = generate_state();
        assert!(state.chars().all(|c| c.is_ascii_alphanumeric()));
    }

    // ==========================================================================
    // OAuth Token Response Tests
    // ==========================================================================

    #[test]
    fn test_token_response_deserialization() {
        let json = r#"{
            "access_token": "gho_test123",
            "token_type": "bearer",
            "scope": "repo,user"
        }"#;

        let response: OAuthTokenResponse = serde_json::from_str(json).unwrap();
        assert_eq!(response.access_token, "gho_test123");
        assert_eq!(response.token_type, Some("bearer".to_string()));
        assert_eq!(response.scope, Some("repo,user".to_string()));
        assert!(response.refresh_token.is_none());
        assert!(response.expires_in.is_none());
    }

    #[test]
    fn test_token_response_with_refresh_token() {
        let json = r#"{
            "access_token": "access",
            "refresh_token": "refresh",
            "expires_in": 3600
        }"#;

        let response: OAuthTokenResponse = serde_json::from_str(json).unwrap();
        assert_eq!(response.access_token, "access");
        assert_eq!(response.refresh_token, Some("refresh".to_string()));
        assert_eq!(response.expires_in, Some(3600));
    }

    #[test]
    fn test_token_response_minimal() {
        let json = r#"{"access_token": "token"}"#;

        let response: OAuthTokenResponse = serde_json::from_str(json).unwrap();
        assert_eq!(response.access_token, "token");
    }

    // ==========================================================================
    // OIDC Config Tests
    // ==========================================================================

    #[test]
    fn test_oidc_config() {
        let config = OAuthConfig::oidc(
            "oidc-client",
            "https://auth.example.com/authorize",
            "https://auth.example.com/token",
            vec!["openid".to_string(), "profile".to_string()],
            9090,
        );

        assert_eq!(config.client_id, "oidc-client");
        assert_eq!(config.authorize_url, "https://auth.example.com/authorize");
        assert_eq!(config.token_url, "https://auth.example.com/token");
        assert_eq!(config.redirect_uri, "http://127.0.0.1:9090/callback");
        assert_eq!(config.scopes, vec!["openid", "profile"]);
    }

    #[test]
    fn test_provider_parsing_oidc() {
        assert_eq!(
            "oidc".parse::<OAuthProvider>().unwrap(),
            OAuthProvider::Oidc
        );
        assert_eq!(
            "OIDC".parse::<OAuthProvider>().unwrap(),
            OAuthProvider::Oidc
        );
    }

    #[test]
    fn test_provider_display_oidc() {
        assert_eq!(OAuthProvider::Oidc.to_string(), "oidc");
    }

    // ==========================================================================
    // decode_id_token Tests
    // ==========================================================================

    #[test]
    fn test_decode_id_token_valid() {
        // Build a valid JWT (header.payload.signature)
        use base64::Engine;
        let payload = serde_json::json!({
            "sub": "user-123",
            "email": "user@example.com",
            "name": "Test User",
            "preferred_username": "testuser",
            "picture": "https://example.com/avatar.png"
        });
        let payload_b64 = URL_SAFE_NO_PAD.encode(payload.to_string().as_bytes());
        let header_b64 = URL_SAFE_NO_PAD.encode(b"{}");
        let token = format!("{}.{}.sig", header_b64, payload_b64);

        let result = decode_id_token(&token);
        assert!(result.is_ok());
        let info = result.unwrap();
        assert_eq!(info.sub, "user-123");
        assert_eq!(info.email, Some("user@example.com".to_string()));
        assert_eq!(info.name, Some("Test User".to_string()));
        assert_eq!(info.preferred_username, Some("testuser".to_string()));
        assert_eq!(
            info.picture,
            Some("https://example.com/avatar.png".to_string())
        );
    }

    #[test]
    fn test_decode_id_token_minimal_claims() {
        use base64::Engine;
        let payload = serde_json::json!({ "sub": "min-user" });
        let payload_b64 = URL_SAFE_NO_PAD.encode(payload.to_string().as_bytes());
        let header_b64 = URL_SAFE_NO_PAD.encode(b"{}");
        let token = format!("{}.{}.sig", header_b64, payload_b64);

        let info = decode_id_token(&token).unwrap();
        assert_eq!(info.sub, "min-user");
        assert!(info.email.is_none());
        assert!(info.name.is_none());
        assert!(info.preferred_username.is_none());
        assert!(info.picture.is_none());
    }

    #[test]
    fn test_decode_id_token_invalid_format_too_few_parts() {
        let result = decode_id_token("only.two");
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("Invalid JWT format"));
    }

    #[test]
    fn test_decode_id_token_invalid_format_too_many_parts() {
        let result = decode_id_token("a.b.c.d");
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("Invalid JWT format"));
    }

    #[test]
    fn test_decode_id_token_invalid_base64() {
        let result = decode_id_token("header.!!!invalid_base64!!!.sig");
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("Failed to decode JWT payload"));
    }

    #[test]
    fn test_decode_id_token_invalid_json() {
        use base64::Engine;
        let payload_b64 = URL_SAFE_NO_PAD.encode(b"not valid json");
        let token = format!("hdr.{}.sig", payload_b64);

        let result = decode_id_token(&token);
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("Failed to parse JWT claims"));
    }

    // ==========================================================================
    // OidcDiscovery Deserialization Tests
    // ==========================================================================

    #[test]
    fn test_oidc_discovery_deserialization() {
        let json = r#"{
            "authorizationEndpoint": "https://auth.example.com/authorize",
            "tokenEndpoint": "https://auth.example.com/token",
            "jwksUri": "https://auth.example.com/.well-known/jwks.json",
            "issuer": "https://auth.example.com",
            "scopesSupported": ["openid", "profile", "email"]
        }"#;

        let discovery: OidcDiscovery = serde_json::from_str(json).unwrap();
        assert_eq!(
            discovery.authorization_endpoint,
            "https://auth.example.com/authorize"
        );
        assert_eq!(discovery.token_endpoint, "https://auth.example.com/token");
        assert_eq!(discovery.issuer, "https://auth.example.com");
        assert!(discovery.jwks_uri.is_some());
        assert_eq!(discovery.scopes_supported.len(), 3);
    }

    #[test]
    fn test_oidc_discovery_minimal() {
        let json = r#"{
            "authorizationEndpoint": "https://auth.example.com/authorize",
            "tokenEndpoint": "https://auth.example.com/token",
            "issuer": "https://auth.example.com"
        }"#;

        let discovery: OidcDiscovery = serde_json::from_str(json).unwrap();
        assert!(discovery.jwks_uri.is_none());
        assert!(discovery.scopes_supported.is_empty());
    }

    // ==========================================================================
    // Discovered-endpoint validation tests (Batch B)
    // ==========================================================================

    fn discovery_with(
        authorize: &str,
        token: &str,
        issuer: &str,
        jwks: Option<&str>,
    ) -> OidcDiscovery {
        OidcDiscovery {
            authorization_endpoint: authorize.to_string(),
            token_endpoint: token.to_string(),
            jwks_uri: jwks.map(|s| s.to_string()),
            issuer: issuer.to_string(),
            scopes_supported: vec![],
        }
    }

    #[test]
    fn https_same_host_endpoints_are_accepted() {
        let d = discovery_with(
            "https://auth.example.com/authorize",
            "https://auth.example.com/token",
            "https://auth.example.com",
            Some("https://auth.example.com/.well-known/jwks.json"),
        );
        assert!(validate_discovered_endpoints(&d, "https://auth.example.com").is_ok());
    }

    #[test]
    fn http_endpoint_is_refused() {
        let d = discovery_with(
            "https://auth.example.com/authorize",
            "http://auth.example.com/token",
            "https://auth.example.com",
            None,
        );
        let err = validate_discovered_endpoints(&d, "https://auth.example.com").unwrap_err();
        assert!(err.contains("token_endpoint"), "message must name the field: {err}");
    }

    #[test]
    fn cross_host_endpoint_is_refused() {
        let d = discovery_with(
            "https://auth.example.com/authorize",
            "https://api.evil.test/token",
            "https://auth.example.com",
            None,
        );
        let err = validate_discovered_endpoints(&d, "https://auth.example.com").unwrap_err();
        assert!(err.contains("api.evil.test"), "must name the offending host: {err}");
        assert!(err.contains("auth.example.com"), "must name the issuer host: {err}");
    }

    #[test]
    fn https_same_host_different_port_endpoint_is_refused() {
        let d = discovery_with(
            "https://auth.example.com/authorize",
            "https://auth.example.com:8443/token",
            "https://auth.example.com",
            None,
        );
        let err = validate_discovered_endpoints(&d, "https://auth.example.com").unwrap_err();
        assert!(err.contains("token_endpoint"), "message must name the field: {err}");
        assert!(err.contains("8443"), "message must name the endpoint port: {err}");
    }

    #[test]
    fn https_non_default_port_on_both_sides_is_accepted() {
        let d = discovery_with(
            "https://auth.example.com:8443/authorize",
            "https://auth.example.com:8443/token",
            "https://auth.example.com:8443",
            Some("https://auth.example.com:8443/.well-known/jwks.json"),
        );
        assert!(validate_discovered_endpoints(&d, "https://auth.example.com:8443").is_ok());
    }

    #[test]
    fn https_explicit_default_port_endpoint_is_accepted() {
        let d = discovery_with(
            "https://auth.example.com:443/authorize",
            "https://auth.example.com:443/token",
            "https://auth.example.com",
            None,
        );
        assert!(validate_discovered_endpoints(&d, "https://auth.example.com").is_ok());
    }

    #[test]
    fn https_jwks_uri_on_different_port_is_refused() {
        let d = discovery_with(
            "https://auth.example.com/authorize",
            "https://auth.example.com/token",
            "https://auth.example.com",
            Some("https://auth.example.com:8443/.well-known/jwks.json"),
        );
        let err = validate_discovered_endpoints(&d, "https://auth.example.com").unwrap_err();
        assert!(err.contains("jwks_uri"), "message must name the field: {err}");
    }

    #[test]
    fn https_ipv6_host_different_port_is_refused() {
        let d = discovery_with(
            "https://[2001:db8::1]/authorize",
            "https://[2001:db8::1]:8443/token",
            "https://[2001:db8::1]",
            None,
        );
        let err = validate_discovered_endpoints(&d, "https://[2001:db8::1]").unwrap_err();
        assert!(err.contains("token_endpoint"), "message must name the field: {err}");
    }

    #[test]
    fn userinfo_query_fragment_endpoints_are_refused() {
        // Userinfo: risks embedding secrets and confusing host matching.
        let d = discovery_with(
            "https://user:pass@auth.example.com/authorize",
            "https://auth.example.com/token",
            "https://auth.example.com",
            None,
        );
        assert!(validate_discovered_endpoints(&d, "https://auth.example.com").is_err());
        // Query string on an endpoint.
        let d = discovery_with(
            "https://auth.example.com/authorize",
            "https://auth.example.com/token?x=1",
            "https://auth.example.com",
            None,
        );
        assert!(validate_discovered_endpoints(&d, "https://auth.example.com").is_err());
        // Fragment on an endpoint.
        let d = discovery_with(
            "https://auth.example.com/authorize",
            "https://auth.example.com/token#frag",
            "https://auth.example.com",
            None,
        );
        assert!(validate_discovered_endpoints(&d, "https://auth.example.com").is_err());
    }

    #[test]
    fn jwks_uri_is_validated_too() {
        let d = discovery_with(
            "https://auth.example.com/authorize",
            "https://auth.example.com/token",
            "https://auth.example.com",
            Some("http://auth.example.com/jwks"),
        );
        let err = validate_discovered_endpoints(&d, "https://auth.example.com").unwrap_err();
        assert!(err.contains("jwks_uri"), "message must name the field: {err}");
    }

    #[test]
    fn issuer_match_normalizes_trailing_slash_and_host_case() {
        // IdPs differ on trailing slash and host case; both must match.
        let d = discovery_with(
            "https://auth.example.com/authorize",
            "https://auth.example.com/token",
            "https://auth.example.com/tenant/",
            None,
        );
        assert!(
            validate_discovered_endpoints(&d, "https://Auth.Example.com/tenant").is_ok(),
            "trailing slash and host case must normalize"
        );
    }

    #[test]
    fn issuer_mismatch_is_refused() {
        let d = discovery_with(
            "https://auth.example.com/authorize",
            "https://auth.example.com/token",
            "https://evil.test",
            None,
        );
        let err = validate_discovered_endpoints(&d, "https://auth.example.com").unwrap_err();
        assert!(err.contains("issuer"), "message must name the issuer: {err}");
    }

    /// Review finding L2: the requested issuer is validated as a bare origin +
    /// path (validate_issuer_url), so the DOCUMENT's issuer must obey the same
    /// rule — `https://user@auth.example.com?x=1` would otherwise "match" after
    /// normalization hides the userinfo and query.
    #[test]
    fn document_issuer_with_userinfo_query_or_fragment_is_refused() {
        for bad in [
            "https://user@auth.example.com",
            "https://auth.example.com?x=1",
            "https://auth.example.com#frag",
        ] {
            let d = discovery_with(
                "https://auth.example.com/authorize",
                "https://auth.example.com/token",
                bad,
                None,
            );
            let err =
                validate_discovered_endpoints(&d, "https://auth.example.com").unwrap_err();
            assert!(err.contains("issuer"), "message must name the issuer: {err}");
        }
    }

    // ==========================================================================
    // OAuthTokenResponse Snake Case Alias Tests
    // ==========================================================================

    #[test]
    fn test_token_response_snake_case_aliases() {
        // Providers return snake_case keys; serde aliases should accept them
        let json = r#"{
            "access_token": "abc123",
            "refresh_token": "ref456",
            "expires_in": 7200,
            "token_type": "Bearer",
            "id_token": "jwt.payload.sig"
        }"#;

        let response: OAuthTokenResponse = serde_json::from_str(json).unwrap();
        assert_eq!(response.access_token, "abc123");
        assert_eq!(response.refresh_token, Some("ref456".to_string()));
        assert_eq!(response.expires_in, Some(7200));
        assert_eq!(response.token_type, Some("Bearer".to_string()));
        assert_eq!(response.id_token, Some("jwt.payload.sig".to_string()));
    }

    #[test]
    fn test_token_response_serializes_to_camel_case() {
        let response = OAuthTokenResponse {
            access_token: "tok".to_string(),
            refresh_token: Some("ref".to_string()),
            expires_in: Some(3600),
            token_type: Some("bearer".to_string()),
            scope: None,
            id_token: None,
        };

        let json = serde_json::to_string(&response).unwrap();
        assert!(json.contains("accessToken"));
        assert!(json.contains("refreshToken"));
        assert!(json.contains("expiresIn"));
        assert!(json.contains("tokenType"));
    }

    // ==========================================================================
    // PKCE Deterministic Verification Test
    // ==========================================================================

    // ==========================================================================
    // SSRF Issuer URL Validation Tests (M9)
    // ==========================================================================

    #[test]
    fn test_validate_issuer_url_rejects_http() {
        assert!(validate_issuer_url("http://accounts.google.com").is_err());
    }

    #[test]
    fn test_validate_issuer_url_rejects_metadata_endpoint() {
        // Cloud metadata endpoint (link-local 169.254.0.0/16) must be rejected.
        assert!(validate_issuer_url("http://169.254.169.254/").is_err());
        assert!(validate_issuer_url("https://169.254.169.254/").is_err());
    }

    #[test]
    fn test_validate_issuer_url_rejects_private_range() {
        assert!(validate_issuer_url("https://10.0.0.1/").is_err());
        assert!(validate_issuer_url("https://172.16.0.1/").is_err());
        assert!(validate_issuer_url("https://192.168.1.1/").is_err());
    }

    #[test]
    fn test_validate_issuer_url_rejects_loopback() {
        assert!(validate_issuer_url("https://127.0.0.1/").is_err());
        assert!(validate_issuer_url("https://localhost/").is_err());
        assert!(validate_issuer_url("https://[::1]/").is_err());
    }

    #[test]
    fn test_validate_issuer_url_rejects_file_scheme() {
        assert!(validate_issuer_url("file:///etc/passwd").is_err());
    }

    #[test]
    fn test_validate_issuer_url_rejects_link_local_ipv6() {
        assert!(validate_issuer_url("https://[fe80::1]/").is_err());
    }

    #[test]
    fn test_validate_issuer_url_accepts_public_https() {
        assert!(validate_issuer_url("https://accounts.google.com").is_ok());
        assert!(validate_issuer_url("https://auth.example.com/realms/main").is_ok());
        // A public IP literal over https is allowed.
        assert!(validate_issuer_url("https://8.8.8.8/").is_ok());
    }

    #[test]
    fn test_validate_issuer_url_rejects_garbage() {
        assert!(validate_issuer_url("not a url").is_err());
        assert!(validate_issuer_url("https://").is_err());
    }

    #[test]
    fn test_validate_issuer_url_rejects_userinfo() {
        // userinfo risks embedding secrets in config/logs and isn't a valid
        // OIDC issuer identifier.
        assert!(validate_issuer_url("https://user:pass@auth.example.com").is_err());
        assert!(validate_issuer_url("https://user@auth.example.com").is_err());
    }

    #[test]
    fn test_validate_issuer_url_rejects_query_and_fragment() {
        // A query/fragment would corrupt the discovery URL once
        // `/.well-known/openid-configuration` is appended.
        assert!(validate_issuer_url("https://auth.example.com/?foo=bar").is_err());
        assert!(validate_issuer_url("https://auth.example.com/#frag").is_err());
    }

    #[test]
    fn test_pkce_challenge_matches_verifier() {
        let pkce = PKCEChallenge::new();

        // Recompute the challenge from the verifier to verify correctness
        let mut hasher = Sha256::new();
        hasher.update(pkce.verifier.as_bytes());
        let expected_challenge = URL_SAFE_NO_PAD.encode(hasher.finalize());

        assert_eq!(pkce.challenge, expected_challenge);
    }
}
