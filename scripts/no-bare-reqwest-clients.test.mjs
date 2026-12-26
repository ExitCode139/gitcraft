/**
 * No-bare-client contract test (Batch B of the audit remediation).
 *
 * The failure this exists to catch: a new `reqwest::Client::new()` sneaks back
 * into the tree, re-opening the redirect bypass — the network gate judges the
 * FIRST url of a request only, so a default-policy client follows a 3xx to a
 * host the gate never saw.
 *
 * Three rules, all scanned over every `.rs` file under `src-tauri/src` with
 * comments and string/char literals blanked (via security-lock.mjs's
 * `stripNonCode`, so doc-comment mentions and error-message text never
 * match):
 *
 *  1. No `reqwest::Client::new()` anywhere. Every client comes from a
 *     provider_http factory.
 *  2. Every `reqwest::Client::builder()` chain (up to its first `.build()`)
 *     sets `.redirect(`. A builder that forgets the policy is the same
 *     bypass with extra steps.
 *  3. `build_plain_http_client`'s body sets neither `.timeout(` nor
 *     `.user_agent(`. The plain constructor exists for AI streaming, whose
 *     responses run past the standard 30s cap (reqwest's timeout covers the
 *     whole streamed body); a "cleanup" that adds the standard settings back
 *     here would silently cut live streams.
 */

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { REPO_ROOT, stripNonCode } from './security-lock.mjs';

const SRC_DIR = join(REPO_ROOT, 'src-tauri', 'src');
const PROVIDER_HTTP = join(SRC_DIR, 'services', 'provider_http.rs');

/** Every `.rs` file under src-tauri/src, in stable order. */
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

const files = rustFiles(SRC_DIR);
// Sanity: the scan found the tree, not an empty directory.
assert.ok(files.length > 100, `expected a populated src tree, scanned ${files.length} files`);

test('no bare reqwest::Client::new() anywhere in src-tauri/src', () => {
  const offenders = [];
  for (const file of files) {
    const code = stripNonCode(readFileSync(file, 'utf8'));
    const lines = code.split('\n');
    lines.forEach((line, i) => {
      if (line.includes('reqwest::Client::new()')) {
        const rel = file.slice(REPO_ROOT.length + 1).replaceAll('\\', '/');
        offenders.push(`${rel}:${i + 1}`);
      }
    });
  }
  assert.deepEqual(
    offenders,
    [],
    'use provider_http::build_plain_http_client() (or build_provider_http_client() for provider APIs) instead of a bare client — bare clients follow redirects the gate never sees:\n' +
      offenders.join('\n')
  );
});

test('every reqwest::Client::builder() chain sets a redirect policy', () => {
  const offenders = [];
  for (const file of files) {
    const code = stripNonCode(readFileSync(file, 'utf8'));
    let from = 0;
    for (;;) {
      const start = code.indexOf('reqwest::Client::builder()', from);
      if (start === -1) break;
      const build = code.indexOf('.build()', start);
      assert.notEqual(build, -1, `unterminated builder chain at ${file}`);
      const chain = code.slice(start, build);
      if (!chain.includes('.redirect(')) {
        const rel = file.slice(REPO_ROOT.length + 1).replaceAll('\\', '/');
        const line = code.slice(0, start).split('\n').length;
        offenders.push(`${rel}:${line}`);
      }
      from = build + '.build()'.length;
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