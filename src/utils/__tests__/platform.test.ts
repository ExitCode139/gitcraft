import { expect } from '@open-wc/testing';
import {
  getPlatform,
  isMacOS,
  isWindows,
  isLinux,
  getModifierKey,
  getModifierKeyDisplay,
  formatShortcut,
  matchesShortcut,
} from '../platform.ts';

describe('platform', () => {
  describe('getPlatform', () => {
    it('should return a valid platform string', () => {
      const platform = getPlatform();
      expect(['macos', 'windows', 'linux', 'unknown']).to.include(platform);
    });

    it('should be consistent across calls', () => {
      expect(getPlatform()).to.equal(getPlatform());
    });
  });

  describe('isMacOS / isWindows / isLinux', () => {
    it('should return booleans', () => {
      expect(isMacOS()).to.be.a('boolean');
      expect(isWindows()).to.be.a('boolean');
      expect(isLinux()).to.be.a('boolean');
    });

    it('should have at most one platform be true (or all false for unknown)', () => {
      const trueCount = [isMacOS(), isWindows(), isLinux()].filter(Boolean).length;
      expect(trueCount).to.be.at.most(1);
    });

    it('should be consistent with getPlatform', () => {
      const platform = getPlatform();
      if (platform === 'macos') expect(isMacOS()).to.be.true;
      if (platform === 'windows') expect(isWindows()).to.be.true;
      if (platform === 'linux') expect(isLinux()).to.be.true;
    });
  });

  describe('getModifierKey', () => {
    it('should return meta or ctrl', () => {
      const key = getModifierKey();
      expect(['meta', 'ctrl']).to.include(key);
    });

    it('should return meta on macOS, ctrl otherwise', () => {
      if (isMacOS()) {
        expect(getModifierKey()).to.equal('meta');
      } else {
        expect(getModifierKey()).to.equal('ctrl');
      }
    });
  });

  describe('getModifierKeyDisplay', () => {
    it('should return a non-empty string', () => {
      const display = getModifierKeyDisplay();
      expect(display).to.be.a('string');
      expect(display.length).to.be.greaterThan(0);
    });

    it('should return ⌘ on macOS, Ctrl otherwise', () => {
      if (isMacOS()) {
        expect(getModifierKeyDisplay()).to.equal('⌘');
      } else {
        expect(getModifierKeyDisplay()).to.equal('Ctrl');
      }
    });
  });

  describe('formatShortcut', () => {
    it('should format simple key names', () => {
      // On non-macOS (linux test env), should use + separator
      const result = formatShortcut(['ctrl', 's']);
      expect(result).to.be.a('string');
      expect(result.length).to.be.greaterThan(0);
    });

    it('should handle single key', () => {
      const result = formatShortcut(['escape']);
      expect(result).to.be.a('string');
    });

    it('should handle multiple keys', () => {
      const result = formatShortcut(['ctrl', 'shift', 'p']);
      expect(result).to.be.a('string');
      expect(result.length).to.be.greaterThan(0);
    });

    it('should handle empty array', () => {
      const result = formatShortcut([]);
      expect(result).to.equal('');
    });
  });

  describe('matchesShortcut', () => {
    function createKeyEvent(key: string, opts: Partial<KeyboardEvent> = {}): KeyboardEvent {
      return new KeyboardEvent('keydown', {
        key,
        ctrlKey: opts.ctrlKey ?? false,
        altKey: opts.altKey ?? false,
        shiftKey: opts.shiftKey ?? false,
        metaKey: opts.metaKey ?? false,
      });
    }

    it('should match a simple key press', () => {
      const event = createKeyEvent('a');
      expect(matchesShortcut(event, 'a')).to.be.true;
    });

    it('should not match wrong key', () => {
      const event = createKeyEvent('b');
      expect(matchesShortcut(event, 'a')).to.be.false;
    });

    it('should match with ctrl modifier', () => {
      const event = createKeyEvent('s', { ctrlKey: true });
      expect(matchesShortcut(event, 's', { ctrl: true })).to.be.true;
    });

    it('should not match when ctrl is expected but not pressed', () => {
      const event = createKeyEvent('s');
      expect(matchesShortcut(event, 's', { ctrl: true })).to.be.false;
    });

    it('should not match when ctrl is not expected but pressed', () => {
      const event = createKeyEvent('s', { ctrlKey: true });
      expect(matchesShortcut(event, 's')).to.be.false;
    });

    it('should match with shift modifier', () => {
      const event = createKeyEvent('p', { ctrlKey: true, shiftKey: true });
      expect(matchesShortcut(event, 'p', { ctrl: true, shift: true })).to.be.true;
    });

    it('should match with alt modifier', () => {
      const event = createKeyEvent('x', { altKey: true });
      expect(matchesShortcut(event, 'x', { alt: true })).to.be.true;
    });

    it('should match with meta modifier', () => {
      const event = createKeyEvent('c', { metaKey: true });
      expect(matchesShortcut(event, 'c', { meta: true })).to.be.true;
    });

    it('should be case-insensitive for key', () => {
      const event = createKeyEvent('A');
      expect(matchesShortcut(event, 'a')).to.be.true;
    });

    it('should match all modifiers combined', () => {
      const event = createKeyEvent('z', { ctrlKey: true, altKey: true, shiftKey: true, metaKey: true });
      expect(matchesShortcut(event, 'z', { ctrl: true, alt: true, shift: true, meta: true })).to.be.true;
    });
  });

  describe('getPlatform detection source (navigator.platform)', () => {
    // An own data property on `navigator` shadows the prototype getter.
    // Save/restore the INSTANCE descriptors in afterEach so stubs never leak
    // into other test files (delete restores prototype access when there was
    // no own property to begin with).
    let platformDescriptor: PropertyDescriptor | undefined;
    let userAgentDescriptor: PropertyDescriptor | undefined;

    function stubPlatform(value: string): void {
      Object.defineProperty(navigator, 'platform', { value, configurable: true });
    }

    function stubUserAgent(value: string): void {
      Object.defineProperty(navigator, 'userAgent', { value, configurable: true });
    }

    beforeEach(() => {
      platformDescriptor = Object.getOwnPropertyDescriptor(navigator, 'platform');
      userAgentDescriptor = Object.getOwnPropertyDescriptor(navigator, 'userAgent');
    });

    afterEach(() => {
      if (platformDescriptor) {
        Object.defineProperty(navigator, 'platform', platformDescriptor);
      } else {
        Reflect.deleteProperty(navigator, 'platform');
      }
      if (userAgentDescriptor) {
        Object.defineProperty(navigator, 'userAgent', userAgentDescriptor);
      } else {
        Reflect.deleteProperty(navigator, 'userAgent');
      }
    });

    it('reads navigator.platform, not userAgent', () => {
      // On this machine (UA contains mac), stub to Linux; if the
      // implementation still reads UA it returns 'macos' → fail.
      stubPlatform('Linux x86_64');
      expect(getPlatform()).to.equal('linux');
      stubPlatform('Win32');
      expect(getPlatform()).to.equal('windows');
      stubPlatform('MacIntel');
      expect(getPlatform()).to.equal('macos');
    });

    it('falls back to userAgent when navigator.platform is empty', () => {
      stubPlatform('');
      stubUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36');
      expect(getPlatform()).to.equal('windows');
      stubUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)');
      expect(getPlatform()).to.equal('macos');
    });
  });
});
