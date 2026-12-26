# OAuth endpoint port equality (Batch D7 / audit L5) -- Design

## Intent and why

The OIDC discovery validator checks discovered `authorization_endpoint` /
`token_endpoint` / `jwks_uri` for HOST equality only:
`validate_discovered_endpoint` (src-tauri/src/services/oauth.rs:426)
compares the bare `host_str()`, and the port is never compared. A
discovery document served by issuer `https://auth.example.com` can point
`token_endpoint` at `https://auth.example.com:8443/token` -- same host,
different port -- and it is accepted, so the token exchange would send
credentials to an unjudged port on the issuer's host. The issuer-vs-issuer
comparison (`normalize_issuer_for_match`, oauth.rs:401) is already
port-aware, so the two layers are inconsistent. This closes that gap.

## Goals

- A discovered endpoint must be on the issuer's host AND port. Port
  comparison uses scheme-default normalization: an implicit 443 equals an
  explicit `:443`.
- A same-host, different-port endpoint is refused with a message naming
  the field and both ports.

## Non-goals

- Changing the remote allowlist (`host_allowed`) to be port-aware. The
  allowlist is domain-based by design ("the gate's host-based model");
  making it port-aware is a separate, larger project that contradicts the
  documented "entries are domains" behavior.
- Changing the issuer-vs-issuer comparison (already port-aware).
- Changing the SSRF guard (`validate_issuer_url`).

## Anti-goals

- Breaking legitimate IdPs that keep issuer and endpoints on the same
  (possibly non-default) port. Comparing `port_or_known_default()` means
  issuer-on-8443 + endpoints-on-8443 passes; only the suspicious pattern
  (issuer on 443, endpoints on a different port) is refused.
- Refusing non-default ports outright. The check is equality with the
  issuer's port, not "must be 443".

## Constraints

- The existing OAuth tests and the `security-lock` JS contract stay green.
- Cross-host refusal (`cross_host_endpoint_is_refused`) and http refusal
  (`http_endpoint_is_refused`) must not regress.

## Approaches considered

- A. **Port-aware endpoint equality (chosen).** Thread the issuer's
  `port_or_known_default()` into `validate_discovered_endpoint` and
  require the endpoint's `port_or_known_default()` to match. Small: one
  function signature + three call sites + tests. Closes the discovery
  injection gap without touching the allowlist.
- B. **Port-aware allowlist too (rejected).** Changes allowlist UX (entries
  carry ports), affects every `guard_url` caller, contradicts the
  documented domain-based model. Out of L5 scope.
- C. **Leave as-is, document the ruling (rejected).** The user chose to
  close the gap; the ledger already records the host-only behavior, so
  re-documenting adds nothing.

## The how (decided)

- `validate_discovered_endpoints` computes the issuer's effective port once
  (`issuer.port_or_known_default()`) and passes it to each
  `validate_discovered_endpoint` call.
- `validate_discovered_endpoint(field, url_str, issuer_host, issuer_port)`
  compares `parsed.port_or_known_default()` against `issuer_port`; a
  mismatch returns an error naming the field, the endpoint's port, and the
  issuer's port.
- Tests: same-host-different-port refused (names field + both ports);
  same-host-same-port accepted (implicit and explicit default); non-default
  port on both sides accepted; cross-host still refused.

## Left to the builder

- Exact error-message wording (must name the field and both ports).
- Whether `issuer_port` threads as `Option<u16>` or a resolved `u16`
  (`port_or_known_default()` returns `Option`; for https it is always
  `Some`).