/**
 * P2b slice 1 — distilled from the P2a drag spike (Q3, 2026-12-12 spec §8).
 *
 * The spike proved, with synthetic DragEvents, that a payload written by a
 * drag source inside one shadow root is readable by a drop target inside
 * another (Chromium retargets native drags across open shadow boundaries and
 * dataTransfer survives the hop). P2b's commit→branch drag depends on exactly
 * this: ui-commit-list (source) → ui-branch-list (target), two components in
 * different shadow roots. These tests pin the platform behaviour the product
 * code relies on, in product vocabulary, so a future Chromium/Webview change
 * or a service regression fails here instead of in the field.
 *
 * The spike's canvas-source probes (Q1) are NOT distilled — the Tower rewrite
 * deleted gn-graph-canvas and the commit rows are DOM; the conclusions live
 * in the spike spec §8. The spike file is deleted with slice 1.
 */
import { expect, fixture, html } from '@open-wc/testing';
import { LitElement } from 'lit';
import { customElement } from 'lit/decorators.js';
import { dragDropService, makeDropZone } from '../drag-drop.service.ts';
import type { DragItem } from '../drag-drop.service.ts';

// ── Fixture components (mirrors of the product surfaces) ───────────────────

@customElement('regression-drag-source')
class RegressionDragSource extends LitElement {
  handleDragStart(e: DragEvent): void {
    // Same channel the commit list uses: service-armed + JSON on dataTransfer.
    const item: DragItem = { type: 'commit', data: { oid: 'oid-cross' } };
    e.dataTransfer?.setData('application/json', dragDropService.createDragData(item));
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
    dragDropService.startDrag(item);
  }

  render() {
    return html`<div class="item" draggable="true" @dragstart=${this.handleDragStart}>
      source item
    </div>`;
  }
}

@customElement('regression-drop-target')
class RegressionDropTarget extends LitElement {
  /** What the drop zone's onDrop last received. */
  received: DragItem | null = null;
  private unregisterZone?: () => void;

  firstUpdated(): void {
    const zone = this.shadowRoot!.querySelector<HTMLElement>('.zone')!;
    // makeDropZone's FIRST production-quality caller — slice 1 adopts it for
    // real drop targets (the branch list keeps its manual handlers; protected).
    this.unregisterZone = makeDropZone(zone, ['commit'], 'cherry-pick', (item) => {
      this.received = item;
    });
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unregisterZone?.();
    this.unregisterZone = undefined;
  }

  render() {
    return html`<div class="zone">drop here</div>`;
  }
}

@customElement('regression-cross-host')
class RegressionCrossHost extends LitElement {
  render() {
    return html`<regression-drag-source></regression-drag-source>
      <regression-drop-target></regression-drop-target>`;
  }
}

// ── Tests ──────────────────────────────────────────────────────────────────

describe('drag cross-shadow regression (distilled from P2a Q3)', () => {
  afterEach(() => {
    dragDropService.endDrag();
    document
      .querySelectorAll('regression-cross-host, regression-drag-source, regression-drop-target')
      .forEach((n) => n.remove());
  });

  it('a drag payload written in one shadow root is readable by a drop target in another', async () => {
    const host = await fixture<RegressionCrossHost>(
      html`<regression-cross-host></regression-cross-host>`,
    );
    const source = host.shadowRoot!.querySelector('regression-drag-source') as RegressionDragSource;
    const target = host.shadowRoot!.querySelector('regression-drop-target') as RegressionDropTarget;
    await target.updateComplete;

    const item = source.shadowRoot!.querySelector('.item')!;
    const dt = new DataTransfer();
    item.dispatchEvent(
      new DragEvent('dragstart', { dataTransfer: dt, bubbles: true, cancelable: true }),
    );
    expect(dt.getData('application/json'), 'payload on the wire').to.not.be.empty;

    // Real event sequence: enter → over → drop.
    const zone = target.shadowRoot!.querySelector('.zone')!;
    zone.dispatchEvent(
      new DragEvent('dragenter', { dataTransfer: dt, bubbles: true, cancelable: true }),
    );
    expect(zone.classList.contains('drop-target'), 'zone highlights while hovered').to.be.true;
    zone.dispatchEvent(
      new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }),
    );
    zone.dispatchEvent(
      new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }),
    );

    expect(target.received, 'drop target reads the payload back').to.deep.equal({
      type: 'commit',
      data: { oid: 'oid-cross' },
    });
    expect(dragDropService.getCurrentDrag(), 'drop ends the drag session').to.be.null;
  });

  it('service drag state round-trips startDrag → getCurrentDrag → endDrag', () => {
    // The protected-consumer contract: ui-branch-list reads getCurrentDrag()
    // as its cross-instance fallback (activeDragBranch / activeCommitDrag).
    dragDropService.endDrag();
    expect(dragDropService.getCurrentDrag(), 'clean slate').to.be.null;

    const item: DragItem = { type: 'commit', data: { oid: 'oid-rt' } };
    dragDropService.startDrag(item);
    expect(dragDropService.getCurrentDrag(), 'armed item readable').to.deep.equal(item);

    dragDropService.endDrag();
    expect(dragDropService.getCurrentDrag(), 'cleared after endDrag').to.be.null;
  });
});