#!/usr/bin/env node
/**
 * Build-info generator (build marker, spec 2026-12-21-build-marker).
 *
 * Writes repo-root `build-info.json` (gitignored) with the per-build
 * identity: base version (package.json), sub-version (git commit count +
 * short SHA), dirty flag, and the local generation timestamp. vite reads
 * the file at config time and injects it via `define` (see vite.config.ts);
 * src/ui/build-info.ts consumes the injected value.
 *
 * Runs automatically through the npm hooks: `prebuild` (plain) and `predev`
 * (`--dev`, which marks the record so dev windows can show "(dev)" in the
 * title). Outside git the record degrades to +0.g0000000 instead of
 * failing the build.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));

/** The package version when present, else the neutral fallback. */
export function extractVersion(pkg) {
  return typeof pkg?.version === 'string' && pkg.version ? pkg.version : '0.0.0';
}

/** The sub-version marker: git commit count + short SHA (describe-style g). */
export function composeSubVersion(commitCount, sha) {
  return `+${commitCount}.g${sha}`;
}

/**
 * Dirty = any tracked change. Untracked entries (`??`) are ignored on
 * purpose: the repo permanently carries one uncommittable untracked spec,
 * and it must never mark every build dirty.
 */
export function isDirtyStatus(porcelain) {
  return porcelain
    .split('\n')
    .filter(Boolean)
    .some((line) => !line.startsWith('??'));
}

/** Local ISO stamp with offset, e.g. 2026-12-21T04:12:33+08:00. */
export function formatLocalIso(date) {
  const pad = (n) => String(n).padStart(2, '0');
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  );
}

/** The fixed record shape src/ui/build-info.ts validates against. */
export function createBuildInfoRecord({ version, commitCount, sha, dirty, builtAt, dev }) {
  return { version, commitCount, sha, dirty, builtAt, dev };
}

function git(args) {
  return execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8' }).trim();
}

/**
 * Collect the marker data and write build-info.json. Returns the record.
 * Any git failure degrades the identity (count 0 / sha 0000000 / clean)
 * rather than breaking `npm run build` or `npm run dev`.
 */
export function generateBuildInfo({ dev = false } = {}) {
  const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));

  let commitCount = 0;
  let sha = '0000000';
  let dirty = false;
  try {
    commitCount = Number(git(['rev-list', '--count', 'HEAD']));
    sha = git(['rev-parse', '--short', 'HEAD']);
    dirty = isDirtyStatus(git(['status', '--porcelain']));
  } catch {
    // Not a git checkout (or git unavailable): degrade, never fail the build.
  }

  const record = createBuildInfoRecord({
    version: extractVersion(pkg),
    commitCount: Number.isFinite(commitCount) ? commitCount : 0,
    sha: sha || '0000000',
    dirty,
    builtAt: formatLocalIso(new Date()),
    dev,
  });

  writeFileSync(join(repoRoot, 'build-info.json'), `${JSON.stringify(record, null, 2)}\n`);
  return record;
}

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  const record = generateBuildInfo({ dev: process.argv.includes('--dev') });
  console.log(
    `build-info: ${record.version}${composeSubVersion(record.commitCount, record.sha)}` +
      `${record.dirty ? '.dirty' : ''}${record.dev ? ' (dev)' : ''} @ ${record.builtAt}`
  );
}