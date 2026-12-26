# Batch B design — network policy hardening (audit items 3 and 4)

Date: 2026-12-25
Status: APPROVED in conversation (user: "按你建议的来", 2026-12-25) — approach
①A + ②b + ③ as laid out in the batch-B triage message.
Source: user-attached audit report (baseline master e9b19c5); report file no
longer on disk, scope recorded in the SDD ledger for this batch.

## Intent

The network gate (`guard_url` / `ensure_url_allowed`) judges only the FIRST URL
of an outbound request. Two gaps let a request leave the judged host:

1. No `reqwest` client in the crate sets a redirect policy, so the default
   (follow up to 10 hops) applies everywhere. An allowlisted API that answers
   3xx is followed to a host the gate never saw.
2. OIDC discovery validates the ISSUER (https, no loopback/private, no
   userinfo — `validate_issuer_url`), but the endpoints the discovery document
   returns (`authorization_endpoint`, `token_endpoint`, `jwks_uri`) are used
   as-is. A hostile or compromised issuer's document can point the token
   endpoint at any host — the authorization code is POSTed there — and the
   authorize URL is opened in the browser whatever scheme it carries.

## Goals

- No GitCraft-built `reqwest` client follows redirects; a 3xx is a visible,
  labeled error, never a silent hop to an unjudged host.
- Discovered OIDC endpoints must be https, carry no userinfo/query/fragment,
  and live on the SAME host as the issuer; the document's `issuer` must match
  the requested one.
- The authorize URL is validated at its single choke point before it is handed
  to the browser.
- Token exchange/refresh keep their existing backend `guard_url` backstop; the
  planned structural https check on `token_url` was DROPPED during planning
  (see §2 — the URL is server-side flow state and already gated at both call
  sites).

## Non-goals

- Backend offline/allowlist backstop for `discover_oidc_provider` /
  `oauth_exchange_code` / `oauth_refresh_token`: NOT missing — all three already
  pass `guard_url` server-side (discovery at `services/oauth.rs`, exchange and
  refresh at their `commands/oauth.rs` call sites). What was dropped is the
  planned STRUCTURAL validation of `token_url` (see §2); the gate backstop
  stays as-is.
- OAuth PKCE-secret migration (Batch D).
- The tauri-plugin-updater download stack: it is the plugin's own HTTP client,
  already fronted by `guard_update_download`; not a GitCraft-built client.
- Frontend authorize-URL checks: the built-in provider URLs are hardcoded
  constants; the Rust choke point covers the dynamic (OIDC) path.

## Approaches considered

Redirect policy:
- A. `Policy::none()` on every GitCraft-built client; 3xx surfaced as an error.
  FAIL-CLOSED, simple. Verified no legitimate cross-host redirect flow exists
  in-app: self-update downloads run through the updater plugin (guarded),
  release assets are display-only and opened in a browser, provider/OAuth/AI
  APIs do not redirect. CHOSEN.
- B. Custom per-hop policy re-running the gate on every hop. Keeps same-host
  and allowlisted hops, but is markedly more complex, and the one legitimately
  cross-host flow (provider asset CDNs) would be blocked by the allowlist
  anyway. Rejected.

OIDC endpoint rule:
- a. https + no userinfo only — still lets a hostile document aim endpoints at
  any host. Rejected.
- b. https + no userinfo/query/fragment + same host as the issuer. Every major
  IdP (Azure AD, Google, Okta, Auth0, Keycloak, GitLab, self-hosted) serves
  endpoints on the issuer's host; cross-host is the anomaly. CHOSEN. Tradeoff:
  an exotic IdP with split endpoints is refused, with an error naming the rule.
- c. Same registrable domain — looser, and near-worthless when the attacker
  controls the issuer (they control the document either way). Rejected.

## Design

### 1. Redirect policy — one constructor rule

`services/provider_http.rs` gains the policy and becomes the crate's single
client factory, extending the one-constructor rule the gate comments already
praise:

