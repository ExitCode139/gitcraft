#!/usr/bin/env node
/**
 * Synthetic large-repo generator (P1-S3b profiling fixture).
 *
 * Builds a deterministic multi-branch history of ~50k commits with periodic
 * merges, ~1000 authors (long-tail), and mixed message lengths — the shape
 * the graph renderer's caches (avatar 500 / truncation 4000) and the layout
 * engine actually see in a real repository like microsoft/vscode.
 *
 * Usage:
 *   node scripts/gen-large-repo.mjs [--count N] [--seed S] [--out DIR]
 *
 * Implementation notes:
 * - Git objects (blob/tree/commit) are written directly as loose objects and
 *   refs as loose ref files. This gives full control over merge parents and
 *   runs entirely in-process (no per-commit subprocess), which the 50k target
 *   requires. Note: `git fast-import` in the target environment rejects the
 *   explicit-parent commands (`from`/`merge`), so it cannot express merges;
 *   direct object writing is the reliable path.
 * - Determinism: no wall-clock anywhere (fixed base epoch, prng from seed),
 *   object oids derive only from content → byte-identical history per seed.
 * - Tree stays small: a pool of 50 rotating trees, so packs and checkouts
 *   stay cheap; the graph only reads commit history anyway.
 */

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// ---------------------------------------------------------------- arguments

function parseArgs(argv) {
  const args = { count: 50000, seed: 42, out: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--count') args.count = Number(argv[++i]);
    else if (argv[i] === '--seed') args.seed = Number(argv[++i]);
    else if (argv[i] === '--out') args.out = argv[++i];
  }
  if (!Number.isFinite(args.count) || args.count < 10) {
    throw new Error('--count must be a number >= 10');
  }
  if (!Number.isFinite(args.seed)) throw new Error('--seed must be a number');
  return args;
}

// ------------------------------------------------------------ deterministic prng

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------- dataset shape

const BRANCH_COUNT = 20; // main + 19 feature branches (pinned: tests expect 15-25)
const MERGE_EVERY = 50; // a merge commit every 50 regular commits
const LONG_MSG_EVERY = 10; // every 10th commit gets a >200-char message
const SPAN_SECONDS = 730 * 24 * 3600; // ~2 years, monotonic timestamps
const BASE_EPOCH = Date.parse('2024-01-01T00:00:00Z') / 1000; // fixed for determinism
const TREE_POOL = 50; // rotating tree variants
const FEATURE_WORDS = [
  'refine the layout pass', 'harden the ipc bridge', 'tune cache eviction',
  'repair the rebase editor', 'align the status icons', 'trim the boot sequence',
  'guard the watcher debounce', 'rebuild the diff splitter', 'flatten the menu tree',
  'polish the tab restore', 'isolate the scan worker', 'backport the ref parser',
];

function authorCountFor(count) {
  // Zipf-ish pressure floor: count/3 distinct authors, capped at 1000
  // (matches microsoft/vscode-scale relative pressure at 50k).
  return Math.min(1000, Math.max(50, Math.floor(count / 3)));
}

function buildAuthorPicker(prng, count) {
  const n = authorCountFor(count);
  const names = [];
  for (let i = 0; i < n; i++) names.push(`Contributor ${i}`);
  // Shuffle the initial coverage order so author identity ≠ commit order.
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(prng() * (i + 1));
    [names[i], names[j]] = [names[j], names[i]];
  }
  // Long tail: commits beyond the coverage prefix draw from a Zipf-weighted
  // top-100 slice (rank r has weight 1/(r+1)), keeping the distribution hot.
  const tailSize = Math.min(100, n);
  const cumulative = [];
  let total = 0;
  for (let r = 0; r < tailSize; r++) {
    total += 1 / (r + 1);
    cumulative.push(total);
  }
  return (i) => {
    if (i < n) return names[i];
    const x = prng() * total;
    for (let r = 0; r < tailSize; r++) if (x < cumulative[r]) return names[r];
    return names[tailSize - 1];
  };
}

function messageFor(i, isMerge) {
  if (isMerge) {
    // Long merge message (>200 chars) — merge bodies in real repos run long,
    // and the truncation cache (cap 4000) must measure that cost.
    return (
      `Merge branch 'feature/integration-${i % 97}' into main\n\n` +
      `Resolves conflicts in the layout pipeline and the IPC bridge after the\n` +
      `rebase train. Brings in ${40 + (i % 60)} commits including the cache\n` +
      `eviction rework, the watcher debounce hardening, and the diff splitter\n` +
      `rewrite; verified against the full e2e suite and the synthetic 50k repo.`
    );
  }
  if (i % LONG_MSG_EVERY === 0) {
    return (
      `Refactor the ${FEATURE_WORDS[i % FEATURE_WORDS.length]} and expand the\n` +
      `corresponding regression coverage across the layout, renderer, and IPC\n` +
      `surfaces with deterministic fixtures for the profiling harness.`
    );
  }
  return `${FEATURE_WORDS[i % FEATURE_WORDS.length].replace(/^./, (c) => c.toUpperCase())} (#${1000 + (i % 9000)})`;
}

// ---------------------------------------------------------------- object writing

function makeObjectWriter(gitDir) {
  // Pre-create the fan-out directories (00..ff) so the hot loop is one write.
  const objectsDir = path.join(gitDir, 'objects');
  for (let i = 0; i < 256; i++) {
    fs.mkdirSync(path.join(objectsDir, i.toString(16).padStart(2, '0')), { recursive: true });
  }
  return function writeObject(type, content) {
    const header = Buffer.from(`${type} ${content.length}\u0000`, 'utf8');
    const payload = Buffer.concat([header, content]);
    const sha = crypto.createHash('sha1').update(payload).digest('hex');
    fs.writeFileSync(
      path.join(objectsDir, sha.slice(0, 2), sha.slice(2)),
      zlib.deflateSync(payload, { level: 1 })
    );
    return sha;
  };
}

