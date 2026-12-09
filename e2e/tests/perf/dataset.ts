import type { MockCommit } from '../../fixtures/tauri-mock';

/**
 * Synthetic 50k-commit dataset for the S3b perf scenarios (in-page twin of
 * scripts/gen-large-repo.mjs, same shape rules so mock-based profiling
 * matches the real-repo one):
 *
 * Invariants (asserted by e2e/tests/perf/graph.spec.ts — keep in sync):
 * - deterministic per seed: same {count, seed} → byte-identical output;
 * - ~20 branches, a merge into main every ~50 regular commits;
 * - authorCount = min(1000, max(50, floor(count/3))) distinct authors — the
 *   first `authorCount` commits each get a unique author (shuffled order),
 *   the rest draw Zipf-weighted from a hot top-100 slice (avatar-cache
 *   pressure, cap 500);
 * - every subject ≤ 72 chars; every 10th regular commit and every merge
 *   carries a >200-char body (truncation-cache pressure, cap 4000);
 * - timestamps strictly monotonic across ~2 years;
 * - oids are unique seeded 40-hex strings; parentIds form a valid DAG
 *   (a commit's parents are always older commits already emitted).
 */

export interface PerfDatasetOptions {
  /** Number of regular (non-merge) commits; merges are added on top. */
  count: number;
  /** Deterministic seed (default 42). */
  seed?: number;
}

export interface PerfDataset {
  /** Newest-first history, ready to inject as mock `commits`. */
  commits: MockCommit[];
  /** commits.length — every emitted commit is reachable from a ref. */
  commitTotal: number;
}

const BRANCH_COUNT = 20;
const MERGE_EVERY = 50;
const LONG_MSG_EVERY = 10;
const SPAN_SECONDS = 730 * 24 * 3600; // ~2 years
const BASE_EPOCH = Math.floor(Date.parse('2024-01-01T00:00:00Z') / 1000);
const FEATURE_WORDS = [
  'refine the layout pass',
  'harden the ipc bridge',
  'tune cache eviction',
  'repair the rebase editor',
  'align the status icons',
  'trim the boot sequence',
  'guard the watcher debounce',
  'rebuild the diff splitter',
  'flatten the menu tree',
  'polish the tab restore',
  'isolate the scan worker',
  'backport the ref parser',
];

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function authorCountFor(count: number): number {
  return Math.min(1000, Math.max(50, Math.floor(count / 3)));
}

function buildAuthorPicker(prng: () => number, count: number): (i: number) => string {
  const n = authorCountFor(count);
  const names: string[] = [];
  for (let i = 0; i < n; i++) names.push(`Contributor ${i}`);
  // Shuffle initial coverage so author identity ≠ commit order.
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(prng() * (i + 1));
    [names[i], names[j]] = [names[j], names[i]];
  }
  // Zipf tail over a hot top-100 slice.
  const tailSize = Math.min(100, n);
  const cumulative: number[] = [];
  let total = 0;
  for (let r = 0; r < tailSize; r++) {
    total += 1 / (r + 1);
    cumulative.push(total);
  }
  return (i: number) => {
    if (i < n) return names[i];
    const x = prng() * total;
    for (let r = 0; r < tailSize; r++) if (x < cumulative[r]) return names[r];
    return names[tailSize - 1];
  };
}

function makeOidGenerator(prng: () => number): () => string {
  const seen = new Set<string>();
  return () => {
    let oid = '';
    do {
      oid = '';
      for (let k = 0; k < 10; k++) {
        oid += Math.floor(prng() * 0x10000)
          .toString(16)
          .padStart(4, '0');
      }
    } while (seen.has(oid));
    seen.add(oid);
    return oid;
  };
}

function subjectFor(i: number, isMerge: boolean, feature?: string): string {
  if (isMerge) {
    return `Merge branch 'feature/integration-${i % 97}' into main`;
  }
  const word = FEATURE_WORDS[i % FEATURE_WORDS.length];
  return `${word.charAt(0).toUpperCase()}${word.slice(1)} (#${1000 + (i % 9000)})`;
}

function bodyFor(i: number, isMerge: boolean): string | null {
  if (isMerge) {
    return (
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
  return null;
}

export function buildPerfDataset(options: PerfDatasetOptions): PerfDataset {
  const { count } = options;
  const seed = options.seed ?? 42;
  if (!Number.isFinite(count) || count < 10) {
    throw new Error('count must be a number >= 10');
  }

  const prng = mulberry32(seed);
  const nextOid = makeOidGenerator(prng);
  const pickAuthor = buildAuthorPicker(prng, count);

  const branches = ['main'];
  for (let b = 1; b < BRANCH_COUNT; b++) {
    branches.push(`feature/b${String(b).padStart(2, '0')}`);
  }
  const headOid = new Map<string, string | null>(branches.map((b) => [b, null]));

  const totalPlanned = count + Math.floor((count - 1) / MERGE_EVERY);
  const step = SPAN_SECONDS / (totalPlanned + 2);
  let emitted = 0;

  // Chronological emission (same schedule as scripts/gen-large-repo.mjs).
  const chronological: MockCommit[] = [];

  const emit = (branch: string, isMerge: boolean, secondParentBranch?: string): void => {
    const ts = Math.floor(BASE_EPOCH + emitted * step);
    emitted += 1;
    const author = pickAuthor(emitted);
    const ident = {
      name: author,
      email: `${author.toLowerCase().replace(/ /g, '')}@example.com`,
      timestamp: ts,
    };
    const parents: string[] = [];
    const first = headOid.get(branch);
    if (first !== null && first !== undefined) parents.push(first);
    if (isMerge && secondParentBranch) {
      const second = headOid.get(secondParentBranch);
      if (second !== null && second !== undefined) parents.push(second);
    }
    const oid = nextOid();
    const subject = subjectFor(emitted, isMerge, secondParentBranch);
    const body = bodyFor(emitted, isMerge);
    chronological.push({
      oid,
      shortId: oid.slice(0, 7),
      message: body === null ? subject : `${subject}\n\n${body}`,
      summary: subject,
      body,
      author: { ...ident },
      committer: { ...ident },
      parentIds: parents,
      timestamp: ts,
    });
    headOid.set(branch, oid);
  };

  for (let i = 0; i < count; i++) {
    if (i > 0 && i % MERGE_EVERY === 0) {
      const feature = branches[1 + (Math.floor(i / MERGE_EVERY) % (branches.length - 1))];
      if (headOid.get(feature) !== null) {
        emit('main', true, feature);
      }
    }
    const branch = i % 3 === 0 ? 'main' : branches[1 + (i % (branches.length - 1))];
    emit(branch, false);
  }

  // The backend returns newest-first; layout/sort rely on that order.
  const commits = [...chronological].reverse();
  return { commits, commitTotal: commits.length };
}