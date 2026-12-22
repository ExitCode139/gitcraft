/**
 * Localisation coverage contract.
 *
 * The `@lit/localize` message id is a hash of the SOURCE TEXT, so a branch that
 * re-words a string that was already translated silently detaches its
 * translation: the merge is clean, the id changes, and the localised UI falls
 * back to English for that one string. Nothing else in the repository notices.
 *
 * This module derives the truth from both halves instead of a hand-kept list:
 *   - every `msg()` call site in `src/**` (the ids the app will look up), and
 *   - every entry in each generated target-locale bundle (the ids it can answer).
 * A test asserts the two sets are equal per locale, so both drift (a source
 * string with no translation) and orphans (a translation with no source string)
 * fail.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';
import { generateMsgId } from '@lit/localize/internal/id-generation.js';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const SRC_DIR = join(REPO_ROOT, 'src');
/** Every non-source locale the app ships; each is checked for completeness. */
export const TARGET_LOCALES = ['fr', 'es', 'zh'];
export const templatesFile = (locale) => join(REPO_ROOT, 'src/i18n/generated/locales', `${locale}.ts`);
export const xliffFile = (locale) => join(REPO_ROOT, 'src/i18n/xliff', `${locale}.xlf`);
export const LOCALISATION_DOC = join(REPO_ROOT, 'docs/localisation.md');

/**
 * `inputFiles` as lit-localize.json states it. Kept literal so a change to the
 * config that this module does not follow shows up as a failing assertion
 * rather than as a silently narrower scan.
 */
export const EXPECTED_INPUT_FILES = ['src/**/*.ts', '!src/**/*.test.ts', '!src/i18n/generated/**'];

/** What lit-localize.json actually says today. */
export function configuredInputFiles(file = join(REPO_ROOT, 'lit-localize.json')) {
  return JSON.parse(readFileSync(file, 'utf8')).inputFiles;
}

/** The same set of files EXPECTED_INPUT_FILES selects, given a path under src/. */
function isExtractableSource(relPath) {
  if (!relPath.endsWith('.ts')) return false;
  if (relPath.endsWith('.test.ts')) return false;
  const [first, second] = relPath.split(sep);
  return !(first === 'i18n' && second === 'generated');
}

/** Every `.ts` file lit-localize would extract from, as repo-relative paths. */
export function listSourceFiles(dir = SRC_DIR) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const abs = join(dir, entry);
    if (statSync(abs).isDirectory()) {
      out.push(...listSourceFiles(abs));
    } else if (isExtractableSource(relative(SRC_DIR, abs))) {
      out.push(abs);
    }
  }
  return out.sort();
}

/** The cooked template strings of a template literal, in source order. */
function cookedStrings(template) {
  if (ts.isNoSubstitutionTemplateLiteral(template)) return [template.text];
  return [template.head.text, ...template.templateSpans.map((span) => span.literal.text)];
}

function isCallee(expression, name) {
  return ts.isIdentifier(expression) && expression.text === name;
}

/**
 * Extract every statically analysable `msg()` message from one source file.
 *
 * Returns `{ messages, unanalysable }`. `unanalysable` holds call sites whose
 * argument is not a literal — those cannot be extracted by lit-localize either,
 * so they are a hole in the translation pipeline and the test fails on them.
 */
