/**
 * gen-large-repo.mjs contract tests (S3b profiling fixture).
 * Runs the generator at a small count and pins the invariants the perf
 * harness and baseline numbers depend on: determinism (same seed → same
 * history), commit/merge/branch shape, and author diversity (the avatar
 * and truncation caches must see real pressure, not 8 uniform authors).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./gen-large-repo.mjs', import.meta.url));

function runGenerator(outDir, { count, seed }) {
  const stdout = execFileSync(
    process.execPath,
    [SCRIPT, '--count', String(count), '--seed', String(seed), '--out', outDir],
    { encoding: 'utf8', timeout: 120_000, maxBuffer: 16 * 1024 * 1024 }
  );
  const line = stdout.trim().split('\n').pop();
  const m = /^GEN_OK commits=(\d+) merges=(\d+) branches=(\d+) head=([0-9a-f]{40})$/.exec(line);
  assert.ok(m, `generator must end with a GEN_OK line, got: ${line}`);
  return {
    commits: Number(m[1]),
    merges: Number(m[2]),
    branches: Number(m[3]),
    head: m[4],
    stdout,
  };
}

function git(dir, ...args) {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8', timeout: 60_000 }).trim();
}

function tmpDir(name) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `genrepo-test-${name}-`));
}

test('same seed produces a byte-identical history (determinism)', () => {
  const a = tmpDir('a');
  const b = tmpDir('b');
  const ra = runGenerator(a, { count: 600, seed: 7 });
  const rb = runGenerator(b, { count: 600, seed: 7 });
  assert.equal(ra.head, rb.head, 'HEAD oid must match across runs');
  assert.equal(
    git(a, 'rev-list', '--all'),
    git(b, 'rev-list', '--all'),
    'full object history must match'
  );
});

test('commit count, merges and branch count match the pinned shape', () => {
  const dir = tmpDir('shape');
  const res = runGenerator(dir, { count: 600, seed: 7 });

  const totalAll = Number(git(dir, 'rev-list', '--count', '--all'));
  assert.ok(totalAll >= 600, `expected >= 600 commits across all refs, got ${totalAll}`);

  const merges = Number(git(dir, 'rev-list', '--count', '--merges', '--all'));
  assert.ok(merges > 0, 'the dataset must contain merge commits');
  assert.equal(merges, res.merges, 'reported merge count must match git');

  const branches = git(dir, 'for-each-ref', 'refs/heads', '--format=%(refname)').split('\n');
  assert.ok(branches.length >= 15 && branches.length <= 25, `expected ~20 branches, got ${branches.length}`);
  assert.equal(branches.length, res.branches, 'reported branch count must match git');
});

test('author diversity stresses the avatar/truncation caches', () => {
  const dir = tmpDir('authors');
  runGenerator(dir, { count: 600, seed: 7 });
  // count=600 → pinned floor is 200 distinct authors (min(count/3, 1000)).
  const authors = new Set(
    git(dir, 'log', '--all', '--format=%an').split('\n').filter(Boolean)
  );
  assert.ok(authors.size >= 200, `expected >= 200 distinct authors, got ${authors.size}`);
});

test('commit dates are monotonic and span roughly two years', () => {
  const dir = tmpDir('dates');
  runGenerator(dir, { count: 600, seed: 7 });
  const times = git(dir, 'log', '--all', '--format=%ct')
    .split('\n')
    .filter(Boolean)
    .map(Number);
  assert.ok(times.length >= 600);
  assert.ok(Math.max(...times) - Math.min(...times) > 365 * 24 * 3600, 'span must exceed one year');
  // Monotonicity: replaying along any first-parent chain must never go backwards.
  const heads = git(dir, 'for-each-ref', 'refs/heads', '--format=%(objectname)').split('\n');
  for (const h of heads.slice(0, 5)) {
    const chain = git(dir, 'log', '--first-parent', '--format=%ct', h)
      .split('\n')
      .filter(Boolean)
      .map(Number);
    for (let i = 1; i < chain.length; i++) {
      assert.ok(chain[i] <= chain[i - 1], 'dates must be monotonic along a first-parent chain');
    }
  }
});