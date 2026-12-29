/**
 * OAuth client map drift pin.
 *
 * `OAUTH_CLIENT_IDS`/`OAUTH_CLIENT_SECRETS` exist twice: the frontend copy
 * (`src/services/oauth.service.ts`) drives flow initiation — the authorize
 * URLs — and the Rust copy (`client_id_for`/`client_secret_for` in
 * `src-tauri/src/services/account_token.rs`) drives the resolver's refresh
 * grant. A map edited on one side and not the other silently mis-authenticates
 * one leg of the flow: sign-in works, refresh 401s (or the other way round).
 *
 * Parsed entry-for-entry from source, both directions. The parsers are
 * deliberately narrow: they read the map literals, not the runtime, so a
 * renamed provider arm fails loudly instead of matching nothing.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const TS_PATH = new URL('../src/services/oauth.service.ts', import.meta.url);
const RS_PATH = new URL('../src-tauri/src/services/account_token.rs', import.meta.url);

/** Rust match-arm names -> the TS map keys they mirror. */
const ARM_TO_PROVIDER = {
  GitHub: 'github',
  GitLab: 'gitlab',
  Azure: 'azure',
  Bitbucket: 'bitbucket',
  Oidc: 'oidc',
};

/** `const NAME ... = { key: 'value', ... };` -> { key: value }. */
function parseTsMap(source, name) {
  const start = source.indexOf(`const ${name}`);
  assert.ok(start >= 0, `${name} not found in oauth.service.ts`);
  const open = source.indexOf('{', start);
  const close = source.indexOf('\n};', open);
  assert.ok(open >= 0 && close > open, `${name}'s object literal not found`);
  const map = {};
  for (const m of source.slice(open, close).matchAll(/(\w+):\s*'([^']+)'/g)) {
    map[m[1]] = m[2];
  }
  return map;
}

/** `fn NAME(...) { match ... }` with `Arm => Some("value")` arms -> { provider: value }. */
function parseRsMap(source, fnName) {
  const start = source.indexOf(`fn ${fnName}(`);
  assert.ok(start >= 0, `${fnName} not found in account_token.rs`);
  const body = source.slice(start, source.indexOf('\n}', start));
  const map = {};
  // The GitLab arm wraps its value in a block; the optional brace absorbs it.
  for (const m of body.matchAll(/OAuthProvider::(\w+)\s*=>\s*\{?\s*Some\("([^"]+)"\)/g)) {
    const provider = ARM_TO_PROVIDER[m[1]];
    assert.ok(provider, `unknown match arm OAuthProvider::${m[1]} — add it to ARM_TO_PROVIDER`);
    map[provider] = m[2];
  }
  return map;
}

const tsSource = readFileSync(TS_PATH, 'utf8');
const rsSource = readFileSync(RS_PATH, 'utf8');

test('the parser guards found real maps on both sides', () => {
  const tsIds = parseTsMap(tsSource, 'OAUTH_CLIENT_IDS');
  const rsIds = parseRsMap(rsSource, 'client_id_for');
  const tsSecrets = parseTsMap(tsSource, 'OAUTH_CLIENT_SECRETS');
  const rsSecrets = parseRsMap(rsSource, 'client_secret_for');
  assert.equal(Object.keys(tsIds).length, 4, 'the frontend ID map should carry four providers');
  assert.equal(Object.keys(rsIds).length, 4, 'the Rust ID map should carry the same four');
  assert.equal(Object.keys(tsSecrets).length, 2, 'the frontend secret map should carry two providers');
  assert.equal(Object.keys(rsSecrets).length, 2, 'the Rust secret map should carry the same two');
});

test('the client ID maps agree entry-for-entry', () => {
  assert.deepEqual(
    parseTsMap(tsSource, 'OAUTH_CLIENT_IDS'),
    parseRsMap(rsSource, 'client_id_for'),
    'OAUTH_CLIENT_IDS drifted from client_id_for — sign-in and the refresh grant would use different clients'
  );
});

test('the client secret maps agree entry-for-entry', () => {
  assert.deepEqual(
    parseTsMap(tsSource, 'OAUTH_CLIENT_SECRETS'),
    parseRsMap(rsSource, 'client_secret_for'),
    'OAUTH_CLIENT_SECRETS drifted from client_secret_for — one leg of the exchange would authenticate without the secret'
  );
});