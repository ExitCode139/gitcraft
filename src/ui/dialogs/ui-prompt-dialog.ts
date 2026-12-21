/**
 * Prompt Dialog Component
 * Themed replacement for native prompt() — managed as a singleton by dialog.service.ts
 */

import { LitElement, html, css } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { localized, msg } from '@lit/localize';
import { sharedStyles } from '../../styles/shared-styles.ts';
import '../common/ui-modal.ts';
import type { UiModal } from '../common/ui-modal.ts';

export interface PromptDialogOptions {
  title: string;
  message: string;
  defaultValue?: string;
  placeholder?: string;
  confirmLabel?: string;
  cancelLabel?: string;
}

@customElement('ui-prompt-dialog')
@localized()
export class UiPromptDialog extends LitElement {
  static styles = [
    sharedStyles,
    css`
      .prompt-message {
        font-size: var(--font-size-sm);
        color: var(--text-2);
        margin-bottom: var(--spacing-md);
      }

      .prompt-input {
        width: 100%;
        padding: 7px 10px;
        border: 1px solid var(--border);
        border-radius: 7px;
        background: var(--bg-input);
        color: var(--text);
        font-size: 13px;
        font-family: inherit;
      }

      .prompt-input:focus {
        outline: none;
        border-color: var(--accent);
      }

      .prompt-input::placeholder {
        color: var(--text-3);
      }

      .btn {
        padding: 4px 9px;
        border-radius: 6px;
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        transition: all 100ms ease;
      }

      .btn-primary {
        background: var(--accent);
        color: #fff;
        border: none;
      }

      .btn-primary:hover:not(:disabled) {
        filter: brightness(1.08);
      }

      .btn-primary:disabled {
        opacity: 0.5;
        cursor: not-allowed;
      }

      .btn-secondary {
        background: var(--bg-tertiary);
        color: var(--text);
        border: none;
      }

      .btn-secondary:hover:not(:disabled) {
        background: var(--bg-hover);
        color: var(--text);
      }

      .btn-secondary:disabled {
        opacity: 0.5;
        cursor: not-allowed;
      }

    `,
  ];

  @state() private promptTitle = '';
  @state() private message = '';
  @state() private value = '';
  @state() private placeholder = '';
  // Default button labels are wrapped in open() (call time), not here: the
  // field initializer would run at element construction, before the runtime
  // locale is guaranteed to be resolved.
  @state() private confirmLabel = '';
  @state() private cancelLabel = '';

  private resolve: ((value: string | null) => void) | null = null;

  open(options: PromptDialogOptions): Promise<string | null> {
    // This element is a singleton reused by every showPrompt() call, and open()
    // used to overwrite `this.resolve` outright — orphaning the previous
    // promise, which then never settled. That is not just a leak: several
    // callers claim the shared working-tree lock BEFORE awaiting a prompt
    // (ui-branch-list's rename among them), so the awaiting handler never
    // reached its release and the repo's lock was held for the rest of the
    // session, disabling every ref control in every surface. The command
    // palette renders over other dialogs by design and its own actions call
    // showPrompt, so one Ctrl+P away from a focused prompt was enough.
    //
    // Settle the superseded prompt as cancelled: its caller unblocks, releases
    // whatever it holds, and the newer request takes the dialog.
    if (this.resolve) {
      const superseded = this.resolve;
      this.resolve = null;
      superseded(null);
    }

    this.promptTitle = options.title;
    this.message = options.message;
    this.value = options.defaultValue ?? '';
    this.placeholder = options.placeholder ?? '';
    this.confirmLabel = options.confirmLabel ?? msg('OK');
    this.cancelLabel = options.cancelLabel ?? msg('Cancel');

    const modal = this.shadowRoot?.querySelector<UiModal>('ui-modal');
    if (modal) {
      modal.open = true;
    }

    return new Promise<string | null>((resolve) => {
      this.resolve = resolve;
      // Auto-focus and select input after render
      this.updateComplete.then(() => {
        const input = this.shadowRoot?.querySelector<HTMLInputElement>('.prompt-input');
        if (input) {
          input.focus();
          input.select();
        }
      });
    });
  }

  private handleConfirm(): void {
    if (!this.resolve) return;
    const resolve = this.resolve;
    this.resolve = null;
    const modal = this.shadowRoot?.querySelector<UiModal>('ui-modal');
    if (modal) {
      modal.open = false;
    }
    resolve(this.value);
  }

  private handleCancel(): void {
    if (!this.resolve) return;
    const resolve = this.resolve;
    this.resolve = null;
    const modal = this.shadowRoot?.querySelector<UiModal>('ui-modal');
    if (modal) {
      modal.open = false;
    }
    resolve(null);
  }

  private handleModalClose(): void {
    // Idempotent — no-op if resolve is already null (e.g., Cancel click already resolved)
    if (!this.resolve) return;
    const resolve = this.resolve;
    this.resolve = null;
    resolve(null);
  }

  private handleInput(e: Event): void {
    this.value = (e.target as HTMLInputElement).value;
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (e.key === 'Enter') {
      e.preventDefault();
      this.handleConfirm();
    }
  }

  render() {
    return html`
      <ui-modal
        .modalTitle=${this.promptTitle}
        @close=${this.handleModalClose}
      >
        <div class="prompt-message">${this.message}</div>
        <input
          class="prompt-input"
          type="text"
          .value=${this.value}
          placeholder=${this.placeholder}
          @input=${this.handleInput}
          @keydown=${this.handleKeyDown}
        />
        <div slot="footer">
          <button class="btn btn-secondary" @click=${this.handleCancel}>
            ${this.cancelLabel}
          </button>
          <button class="btn btn-primary" @click=${this.handleConfirm}>
            ${this.confirmLabel}
          </button>
        </div>
      </ui-modal>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'ui-prompt-dialog': UiPromptDialog;
  }
}
