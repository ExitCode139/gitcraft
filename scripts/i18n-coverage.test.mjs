/**
 * Localisation coverage contract test.
 *
 * The failure this exists to catch: a `@lit/localize` message id is a hash of
 * the SOURCE TEXT, so re-wording a string that was already translated detaches
 * its translation. Two branches did exactly that — one translated the Security
 * descriptions, the other re-worded them — and both merged with no conflict, no
 * test failure, and five strings rendering English under `fr`.
 *
 * The previous guard was a hand-maintained list of ~20 source strings, so any
 * string it did not name could drift green. This one derives both sides:
 * every `msg()` call site in `src/**` against every entry in the generated
 * French bundle, and asserts set equality in both directions — a source string
 * with no translation AND a translation with no source string both fail.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { relative } from 'node:path';
import { test } from 'node:test';

import { generateMsgId } from '@lit/localize/internal/id-generation.js';

import {
  EXPECTED_INPUT_FILES,
  REPO_ROOT,
  TARGET_LOCALES,
  collectLocalisedFiles,
  collectSourceMessages,
  collectTemplateIds,
  collectXliffIds,
  configuredInputFiles,
  difference,
  documentedLocalisedFiles,
  extractMessages,
  findBareStr,
  findHtmlTextSample,
  findUnmigratedUiFiles,
  importsLocalisation,
  isUnmigratedUiSource,
  listSourceFiles,
  templatesFile,
  xliffFile,
} from './i18n-coverage.mjs';

// ---------------------------------------------------------------------------
// The extractor itself
// ---------------------------------------------------------------------------

test('extracts every msg() shape and skips everything else', () => {
  const source = `
    import { msg, str } from '@lit/localize';
    const a = msg('Open');
    const b = msg(\`Clone\`);
    const c = msg(str\`\${label} copied to clipboard\`);
    const d = notMsg('Not a message');
    const e = other.msg('Also not a message');
  `;
  const { messages, unanalysable } = extractMessages(source, 'src/x.ts');

  assert.deepEqual(
    messages.map((m) => m.source),
    ['Open', 'Clone', '${…} copied to clipboard']
  );
  assert.deepEqual(unanalysable, []);
  // Line numbers land on the call site, so a failure points somewhere.
  assert.deepEqual(
    messages.map((m) => m.line),
    [3, 4, 5]
  );
});

test('reports a msg() argument that cannot be extracted', () => {
  const { messages, unanalysable } = extractMessages(
    `const label = 'x'; const a = msg(label);`,
    'src/x.ts'
  );
  assert.deepEqual(messages, []);
  assert.equal(unanalysable.length, 1);
  assert.equal(unanalysable[0].text, 'label');
});

test('computes the same ids lit-localize does', () => {
  // Golden pairs taken from the checked-in bundle: if these stop matching, the
  // id derivation below has drifted from the one the runtime uses and every
  // other assertion in this file is meaningless.
  assert.equal(generateMsgId('Open', false), 's1f7698c061c208c9');
  assert.equal(generateMsgId('Clone', false), 's5e2654fb8587f442');
  assert.equal(generateMsgId(['', ' copied to clipboard'], false), 's0c4a4d4b0cf3c4de');
  // The html/string prefix and the record separator both matter.
  assert.notEqual(generateMsgId('Open', true), generateMsgId('Open', false));
  assert.notEqual(generateMsgId(['a', 'b'], false), generateMsgId('ab', false));
});

test('scans exactly the files lit-localize is configured to extract from', () => {
  assert.deepEqual(
    configuredInputFiles(),
    EXPECTED_INPUT_FILES,
    'lit-localize.json changed which files it extracts from — teach listSourceFiles() the new rule'
  );

  const files = listSourceFiles();
  assert.ok(files.length > 0, 'found source files');
  assert.ok(
    files.some((f) => f.replaceAll('\\', '/').endsWith('ui/dialogs/ui-settings-dialog.ts')),
    'includes the settings dialog'
  );
  for (const file of files) {
    assert.ok(!file.endsWith('.test.ts'), `${file} is a test`);
    assert.ok(!file.replaceAll('\\', '/').includes('/i18n/generated/'), `${file} is generated`);
  }
});

// ---------------------------------------------------------------------------
// The contract
// ---------------------------------------------------------------------------

const { byId: sourceMessages, unanalysable } = collectSourceMessages();
const sourceIds = new Set(sourceMessages.keys());
const describe = (id) => {
  const message = sourceMessages.get(id);
  if (message) return `  ${id}  ${JSON.stringify(message.source)}\n    ${message.file}:${message.line}`;
  return `  ${id}  (no msg() call site, and no source recorded in any XLIFF)`;
};

test('every msg() call site is statically extractable', () => {
  assert.deepEqual(
    unanalysable.map((u) => `${u.file}:${u.line} msg(${u.text})`),
    [],
    'msg() must be called with a literal, or lit-localize cannot extract it and it can never be translated'
  );
});

test('no str`` template sits outside msg()', () => {
  // `str`...`` on its own localises nothing: only msg(str`...`) is extracted.
  // The tag reads like it does the work, so the mistake is easy and silent.
  const bare = [];
  for (const file of listSourceFiles()) {
    const rel = relative(REPO_ROOT, file).replaceAll('\\', '/');
    for (const site of findBareStr(readFileSync(file, 'utf8'), rel)) {
      bare.push(`${site.file}:${site.line}`);
    }
  }
  assert.deepEqual(
    bare,
    [],
    'a str`` template must be wrapped in msg() — lit-localize only extracts msg(str`...`), ' +
      'so a bare str`` renders English forever and no contract can see it'
  );
});

test('docs/localisation.md names exactly the files that are localised', () => {
  // The doc is what a maintainer reads before re-wording a label, and it went
  // stale inside a single stack: it named three surfaces while later commits
  // put msg() into three more files, so re-wording a string in one of those
  // looked safe and would have silently detached its translation.
  assert.deepEqual(
    documentedLocalisedFiles(),
    collectLocalisedFiles(),
    'the "What is localised today" list in docs/localisation.md no longer matches the ' +
      'files that contain msg() calls — add (or remove) a bullet whose first backticked ' +
      'value is the repo-relative path'
  );
});

// ---------------------------------------------------------------------------
// The blind spot: a whole file that never opted into localisation
// ---------------------------------------------------------------------------

test('flags a fixture that renders template text but never imports msg', () => {
  // The exact shape of the gap that let ui-bitbucket-dialog.ts through: an html
  // template full of user-facing words and no localisation import anywhere, so
  // the parity checks above never saw a single one of its ids.
  const unmigrated = `
    import { html, LitElement } from 'lit';
    export class Unmigrated extends LitElement {
      render() {
        return html\`<button>Disconnect</button><p>No repositories detected</p>\`;
      }
    }
  `;
  assert.equal(importsLocalisation(unmigrated, 'src/ui/x.ts'), false);
  assert.notEqual(findHtmlTextSample(unmigrated, 'src/ui/x.ts'), null);
  assert.equal(isUnmigratedUiSource(unmigrated, 'src/ui/x.ts'), true);
});

test('passes a fixture that imports msg, and one whose html is pure markup', () => {
  // Imports localisation -> never flagged, template text or not.
  const localised = `
    import { html, LitElement } from 'lit';
    import { msg } from '@lit/localize';
    export class Localised extends LitElement {
      render() { return html\`<button>\${msg('Disconnect')}</button>\`; }
    }
  `;
  assert.equal(importsLocalisation(localised, 'src/ui/x.ts'), true);
  assert.equal(isUnmigratedUiSource(localised, 'src/ui/x.ts'), false);

  // No localisation import, but the html is pure markup (an SVG icon): the
  // tag-strip leaves no text node, so the conservative heuristic leaves it
  // alone — a structural file must not be a false positive.
  const markupOnly = `
    import { html } from 'lit';
    export function icon() { return html\`<svg viewBox="0 0 24 24"><path d="M0 0h24v24H0z"/></svg>\`; }
  `;
  assert.equal(importsLocalisation(markupOnly, 'src/ui/x.ts'), false);
  assert.equal(findHtmlTextSample(markupOnly, 'src/ui/x.ts'), null);
  assert.equal(isUnmigratedUiSource(markupOnly, 'src/ui/x.ts'), false);
});

test('no src/ui file renders template text without localising', () => {
  // The real-tree guard — this is what fails when a new dialog forgets msg().
  const flagged = findUnmigratedUiFiles();
  assert.deepEqual(
    flagged.map((f) => f.file),
    [],
    'these src/ui files render html-template text but never import msg — migrate ' +
      'them to msg()/@localized(), or list them in UNMIGRATED_UI_EXCEPTIONS with a ' +
      'reason if they are legitimately non-localised:\n' +
      flagged.map((f) => `  ${f.file}  (text sample: ${JSON.stringify(f.sample)})`).join('\n')
  );
});

for (const locale of TARGET_LOCALES) {
  test(`every msg() source string has a ${locale} translation`, () => {
    const missing = difference(sourceIds, collectTemplateIds(templatesFile(locale)));
    assert.deepEqual(
      missing,
      [],
      `${missing.length} string(s) render English under "${locale}" because nothing in ` +
        `${templatesFile(locale)} answers their id. Add the <target> to ` +
        `${xliffFile(locale)} and re-run npm run localize:build:\n` +
        missing.map(describe).join('\n')
    );
  });

  test(`every ${locale} translation still has a msg() source string`, () => {
    const orphaned = difference(collectTemplateIds(templatesFile(locale)), sourceIds);
    assert.deepEqual(
      orphaned,
      [],
      `${orphaned.length} translation(s) in ${templatesFile(locale)} are ` +
        `dead — no msg() call site hashes to their id, so the source text was ` +
        `re-worded or removed. Re-point or delete them (and their trans-unit in ` +
        `${xliffFile(locale)}), then re-run npm run localize:build:\n` +
        orphaned.map(describe).join('\n')
    );
  });

  test(`the ${locale} XLIFF and the generated bundle carry the same ids`, () => {
    const templates = collectTemplateIds(templatesFile(locale));
    const xliff = collectXliffIds(xliffFile(locale));
    assert.deepEqual(
      difference(xliff, templates),
      [],
      `translated in ${xliffFile(locale)} but missing from the generated bundle — re-run npm run localize:build`
    );
    assert.deepEqual(
      difference(templates, xliff),
      [],
      `in the generated bundle but not in ${xliffFile(locale)} — the bundle was hand-edited`
    );
  });
}
