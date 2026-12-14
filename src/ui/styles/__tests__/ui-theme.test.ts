/**
 * Tests for the Tower theme token system (Tower UI rewrite, Task 1).
 *
 * The prototype (docs/prototypes/2026-12-13-tower-replica.html) is the binding
 * visual reference: its :root/[data-theme="dark"] token blocks are ported
 * verbatim. These pins keep the port honest — the text must contain the
 * prototype's exact values, the theme must persist, and the stored theme must
 * apply before first paint.
 */
import { expect } from '@open-wc/testing';
import {
  UI_TOKENS_TEXT,
  uiTokensCss,
  themeService,
  applyUiTokens,
} from '../ui-theme.ts';

describe('ui-theme', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
  });

  it('defaults to light and applies a stored dark theme before first paint', () => {
    themeService.apply();
    expect(
      document.documentElement.getAttribute('data-theme'),
      'default theme is light'
    ).to.equal('light');
    expect(themeService.isDark).to.be.false;

    localStorage.setItem('gitcraft-theme', 'dark');
    themeService.apply();
    expect(
      document.documentElement.getAttribute('data-theme'),
      'stored dark theme applied'
    ).to.equal('dark');
    expect(themeService.isDark).to.be.true;
  });

  it('toggle() persists to localStorage and fires theme-changed', () => {
    const seen: boolean[] = [];
    const on = ((e: CustomEvent) => {
      seen.push(e.detail.dark);
    }) as EventListener;
    themeService.addEventListener('theme-changed', on);

    themeService.toggle();
    expect(localStorage.getItem('gitcraft-theme'), 'persisted dark').to.equal('dark');
    expect(seen, 'dark announced').to.deep.equal([true]);

    themeService.toggle();
    expect(localStorage.getItem('gitcraft-theme'), 'persisted light').to.equal('light');
    expect(seen, 'light announced').to.deep.equal([true, false]);

    themeService.removeEventListener('theme-changed', on);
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