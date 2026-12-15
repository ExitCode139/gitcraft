/**
 * Task 9 — tower modal primitives + family A (git) dialogs.
 *
 * RED step of the plan: "modal opens/closes/focus; each dialog renders +
 * submits via existing services".
 *
 * The ui-modal contract pins mirror the retired gn-modal.test.ts (gn-modal
 * itself was deleted in Task 11); the dialog pins are the light render+submit
 * half — the deep behavior pins (lock ordering, re-entry, repo pinning,
 * focus races) travel with the moved per-dialog suites.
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
import { expect, fixture, html, aTimeout } from '@open-wc/testing';
import '../../common/ui-modal.ts';
import type { UiModal } from '../../common/ui-modal.ts';
import { deepActiveElement } from '../../../utils/focus.ts';
import { resetOverlayStack } from '../../../utils/overlay-stack.ts';
import { resetRefOpLocks } from '../../../utils/ref-lock.ts';
import '../ui-create-branch-dialog.ts';
import type { UiCreateBranchDialog } from '../ui-create-branch-dialog.ts';
import '../ui-create-tag-dialog.ts';
import type { UiCreateTagDialog } from '../ui-create-tag-dialog.ts';
import '../ui-describe-dialog.ts';
import type { UiDescribeDialog } from '../ui-describe-dialog.ts';
import '../ui-checkpoints-dialog.ts';
import type { UiCheckpointsDialog } from '../ui-checkpoints-dialog.ts';
import '../ui-scan-repositories-dialog.ts';
import type { UiScanRepositoriesDialog } from '../ui-scan-repositories-dialog.ts';

const REPO_PATH = '/test/repo';

/** Resolve after the modal's requestAnimationFrame focus pass. */
function afterFocusPass(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
}

function pressTab(shiftKey = false): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key: 'Tab',
    shiftKey,
    bubbles: true,
    cancelable: true,
  });
  document.dispatchEvent(event);
  return event;
}

/**
 * A host with its own shadow root, standing in for the app behind the modal.
 * `document.activeElement` reports THIS element while its inner button holds
 * focus — which is exactly why the modal cannot use document.activeElement.
 */
class UiModalTestHost extends HTMLElement {
  connectedCallback(): void {
    if (this.shadowRoot) return;
    const root = this.attachShadow({ mode: 'open' });
    const btn = document.createElement('button');
    btn.id = 'outside';
    btn.textContent = 'Outside';
    root.appendChild(btn);
  }

  get button(): HTMLButtonElement {
    return this.shadowRoot!.querySelector('button')!;
  }
}
customElements.define('ui-modal-test-host', UiModalTestHost);

