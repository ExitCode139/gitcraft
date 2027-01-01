/**
 * Error-code contract extraction.
 *
 * D6 moved the frontend's message-classification rungs onto wire codes:
 * thirteen sites now branch on `error.code` instead of matching prose. A
 * code that drifts -- a variant renamed in Rust without the mapping
 * following, a frontend comparison against a phantom, a new invented code
 * nobody registered -- passes every other test and misroutes only in a
 * real build, at the moment a user clicks the button. This module
 * extracts both halves of the contract from source so
 * `scripts/error-code-contract.test.mjs` can pin them:
 *
 *   - every SCREAMING_CASE literal the frontend COMPARES against a code
 *     channel, and every one it CONSTRUCTS
 *   - every code the backend's single error_code() mapping emits
 *
 * The parsing is deliberately syntactic (no TypeScript or Rust compiler),
 * mirroring ipc-contract.mjs's discipline:
 *
 *   - only literals in SCREAMING_CASE adjacent to a code token are
 *     captured, so prose ("Operation failed: ...") cannot pose as a code
 *   - `=== SOME_CODE_CONST` references are resolved against const defs in
 *     the same file; an unresolvable one is FLAGGED, not silently missed
 *   - the backend parse throws when error.rs grows a second mapping or
 *     the fn disappears, rather than pinning an empty set
 *
 * The registry lives in src/services/error-codes.ts (it documents the
 * codes for humans too); this module reads its exported arrays back out.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { blankComments } from './ipc-contract.mjs';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const SRC_DIR = join(REPO_ROOT, 'src');
export const BACKEND_ERROR_RS = join(
  REPO_ROOT,
  'src-tauri',
  'src',
  'error.rs'
);
export const REGISTRY_TS = join(REPO_ROOT, 'src', 'services', 'error-codes.ts');

/** A SCREAMING_CASE code literal: uppercase, digits, underscores. */
const CODE = '[A-Z][A-Z0-9_]*';

/**
 * The capture forms, in the order the test suite documents them. Each is
 * anchored on a code-channel token so a bare `'MERGE_CONFLICT'` string in
 * prose is not captured.
 */
const FORMS = {
  // `error.code === 'X'`, `result.error?.code !== 'X'`,
  // `errorCode === 'X'`, and the local-variable form
  // `code === 'X'` (remote-operations.service.ts's destructure).
  compared: new RegExp(`\\b(?:code|errorCode)\\s*!?={2,3}\\s*['"](${CODE})['"]`, 'g'),
  // Object construction: `{ code: 'X', message }`.
  constructedObject: new RegExp(`\\bcode\\s*:\\s*['"](${CODE})['"]`, 'g'),
  // Assignment construction: `let code = 'X'` / `code = 'X'`
  // (tauri-api.ts's COMMAND_ERROR default).
  constructedAssign: new RegExp(`\\bcode\\s*=\\s*['"](${CODE})['"]`, 'g'),
  // `errObj.code ?? 'X'` -- the fallback half of a default.
  constructedNullish: new RegExp(`\\bcode\\s*\\?\\?\\s*['"](${CODE})['"]`, 'g'),
  // `const MERGE_CONFLICT_CODE = 'MERGE_CONFLICT'`.
  constDef: new RegExp(
    `\\bconst\\s+(\\w*CODE\\w*)\\s*(?::\\s*string)?\\s*=\\s*['"](${CODE})['"]`,
    'g'
  ),
  // `error.code === SOME_CODE_CONST` -- an identifier, not a literal.
  constRef: new RegExp(
    `\\b(?:code|errorCode)\\s*!?={2,3}\\s*([A-Z][A-Z0-9_]*)\\b`,
    'g'
  ),
};

/** A line number for a character index. */
function lineOf(source, index) {
  let line = 1;
  for (let i = 0; i < index && i < source.length; i += 1) {
    if (source[i] === '\n') line += 1;
  }
  return line;
}

/**
 * Extract every error-code literal one TypeScript source file references.
 *
 * @param {string} source raw file contents
 * @param {string} file repo-relative path, used in reported locations
 * @returns {{ compared: Array<{code: string, file: string, line: number}>,
 *             constructed: Array<{code: string, file: string, line: number}>,
 *             unresolved: Array<{name: string, file: string, line: number}> }}
 * @throws when the same `*CODE*` const name is defined twice with
 *   different literal values -- an ambiguity the flagging cannot resolve.
 */
