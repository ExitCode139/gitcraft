/**
 * Tests for the Tower theme token system (Tower UI rewrite, Task 1).
 *
 * The prototype (docs/prototypes/2026-12-13-tower-replica.html) is the binding
 * visual reference: its :root/[data-theme="dark"] token blocks are ported
 * verbatim. These pins keep the port honest. Theme PERSISTENCE and the
 * startup application live in settings.store now (the retired themeService
 * used to clobber the persisted choice with light on every startup).
 */
import { expect } from '@open-wc/testing';
import {
  UI_TOKENS_TEXT,
  uiTokensCss,
  applyUiTokens,
} from '../ui-theme.ts';

describe('ui-theme', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
  });

  it('injects the prototype tokens verbatim (light + dark blocks)', () => {
    const style = applyUiTokens();
    expect(style.textContent, 'light --bg').to.include('--bg:#ffffff');
    expect(style.textContent, 'dark --bg').to.include('--bg:#1b1c1f');
    expect(style.textContent, 'accent').to.include('--accent:#0b6fce');
    expect(
      (uiTokensCss as unknown as { cssText: string }).cssText,
      'the css template carries the same tokens'
    ).to.include('--bg:#1b1c1f');
    // idempotent: a second injection reuses the same style node
    expect(applyUiTokens(), 'same style node reused').to.equal(style);
  });

  it('UI_TOKENS_TEXT is the verbatim prototype block (both themes)', () => {
    expect(UI_TOKENS_TEXT).to.include(':root');
    expect(UI_TOKENS_TEXT).to.include('[data-theme="dark"]');
    expect(UI_TOKENS_TEXT).to.include('--menu-shadow:0 8px 26px rgba(15,20,30,0.18)');
  });
});