describe('ui-modal', () => {
  beforeEach(() => {
    resetOverlayStack();
    document.body.focus();
  });

  it('renders hidden until opened, then overlay + modal + title', async () => {
    const el = await fixture<UiModal>(html`<ui-modal modalTitle="Create branch"></ui-modal>`);
    await el.updateComplete;

    expect(el.hasAttribute('open'), 'closed by default').to.be.false;
    expect(getComputedStyle(el).display, 'the host takes no space while closed').to.equal('none');

    el.open = true;
    await el.updateComplete;

    expect(el.shadowRoot!.querySelector('.overlay'), 'the scrim renders').to.not.be.null;
    const modal = el.shadowRoot!.querySelector('.modal')!;
    expect(modal, 'the modal frame renders').to.not.be.null;
    expect(modal.getAttribute('role'), 'it is a dialog').to.equal('dialog');
    expect(modal.getAttribute('aria-modal')).to.equal('true');
    expect(el.shadowRoot!.querySelector('.modal-head')!.textContent).to.include('Create branch');
    // Tower anatomy: body + foot slots exist like the prototype's modal-body/modal-foot.
    expect(el.shadowRoot!.querySelector('.modal-body')).to.not.be.null;
    expect(el.shadowRoot!.querySelector('.modal-foot')).to.not.be.null;
  });

  it('close() clears open and dispatches a composed close event', async () => {
    const el = await fixture<UiModal>(html`<ui-modal .open=${true} modalTitle="Test"></ui-modal>`);
    await el.updateComplete;

    let closed = false;
    el.addEventListener('close', () => {
      closed = true;
    });
    el.close();
    await el.updateComplete;

    expect(el.open, 'open clears').to.be.false;
    expect(closed, 'the close event fires').to.be.true;
  });

  it('overlay click closes; a click inside the modal does not', async () => {
    const el = await fixture<UiModal>(html`<ui-modal .open=${true} modalTitle="Test"></ui-modal>`);
    await el.updateComplete;

    let closed = 0;
    el.addEventListener('close', () => {
      closed++;
    });

    el.shadowRoot!.querySelector('.modal')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await el.updateComplete;
    expect(closed, 'inside clicks are ignored').to.equal(0);

    el.shadowRoot!.querySelector('.overlay')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await el.updateComplete;
    expect(closed, 'the scrim closes the modal').to.equal(1);
  });

  it('Escape closes only the topmost overlay', async () => {
    const lower = await fixture<UiModal>(html`<ui-modal .open=${true} modalTitle="Lower"></ui-modal>`);
    const upper = await fixture<UiModal>(html`<ui-modal .open=${true} modalTitle="Upper"></ui-modal>`);
    await lower.updateComplete;
    await upper.updateComplete;

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await lower.updateComplete;
    await upper.updateComplete;

    expect(upper.open, 'the topmost modal answers Escape').to.be.false;
    expect(lower.open, 'the one underneath is untouched').to.be.true;

    // Clean up the still-open modal so the stack does not leak into other tests.
    lower.close();
  });

  it('shows a close button by default', async () => {
    const el = await fixture<UiModal>(html`<ui-modal .open=${true} modalTitle="Test"></ui-modal>`);
    await el.updateComplete;

    expect(el.shadowRoot!.querySelector('button[aria-label="Close"]')).to.not.be.null;
    expect(el.shadowRoot!.querySelector('button[aria-label="Back"]')).to.be.null;
  });

  it('shows a back button (and no close) when backButton is set', async () => {
    const el = await fixture<UiModal>(
      html`<ui-modal .open=${true} ?backButton=${true} modalTitle="Test"></ui-modal>`
    );
    await el.updateComplete;

    expect(el.shadowRoot!.querySelector('button[aria-label="Back"]')).to.not.be.null;
    expect(el.shadowRoot!.querySelector('button[aria-label="Close"]')).to.be.null;
  });

  it('dispatches close when the back button is clicked', async () => {
    const el = await fixture<UiModal>(
      html`<ui-modal .open=${true} ?backButton=${true} modalTitle="Test"></ui-modal>`
    );
    await el.updateComplete;

    let closed = false;
    el.addEventListener('close', () => {
      closed = true;
    });
    (el.shadowRoot!.querySelector('button[aria-label="Back"]') as HTMLButtonElement).click();
    expect(closed).to.be.true;
  });

  it('wraps Shift+Tab from its own header button back to the last slotted control', async () => {
    const el = await fixture<UiModal>(html`
      <ui-modal .open=${true} modalTitle="Test">
        <button id="body-btn">Body</button>
        <button slot="footer" id="footer-btn">Footer</button>
      </ui-modal>
    `);
    await el.updateComplete;
    await afterFocusPass();

    const closeBtn = el.shadowRoot!.querySelector('button[aria-label="Close"]') as HTMLButtonElement;
    const footerBtn = el.querySelector('#footer-btn') as HTMLButtonElement;
    closeBtn.focus();
    // The header button lives in the shadow root, so document.activeElement is
    // <ui-modal> here — the state in which the old comparison never matched.
    expect(document.activeElement === el, 'document.activeElement only ever names the host').to.be.true;
    expect(deepActiveElement() === closeBtn, 'the header button really holds focus').to.be.true;

    const event = pressTab(true);

    expect(event.defaultPrevented, 'the modal swallowed the Tab').to.be.true;
    expect(deepActiveElement() === footerBtn, 'focus wrapped to the last control').to.be.true;
  });

  it('wraps Tab forward when the only control is inside the shadow root', async () => {
    const el = await fixture<UiModal>(html`<ui-modal .open=${true} modalTitle="Test"></ui-modal>`);
    await el.updateComplete;
    await afterFocusPass();

    const closeBtn = el.shadowRoot!.querySelector('button[aria-label="Close"]') as HTMLButtonElement;
    closeBtn.focus();

    const event = pressTab();

    expect(event.defaultPrevented, 'Tab cannot leave the modal').to.be.true;
    expect(deepActiveElement() === closeBtn, 'focus stayed on the only control').to.be.true;
  });

  it('restores focus to the element that was focused inside another shadow root', async () => {
    const host = await fixture<UiModalTestHost>(html`<ui-modal-test-host></ui-modal-test-host>`);
    const el = await fixture<UiModal>(html`<ui-modal modalTitle="Test"></ui-modal>`);
    await el.updateComplete;

    host.button.focus();
    expect(deepActiveElement() === host.button, 'the outside button holds focus').to.be.true;

    el.open = true;
    await el.updateComplete;
    await afterFocusPass();
    expect(deepActiveElement() === host.button, 'the modal took focus off it').to.be.false;

    el.open = false;
    await el.updateComplete;
    await afterFocusPass();

    expect(deepActiveElement() === host.button, 'focus went back where it came from').to.be.true;
  });
});

