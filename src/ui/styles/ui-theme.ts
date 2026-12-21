/**
 * Theme tokens (Tower UI rewrite, Task 1; retuned by the 2026-12-21 UI
 * modernization project, wave 3).
 *
 * The structure (token names, two theme blocks) is kept from the approved
 * prototype; the VALUES were retuned to one coherent palette: Primer-style
 * neutrals with a single restrained accent per theme, graphite dark base
 * (not blue-black), and alpha selection washes. These are the only color
 * source for the new UI; the legacy tokens.css uses a --color-* namespace
 * that mirrors the same values for the older surfaces.
 */
import { unsafeCSS } from 'lit';

export const UI_TOKENS_TEXT = `
  :root, [data-theme="light"] {
    --bg:#ffffff; --bg-sidebar:#f6f8fa; --bg-toolbar:#ffffff; --bg-tertiary:#eef1f4;
    --bg-hover:#f3f4f6; --bg-selected:rgba(9,105,218,0.12); --bg-selected-strong:rgba(9,105,218,0.18);
    --bg-input:#ffffff; --text:#1f2328; --text-2:#59636e; --text-3:#818b98;
    --border:#d1d9e0; --border-strong:#b6c0ca; --accent:#0969da;
    --accent-soft:rgba(9,105,218,0.12); --green:#1a7f37; --green-bg:rgba(26,127,55,0.12);
    --red:#cf222e; --red-bg:rgba(207,34,46,0.10); --amber:#9a6700;
    --selection:rgba(9,105,218,0.18);
    --shadow:0 10px 30px rgba(15,20,30,0.14); --menu-shadow:0 8px 26px rgba(15,20,30,0.18);
    --graph-line:#cdd3dc;
  }
  [data-theme="dark"] {
    --bg:#101214; --bg-sidebar:#16181c; --bg-toolbar:#14161a; --bg-tertiary:#1d2025;
    --bg-hover:#22262c; --bg-selected:rgba(68,147,248,0.16); --bg-selected-strong:rgba(68,147,248,0.24);
    --bg-input:#0b0d10; --text:#e6e9ee; --text-2:#b4bac4; --text-3:#7d8590;
    --border:#2a2e35; --border-strong:#3a4048; --accent:#4493f8;
    --accent-soft:rgba(68,147,248,0.16); --green:#3fb950; --green-bg:rgba(63,185,80,0.14);
    --red:#f85149; --red-bg:rgba(248,81,73,0.14); --amber:#d29922;
    --selection:rgba(68,147,248,0.28);
    --shadow:0 12px 34px rgba(0,0,0,0.5); --menu-shadow:0 10px 30px rgba(0,0,0,0.55);
    --graph-line:#333a44;
  }
`;

/** Lit CSSResult built from the same verbatim text (pinned by the tests). */
export const uiTokensCss = unsafeCSS(UI_TOKENS_TEXT);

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