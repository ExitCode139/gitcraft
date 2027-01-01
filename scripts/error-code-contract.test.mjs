/**
 * Error-code contract test.
 *
 * D6 moved thirteen frontend classification sites onto wire codes. The
 * failure mode this test kills: a code that drifts between the two
 * sides. A variant added in error.rs without the mapping (or an arm
 * renamed away) misroutes every frontend branch on it; a frontend
 * comparison against a phantom code -- the CANNOT_DELETE_CURRENT class
 * of bug -- can never fire; a new invented code nobody registered
 * rots the registry silently.
 *
 * The pins:
 *   1. every code literal the frontend references is in the registry
 *   2. the registry's backend half EQUALS error.rs's error_code() map,
 *      in both directions
 *   3. the frontend-constructed codes MINUS backend codes EQUAL the
 *      six-code FRONTEND_INVENTED whitelist, in both directions
 *
 * Plus the extractor's own self-tests: dumb, ambiguity-throwing,
 * self-tested -- the D1d lessons applied to the D6 extractor.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  BACKEND_ERROR_RS,
  REGISTRY_TS,
  extractErrorCodeLiterals,
  extractFrontendCodes,
  loadErrorCodeContract,
  parseBackendCodeMap,
  parseRegistryArray,
} from './error-code-contract.mjs';

// ---------------------------------------------------------------------------
// Extractor self-tests
// ---------------------------------------------------------------------------

test('captures every code form the frontend actually uses', () => {
  const source = `
if (result.error?.code === 'BRANCH_NOT_MERGED') {}
if (result.error?.code !== 'WORKTREE_DIRTY') {}
if (payload.errorCode === 'REBASE_CONFLICT') {}
const code = error.code;
if (code === 'MERGE_CONFLICT' || code === 'REBASE_CONFLICT') {}
const failure = { code: 'COMMAND_ERROR', message: 'x' };
let code = 'OPERATION_FAILED';
code = 'GIT_ERROR';
const resolved = errObj.code ?? 'COMMAND_ERROR';
const MERGE_CONFLICT_CODE = 'MERGE_CONFLICT';
`;
  const { compared, constructed, unresolved } = extractErrorCodeLiterals(
    source,
    'src/x.ts'
  );

  assert.deepEqual(
    compared.map((c) => c.code),
    [
      'BRANCH_NOT_MERGED',
      'WORKTREE_DIRTY',
      'REBASE_CONFLICT',
      'MERGE_CONFLICT',
      'REBASE_CONFLICT',
    ]
  );
  assert.deepEqual(
    constructed.map((c) => c.code),
    ['COMMAND_ERROR', 'OPERATION_FAILED', 'GIT_ERROR', 'COMMAND_ERROR']
  );
  assert.deepEqual(unresolved, []);
});

test('a const ref resolves against its def and an unresolvable one is flagged', () => {
  const source = `
const REMOTE_LIST_FAILED_CODE = 'REMOTE_LIST_FAILED';
if (result.error?.code === REMOTE_LIST_FAILED_CODE) {}
if (result.error?.code === GHOST_CODE) {}
`;
  const { compared, unresolved } = extractErrorCodeLiterals(source, 'src/x.ts');

  assert.deepEqual(
    compared.map((c) => c.code),
    ['REMOTE_LIST_FAILED']
  );
  assert.deepEqual(
    unresolved.map((u) => u.name),
    ['GHOST_CODE']
  );
});

test('prose and comments cannot pose as codes', () => {
  const source = `
// error.code === 'GHOST_FROM_COMMENT'
/** errorCode === 'GHOST_FROM_DOC' */
const message = 'Operation failed: branch is not fully merged';
showToast('MERGE_CONFLICT' + ' noise');
`;
  const { compared, constructed, unresolved } = extractErrorCodeLiterals(
    source,
    'src/x.ts'
  );

  assert.deepEqual(compared, []);
  assert.deepEqual(constructed, []);
  assert.deepEqual(unresolved, []);
});

test('an ambiguous const def throws instead of guessing', () => {
  const source = `
const STALE_CODE = 'GIT_ERROR';
const STALE_CODE = 'IO_ERROR';
`;
  assert.throws(
    () => extractErrorCodeLiterals(source, 'src/x.ts'),
    /defined twice with different values/
  );
});

test('parses the backend mapping, grouping variants under shared codes', () => {
  const source = `
enum GitCraftError { A, B, C, D { x: u8 } }
impl GitCraftError {
  fn error_code(&self) -> &'static str {
    match self {
      GitCraftError::A => "GIT_ERROR",
      GitCraftError::B => "OPERATION_TIMEOUT",
      GitCraftError::C => "OPERATION_TIMEOUT",
      GitCraftError::D { .. } => "NO_CREDENTIAL",
    }
  }
}
`;
  const map = parseBackendCodeMap(source);

  assert.equal(map.get('GIT_ERROR').length, 1);
  assert.deepEqual(map.get('OPERATION_TIMEOUT'), ['B', 'C']);
  assert.deepEqual(map.get('NO_CREDENTIAL'), ['D']);
  assert.equal(map.size, 3);
});

test('the backend parse fails loud when the mapping is gone or empty', () => {
  assert.throws(
    () => parseBackendCodeMap('enum GitCraftError { A }'),
    /no `fn error_code\(/
  );
  assert.throws(
    () =>
      parseBackendCodeMap(
        "fn error_code(&self) -> &'static str { match self { GitCraftError::A => other() } }"
      ),
    /no arms/
  );
});