describe('ui-create-branch-dialog', () => {
  beforeEach(() => {
    resetOverlayStack();
    resetRefOpLocks();
    invokeHistory.length = 0;
    mockInvoke = () => Promise.resolve(null);
  });

  it('renders the Create Branch form inside a ui-modal', async () => {
    const el = await fixture<UiCreateBranchDialog>(
      html`<ui-create-branch-dialog .repositoryPath=${REPO_PATH}></ui-create-branch-dialog>`
    );
    el.open();
    await el.updateComplete;

    const modal = el.shadowRoot!.querySelector('ui-modal')!;
    expect(modal, 'it composes the tower modal').to.not.be.null;
    expect(modal.open, 'open() reveals it').to.be.true;
    expect(modal.modalTitle).to.equal('Create Branch');
    expect(el.shadowRoot!.querySelector('#branch-name-input'), 'the name field renders').to.not.be.null;
    expect(el.shadowRoot!.querySelector('#checkout-after'), 'the checkout option renders').to.not.be.null;

    el.close();
  });

  it('submits through create_branch and announces branch-created', async () => {
    mockInvoke = async (command) => {
      if (command === 'create_branch') {
        // House mock pattern: invokeCommand wraps the RAW payload into
        // { success, data }, so the mock returns the Branch itself.
        return { name: 'feature/x' };
      }
      return null;
    };

    const el = await fixture<UiCreateBranchDialog>(
      html`<ui-create-branch-dialog .repositoryPath=${REPO_PATH}></ui-create-branch-dialog>`
    );
    el.open();
    await el.updateComplete;

    interface Internal {
      branchName: string;
      handleCreate: () => Promise<void>;
    }
    const internal = el as unknown as Internal;
    internal.branchName = 'feature/x';
    await el.updateComplete;

    let detail: Record<string, unknown> | null = null;
    el.addEventListener('branch-created', (e) => {
      detail = (e as CustomEvent).detail;
    });

    (el.shadowRoot!.querySelector('.btn-primary') as HTMLButtonElement).click();
    await aTimeout(50);

    expect(
      invokeHistory.some((h) => h.command === 'create_branch'),
      'the create_branch command ran through the service'
    ).to.be.true;
    expect(detail, 'branch-created carries the new branch').to.not.be.null;
    expect((detail as unknown as { branch?: { name?: string } })?.branch?.name).to.equal('feature/x');
    expect(el.shadowRoot!.querySelector('ui-modal')!.open, 'the dialog closed itself').to.be.false;
  });
});

