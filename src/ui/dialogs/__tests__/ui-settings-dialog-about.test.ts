/**
 * The About section's build marker (build marker project, spec 2026-12-21).
 *
 * The version row used to render the IPC appVersion; it now renders the
 * injected build marker (version + sub-version + dirty flag) plus the
 * generation stamp, so an installed build can be identified at a glance.
 * Under web-test-runner there is no vite define, so the fallback marker
 * (0.0.0+0.g0000000) and the "unknown" stamp render — deterministic pins.
 */

type MockInvoke = (command: string, args?: unknown) => Promise<unknown>;

const mockInvoke: MockInvoke = async (command: string) => {
  switch (command) {
    case 'get_app_version':
      return '0.1.0';
    case 'get_settings':
      return {};
    case 'get_ai_providers':
    case 'get_downloaded_models':
    case 'get_available_models':
    case 'get_available_diff_tools':
    case 'get_graph_color_schemes':
    case 'list_diff_tools':
      return [];
    case 'get_system_capabilities':
      return { hasGpu: false, gpuName: null, totalRam: 8 };
    default:
      return null;
  }
};

(
  globalThis as unknown as {
    __TAURI_INTERNALS__: { invoke: MockInvoke; transformCallback: () => number };
  }
).__TAURI_INTERNALS__ = {
  invoke: mockInvoke,
  transformCallback: () => 0,
};
(globalThis as unknown as { __TAURI_EVENT_PLUGIN_INTERNALS__: unknown }).__TAURI_EVENT_PLUGIN_INTERNALS__ =
  { unregisterListener: () => {} };

import { expect, fixture, html } from '@open-wc/testing';
import '../ui-settings-dialog.ts';
import type { UiSettingsDialog } from '../ui-settings-dialog.ts';

describe('ui-settings-dialog About build marker', () => {
  let el: UiSettingsDialog;

  beforeEach(async () => {
    el = await fixture<UiSettingsDialog>(html`<ui-settings-dialog></ui-settings-dialog>`);
    await el.updateComplete;
  });

  it('renders the build marker in the version row', () => {
    const versionNumber = el.shadowRoot?.querySelector('.version-number');
    expect(versionNumber).to.exist;
    expect(versionNumber?.textContent?.trim()).to.match(/\+\d+\.g[0-9a-f]+/);
  });

  it('renders the generation stamp line', () => {
    const buildTime = el.shadowRoot?.querySelector('.build-time');
    expect(buildTime).to.exist;
    expect(buildTime?.textContent).to.include('Built:');
    // Fallback context (no vite define): no injected stamp -> "unknown".
    expect(buildTime?.textContent).to.include('unknown');
  });
});