export function extractMessages(source, filePath) {
  const sourceFile = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true);
  const messages = [];
  const unanalysable = [];

  const visit = (node) => {
    if (ts.isCallExpression(node) && isCallee(node.expression, 'msg')) {
      const [template] = node.arguments;
      const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
      const site = { file: filePath, line: line + 1 };

      if (template && (ts.isStringLiteral(template) || ts.isNoSubstitutionTemplateLiteral(template))) {
        messages.push({ ...site, id: generateMsgId(template.text, false), source: template.text });
      } else if (
        template &&
        ts.isTaggedTemplateExpression(template) &&
        (isCallee(template.tag, 'str') || isCallee(template.tag, 'html'))
      ) {
        const isHtml = isCallee(template.tag, 'html');
        const strings = cookedStrings(template.template);
        messages.push({
          ...site,
          id: generateMsgId(strings, isHtml),
          // Rendered the way the XLIFF shows it, so a failure is searchable.
          source: strings.join('${…}'),
        });
      } else if (template) {
        unanalysable.push({ ...site, text: template.getText(sourceFile) });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);

  return { messages, unanalysable };
}

/** Every message the app can ask for, keyed by id (first call site wins). */
export function collectSourceMessages(files = listSourceFiles()) {
  const byId = new Map();
  const unanalysable = [];
  for (const file of files) {
    const rel = relative(REPO_ROOT, file);
    const result = extractMessages(readFileSync(file, 'utf8'), rel);
    for (const message of result.messages) {
      if (!byId.has(message.id)) byId.set(message.id, message);
    }
    unanalysable.push(...result.unanalysable);
  }
  return { byId, unanalysable };
}

/**
 * The ids the generated bundle answers. Parsed rather than imported: the bundle
 * is TypeScript, and a regex over the keys is enough because the file is
 * machine-written with one `'id': template` entry per line.
 */
export function collectTemplateIds(file) {
  const source = readFileSync(file, 'utf8');
  return new Set([...source.matchAll(/^\s*'([hs][0-9a-f]{16})':/gm)].map((m) => m[1]));
}

/**
 * The English source text the XLIFF records for each id. Lets a report about an
 * orphaned translation quote the stale source text it was written against,
 * which is what tells a maintainer whether to re-point it or delete it.
 */
export function collectXliffSources(file) {
  const xml = readFileSync(file, 'utf8');
  const units = xml.matchAll(
    /<trans-unit[^>]*\bid="([^"]+)"[^>]*>\s*<source>([\s\S]*?)<\/source>/g
  );
  const bySource = new Map();
  for (const [, id, source] of units) {
    bySource.set(
      id,
      source
        // `<x id="0" equiv-text="${expr}"/>` stands in for a template expression.
        .replace(/<x\b[^>]*\/>/g, '${\u2026}')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&')
    );
  }
  return bySource;
}

/** The ids the XLIFF carries, so the two translation files cannot drift apart. */
export function collectXliffIds(file) {
  return new Set(collectXliffSources(file).keys());
}

/** A repo-relative path with forward slashes, whatever the platform uses. */
function toPosix(path) {
  return path.split(sep).join('/');
}

/**
 * Every source file with at least one `msg()` call site — i.e. every file that
 * is localised, derived rather than remembered.
 */
export function collectLocalisedFiles(files = listSourceFiles()) {
  const out = [];
  for (const file of files) {
    const rel = toPosix(relative(REPO_ROOT, file));
    if (extractMessages(readFileSync(file, 'utf8'), rel).messages.length > 0) out.push(rel);
  }
  return out.sort();
}

/**
 * The files `docs/localisation.md` says are localised: the backticked path that
 * opens each bullet of its "What is localised today" list.
 *
 * The doc is what a maintainer checks before re-wording a label, and a stale
 * one sends them to detach a translation — the exact failure the rest of this
 * module exists to catch — so the list is derived from here too.
 */