export function extractErrorCodeLiterals(source, file) {
  const clean = blankComments(source);
  const compared = [];
  const constructed = [];
  const unresolved = [];

  const collect = (regex, bucket) => {
    regex.lastIndex = 0;
    let match;
    while ((match = regex.exec(clean)) !== null) {
      const code = match[2] ?? match[1];
      bucket.push({ code, file, line: lineOf(clean, match.index) });
    }
  };

  collect(FORMS.compared, compared);
  collect(FORMS.constructedObject, constructed);
  collect(FORMS.constructedAssign, constructed);
  collect(FORMS.constructedNullish, constructed);

  // Const defs: name -> literal value. Same name twice with different
  // values is an ambiguity, not a last-one-wins.
  const constValues = new Map();
  FORMS.constDef.lastIndex = 0;
  let def;
  while ((def = FORMS.constDef.exec(clean)) !== null) {
    const name = def[1];
    const value = def[2];
    const known = constValues.get(name);
    if (known !== undefined && known !== value) {
      throw new Error(
        `extractErrorCodeLiterals: "${name}" is defined twice with ` +
          `different values (${known} vs ${value}) in ${file}`
      );
    }
    constValues.set(name, value);
  }

  // Const refs: a ref that resolves against a def above IS a code
  // reference and joins `compared` with the resolved value; anything
  // else goes on the flag list so the test fails on it rather than
  // missing a code the const hides.
  FORMS.constRef.lastIndex = 0;
  let ref;
  while ((ref = FORMS.constRef.exec(clean)) !== null) {
    const name = ref[1];
    if (constValues.has(name)) {
      compared.push({
        code: constValues.get(name),
        file,
        line: lineOf(clean, ref.index),
      });
      continue;
    }
    unresolved.push({ name, file, line: lineOf(clean, ref.index) });
  }

  return { compared, constructed, unresolved };
}

/** Recursively collect the frontend sources that may reference codes. */
export function collectFrontendSources(dir = SRC_DIR) {
  const files = [];

  const walk = (current) => {
    for (const entry of readdirSync(current).sort()) {
      const full = join(current, entry);
      if (statSync(full).isDirectory()) {
        if (entry === '__tests__' || entry === 'node_modules') continue;
        walk(full);
        continue;
      }
      if (!entry.endsWith('.ts') || entry.endsWith('.test.ts')) continue;
      files.push(full);
    }
  };

  walk(dir);
  return files;
}

/**
 * Extract the frontend half of the contract across every source file.
 *
 * @returns {{ compared: Map<string, Array>, constructed: Map<string, Array>,
 *             unresolved: Array }}
 */
export function extractFrontendCodes(files = collectFrontendSources()) {
  const compared = new Map();
  const constructed = new Map();
  const unresolved = [];

  const add = (map, hit) => {
    const sites = map.get(hit.code) ?? [];
    sites.push({ file: hit.file, line: hit.line });
    map.set(hit.code, sites);
  };

  for (const full of files) {
    const rel = relative(REPO_ROOT, full).split(sep).join('/');
    const result = extractErrorCodeLiterals(readFileSync(full, 'utf8'), rel);
    for (const hit of result.compared) add(compared, hit);
    for (const hit of result.constructed) add(constructed, hit);
    unresolved.push(...result.unresolved);
  }

  return { compared, constructed, unresolved };
}

/** Strip Rust comments (block and line), preserving positions. */
function stripRustComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/\/\/[^\n]*/g, (m) => ' '.repeat(m.length));
}

/**
 * Extract the backend half: every code the `error_code()` mapping in
 * error.rs emits, with the variants that produce it. The mapping is the
 * SINGLE source of wire codes since D6 Task 1 (From and Serialize both
 * call it), so parsing it pins the whole backend side.
 *
 * @param {string} source contents of src-tauri/src/error.rs
 * @returns {Map<string, string[]>} code -> variant names
 * @throws when the fn disappears or yields no arms -- an empty parse must
 *   not masquerade as "the backend emits nothing".
 */