test('the registry arrays parse, and a missing export fails loud', () => {
  const source = `
// ['GHOST']
export const BACKEND_ERROR_CODES = [
  'GIT_ERROR',
  'IO_ERROR',
];
export const FRONTEND_INVENTED_CODES = [
  'COMMAND_ERROR', // tauri-api.ts
  'CANCELLED',
];
`;
  assert.deepEqual(parseRegistryArray(source, 'BACKEND_ERROR_CODES'), [
    'GIT_ERROR',
    'IO_ERROR',
  ]);
  assert.deepEqual(parseRegistryArray(source, 'FRONTEND_INVENTED_CODES'), [
    'COMMAND_ERROR',
    'CANCELLED',
  ]);
  assert.throws(
    () => parseRegistryArray(source, 'MISSING_CODES'),
    /no `export const MISSING_CODES/
  );
});

// ---------------------------------------------------------------------------
// The pins
// ---------------------------------------------------------------------------

test('pin 1: every frontend code literal is in the registry', () => {
  const { frontend, backendRegistry, frontendRegistry } = loadErrorCodeContract();
  const registry = new Set([...backendRegistry, ...frontendRegistry]);

  const orphans = [];
  for (const code of [...frontend.compared.keys(), ...frontend.constructed.keys()].sort()) {
    if (!registry.has(code)) orphans.push(code);
  }
  assert.deepEqual(
    orphans,
    [],
    `frontend references codes the registry does not carry: ${orphans.join(', ')}`
  );
});

test('pin 2: the registry backend half equals error.rs, both directions', () => {
  const { backend, backendRegistry } = loadErrorCodeContract();

  const rustCodes = new Set(backend.keys());
  const registryCodes = new Set(backendRegistry);

  assert.equal(
    backendRegistry.length,
    registryCodes.size,
    'BACKEND_ERROR_CODES carries duplicates'
  );

  const missingInRegistry = [...rustCodes].filter((c) => !registryCodes.has(c)).sort();
  const unknownToRust = [...registryCodes].filter((c) => !rustCodes.has(c)).sort();
  assert.deepEqual(missingInRegistry, [], 'emitted by error.rs but unregistered');
  assert.deepEqual(unknownToRust, [], 'registered but error.rs never emits');
});

test('pin 3: the whitelist matches the scanned constructions, both directions', () => {
  const { frontend, backend, frontendRegistry } = loadErrorCodeContract();

  const constructed = new Set(frontend.constructed.keys());
  const whitelist = new Set(frontendRegistry);

  assert.equal(
    frontendRegistry.length,
    whitelist.size,
    'FRONTEND_INVENTED_CODES carries duplicates'
  );

  // Every constructed code that is NOT a backend code must be whitelisted
  // (OPERATION_CANCELLED and REMOTE_NOT_FOUND are constructed here but
  // are backend codes riding the wire -- the subtraction absorbs them).
  const unregistered = [...constructed]
    .filter((c) => !backend.has(c) && !whitelist.has(c))
    .sort();
  assert.deepEqual(
    unregistered,
    [],
    'frontend constructs codes with no whitelist entry'
  );

  // Every whitelist entry must have a construction site ...
  const stale = [...whitelist].filter((c) => !constructed.has(c)).sort();
  assert.deepEqual(stale, [], 'whitelist entries nothing constructs');

  // ... and a whitelist entry that is ALSO a backend code is exactly the
  // documented dual-origin set (BLOCKED: NetworkBlocked maps to it AND
  // the frontend constructs it at 7 sites).
  const dualOrigin = [...whitelist].filter((c) => backend.has(c)).sort();
  assert.deepEqual(dualOrigin, ['BLOCKED'], 'the dual-origin intersection moved');
});

test('no unresolved const refs anywhere in the frontend', () => {
  const { frontend } = loadErrorCodeContract();

  assert.deepEqual(
    frontend.unresolved,
    [],
    'a === SOME_CODE_CONST the extractor cannot resolve -- give the def ' +
      'a literal in the same file, or allowlist it with a reason'
  );
});

test('the real error.rs parses to the D6 mapping', () => {
  const map = parseBackendCodeMap(readFileSync(BACKEND_ERROR_RS, 'utf8'));

  // Spot pins beyond the set-equality: the D6 newcomers and the shared
  // timeout code's two variants.
  assert.deepEqual(map.get('BRANCH_NOT_MERGED'), ['BranchNotMerged']);
  assert.deepEqual(map.get('NO_CREDENTIAL'), ['CredentialNotConfigured']);
  assert.deepEqual(map.get('WORKTREE_DIRTY'), ['WorktreeDirty']);
  assert.deepEqual(
    map.get('OPERATION_TIMEOUT'),
    ['OperationTimeout', 'OperationTimeoutAfterChange']
  );
});

test('loadErrorCodeContract reads the real registry', () => {
  const { backendRegistry, frontendRegistry } = loadErrorCodeContract();

  assert.ok(backendRegistry.includes('GIT_ERROR'));
  assert.ok(frontendRegistry.includes('COMMAND_ERROR'));
  assert.ok(frontendRegistry.includes('CLIPBOARD_ERROR'));
  // The registry file exists where the contract says it does.
  assert.ok(REGISTRY_TS.endsWith('error-codes.ts'));
});