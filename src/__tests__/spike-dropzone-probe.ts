/**
 * P2a Q2 probe — TEMPORARY (SPIKE-PROBE: remove before P2b).
 *
 * Mounted in app-shell for ONE manual test: the user drags 1-2 files from
 * Explorer into the GitCraft window and reports what the screen shows. It
 * answers the spec §2 Q2 unknown — does an OS file drop reach the page as an
 * HTML5 drop, or does Tauri 2's window-level drag-drop (already active for
 * repository folder drops) intercept it?
 *
 * Two recording channels, each shown on its own line:
 * - HTML5: window dragenter/dragleave + overlay dragover/drop, with a 3s
 *   no-drop timeout message.
 * - Tauri: webview onDragDropEvent (enter/over/drop/leave), mirroring
 *   window-drop.service.ts's listener shape.
 *
 * Visibility discipline (plan Review Focus 3): the component renders NOTHING
 * outside an active drag — invisible and unclickable. Once a drop RESULT is
 * shown, the overlay turns pointer-events: none so the app stays usable while
 * the user reads the screen. Zero git behaviour; UI text English.
 */
import { LitElement, html, css, nothing } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import type { UnlistenFn } from '@tauri-apps/api/event';

@customElement('spike-dropzone-probe')
class SpikeDropzoneProbe extends LitElement {
  static styles = css`
    .overlay {
      position: fixed;
      inset: 0;
      z-index: 99999;
      background: rgba(0, 0, 0, 0.35);
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .overlay.result {
      pointer-events: none;
    }
    .panel {
      background: var(--color-bg-primary, #ffffff);
      color: var(--color-text-primary, #1a1a1a);
      border: 1px solid var(--color-border, #e2e2e5);
      border-radius: 8px;
      padding: 16px 24px;
      max-width: 70%;
      font-family: var(--font-ui, system-ui), sans-serif;
      font-size: 14px;
      line-height: 1.6;
      word-break: break-all;
      box-shadow: 0 8px 32px rgba(0, 0, 0, 0.25);
    }
    .panel .line {
      white-space: pre-wrap;
    }
  `;

  @state() private visible = false;
  /** True once a drop result is on screen — overlay stops eating pointer events. */
  @state() private resultShown = false;
  @state() private html5Line = '';
  @state() private tauriLine = '';

  private timer: number | null = null;
  private tauriUnlisten: UnlistenFn | null = null;
  private html5Active = false;
  private tauriActive = false;

  connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener('dragenter', this.handleWindowDragEnter);
    window.addEventListener('dragleave', this.handleWindowDragLeave);
    void this.setupTauriChannel();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener('dragenter', this.handleWindowDragEnter);
    window.removeEventListener('dragleave', this.handleWindowDragLeave);
    this.clearTimer();
    if (this.tauriUnlisten) {
      void this.tauriUnlisten();
      this.tauriUnlisten = null;
    }
  }

  private async setupTauriChannel(): Promise<void> {
    // Browser/test environments have no Tauri bridge — the HTML5 channel
    // still records there. Never let probe setup take the app down (same
    // rule as window-drop.service.ts); failures stay silent by design: the
    // HTML5 channel is the primary instrument.
    if (!('__TAURI_INTERNALS__' in window)) return;
    try {
      this.tauriUnlisten = await getCurrentWebview().onDragDropEvent((event) => {
        const payload = event.payload;
        if (payload.type === 'enter' || payload.type === 'over') {
          this.tauriActive = true;
          this.tauriLine = `Tauri window event: ${payload.type}`;
          this.visible = true;
        } else if (payload.type === 'drop') {
          const paths = payload.paths ?? [];
          this.tauriLine = paths.length
            ? `Tauri drop: ${paths.join(', ')}`
            : 'Tauri drop: (no paths)';
          this.visible = true;
          this.resultShown = true;
        } else if (payload.type === 'leave') {
          this.tauriActive = false;
          if (!this.html5Active) this.hideAndReset();
        }
      });
    } catch {
      // Silent by design (see comment above).
    }
  }

  private handleWindowDragEnter = (e: DragEvent): void => {
    // Only OS file drags concern this probe; in-app text drags (branch
    // drag-and-drop) carry non-Files types and must not trigger the overlay.
    const types = e.dataTransfer?.types;
    if (types && types.length > 0 && !types.includes('Files')) return;

    this.html5Active = true;
    this.resultShown = false;
    this.html5Line = 'HTML5 dragenter seen — drop the files over the window…';
    this.visible = true;
    this.clearTimer();
    this.timer = window.setTimeout(() => {
      if (!this.resultShown) {
        this.html5Line = 'No HTML5 file drop received within 3s';
      }
    }, 3000);
  };

  private handleWindowDragLeave = (e: DragEvent): void => {
    // relatedTarget null = the drag left the window entirely.
    if (e.relatedTarget === null && !this.tauriActive) {
      this.hideAndReset();
    }
  };

  private handleDragOver = (e: DragEvent): void => {
    e.preventDefault();
  };

  private handleDrop = (e: DragEvent): void => {
    e.preventDefault();
    this.clearTimer();
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (files.length > 0) {
      const names = files.map((f) => f.name).join(', ');
      this.html5Line = `File drop received: ${names} (${files.length} files)`;
    } else {
      this.html5Line = 'HTML5 drop arrived with no files (not an OS file drag?)';
    }
    this.resultShown = true;
  };

  private hideAndReset(): void {
    this.visible = false;
    this.resultShown = false;
    this.html5Active = false;
    this.html5Line = '';
    this.tauriLine = '';
    this.clearTimer();
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
      this.timer = null;
    }
  }

  render() {
    if (!this.visible) return nothing;
    const lines = [this.html5Line, this.tauriLine].filter((l) => l !== '');
    return html`<div
      class="overlay ${this.resultShown ? 'result' : ''}"
      @dragover=${this.handleDragOver}
      @drop=${this.handleDrop}
    >
      <div class="panel">
        ${lines.map((l) => html`<div class="line">${l}</div>`)}
      </div>
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'spike-dropzone-probe': SpikeDropzoneProbe;
  }
}