export function documentedLocalisedFiles(file = LOCALISATION_DOC) {
  const section = readFileSync(file, 'utf8')
    .split(/^## /m)
    .find((part) => part.startsWith('What is localised today'));
  if (section === undefined) {
    throw new Error(`${file} has no "## What is localised today" section to check`);
  }
  return [...section.matchAll(/^- `([^`]+)`/gm)].map((match) => match[1]).sort();
}

/** `a \ b`, as a sorted array. */
export function difference(a, b) {
  return [...a].filter((value) => !b.has(value)).sort();
}

/**
 * `str` tagged-template sites that are NOT a direct argument of `msg()`.
 *
 * lit-localize only extracts `msg('literal')` and `msg(str`...`)`; a bare
 * `str`...`` renders its English source at runtime and is invisible to the
 * whole pipeline — no trans-unit, no translation, no coverage check. The
 * mistake is easy to make (the tag looks like it does the localisation by
 * itself) and silent, so the AST — not a regex — is the judge.
 */
export function findBareStr(source, filePath) {
  const sourceFile = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true);
  const bare = [];
  const visit = (node) => {
    if (
      ts.isTaggedTemplateExpression(node) &&
      isCallee(node.tag, 'str') &&
      !(ts.isCallExpression(node.parent) && isCallee(node.parent.expression, 'msg'))
    ) {
      const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
      bare.push({ file: filePath, line: line + 1 });
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return bare;
}

// ---------------------------------------------------------------------------
// The blind spot: a whole un-localised file
// ---------------------------------------------------------------------------
//
// Every check above only sees strings that ALREADY go through msg(). A message
// id is a hash of the source text, so the parity checks compare the ids the app
// asks for against the ids the bundles answer — and a file that renders hardcoded
// English (no `msg` import at all) produces no ids, so every parity check passes
// while its UI stays English forever. That is exactly how ui-bitbucket-dialog.ts
// (2,187 lines, zero msg() calls) slipped through the v0.4.0 i18n waves.
//
// This guard closes that hole: a `src/ui/**` file that renders template text but
// never opts into localisation is flagged, and the contract test fails on it.

/** The directory the blind-spot scan covers. */
export const UI_DIR = join(SRC_DIR, 'ui');

/**
 * Files that render user-facing UI but are legitimately NOT localised, so the
 * blind-spot scan skips them. Empty today; add a repo-relative path here (with a
 * comment saying why) only if a future file renders template text on purpose
 * without msg() — e.g. a purely structural or debug-only surface.
 */
export const UNMIGRATED_UI_EXCEPTIONS = [];

/**
 * True when the file imports from `@lit/localize` (which provides msg/str/
 * localized) or from the app's i18n module — i.e. it has opted into
 * localisation and can call msg().
 */
export function importsLocalisation(source, filePath) {
  const sourceFile = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true);
  let imports = false;
  const visit = (node) => {
    if (
      ts.isImportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const mod = node.moduleSpecifier.text.replaceAll('\\', '/');
      if (mod === '@lit/localize' || mod.includes('/i18n')) imports = true;
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return imports;
}

/**
 * The first html-template text node in the file, as a short sample of the words
 * found, or `null` when every html template is pure markup (SVG icons, empty
 * wrappers, expression-only).
 *
 * Conservative on purpose: the cooked strings of an `html` tagged template are
 * joined, HTML tags stripped, and what remains is scanned for runs of letters.
 * Attribute values and `${…}` expressions never survive the tag strip, so only
 * real text nodes can match — a `<svg><path/></svg>` template scores null.
 */
export function findHtmlTextSample(source, filePath) {
  const sourceFile = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true);
  let sample = null;
  const visit = (node) => {
    if (sample === null && ts.isTaggedTemplateExpression(node) && isCallee(node.tag, 'html')) {
      const joined = cookedStrings(node.template).join('\u0000');
      const text = joined.replace(/<[^>]*>/g, ' ').replace(/\u0000/g, ' ');
      const words = text.match(/[A-Za-z]{2,}/g);
      if (words && words.length > 0) sample = words.slice(0, 8).join(' ');
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return sample;
}

/**
 * The per-file decision, isolated so a test can feed it fixtures instead of the
 * real tree: a file is an offender when it is not excepted, does not import
 * localisation, and still renders template text.
 */
export function isUnmigratedUiSource(source, relPath) {
  if (UNMIGRATED_UI_EXCEPTIONS.includes(relPath)) return false;
  if (importsLocalisation(source, relPath)) return false;
  return findHtmlTextSample(source, relPath) !== null;
}

/** Every `src/ui/**` file that renders template text without localising. */
export function findUnmigratedUiFiles(dir = UI_DIR) {
  const flagged = [];
  for (const file of listSourceFiles(dir)) {
    const rel = toPosix(relative(REPO_ROOT, file));
    const source = readFileSync(file, 'utf8');
    if (!isUnmigratedUiSource(source, rel)) continue;
    flagged.push({ file: rel, sample: findHtmlTextSample(source, rel) });
  }
  return flagged.sort((a, b) => a.file.localeCompare(b.file));
}
