/**
 * No-bare-client contract test (Batch B of the audit remediation).
 *
 * The failure this exists to catch: a reqwest client without a redirect
 * policy sneaks back into the tree, re-opening the redirect bypass — the
 * network gate judges the FIRST url of a request only, so a default-policy
 * client follows a 3xx to a host the gate never saw.
 *
 * All rules scan every `.rs` file under `src-tauri/src`, plus
 * `src-tauri/tests` and `src-tauri/build.rs`, with comments and string/char
 * literals blanked (via security-lock.mjs's `stripNonCode`, so doc-comment
 * mentions and error-message text never match):
 *
 *  1. No bare client constructors: `Client::new()`, `Client::default()`
 *     (Default follows up to 10 redirects), or the `ClientBuilder` type
 *     (`reqwest::ClientBuilder::new()`). Matched as bare tokens, so a file
 *     that does `use reqwest::Client;` and then writes `Client::new()` is
 *     caught exactly like the fully-qualified form. Every client comes from
 *     a provider_http factory.
 *  2. Every `Client::builder()` chain (fully-qualified or imported-bare;
 *     up to its first `.build()`) sets `.redirect(`. A builder that forgets
 *     the policy is the same bypass with extra steps.
 *  3. `build_plain_http_client`'s body sets neither `.timeout(` nor
 *     `.user_agent(`. The plain constructor exists for AI streaming, whose
 *     responses run past the standard 30s cap (reqwest's timeout covers the
 *     whole streamed body); a "cleanup" that adds the standard settings back
 *     here would silently cut live streams.
 *
 * Known limits of a source-scan contract (review is the backstop): a type
 * alias (`use reqwest::Client as C; C::new()`), a re-export, or a turbofish
 * (`Default::default::<reqwest::Client>()`) evade token matching; and rule 2's
 * `.redirect(` check is a substring, not a structural parse, so an unrelated
 * expression containing `.redirect(` between `builder()` and `.build()` would
 * pass. The tree is scanned on every `npm test` run, which keeps the honest
 * forms honest.
 */

import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { REPO_ROOT, stripNonCode } from './security-lock.mjs';

const SRC_DIR = join(REPO_ROOT, 'src-tauri', 'src');
const TESTS_DIR = join(REPO_ROOT, 'src-tauri', 'tests');
const BUILD_RS = join(REPO_ROOT, 'src-tauri', 'build.rs');
const PROVIDER_HTTP = join(SRC_DIR, 'services', 'provider_http.rs');

/** Every `.rs` file under `dir`, in stable order. */
function rustFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'target') out.push(...rustFiles(path));
    } else if (entry.isFile() && entry.name.endsWith('.rs')) {
      out.push(path);
    }
  }
  return out.sort();
}

const files = [
  ...rustFiles(SRC_DIR),
  ...(existsSync(TESTS_DIR) ? rustFiles(TESTS_DIR) : []),
  ...(existsSync(BUILD_RS) ? [BUILD_RS] : []),
];
// Sanity: the scan found the tree, not an empty directory.
assert.ok(files.length > 100, `expected a populated src tree, scanned ${files.length} files`);

const rel = (file) => file.slice(REPO_ROOT.length + 1).replaceAll('\\', '/');

/**
 * Token match for `Client`-type constructors: the token must not be glued to
 * a longer identifier (`MyClient::new()` is someone else's type), but a
 * `::`-qualified path (`reqwest::Client::new()`) still matches because the
 * preceding character is `:`.
 */
function findTokens(code, pattern) {
  const hits = [];
  const regex = new RegExp(`(?<![A-Za-z0-9_])${pattern.source}`, 'g');
  let m;
  while ((m = regex.exec(code)) !== null) {
    hits.push(m.index);
    if (m.index === regex.lastIndex) regex.lastIndex += 1; // zero-width safety
  }
  return hits;
}

test('no bare reqwest client constructors anywhere', () => {
  const offenders = [];
  for (const file of files) {
    const code = stripNonCode(readFileSync(file, 'utf8'));
    for (const pattern of [
      /Client::new\(\)/,
      /Client::default\(\)/,
      /ClientBuilder\b/,
    ]) {
      for (const index of findTokens(code, pattern)) {
        const line = code.slice(0, index).split('\n').length;
        offenders.push(`${rel(file)}:${line}`);
      }
    }
  }
  assert.deepEqual(
    offenders,
    [],
    'use provider_http::build_plain_http_client() (or build_provider_http_client() for provider APIs) instead of a bare client — bare clients follow redirects the gate never sees:\n' +
      offenders.join('\n')
  );
});

test('every Client::builder() chain sets a redirect policy', () => {
  const offenders = [];
  for (const file of files) {
    const code = stripNonCode(readFileSync(file, 'utf8'));
    // Matches both `reqwest::Client::builder()` and an imported-bare
    // `Client::builder()`; the lookbehind keeps `MyClient::builder()` out.
    const starts = findTokens(code, /Client::builder\(\)/);
    let resumeFrom = 0;
    for (const start of starts) {
      if (start < resumeFrom) continue; // inside a chain already judged
      const build = code.indexOf('.build()', start);
      assert.notEqual(build, -1, `unterminated builder chain at ${file}`);
      const chain = code.slice(start, build);
      if (!chain.includes('.redirect(')) {
        const line = code.slice(0, start).split('\n').length;
        offenders.push(`${rel(file)}:${line}`);
      }
      // Judge each chain once: resume after this chain's .build().
      resumeFrom = build + '.build()'.length;
    }
  }
  assert.deepEqual(
    offenders,
    [],
    'every builder chain must set .redirect(reqwest::redirect::Policy::none()) — a builder without it follows redirects to hosts the gate never saw:\n' +
      offenders.join('\n')
  );
});

test('build_plain_http_client carries no timeout and no user agent', () => {
  const code = stripNonCode(readFileSync(PROVIDER_HTTP, 'utf8'));
  const start = code.indexOf('pub fn build_plain_http_client()');
  assert.notEqual(start, -1, 'build_plain_http_client must exist in provider_http.rs');
  // Body = from the signature to the closing brace at depth 0.
  let depth = 0;
  let end = -1;
  for (let i = start; i < code.length; i++) {
    if (code[i] === '{') depth += 1;
    else if (code[i] === '}') {
      depth -= 1;
      if (depth === 0) {
        end = i + 1;
        break;
      }
    }
  }
  assert.notEqual(end, -1, 'unterminated build_plain_http_client body');
  const body = code.slice(start, end);
  for (const forbidden of ['.timeout(', '.user_agent(']) {
    assert.ok(
      !body.includes(forbidden),
      `build_plain_http_client must not set ${forbidden} — it serves AI streaming, whose responses run past the standard 30s cap`
    );
  }
});