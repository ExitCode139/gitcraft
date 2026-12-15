/**
 * Task 10 — family B (hosting, settings, MCP) dialogs on tower primitives.
 *
 * RED step of the plan: "each dialog renders on the tower modal vocabulary;
 * closes through the host contract". The deep behavior pins (OAuth lifecycle,
 * profile CRUD, batch gates, settings sections) travel with the moved
 * per-dialog suites; this suite pins the port itself:
 *  - the five provider dialogs + mcp-consent compose <ui-modal> (never the
 *    legacy gn-modal), with their titles and close wiring;
 *  - settings renders its block anatomy inside the shell's ui-modal wrapper
 *    and closes through 'close';
 *  - profile/workspace managers keep their own overlays but render them on
 *    the tower frame classes and close through their host contracts.
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
type MockInvoke = (command: string, args?: unknown) => Promise<unknown>;

let cbId = 0;
const invokeHistory: Array<{ command: string; args?: unknown }> = [];
let mockInvoke: MockInvoke = () => Promise.resolve(null);

(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: unknown) => {
    invokeHistory.push({ command, args });
    return mockInvoke(command, args);
  },
  transformCallback: () => cbId++,
};

// ── Imports (after Tauri mock) ─────────────────────────────────────────────
import { expect, fixture, html } from '@open-wc/testing';
import type { LitElement, TemplateResult } from 'lit';
import '../../common/ui-modal.ts';
import { resetOverlayStack } from '../../../utils/overlay-stack.ts';
import '../ui-github-dialog.ts';
import type { UiGitHubDialog } from '../ui-github-dialog.ts';
import '../ui-gitlab-dialog.ts';
import type { UiGitLabDialog } from '../ui-gitlab-dialog.ts';
import '../ui-bitbucket-dialog.ts';
import type { UiBitbucketDialog } from '../ui-bitbucket-dialog.ts';
import '../ui-azure-devops-dialog.ts';
import type { UiAzureDevOpsDialog } from '../ui-azure-devops-dialog.ts';
import '../ui-oidc-dialog.ts';
import type { UiOidcDialog } from '../ui-oidc-dialog.ts';
import '../ui-mcp-consent-dialog.ts';
import type { UiMcpConsentDialog } from '../ui-mcp-consent-dialog.ts';
import '../ui-settings-dialog.ts';
import { providerStatusLabel } from '../ui-settings-dialog.ts';
import type { UiSettingsDialog } from '../ui-settings-dialog.ts';
import '../ui-profile-manager-dialog.ts';
import type { UiProfileManagerDialog } from '../ui-profile-manager-dialog.ts';
import '../ui-workspace-manager-dialog.ts';
import type { UiWorkspaceManagerDialog } from '../ui-workspace-manager-dialog.ts';

const REPO_PATH = '/test/repo';

/**
 * The five provider dialogs share one surface contract: their render root is
 * a <ui-modal> carrying the provider's title, driven by the host's `open`
 * binding, closing upward on the modal's close event. lit-html forbids
 * tag-name bindings, so each test supplies its own static template.
 */
async function pinProviderSurface<T extends LitElement>(
  template: TemplateResult,
  tag: string,
  modalTitle: string,
): Promise<void> {
  const el = await fixture<T>(template);
  const host = el as unknown as { open: boolean };
  host.open = true;
  await el.updateComplete;

  const modal = el.shadowRoot!.querySelector('ui-modal');
  expect(modal, `${tag} composes the tower modal`).to.not.be.null;
  expect(el.shadowRoot!.querySelector('gn-modal'), `${tag} composes no legacy modal`).to.be.null;
  expect((modal as HTMLElement & { modalTitle: string }).modalTitle).to.equal(modalTitle);
  expect((modal as HTMLElement & { open: boolean }).open, 'open flows through').to.be.true;

  let closed = false;
  el.addEventListener('close', () => {
    closed = true;
  });
  // The modal's own close button is the host's exit path.
  (modal as HTMLElement).shadowRoot!.querySelector<HTMLButtonElement>('.close-btn')?.click();
  await el.updateComplete;
  expect(closed, `${tag} close reaches the host`).to.be.true;

  host.open = false;
}

describe('family B — provider dialogs on ui-modal', () => {
  beforeEach(() => {
    resetOverlayStack();
    invokeHistory.length = 0;
    mockInvoke = () => Promise.resolve(null);
  });

  it('ui-github-dialog renders the GitHub modal', async () => {
    await pinProviderSurface<UiGitHubDialog>(
      html`<ui-github-dialog .repositoryPath=${REPO_PATH}></ui-github-dialog>`,
      'ui-github-dialog',
      'GitHub',
    );
  });

  it('ui-gitlab-dialog renders the GitLab modal', async () => {
    await pinProviderSurface<UiGitLabDialog>(
      html`<ui-gitlab-dialog .repositoryPath=${REPO_PATH}></ui-gitlab-dialog>`,
      'ui-gitlab-dialog',
      'GitLab',
    );
  });

  it('ui-bitbucket-dialog renders the Bitbucket modal', async () => {
    await pinProviderSurface<UiBitbucketDialog>(
      html`<ui-bitbucket-dialog .repositoryPath=${REPO_PATH}></ui-bitbucket-dialog>`,
      'ui-bitbucket-dialog',
      'Bitbucket',
    );
  });

  it('ui-azure-devops-dialog renders the Azure DevOps modal', async () => {
    await pinProviderSurface<UiAzureDevOpsDialog>(
      html`<ui-azure-devops-dialog .repositoryPath=${REPO_PATH}></ui-azure-devops-dialog>`,
      'ui-azure-devops-dialog',
      'Azure DevOps',
    );
  });

  it('ui-oidc-dialog renders the Enterprise SSO modal', async () => {
    await pinProviderSurface<UiOidcDialog>(
      html`<ui-oidc-dialog></ui-oidc-dialog>`,
      'ui-oidc-dialog',
      'Enterprise SSO (OIDC)',
    );
  });
});