- `build_provider_http_client()` (existing: 30s timeout + UA) adds
  `.redirect(reqwest::redirect::Policy::none())`. Provider API commands
  (github, gitlab, bitbucket, azure_devops) route through it. Recorded
  deviation: jira and github_app were bare `Client::new()` sites, not
  standard-client sites, and migrated to the PLAIN factory instead — plain
  preserves their no-timeout/no-UA semantics, and a 30s cap could break slow
  self-hosted Jira instances.
- NEW `build_plain_http_client()` — `Policy::none()` ONLY, no timeout, no UA:
  for sites that must not inherit the 30s cap (AI streaming responses run
  longer than 30s; reqwest's timeout covers the whole streamed body) or that
  set their own. All bare `reqwest::Client::new()` sites migrate here:
  OAuth discovery + token exchange/refresh, the five AI providers, the MCP
  client, agent_hooks, and any other site the plan inventory turns up.

3xx handling with `Policy::none()`: reqwest returns the 3xx response as-is.
- Provider API calls: existing `check_provider_response` maps non-2xx to
  `<Provider> API error 302: <body>` — acceptable, no change.
- OAuth discovery (`discover_oidc_config`): add an explicit redirect branch —
  a 3xx is refused with a message naming the endpoint (silent follow is the
  vulnerability).
- Token exchange/refresh: same explicit 3xx refusal before body parsing.

### 2. OIDC endpoint validation

New `services/oauth.rs` function, applied INSIDE `discover_oidc_config` before
the document is returned — the single choke point both the
`discover_oidc_provider` command and the internal re-discovery in the OAuth
flow go through:

- `authorization_endpoint`, `token_endpoint`, and `jwks_uri` (when present):
  parseable URL, scheme `https`, no userinfo, no query, no fragment, and host
  (lowercased) EQUAL to the issuer's host (lowercased).
- `issuer` in the document must match the requested issuer: compared after
  trimming a trailing `/`, lowercasing the host component, and dropping a
  default port (IdPs differ on all three; path must match exactly). The
  document's issuer must also be a bare https origin + path — no userinfo,
  query, or fragment — the same shape rule `validate_issuer_url` enforces on
  the requested issuer (review finding L2; otherwise normalization would hide
  `https://user@auth.example.com?x=1` matching `https://auth.example.com`).
- Refusals are `Err(String)` with a message naming the offending endpoint and
  the rule, so the UI can show why.

Token exchange/refresh `token_url` validation: DROPPED during planning. The
token_url is server-side — pending-flow state written only by
`start_oauth_flow` from validated config — and already passes `guard_url` at
both call sites (`commands/oauth.rs`). Structural validation of it adds no
defense at this layer: an attacker who can write the flow state owns the app
already. Recorded in the SDD ledger.

### 3. Authorize URL choke point

`OAuthConfig::build_authorize_url` validates `self.authorize_url` before
formatting: parseable, scheme `http` or `https` (fork ruling below), no
userinfo, no query, no fragment. Signature becomes
`Result<String, GitCraftError>` (the plan settled it by looking at the
callers); `start_oauth_flow` refuses before opening the browser. Built-in
providers are hardcoded https, so this is defense in depth for them and the
real guard for the OIDC path.

Fork ruling (2026-12-26, user: "B"): the scheme check allows `http` +
`https` and refuses every other scheme (`file:`, `javascript:`, `data:`, ...).
The originally-approved https-only rule would break intranet GitLab —
`OAuthConfig::gitlab` accepts a user-typed instance URL and works over http
today. The dangerous-scheme surface is fully closed either way, and OIDC stays
https-enforced via the issuer rule (above) where the threat is public-facing.

## What's left to the builder

- Full inventory of `reqwest::Client` construction sites (grep in the plan's
  first task) so no bare client survives the batch.
- Whether `build_authorize_url` returns `Result<String, String>` or the crate
  `GitCraftError` — pick by caller ergonomics.
- Test strategy for the no-redirect behavior: a local listener answering 302
  proves the policy where a unit assertion cannot (reqwest does not expose it).
- Check the update_service manifest fetch path: if it uses a GitCraft-built
  client, it migrates too; if it is the plugin's, leave it.