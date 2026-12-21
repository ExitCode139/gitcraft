/**
 * Tests for the Tower theme token system (Tower UI rewrite, Task 1).
 *
 * The token VALUES were retuned by the UI modernization project (wave 3,
 * 2026-12-21) to one coherent palette; these pins now guard that baseline
 * against accidental drift (the original pins guarded the verbatim port of
 * docs/prototypes/2026-12-13-tower-replica.html, which is historical now).
 * Theme PERSISTENCE and the startup application live in settings.store now
 * (the retired themeService used to clobber the persisted choice with light
 * on every startup).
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

  it('injects the token blocks (light + dark)', () => {
    const style = applyUiTokens();
    expect(style.textContent, 'light --bg').to.include('--bg:#ffffff');
    expect(style.textContent, 'dark --bg').to.include('--bg:#101214');
    expect(style.textContent, 'accent').to.include('--accent:#0969da');
    expect(
      (uiTokensCss as unknown as { cssText: string }).cssText,
      'the css template carries the same tokens'
    ).to.include('--bg:#101214');
    // idempotent: a second injection reuses the same style node
    expect(applyUiTokens(), 'same style node reused').to.equal(style);
  });

  it('UI_TOKENS_TEXT carries both theme blocks and the menu elevation', () => {
    expect(UI_TOKENS_TEXT).to.include(':root');
    expect(UI_TOKENS_TEXT).to.include('[data-theme="dark"]');
    expect(UI_TOKENS_TEXT).to.include('--menu-shadow:0 8px 26px rgba(15,20,30,0.18)');
  });
});