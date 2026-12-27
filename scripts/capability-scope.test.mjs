/**
 * Capability-scope contract test (batch D1a, audit defense-in-depth).
 *
 * The failure this exists to catch: the webview capability surface re-widens
 * silently -- a "convenient" re-add of a permission the webview does not use
 * (or a flip of withGlobalTauri back on) enlarges the blast radius of any
 * future XSS without a reviewed decision. D1a narrowed the surface to what
 * the frontend demonstrably calls; this test pins the narrowed state in both
 * directions.
 *
 *  1. ABSENT: the five fs permissions and deep-link:allow-register that D1a
 *     removed (zero webview callers; the only fs consumer is workspace
 *     import/export in ui-workspace-manager-dialog.ts) must not come back.
 *  2. PRESENT: the grants the app needs must not be over-narrowed away.
 *     These assertions also prove the parser actually sees the permissions
 *     list: an absence-only test would pass vacuously if parsing silently
 *     missed entries (including the fs:scope object entry).
 *  3. withGlobalTauri must not be true (zero __TAURI__ references in
 *     src/e2e; the frontend uses ES imports). If a future Tauri version
 *     genuinely needs the global object, this test is where that decision
 *     gets revisited -- with evidence, not by accident.
 *
 * Known limits: this pins the FILE, not runtime enforcement (only the real
 * Tauri webview enforces capabilities; e2e runs browser-mocked). The runtime
 * smoke (tauri dev: app start + workspace export/import round-trip) is the
 * companion check, per the spec's fallback ruling.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { REPO_ROOT } from './security-lock.mjs';

const CAPABILITY = join(REPO_ROOT, 'src-tauri', 'capabilities', 'default.json');
const TAURI_CONF = join(REPO_ROOT, 'src-tauri', 'tauri.conf.json');

const capability = JSON.parse(readFileSync(CAPABILITY, 'utf8'));
const conf = JSON.parse(readFileSync(TAURI_CONF, 'utf8'));

// Every permission entry mapped to its identifier, whichever form it takes
// (bare string, or {identifier, ...} object). A DEAD check that only saw
// string entries would miss a re-widening that re-adds a grant in object
// form -- Tauri v2 accepts both -- which is the exact failure this pin
// exists to catch. The fs:scope object entry is still checked separately
// below so a scope glob cannot hide behind the split.
const permissionIds = capability.permissions.map((p) =>
  typeof p === 'string' ? p : (p && p.identifier) || ''
);

const DEAD = [
  'fs:allow-exists',
  'fs:allow-mkdir',
  'fs:allow-remove',
  'fs:allow-rename',
  'fs:allow-copy-file',
  'deep-link:allow-register',
];

const NEEDED = [
  'fs:allow-read-text-file',
  'fs:allow-write-text-file',
  'shell:allow-open',
  'core:default',
  'deep-link:default',
];

test('dead permissions stay removed', () => {
  const returned = DEAD.filter((p) => permissionIds.includes(p));
  assert.deepEqual(
    returned,
    [],
    'D1a removed these grants (zero webview callers); re-adding one re-widens the XSS blast radius without a reviewed decision:\n' +
      returned.join('\n')
  );
});

test('needed permissions are not over-narrowed', () => {
  const missing = NEEDED.filter((p) => !permissionIds.includes(p));
  assert.deepEqual(
    missing,
    [],
    'the app needs these; removing them breaks real features:\n' + missing.join('\n')
  );
});

test('fs scope is present and keeps $HOME/**', () => {
  const scope = capability.permissions.find(
    (p) => p !== null && typeof p === 'object' && p.identifier === 'fs:scope'
  );
  assert.ok(scope, 'the fs:scope entry must exist (workspace export needs it)');
  assert.ok(
    Array.isArray(scope.allow) && scope.allow.includes('$HOME/**'),
    'fs:scope must keep $HOME/** in its allow list -- export targets are user-chosen paths'
  );
});

test('withGlobalTauri is not enabled', () => {
  assert.notEqual(
    conf.app.withGlobalTauri,
    true,
    'zero __TAURI__ references in src/e2e; if a Tauri version genuinely needs the global, revisit here with evidence'
  );
});