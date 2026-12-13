/**
 * P2a drag spike — ONE-OFF probes for the five unknowns in
 * docs/superpowers/specs/2026-12-12-p2a-drag-spike-design.md §2.
 *
 * Conclusions are distilled into the spec §8; P2b decides whether any
 * probe gets promoted to a permanent regression test.
 *
 * These are observation instruments, not product tests: a failing assertion
 * here is a FINDING about the platform, recorded as-is (plan Task 2 Step 2).
 * Synthetic DragEvents prove handler/wiring patterns — they do not prove
 * native drag behaviour; every conclusion carries its evidence level.
 */
import { expect, fixture } from '@open-wc/testing';
import { LitElement, html } from 'lit';
import { customElement, property } from 'lit/decorators.js';

// ── Q1 probe: canvas as a drag source ────────────────────────────────────

/**
 * Minimal stand-in for gn-graph-canvas (whose hitTest is private and needs a
 * full repo state — the stand-in proves the mechanism; real integration is
 * P2b's job). A canvas with draggable=true; dragstart resolves the pointer
 * coordinates through a hit-map and writes the commit payload.
 */
@customElement('spike-canvas-source')
class SpikeCanvasSource extends LitElement {
  /** Hit-test stand-in: "clientX,clientY" → commit oid. */
  @property({ attribute: false }) hitMap = new Map<string, string>();

  handleDragStart(e: DragEvent): void {
    const oid = this.hitMap.get(`${e.clientX},${e.clientY}`) ?? null;
    if (oid !== null) {
      e.dataTransfer?.setData(
        'application/json',
        JSON.stringify({ type: 'commit', oid })
      );
    }
  }

  render() {
    return html`<canvas
      width="400"
      height="300"
      draggable="true"
      @dragstart=${this.handleDragStart}
    ></canvas>`;
  }
}

// ── Q3 probe: drag across shadow boundaries ──────────────────────────────

@customElement('spike-drag-source')
class SpikeDragSource extends LitElement {
  @property() payload = '';

  handleDragStart(e: DragEvent): void {
    e.dataTransfer?.setData('text/plain', this.payload);
  }

  render() {
    return html`<div
      class="item"
      draggable="true"
      @dragstart=${this.handleDragStart}
    >
      source item
    </div>`;
  }
}

@customElement('spike-drop-target')
class SpikeDropTarget extends LitElement {
  /** What the drop handler last read from the dataTransfer. */
  received: string | null = null;
  /** Whether dragover was preventDefault-ed (prerequisite for drop). */
  dragoverPrevented = false;

  handleDragOver(e: DragEvent): void {
    e.preventDefault();
    this.dragoverPrevented = true;
  }

  handleDrop(e: DragEvent): void {
    this.received = e.dataTransfer?.getData('text/plain') ?? null;
  }

  render() {
    return html`<div
      class="target"
      @dragover=${this.handleDragOver}
      @drop=${this.handleDrop}
    >
      drop here
    </div>`;
  }
}

@customElement('spike-cross-host')
class SpikeCrossHost extends LitElement {
  render() {
    return html`<spike-drag-source .payload=${'commit:abc123'}></spike-drag-source>
      <spike-drop-target></spike-drop-target>`;
  }
}

// ── Q4 probe: affordances ─────────────────────────────────────────────────

@customElement('spike-affordance-source')
class SpikeAffordanceSource extends LitElement {
  /** Recorded outcome of the setDragImage call inside dragstart. */
  setDragImageOutcome: 'ok' | 'threw' = 'ok';
  setDragImageError = '';

  handleDragStart(e: DragEvent): void {
    e.dataTransfer?.setData('text/plain', 'affordance-probe');
    const dt = e.dataTransfer;
    if (!dt) return;
    const ghost = document.createElement('canvas');
    ghost.width = 2;
    ghost.height = 2;
    try {
      dt.setDragImage(ghost, 0, 0);
      this.setDragImageOutcome = 'ok';
    } catch (err) {
      this.setDragImageOutcome = 'threw';
      this.setDragImageError = String(err);
    }
  }

  render() {
    return html`<div
      class="item"
      draggable="true"
      @dragstart=${this.handleDragStart}
    >
      affordance item
    </div>`;
  }
}

@customElement('spike-affordance-target')
class SpikeAffordanceTarget extends LitElement {
  /** The dropEffect value the dragover handler last assigned. */
  assignedDropEffect = '';

  handleDragOver(e: DragEvent): void {
    e.preventDefault();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = 'none';
      this.assignedDropEffect = e.dataTransfer.dropEffect;
    }
  }

  render() {
    return html`<div class="target" @dragover=${this.handleDragOver}>drop here</div>`;
  }
}

// ── Tests ─────────────────────────────────────────────────────────────────