describe('family B — ui-mcp-consent-dialog', () => {
  beforeEach(() => {
    resetOverlayStack();
    invokeHistory.length = 0;
    mockInvoke = () => Promise.resolve(null);
  });

  it('composes a close-less ui-modal with the agent title', async () => {
    const el = await fixture<UiMcpConsentDialog>(html`<ui-mcp-consent-dialog></ui-mcp-consent-dialog>`);
    await el.updateComplete;

    const modal = el.shadowRoot!.querySelector('ui-modal') as HTMLElement & {
      modalTitle: string;
      showClose: boolean;
      open: boolean;
    };
    expect(modal, 'it composes the tower modal').to.not.be.null;
    expect(modal.modalTitle).to.equal('An agent wants to make a change');
    expect(modal.showClose, 'no × — Deny/Approve are the only exits').to.be.false;
    expect(modal.open, 'an empty queue keeps it closed').to.be.false;
  });
});

describe('family B — ui-settings-dialog', () => {
  beforeEach(() => {
    resetOverlayStack();
    invokeHistory.length = 0;
    mockInvoke = () => Promise.resolve(null);
  });

  it('renders the settings anatomy and closes through Done', async () => {
    const el = await fixture<UiSettingsDialog>(html`<ui-settings-dialog></ui-settings-dialog>`);
    await el.updateComplete;

    expect(el.shadowRoot!.querySelector('.settings-content'), 'content block').to.not.be.null;
    expect(el.shadowRoot!.querySelectorAll('.settings-section').length, 'sections').to.be.greaterThan(0);
    const footer = el.shadowRoot!.querySelector('.footer');
    expect(footer, 'footer with the host actions').to.not.be.null;
    expect(footer!.querySelector('button.primary')!.textContent!.trim()).to.equal('Done');

    let closed = false;
    el.addEventListener('close', () => {
      closed = true;
    });
    footer!.querySelector<HTMLButtonElement>('button.primary')!.click();
    await el.updateComplete;
    expect(closed, 'Done dispatches close').to.be.true;
  });

  it('still exports providerStatusLabel for the AI section', () => {
    expect(typeof providerStatusLabel).to.equal('function');
  });
});

describe('family B — overlay-owning managers', () => {
  beforeEach(() => {
    resetOverlayStack();
    invokeHistory.length = 0;
    mockInvoke = () => Promise.resolve(null);
  });

  it('ui-profile-manager-dialog renders its overlay and closes with detail', async () => {
    const el = await fixture<UiProfileManagerDialog>(
      html`<ui-profile-manager-dialog .repoPath=${REPO_PATH}></ui-profile-manager-dialog>`
    );
    (el as unknown as { open: boolean }).open = true;
    await el.updateComplete;

    expect(el.shadowRoot!.querySelector('.dialog-overlay'), 'overlay').to.not.be.null;
    expect(el.shadowRoot!.querySelector('.dialog'), 'tower-framed dialog').to.not.be.null;
    expect(el.shadowRoot!.querySelector('gn-modal'), 'never composes a legacy modal').to.be.null;

    let detail: { fromView?: string } | null = null;
    el.addEventListener('close', (e) => {
      detail = (e as CustomEvent).detail;
    });
    el.shadowRoot!.querySelector<HTMLButtonElement>('.close-btn')?.click();
    await el.updateComplete;
    expect(detail, 'close carries its from-view detail').to.not.be.null;
  });

  it('ui-workspace-manager-dialog renders its overlay and closes', async () => {
    const el = await fixture<UiWorkspaceManagerDialog>(
      html`<ui-workspace-manager-dialog></ui-workspace-manager-dialog>`
    );
    (el as unknown as { open: boolean }).open = true;
    await el.updateComplete;

    expect(el.shadowRoot!.querySelector('.overlay'), 'overlay').to.not.be.null;
    expect(el.shadowRoot!.querySelector('.dialog'), 'tower-framed dialog').to.not.be.null;
    expect(el.shadowRoot!.querySelector('gn-modal'), 'never composes a legacy modal').to.be.null;

    let closed = false;
    el.addEventListener('close', () => {
      closed = true;
    });
    el.shadowRoot!.querySelector<HTMLButtonElement>('.close-btn')?.click();
    await el.updateComplete;
    expect(closed, 'close reaches the host').to.be.true;
  });
});