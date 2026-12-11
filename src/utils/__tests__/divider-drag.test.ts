/**
 * divider-drag: the drag-active flag the graph canvas's chase deferral reads.
 * The contract is deliberately tiny — the chase-deferral behavior itself is
 * pinned on the real component in gn-graph-canvas-chase-defer.test.ts.
 */

import { expect } from '@open-wc/testing';
import {
  isDividerDragActive,
  startDividerDrag,
  endDividerDrag,
} from '../divider-drag.ts';

describe('divider-drag', () => {
  afterEach(() => {
    endDividerDrag();
  });

  it('is inactive until a drag starts', () => {
    expect(isDividerDragActive()).to.be.false;
  });

  it('becomes active on start and inactive again on end', () => {
    startDividerDrag();
    expect(isDividerDragActive()).to.be.true;
    endDividerDrag();
    expect(isDividerDragActive()).to.be.false;
  });

  it('start/end are idempotent', () => {
    startDividerDrag();
    startDividerDrag();
    expect(isDividerDragActive()).to.be.true;
    endDividerDrag();
    endDividerDrag();
    expect(isDividerDragActive()).to.be.false;
  });
});