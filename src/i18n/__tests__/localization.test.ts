/**
 * Localization runtime.
 *
 * The language setting hands arbitrary strings to this module — a locale that
 * was persisted before it was dropped, a system language we do not ship — so
 * everything here has to resolve to something renderable rather than throw.
 */

import { expect, waitUntil } from '@open-wc/testing';
import { msg, str } from '@lit/localize';
import {
  detectSystemLocale,
  getAppLocale,
  isSupportedLocale,
  resolveLocale,
  setAppLocale,
  supportedLocales,
} from '../index.ts';

describe('i18n runtime', () => {
  afterEach(async () => {
    await setAppLocale('en');
  });

  it('ships English as the source locale and fr/es/zh alongside it', () => {
    // locale-codes.ts sorts allLocales lexicographically, so the picker order
    // is en, es, fr, zh — not the order the locales were added.
    expect(supportedLocales.map((l) => l.code)).to.deep.equal(['en', 'es', 'fr', 'zh']);
    // Endonyms: the picker stays readable whatever the active locale is.
    expect(supportedLocales.map((l) => l.name)).to.deep.equal([
      'English',
      'Español',
      'Français',
      '中文',
    ]);
  });

  it('recognises only the locales it ships', () => {
    expect(isSupportedLocale('fr')).to.be.true;
    expect(isSupportedLocale('de')).to.be.false;
  });

  it('resolves a regional tag to the base locale it ships', () => {
    expect(resolveLocale('fr-CA')).to.equal('fr');
    expect(resolveLocale('en-GB')).to.equal('en');
    expect(resolveLocale('es-MX')).to.equal('es');
    expect(resolveLocale('zh-CN')).to.equal('zh');
  });

  it('falls Traditional Chinese back to English, not the Simplified bundle', () => {
    // The app ships Simplified (zh) only; wrong-script output is worse than
    // English. Only the zh base is guarded — es-TW still resolves to Spanish.
    expect(resolveLocale('zh-TW')).to.equal('en');
    expect(resolveLocale('zh-HK')).to.equal('en');
    expect(resolveLocale('zh-Hant')).to.equal('en');
    expect(resolveLocale('zh-Hant-TW')).to.equal('en');
    expect(resolveLocale('es-TW')).to.equal('es');
  });

  it('resolves an unknown or empty locale to English', () => {
    expect(resolveLocale('xx-YY')).to.equal('en');
    expect(resolveLocale('')).to.equal('en');
    expect(resolveLocale(null)).to.equal('en');
  });

  it('detects a system locale we actually ship', () => {
    expect(supportedLocales.some((l) => l.code === detectSystemLocale())).to.be.true;
  });

  it('renders source strings under the source locale', () => {
    expect(getAppLocale()).to.equal('en');
    expect(msg('Open')).to.equal('Open');
  });

  it('translates msg() after switching to a shipped locale', async () => {
    const applied = await setAppLocale('fr');
    expect(applied).to.equal('fr');
    expect(getAppLocale()).to.equal('fr');
    await waitUntil(() => msg('Open') === 'Ouvrir', 'French templates became active');
    expect(msg('A powerful, open-source Git client')).to.equal(
      'Un client Git puissant et open source'
    );
  });

  it('loads a locale asynchronously, so the first paint is in the source locale', async () => {
    // What src/index.ts documents: applyPersistedLocale() is deliberately not
    // awaited before the app shell is imported, because a locale's templates
    // arrive through a dynamic import(). Nothing is translated until that
    // promise settles, and the @localized() surfaces re-render when it does.
    const pending = setAppLocale('fr');
    expect(msg('Open'), 'nothing is translated synchronously').to.equal('Open');
    expect(getAppLocale(), 'and the active locale has not moved yet').to.equal('en');

    await pending;
    await waitUntil(() => msg('Open') === 'Ouvrir', 'French templates became active');
  });

  it('falls back to English for an unsupported locale instead of throwing', async () => {
    const applied = await setAppLocale('xx');
    expect(applied).to.equal('en');
    expect(getAppLocale()).to.equal('en');
    expect(msg('Open')).to.equal('Open');
  });

  it('takes a regional tag straight to the locale it ships', async () => {
    const applied = await setAppLocale('fr-CA');
    expect(applied).to.equal('fr');
    expect(msg('Clone')).to.equal('Cloner');
  });

  /**
   * Every string on the two localised surfaces has to have a translation, or
   * the French UI silently mixes English into it. A message whose source text
   * is not in the bundle falls back to the source, so "still English under fr"
   * is exactly the failure this catches.
   *
   * This used to iterate a hand-written list of ~20 source strings, which meant
   * any string it did not happen to name could lose its translation and still
   * pass. It now enumerates the XLIFF itself and drives every unit through the
   * real `msg()` runtime, so the check grows with the catalogue.
   *
   * The other half of the contract — that the XLIFF's ids are exactly the ids
   * the `msg()` call sites in `src/**` hash to — cannot be checked from a
   * browser, which has no view of the source tree. `scripts/i18n-coverage.test.mjs`
   * derives and asserts that, and `npm test` runs it alongside these tests.
   */
  describe('the French catalogue resolves through the runtime', () => {
    /** One translation unit, with template expressions split out. */
    interface Unit {
      id: string;
      /** Literal chunks of the source, one more than there are expressions. */
      strings: string[];
      /** Literal chunks of the target. */
      targetStrings: string[];
      /** For each gap in the target, which source expression fills it. */
      targetOrder: number[];
    }

    /**
     * Split an XLIFF <source>/<target> element into template-shaped strings
     * plus, for each gap, the SOURCE expression index that fills it.
     *
     * lit-localize merges adjacent source expressions into one <x> placeholder
     * (`created ${created} ${noun}` → `<x id="0" equiv-text="${created} ${noun}"/>`)
     * and numbers source expressions 0,1,2,… GLOBALLY across the template. A
     * target may reorder those placeholders, so the target's gap→expression
     * mapping cannot be read off the target's own <x> order — it has to come
     * from the SOURCE side, which is why `idToExprStart` (placeholder id →
     * first global expression index it carries) is computed from the source
     * first and handed to the target split.
     *
     * Inside one placeholder the equiv-text holds the merged expressions with
     * their separating literal text, so we walk it and split on TOP-LEVEL
     * `${…}` spans only: a naive `/\$\{/g` would also catch `${…}` nested
     * inside a template literal that is itself a single expression (e.g.
     * `${failed.map((o) => \`${o.branch}\`).join()}` is ONE expression, not
     * three). Rebuilding one gap per expression plus the literal text between
     * them reproduces the source call site's template shape, so the message id
     * hashes to the same value and the runtime finds the translation.
     */
    function splitPlaceholder(equiv: string): { gaps: number; literals: string[] } {
      // Walk the equiv-text, emitting one gap per top-level ${…} and collecting
      // the literal text between them. literals[i] is the text BEFORE gap i
      // (literals[0] is the text before the first expression, which the
      // caller has already accounted for via the surrounding <source> text).
      const literals: string[] = [];
      let gaps = 0;
      let depth = 0;
      let segmentStart = 0;
      let i = 0;
      while (i < equiv.length) {
        if (equiv[i] === '$' && equiv[i + 1] === '{') {
          if (depth === 0) {
            // Literal text before this expression (between the previous
            // expression and this one).
            literals.push(equiv.slice(segmentStart, i));
            gaps++;
          }
          depth++;
          i += 2; // skip "${"
          continue;
        }
        if (equiv[i] === '{') depth++;
        else if (equiv[i] === '}') {
          depth--;
          if (depth === 0) {
            // Expression just ended; skip past its "}".
            i++;
            segmentStart = i;
            continue;
          }
        }
        i++;
      }
      return { gaps, literals };
    }

    /** Split one XLIFF element into template strings + gap→source-expression indices. */
    function split(
      element: Element,
      idToExprStart?: Map<number, number>
    ): { strings: string[]; order: number[] } {
      const strings: string[] = [''];
      const order: number[] = [];
      // Fallback global counter for the source side, where placeholders appear
      // in source order and each new <x> simply continues the numbering.
      let exprIndex = 0;
      for (const node of Array.from(element.childNodes)) {
        if (node.nodeType === Node.TEXT_NODE) {
          strings[strings.length - 1] += node.textContent ?? '';
        } else if (node.nodeType === Node.ELEMENT_NODE) {
          const el = node as Element;
          const equiv = el.getAttribute('equiv-text');
          const placeholderId = Number(el.getAttribute('id'));
          const gaps = equiv ? splitPlaceholder(equiv).gaps : 1;
          // Where does this placeholder's first expression live in the global
          // numbering? Source side: sequential. Target side: looked up from the
          // map built off the source (a reordered target must NOT renumber).
          const start = idToExprStart
            ? (idToExprStart.get(placeholderId) ?? exprIndex)
            : exprIndex;
          for (let g = 0; g < gaps; g++) {
            order.push(start + g);
            if (equiv) {
              const { literals } = splitPlaceholder(equiv);
              // Literal text before this expression (inside the placeholder)
              // belongs to the PREVIOUS gap's trailing chunk, except for the
              // first expression whose preceding text is the surrounding text
              // we already appended.
              if (g > 0) strings[strings.length - 1] += literals[g];
            }
            strings.push('');
          }
          if (!idToExprStart) exprIndex += gaps;
        }
      }
      return { strings, order };
    }

    /**
     * Build placeholder-id → first-global-expression-index from the SOURCE
     * element, so a reordered target can map its gaps back to source
     * expressions. Returns the map plus the total expression count.
     */
    function buildIdToExprStart(source: Element): Map<number, number> {
      const map = new Map<number, number>();
      let exprIndex = 0;
      for (const node of Array.from(source.childNodes)) {
        if (node.nodeType !== Node.ELEMENT_NODE) continue;
        const el = node as Element;
        const equiv = el.getAttribute('equiv-text');
        const gaps = equiv ? splitPlaceholder(equiv).gaps : 1;
        map.set(Number(el.getAttribute('id')), exprIndex);
        exprIndex += gaps;
      }
      return map;
    }

    let units: Unit[];

    before(async () => {
      const response = await fetch('/src/i18n/xliff/fr.xlf');
      expect(response.ok, 'the French XLIFF is readable').to.be.true;
      const xliff = new DOMParser().parseFromString(await response.text(), 'application/xml');
      expect(xliff.querySelector('parsererror'), 'the XLIFF is well-formed XML').to.not.exist;

      units = Array.from(xliff.querySelectorAll('trans-unit')).map((unit) => {
        const sourceEl = unit.querySelector('source') as Element;
        const targetEl = unit.querySelector('target') as Element;
        const source = split(sourceEl);
        // The target may reorder placeholders; map its gaps back to the
        // source's global expression numbering instead of renumbering.
        const target = split(targetEl, buildIdToExprStart(sourceEl));
        return {
          id: unit.getAttribute('id') ?? '',
          strings: source.strings,
          targetStrings: target.strings,
          targetOrder: target.order,
        };
      });
    });

    beforeEach(async () => {
      await setAppLocale('fr');
      await waitUntil(() => msg('Open') === 'Ouvrir', 'French templates became active');
    });

    it('has a catalogue to check', () => {
      expect(units.length, 'trans-units in fr.xlf').to.be.greaterThan(100);
      expect(units.every((unit) => unit.id !== '')).to.be.true;
    });

    it('renders every translated unit in French', () => {
      const untranslated: string[] = [];

      // lit-localize escapes `&`, `<`, `>` as HTML entities when it writes the
      // generated bundle (escapeTextContentToEmbedInTemplateLiteral), so the
      // fr.ts entry for "Settings > Security" holds the literal text
      // "Settings &gt; Security". The XLIFF side is parsed through DOMParser,
      // which decodes those entities back to `>`. Compare on the decoded form
      // so the check is about translation coverage, not about which side kept
      // the entity form — the entity-vs-literal rendering question belongs to
      // lit-localize, not to this contract.
      const decodeEntities = (s: string): string =>
        s
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&quot;/g, '"')
          .replace(/&apos;/g, "'")
          .replace(/&amp;/g, '&');

      for (const unit of units) {
        // One distinct marker per expression, so a value that lands in the
        // wrong gap after translation reorders them is visible in the diff.
        const values = unit.strings.slice(1).map((_, i) => `\u27e6${i}\u27e7`);
        const rendered =
          unit.strings.length === 1
            ? msg(unit.strings[0])
            : msg(str(unit.strings as unknown as TemplateStringsArray, ...values));
        const expected = unit.targetStrings.reduce(
          (acc, chunk, i) => (i === 0 ? chunk : acc + values[unit.targetOrder[i - 1]] + chunk),
          ''
        );
        if (decodeEntities(rendered) !== decodeEntities(expected)) {
          untranslated.push(
            `${unit.id}: got ${JSON.stringify(rendered)}, want ${JSON.stringify(expected)}`
          );
        }
      }

      expect(
        untranslated,
        `${untranslated.length} unit(s) in src/i18n/xliff/fr.xlf do not render their French target — ` +
          `the generated bundle src/i18n/generated/locales/fr.ts is out of step with the XLIFF:\n` +
          untranslated.join('\n')
      ).to.deep.equal([]);
    });

    it('still substitutes values into a translated message', () => {
      const label = 'X';
      expect(msg(str`${label} copied to clipboard`)).to.equal('X copié dans le presse-papiers');
      const host = 'www.gravatar.com';
      const avatars = msg(
        str`Display author avatars in commit nodes. Avatars are fetched from Gravatar (${host}), a third-party service: each request sends an MD5 hash of the commit author's email address and your IP address. Off by default; Offline Mode disables it.`
      );
      expect(avatars).to.not.contain('Display author avatars');
      expect(avatars, 'the host is still substituted').to.contain(host);
    });
  });
});
