/**
 * Branding guard contract test.
 *
 * The failure this exists to catch: a "gitnado" reference surviving the rebrand
 * in source or user-visible strings (window titles, i18n, identifiers, menu
 * labels). Runs as part of `npm run test:contract`.
 *
 * The searched word is assembled from fragments on purpose: this file is
 * JavaScript source inside the tree the rename sweep walks, and a literal
 * spelling of the old brand would be rewritten by the sweep itself, silently
 * turning the guard into a no-op (or worse, into a "gitcraft" detector that
 * fails on every correct line). The fragments below are sweep-proof.
 */

import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const REPO_ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const SCAN_DIRS = ['src', join('src-tauri', 'src')];
const EXTENSIONS = new Set([
  '.ts', '.tsx', '.js', '.mjs', '.cjs', '.json', '.html', '.css', '.rs', '.toml',
]);
const OLD_BRAND = ['git', 'nado'].join('');
const OLD_BRAND_PATTERN = new RegExp(OLD_BRAND, 'i');

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      walk(full, out);
    } else if (EXTENSIONS.has(extname(entry))) {
      out.push(full);
    }
  }
  return out;
}

test(`no ${OLD_BRAND} references remain in src/ or src-tauri/src/`, () => {
  const offenders = [];
  for (const rel of SCAN_DIRS) {
    for (const file of walk(join(REPO_ROOT, rel))) {
      const lines = readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, i) => {
        if (OLD_BRAND_PATTERN.test(line)) {
          offenders.push(`${file.slice(REPO_ROOT.length + 1)}:${i + 1}: ${line.trim().slice(0, 100)}`);
        }
      });
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `${OLD_BRAND} references remain:\n${offenders.slice(0, 30).join('\n')}`,
  );
});

test('README and NOTICE carry the upstream attribution', () => {
  for (const doc of ['README.md', 'NOTICE']) {
    const text = readFileSync(join(REPO_ROOT, doc), 'utf8');
    assert.match(text, OLD_BRAND_PATTERN, `${doc} must mention the upstream ${OLD_BRAND}`);
    assert.match(text, /gitcraft/i, `${doc} must mention gitcraft`);
  }
});