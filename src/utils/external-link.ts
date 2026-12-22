/**
 * Utility for opening external URLs in the default browser
 * Uses Tauri's shell plugin which works in the desktop app context
 */

import { open } from '@tauri-apps/plugin-shell';

/**
 * Open a URL in the system's default browser.
 *
 * Only `http:`/`https:` URLs are allowed through: the shell opener hands the
 * target to the OS, and arbitrary protocols (`ms-msdt:`, `file:`,
 * `javascript:`, …) are a code-execution vector (audit Finding 2). Anything
 * else is refused — there is deliberately no `window.open` fallback.
 * @param url The URL to open
 */
export async function openExternalUrl(url: string): Promise<void> {
  if (!url) return;

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    console.warn('[external-link] refusing unparseable URL');
    return;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    console.warn(`[external-link] refusing non-http(s) protocol: ${parsed.protocol}`);
    return;
  }

  try {
    await open(parsed.toString());
  } catch (error) {
    console.error('Failed to open external URL:', error);
  }
}

/**
 * Click handler for anchor elements that should open externally
 * Use with @click=${handleExternalLink}
 */
export function handleExternalLink(event: Event): void {
  event.preventDefault();
  const anchor = event.currentTarget as HTMLAnchorElement;
  const url = anchor.href;
  if (url) {
    openExternalUrl(url);
  }
}
