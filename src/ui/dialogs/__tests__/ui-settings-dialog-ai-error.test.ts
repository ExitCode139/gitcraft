/**
 * Settings Dialog AI error tests.
 *
 * The aiError banner must surface the keyring failure the backend reports
 * while AI providers load, so the user learns their API key is locked instead
 * of staring at a provider that silently refuses to work.
 */

import { expect, fixture, html } from '@open-wc/testing';

type MockInvoke = (command: string, args?: unknown) => Promise<unknown>;

let providersResponse: unknown[] = [];

const mockInvoke: MockInvoke = async (command: string) => {
  if (command === 'plugin:notification|is_permission_granted') return false;

  switch (command) {
    case 'get_ai_providers':
      return providersResponse;
    case 'get_app_version':
      return '0.1.0';
    case 'get_settings':
      return {};
    case 'get_system_capabilities':
      return { hasGpu: false, gpuName: null, totalRam: 8 };
    case 'get_downloaded_models':
      return [];
    case 'get_model_status':
    case 'get_local_model_status':
      return { loaded: false, modelId: null };
    case 'get_available_models':
      return [];
    case 'get_mcp_status':
      return { servers: [], totalTools: 0 };
    case 'get_available_diff_tools':
      return [];
    case 'get_merge_tool_info':
      return null;
    case 'get_graph_color_schemes':
      return [];
    default:
      return null;
  }
};

(globalThis as unknown as { __TAURI_INTERNALS__: { invoke: MockInvoke } }).__TAURI_INTERNALS__ = {
  invoke: mockInvoke,
};

import '../ui-settings-dialog.ts';
import type { UiSettingsDialog } from '../ui-settings-dialog.ts';

async function createComponent(): Promise<UiSettingsDialog> {
  const el = await fixture<UiSettingsDialog>(html`<ui-settings-dialog></ui-settings-dialog>`);
  await el.updateComplete;
  return el;
}

describe('ui-settings-dialog AI error reset', () => {
  beforeEach(() => {
    providersResponse = [];
  });

  it('shows the keyring failure reported by the backend when providers load', async () => {
    providersResponse = [
      {
        providerType: 'open_ai',
        name: 'OpenAI',
        available: false,
        probed: false,
        requiresApiKey: true,
        hasApiKey: false,
        keyError: 'Failed to read the api-key:open_ai API key from the OS keyring: locked',
        endpoint: '',
        models: [],
        selectedModel: null,
      },
    ];
    const el = await createComponent();
    await (el as unknown as { loadAiProviders: () => Promise<void> }).loadAiProviders();
    await el.updateComplete;

    expect((el as unknown as { aiError: string | null }).aiError).to.contain('OS keyring');
  });
});