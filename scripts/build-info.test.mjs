/**
 * Build-info generator contract test (build marker, spec 2026-12-21).
 *
 * The generator feeds `build-info.json`, which vite injects at dev/build
 * time; the pure functions below are the contract the marker depends on:
 *   - the version comes from package.json and degrades to 0.0.0;
 *   - the sub-version is the git commit count + short SHA (+N.gsha);
 *   - dirtiness counts tracked changes ONLY (the repo permanently carries
 *     one uncommittable untracked spec, which must never mark builds dirty);
 *   - the timestamp is a local ISO stamp, and the record shape is fixed so
 *     src/ui/build-info.ts can validate what it parses.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  createBuildInfoRecord,
  composeSubVersion,
  extractVersion,
  formatLocalIso,
  isDirtyStatus,
} from './generate-build-info.mjs';

test('extractVersion reads the package version and degrades to 0.0.0', () => {
  assert.equal(extractVersion({ version: '0.1.0' }), '0.1.0');
  assert.equal(extractVersion({ version: '' }), '0.0.0');
  assert.equal(extractVersion({}), '0.0.0');
  assert.equal(extractVersion(null), '0.0.0');
  assert.equal(extractVersion(undefined), '0.0.0');
});

test('composeSubVersion renders +count.gsha', () => {
  assert.equal(composeSubVersion(235, '8f3e2a1'), '+235.g8f3e2a1');
  assert.equal(composeSubVersion(0, '0000000'), '+0.g0000000');
});

test('isDirtyStatus ignores untracked entries', () => {
  assert.equal(isDirtyStatus(''), false);
  assert.equal(isDirtyStatus('\n'), false);
  // The permanent untracked spec must not mark every build dirty.
  assert.equal(isDirtyStatus('?? docs/superpowers/specs/2026-12-15-followup-cleanup-design.md\n'), false);
  assert.equal(isDirtyStatus(' M src/index.ts\n'), true);
  assert.equal(isDirtyStatus('M  src/index.ts\n'), true);
  assert.equal(isDirtyStatus('?? some/file.ts\n M src/other.ts\n'), true);
});

test('formatLocalIso renders a local stamp with offset', () => {
  const iso = formatLocalIso(new Date(2026, 11, 21, 4, 12, 33));
  assert.match(iso, /^2026-12-21T04:12:33[+-]\d{2}:\d{2}$/);
});

test('createBuildInfoRecord fixes the JSON shape', () => {
  const record = createBuildInfoRecord({
    version: '0.1.0',
    commitCount: 235,
    sha: '8f3e2a1',
    dirty: true,
    builtAt: '2026-12-21T04:12:33+08:00',
    dev: false,
  });
  assert.deepEqual(Object.keys(record).sort(), [
    'builtAt',
    'commitCount',
    'dev',
    'dirty',
    'sha',
    'version',
  ]);
  assert.equal(record.version, '0.1.0');
  assert.equal(record.commitCount, 235);
  assert.equal(record.sha, '8f3e2a1');
  assert.equal(record.dirty, true);
  assert.equal(record.builtAt, '2026-12-21T04:12:33+08:00');
  assert.equal(record.dev, false);
});