describe('P2a Q1 probe: canvas as drag source', () => {
  it('canvas carries draggable=true (mechanism prerequisite)', async () => {
    const el = await fixture<SpikeCanvasSource>(
      html`<spike-canvas-source></spike-canvas-source>`
    );
    const canvas = el.shadowRoot!.querySelector('canvas') as HTMLCanvasElement;
    expect(canvas.draggable, 'canvas is a drag source').to.be.true;
  });

  it('dragstart resolves pointer coordinates to a commit via the hit-map', async () => {
    const el = await fixture<SpikeCanvasSource>(
      html`<spike-canvas-source></spike-canvas-source>`
    );
    el.hitMap = new Map([['50,50', 'abc123def456']]);
    await el.updateComplete;

    const canvas = el.shadowRoot!.querySelector('canvas') as HTMLCanvasElement;
    const dt = new DataTransfer();
    canvas.dispatchEvent(
      new DragEvent('dragstart', {
        bubbles: true,
        cancelable: true,
        dataTransfer: dt,
        clientX: 50,
        clientY: 50,
      })
    );

    const payload = JSON.parse(dt.getData('application/json')) as {
      type: string;
      oid: string;
    };
    expect(payload.type, 'payload type').to.equal('commit');
    expect(payload.oid, 'coordinate resolved to the hit commit').to.equal(
      'abc123def456'
    );
  });

  it('a miss on the hit-map writes no payload (drop stays possible elsewhere)', async () => {
    const el = await fixture<SpikeCanvasSource>(
      html`<spike-canvas-source></spike-canvas-source>`
    );
    el.hitMap = new Map([['50,50', 'abc123']]);
    await el.updateComplete;

    const canvas = el.shadowRoot!.querySelector('canvas') as HTMLCanvasElement;
    const dt = new DataTransfer();
    canvas.dispatchEvent(
      new DragEvent('dragstart', {
        bubbles: true,
        cancelable: true,
        dataTransfer: dt,
        clientX: 999,
        clientY: 999,
      })
    );
    expect(dt.getData('application/json'), 'no payload on a hit-map miss').to.equal(
      ''
    );
  });
});

describe('P2a Q3 probe: drag across shadow boundaries', () => {
  it('a drop inside component B reads the payload written by component A', async () => {
    const host = await fixture<SpikeCrossHost>(
      html`<spike-cross-host></spike-cross-host>`
    );
    const sourceItem = host.shadowRoot!.querySelector(
      'spike-drag-source .item'
    ) as HTMLElement;
    // The source item lives in A's own shadow root — query through it.
    const sourceHost = host.shadowRoot!.querySelector(
      'spike-drag-source'
    ) as SpikeDragSource;
    const innerItem = sourceHost.shadowRoot!.querySelector('.item') as HTMLElement;
    expect(innerItem, 'source item found in A shadow root').to.exist;
    expect(sourceItem, 'host-level query does not pierce shadow').to.be.null;

    const targetHost = host.shadowRoot!.querySelector(
      'spike-drop-target'
    ) as SpikeDropTarget;
    const targetInner = targetHost.shadowRoot!.querySelector('.target') as HTMLElement;
    expect(targetInner, 'target found in B shadow root').to.exist;

    const dt = new DataTransfer();
    innerItem.dispatchEvent(
      new DragEvent('dragstart', {
        bubbles: true,
        cancelable: true,
        dataTransfer: dt,
      })
    );
    expect(dt.getData('text/plain'), 'A wrote the payload').to.equal(
      'commit:abc123'
    );

    targetInner.dispatchEvent(
      new DragEvent('dragover', {
        bubbles: true,
        cancelable: true,
        dataTransfer: dt,
      })
    );
    expect(targetHost.dragoverPrevented, 'B preventDefault-ed dragover').to.be
      .true;

    targetInner.dispatchEvent(
      new DragEvent('drop', {
        bubbles: true,
        cancelable: true,
        dataTransfer: dt,
      })
    );
    expect(targetHost.received, 'B drop handler read A payload').to.equal(
      'commit:abc123'
    );
  });
});

describe('P2a Q4 probe: affordances', () => {
  it('DataTransfer.setDragImage exists in this Chromium', () => {
    expect(typeof DataTransfer.prototype.setDragImage).to.equal('function');
  });

  it('records whether setDragImage succeeds or throws inside a synthetic dragstart', async () => {
    const el = await fixture<SpikeAffordanceSource>(
      html`<spike-affordance-source></spike-affordance-source>`
    );
    const item = el.shadowRoot!.querySelector('.item') as HTMLElement;
    const dt = new DataTransfer();
    item.dispatchEvent(
      new DragEvent('dragstart', {
        bubbles: true,
        cancelable: true,
        dataTransfer: dt,
      })
    );
    // OBSERVATION INSTRUMENT: either outcome is a valid finding.
    // console.error keeps the evidence readable in the runner log (the
    // browser-log channel captures error level; info level does not show).
    console.error(
      `[Q4] setDragImage outcome: ${el.setDragImageOutcome}${
        el.setDragImageError ? ` (${el.setDragImageError})` : ''
      }`
    );
    expect(['ok', 'threw']).to.include(el.setDragImageOutcome);
  });

  it('dropEffect can be assigned and read back during dragover', async () => {
    const el = await fixture<SpikeAffordanceTarget>(
      html`<spike-affordance-target></spike-affordance-target>`
    );
    const target = el.shadowRoot!.querySelector('.target') as HTMLElement;
    const dt = new DataTransfer();
    target.dispatchEvent(
      new DragEvent('dragover', {
        bubbles: true,
        cancelable: true,
        dataTransfer: dt,
      })
    );
    expect(el.assignedDropEffect, 'forbidden-state dropEffect assigned').to.equal(
      'none'
    );
    expect(dt.dropEffect, 'dropEffect readable back').to.equal('none');
  });
});