export function parseBackendCodeMap(source) {
  const clean = stripRustComments(source);
  const fnMatch = /fn\s+error_code\s*\(/.exec(clean);
  if (!fnMatch) {
    throw new Error(
      'parseBackendCodeMap: no `fn error_code(` found in error.rs -- ' +
        'the mapping D6 deduplicated onto has moved or been renamed'
    );
  }

  // Walk from the fn's first `{` to its matching close.
  let i = clean.indexOf('{', fnMatch.index);
  if (i === -1) throw new Error('parseBackendCodeMap: unterminated fn body');
  let depth = 0;
  const start = i;
  while (i < clean.length) {
    const ch = clean[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) break;
    } else if (ch === '"') {
      // Skip string literals so a code string's braces cannot confuse depth.
      i += 1;
      while (i < clean.length && clean[i] !== '"') {
        if (clean[i] === '\\') i += 1;
        i += 1;
      }
    }
    i += 1;
  }
  const body = clean.slice(start, i + 1);

  // Tuple arms (`GitCraftError::Git(_) =>`) and struct arms
  // (`GitCraftError::CredentialNotConfigured { .. } =>`) alike: everything
  // between the variant name and the `=>` holds no `=`.
  const arm = /GitCraftError::(\w+)[^=]*?=>\s*"([A-Z][A-Z0-9_]*)"/g;
  const map = new Map();
  let match;
  while ((match = arm.exec(body)) !== null) {
    const variants = map.get(match[2]) ?? [];
    variants.push(match[1]);
    map.set(match[2], variants);
  }

  if (map.size === 0) {
    throw new Error(
      'parseBackendCodeMap: error_code() yielded no arms -- the arm ' +
        'pattern no longer matches the mapping'
    );
  }

  return map;
}

/**
 * Read the registry's exported arrays back out of error-codes.ts. The
 * registry is TS (it documents the codes for humans); the arrays hold
 * nothing but plain string literals, so the block between `[` and `]`
 * yields every quoted literal.
 *
 * @param {string} source contents of src/services/error-codes.ts
 * @param {string} name exported const name
 * @returns {string[]} the array's literals
 * @throws when the export is missing (renamed away) -- stale reads must
 *   not silently produce an empty registry half.
 */
export function parseRegistryArray(source, name) {
  const clean = blankComments(source);
  const exportRe = new RegExp(
    `export\\s+const\\s+${name}\\b[^=]*=\\s*\\[`
  );
  const match = exportRe.exec(clean);
  if (!match) {
    throw new Error(`parseRegistryArray: no \`export const ${name} = [\``);
  }
  let i = match.index + match[0].length;
  let depth = 1;
  const start = i;
  while (i < clean.length && depth > 0) {
    const ch = clean[i];
    if (ch === '[') depth += 1;
    else if (ch === ']') depth -= 1;
    else if (ch === '"' || ch === "'" || ch === '`') {
      // String literal: skip it so brackets inside cannot confuse depth.
      const quote = ch;
      i += 1;
      while (i < clean.length && clean[i] !== quote) {
        if (clean[i] === '\\') i += 1;
        i += 1;
      }
    }
    i += 1;
  }
  if (depth !== 0) {
    throw new Error(`parseRegistryArray: unterminated array for ${name}`);
  }
  const body = clean.slice(start, i - 1);
  const literal = /['"]([A-Z][A-Z0-9_]*)['"]/g;
  const values = [];
  let lit;
  while ((lit = literal.exec(body)) !== null) values.push(lit[1]);
  return values;
}

/** Read every half of the contract from the repository. */
export function loadErrorCodeContract() {
  const frontend = extractFrontendCodes();
  const backend = parseBackendCodeMap(readFileSync(BACKEND_ERROR_RS, 'utf8'));
  const registrySource = readFileSync(REGISTRY_TS, 'utf8');
  const backendRegistry = parseRegistryArray(registrySource, 'BACKEND_ERROR_CODES');
  const frontendRegistry = parseRegistryArray(
    registrySource,
    'FRONTEND_INVENTED_CODES'
  );
  return { frontend, backend, backendRegistry, frontendRegistry };
}