describe('ui-create-tag-dialog', () => {
  beforeEach(() => {
    resetOverlayStack();
    resetRefOpLocks();
    invokeHistory.length = 0;
    mockInvoke = () => Promise.resolve(null);
  });

  it('renders the Create Tag form inside a ui-modal', async () => {
    const el = await fixture<UiCreateTagDialog>(
      html`<ui-create-tag-dialog .repositoryPath=${REPO_PATH}></ui-create-tag-dialog>`
    );
    el.open();
    await el.updateComplete;

    const modal = el.shadowRoot!.querySelector('ui-modal')!;
    expect(modal, 'it composes the tower modal').to.not.be.null;
    expect(modal.open, 'open() reveals it').to.be.true;
    expect(modal.modalTitle).to.equal('Create Tag');

    el.close();
  });

  it('submits through create_tag and announces tag-created', async () => {
    mockInvoke = async (command) => {
      if (command === 'create_tag') {
        return { name: 'v1.0.0' };
      }
      return null;
    };

    const el = await fixture<UiCreateTagDialog>(
      html`<ui-create-tag-dialog .repositoryPath=${REPO_PATH}></ui-create-tag-dialog>`
    );
    el.open();
    await el.updateComplete;

    interface Internal {
      name: string;
      message: string;
      handleCreate: () => Promise<void>;
    }
    const internal = el as unknown as Internal;
    internal.name = 'v1.0.0';
    // The dialog defaults to an ANNOTATED tag, which requires a message
    // before handleCreate will invoke anything.
    internal.message = 'Release v1.0.0';
    await el.updateComplete;

    let detail: Record<string, unknown> | null = null;
    el.addEventListener('tag-created', (e) => {
      detail = (e as CustomEvent).detail;
    });

    (el.shadowRoot!.querySelector('.btn-primary') as HTMLButtonElement).click();
    await aTimeout(50);

    expect(
      invokeHistory.some((h) => h.command === 'create_tag'),
      'the create_tag command ran through the service'
    ).to.be.true;
    expect(detail, 'tag-created carries the new tag').to.not.be.null;

    el.close();
  });
});

describe('ui-describe-dialog', () => {
  beforeEach(() => {
    resetOverlayStack();
    invokeHistory.length = 0;
    mockInvoke = async (command) => {
      if (command === 'plugin:notification|is_permission_granted') return false;
      return null;
    };
  });

  it('renders the Describe Commit modal', async () => {
    const el = await fixture<UiDescribeDialog>(
      html`<ui-describe-dialog .repositoryPath=${REPO_PATH}></ui-describe-dialog>`
    );
    el.open();
    await el.updateComplete;

    const modal = el.shadowRoot!.querySelector('ui-modal')!;
    expect(modal, 'it composes the tower modal').to.not.be.null;
    expect(modal.modalTitle).to.equal('Describe Commit');

    el.close();
  });

  it('runs the describe command through the service when opened', async () => {
    const el = await fixture<UiDescribeDialog>(
      html`<ui-describe-dialog .repositoryPath=${REPO_PATH}></ui-describe-dialog>`
    );
    el.open();
    await aTimeout(50);

    expect(
      invokeHistory.some((h) => h.command === 'describe'),
      'the describe round trip ran on open'
    ).to.be.true;

    el.close();
  });
});

describe('ui-checkpoints-dialog', () => {
  beforeEach(() => {
    resetOverlayStack();
    invokeHistory.length = 0;
    mockInvoke = async (command) => {
      if (command === 'list_checkpoints') {
        return { success: true, data: [] };
      }
      return null;
    };
  });

  it('renders and loads the checkpoint list for its repo', async () => {
    const el = await fixture<UiCheckpointsDialog>(
      html`<ui-checkpoints-dialog
        .open=${true}
        .repositoryPath=${REPO_PATH}
      ></ui-checkpoints-dialog>`
    );
    await el.updateComplete;
    await aTimeout(50);

    expect(
      invokeHistory.some((h) => h.command === 'list_checkpoints'),
      'the list load ran through the service'
    ).to.be.true;

    el.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
  });
});

describe('ui-scan-repositories-dialog', () => {
  beforeEach(() => {
    resetOverlayStack();
    invokeHistory.length = 0;
    mockInvoke = async (command) => {
      if (command === 'scan_for_repositories') {
        return {
          success: true,
          data: {
            repositories: [],
            scannedDirectories: 3,
            durationMs: 10,
          },
        };
      }
      return null;
    };
  });

  it('renders and scans when a request id arrives', async () => {
    const el = await fixture<UiScanRepositoriesDialog>(
      html`<ui-scan-repositories-dialog
        .open=${true}
        .scanPath=${REPO_PATH}
        .mode=${'scan'}
        .requestId=${'req-1'}
      ></ui-scan-repositories-dialog>`
    );
    await el.updateComplete;
    await aTimeout(50);

    expect(
      invokeHistory.some((h) => h.command === 'scan_for_repositories'),
      'the scan ran through the service'
    ).to.be.true;
  });
});