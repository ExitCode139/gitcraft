/**
 * Tower theme tokens (Tower UI rewrite, Task 1).
 *
 * The token blocks below are ported VERBATIM from the approved prototype
 * (docs/prototypes/2026-12-13-tower-replica.html, :root light + dark). They
 * are the only color source for the new UI; the legacy tokens.css uses a
 * different namespace (--color-*) so both coexist during the migration.
 */
import { unsafeCSS } from 'lit';

export const UI_TOKENS_TEXT = `
  :root, [data-theme="light"] {
    --bg:#ffffff; --bg-sidebar:#f6f7f9; --bg-toolbar:#fbfbfc; --bg-tertiary:#eef0f3;
    --bg-hover:#eceef1; --bg-selected:#dceafb; --bg-selected-strong:#cde3fb;
    --bg-input:#ffffff; --text:#1c1e21; --text-2:#5b6069; --text-3:#8a8f98;
    --border:#e2e4e9; --border-strong:#cfd3da; --accent:#0b6fce;
    --accent-soft:rgba(11,111,206,0.12); --green:#1a7f37; --green-bg:rgba(26,127,55,0.12);
    --red:#cf222e; --red-bg:rgba(207,34,46,0.10); --amber:#9a6700;
    --shadow:0 10px 30px rgba(15,20,30,0.14); --menu-shadow:0 8px 26px rgba(15,20,30,0.18);
    --graph-line:#c6cbe3;
  }
  [data-theme="dark"] {
    --bg:#1b1c1f; --bg-sidebar:#232428; --bg-toolbar:#202124; --bg-tertiary:#2c2e33;
    --bg-hover:#303237; --bg-selected:#173a5c; --bg-selected-strong:#1c4a75;
    --bg-input:#17181a; --text:#e8eaed; --text-2:#a6abb3; --text-3:#7c818a;
    --border:#34363c; --border-strong:#45484f; --accent:#4da3ff;
    --accent-soft:rgba(77,163,255,0.16); --green:#4ac26b; --green-bg:rgba(74,194,107,0.14);
    --red:#f85149; --red-bg:rgba(248,81,73,0.14); --amber:#d29922;
    --shadow:0 12px 34px rgba(0,0,0,0.5); --menu-shadow:0 10px 30px rgba(0,0,0,0.55);
    --graph-line:#3d4152;
  }
`;

/** Lit CSSResult built from the same verbatim text (pinned by the tests). */
export const uiTokensCss = unsafeCSS(UI_TOKENS_TEXT);

/** Persisted theme key (user-approved decision: light default, dark toggle). */
const THEME_KEY = 'gitcraft-theme';

class ThemeService extends EventTarget {
  get isDark(): boolean {
    return document.documentElement.getAttribute('data-theme') === 'dark';
  }

  /** Read the stored theme and set it on <html> (called before first paint). */
  apply(): void {
    const dark = localStorage.getItem(THEME_KEY) === 'dark';
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
  }

  toggle(): void {
    const dark = !this.isDark;
    localStorage.setItem(THEME_KEY, dark ? 'dark' : 'light');
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    this.dispatchEvent(new CustomEvent('theme-changed', { detail: { dark } }));
  }
}

export const themeService = new ThemeService();

/**
 * Inject the tokens into the document head exactly once. Returns the style
 * node so tests can assert the verbatim port and node reuse.
 */
export function applyUiTokens(): HTMLStyleElement {
  let el = document.head.querySelector<HTMLStyleElement>('#ui-tokens');
  if (!el) {
    el = document.createElement('style');
    el.id = 'ui-tokens';
    document.head.appendChild(el);
  }
  el.textContent = UI_TOKENS_TEXT;
  return el;
}