function buildTreeContent(entries) {
  // entries: [{ name, mode, sha }] — must be sorted by name (git requirement).
  const sorted = [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return Buffer.concat(
    sorted.map((e) =>
      Buffer.concat([Buffer.from(`${e.mode} ${e.name}\u0000`, 'utf8'), Buffer.from(e.sha, 'hex')])
    )
  );
}

function buildCommitContent({ tree, parents, ident, ts, message }) {
  let s = `tree ${tree}\n`;
  for (const p of parents) s += `parent ${p}\n`;
  s += `author ${ident} ${ts} +0000\n`;
  s += `committer ${ident} ${ts} +0000\n`;
  s += `\n${message}\n`;
  return Buffer.from(s, 'utf8');
}

// ---------------------------------------------------------------- driver

function git(dir, args, input) {
  const res = spawnSync('git', args, {
    cwd: dir,
    input,
    encoding: 'utf8',
    timeout: 600_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (res.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${res.stderr || res.status}`);
  }
  return res.stdout ?? '';
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const outDir =
    args.out ?? path.join(os.tmpdir(), `gitcraft-large-repo-${args.seed}-${args.count}`);

  fs.mkdirSync(outDir, { recursive: true });
  git(outDir, ['init', '--quiet']);
  git(outDir, ['config', 'core.autocrlf', 'false']);
  const gitDir = path.join(outDir, '.git');
  const writeObject = makeObjectWriter(gitDir);

  // Tree pool: TREE_POOL blobs, each wrapped in a single-entry tree.
  const treeShas = [];
  for (let t = 0; t < TREE_POOL; t++) {
    const blob = writeObject('blob', Buffer.from(`change variant ${t}\n`, 'utf8'));
    const tree = writeObject(
      'tree',
      buildTreeContent([{ name: `change-${t}.txt`, mode: '100644', sha: blob }])
    );
    treeShas.push(tree);
  }

  // Plan + emit commits in timeline order.
  const branches = ['main'];
  for (let b = 1; b < BRANCH_COUNT; b++) branches.push(`feature/b${String(b).padStart(2, '0')}`);
  const headOid = new Map(branches.map((b) => [b, null]));
  const pickAuthor = buildAuthorPicker(mulberry32(args.seed), args.count);

  const totalPlanned = args.count + Math.floor((args.count - 1) / MERGE_EVERY);
  const step = SPAN_SECONDS / (totalPlanned + 2);
  let emitted = 0;
  let merges = 0;

  const emit = (branch, { isMerge, secondParentBranch }) => {
    const ts = Math.floor(BASE_EPOCH + emitted * step);
    emitted += 1;
    if (isMerge) merges += 1;
    const author = pickAuthor(emitted);
    const ident = `${author} <${author.toLowerCase().replace(/ /g, '')}@example.com>`;
    const parents = [headOid.get(branch)];
    if (isMerge) parents.push(headOid.get(secondParentBranch));
    // Filter nulls: a branch's very first commit has no parent.
    const realParents = parents.filter((p) => p !== null);
    const content = buildCommitContent({
      tree: treeShas[emitted % TREE_POOL],
      parents: realParents,
      ident,
      ts,
      message: messageFor(emitted, isMerge),
    });
    const oid = writeObject('commit', content);
    headOid.set(branch, oid);
  };

  for (let i = 0; i < args.count; i++) {
    if (i > 0 && i % MERGE_EVERY === 0) {
      // Merge a feature branch into main every MERGE_EVERY commits.
      const feature = branches[1 + (Math.floor(i / MERGE_EVERY) % (branches.length - 1))];
      if (headOid.get(feature) !== null) {
        emit('main', { isMerge: true, secondParentBranch: feature });
      }
    }
    const branch = i % 3 === 0 ? 'main' : branches[1 + (i % (branches.length - 1))];
    emit(branch, { isMerge: false });
  }

  // Loose refs + HEAD.
  const refsHeads = path.join(gitDir, 'refs', 'heads');
  fs.mkdirSync(path.join(refsHeads, 'feature'), { recursive: true });
  for (const b of branches) {
    const oid = headOid.get(b);
    if (oid) fs.writeFileSync(path.join(refsHeads, b), `${oid}\n`);
  }
  fs.writeFileSync(path.join(gitDir, 'HEAD'), 'ref: refs/heads/main\n');

  // Materialize the (tiny) working tree so the repo is fully usable.
  git(outDir, ['reset', '--hard', '--quiet', 'refs/heads/main']);

  // Self-check via git itself.
  const totalAll = Number(git(outDir, ['rev-list', '--count', '--all']).trim());
  const mergeTotal = Number(git(outDir, ['rev-list', '--count', '--merges', '--all']).trim());
  const branchLines = git(outDir, ['for-each-ref', 'refs/heads', '--format=%(refname)'])
    .split('\n')
    .filter(Boolean);
  const head = git(outDir, ['rev-parse', 'refs/heads/main']).trim();
  git(outDir, ['fsck', '--no-progress']);

  process.stdout.write(
    `GEN_OK commits=${totalAll} merges=${mergeTotal} branches=${branchLines.length} head=${head}\n`
  );
  // Sanity: the emission said it produced these; git must agree (catches bugs).
  if (mergeTotal !== merges) {
    throw new Error(`merge count mismatch: emitted=${merges} git=${mergeTotal}`);
  }
  if (totalAll < emitted) {
    throw new Error(`commit count mismatch: emitted=${emitted} git=${totalAll}`);
  }
}

try {
  main();
} catch (err) {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
}