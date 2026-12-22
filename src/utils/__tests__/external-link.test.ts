import { expect } from '@open-wc/testing';

// Record which Tauri commands the code under test invokes, so we can assert
// the shell opener is (not) reached. Mocked before importing plugin-shell users.
const invokedCommands: string[] = [];
if (!(globalThis as Record<string, unknown>).__TAURI_INTERNALS__) {
  (globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
    invoke: (command: string): Promise<unknown> => {
      invokedCommands.push(command);
      return Promise.resolve(null);
    },
  };
}

import { handleExternalLink, openExternalUrl } from '../external-link.ts';

describe('external-link', () => {
  describe('handleExternalLink', () => {
    it('should prevent default event behavior', () => {
      let defaultPrevented = false;
      const event = {
        preventDefault: () => { defaultPrevented = true; },
        currentTarget: {
          href: 'https://example.com',
        } as HTMLAnchorElement,
      } as unknown as Event;

      handleExternalLink(event);
      expect(defaultPrevented).to.be.true;
    });

    it('should not throw when href is empty', () => {
      const event = {
        preventDefault: () => {},
        currentTarget: {
          href: '',
        } as HTMLAnchorElement,
      } as unknown as Event;

      expect(() => handleExternalLink(event)).to.not.throw();
    });

    it('should not throw when href is a valid URL', () => {
      const event = {
        preventDefault: () => {},
        currentTarget: {
          href: 'https://github.com/test/repo',
        } as HTMLAnchorElement,
      } as unknown as Event;

      expect(() => handleExternalLink(event)).to.not.throw();
    });
  });

  describe('openExternalUrl', () => {
    it('should not throw for a valid URL', async () => {
      // In test environment, Tauri open will fail but it should fall back to window.open
      await openExternalUrl('https://example.com');
    });

    it('should not throw for empty string', async () => {
      await openExternalUrl('');
    });

    it('should handle various URL protocols', async () => {
      await openExternalUrl('https://example.com');
      await openExternalUrl('http://example.com');
    });

    it('does not reach the shell opener for non-http(s) protocols', async () => {
      // Audit Finding 2: arbitrary hrefs (ms-msdt:, file:, javascript:, …) must
      // never be handed to the OS shell opener.
      for (const bad of [
        'ms-msdt:foo',
        'file:///c:/windows/win.ini',
        'javascript:alert(1)',
        'mailto:someone@example.com',
      ]) {
        invokedCommands.length = 0;
        await openExternalUrl(bad);
        expect(
          invokedCommands,
          `expected ${bad} not to reach the shell opener`
        ).to.not.include('plugin:shell|open');
      }
    });

    it('reaches the shell opener for http(s) URLs', async () => {
      invokedCommands.length = 0;
      await openExternalUrl('https://example.com');
      expect(invokedCommands).to.include('plugin:shell|open');
    });
  });
});
