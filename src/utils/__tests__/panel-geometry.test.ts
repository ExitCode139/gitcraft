/**
 * Panel Geometry Tests (D4 Task 3)
 *
 * The pure math extracted from ui-shell's divider-drag / window-resize
 * machinery: the detail-dock drag cap and the per-column clamp bounds.
 * RAF, listeners, @state fields and the persistence kick stay shell-side;
 * the util only returns numbers.
 */

import { expect } from '@open-wc/testing';
import {
  MAX_DETAIL_DOCK_WIDTH,
  defaultDetailDockWidth,
  dockWidthCap,
  clampLeftPanelWidth,
  clampCenterPanelWidth,
  clampDetailDockWidth,
  clampDetailDockFileWidth,
  clampDetailDockHeaderHeight,
  clampOutputPanelHeight,
} from '../panel-geometry.ts';

describe('panel-geometry', () => {
  describe('dockWidthCap', () => {
    it('clamps to the shell width minus the left panel and the 420px reserve', () => {
      // A 2560px window with a 280px left panel: the dock may grow until the
      // center column hits its 400px minimum (the 420 reserve covers the
      // center floor plus both 4px handles and borders).
      expect(dockWidthCap(2560, true, 280)).to.equal(1860);
      // A hidden left panel contributes nothing.
      expect(dockWidthCap(2560, false, 280)).to.equal(2140);
    });

    it('floors at the historical 640px on narrow windows', () => {
      // 1000 - 280 - 420 = 300, below the floor.
      expect(dockWidthCap(1000, true, 280)).to.equal(640);
      expect(dockWidthCap(640 + 420, false, 0)).to.equal(640);
    });
  });

  describe('column clamps', () => {
    it('left panel clamps to [200, 520]', () => {
      expect(clampLeftPanelWidth(100)).to.equal(200);
      expect(clampLeftPanelWidth(600)).to.equal(520);
      expect(clampLeftPanelWidth(300)).to.equal(300);
    });

    it('center column clamps to [400, 960]', () => {
      expect(clampCenterPanelWidth(100)).to.equal(400);
      expect(clampCenterPanelWidth(2000)).to.equal(960);
      expect(clampCenterPanelWidth(700)).to.equal(700);
    });

    it('detail dock clamps to [240, cap]', () => {
      expect(clampDetailDockWidth(100, 1860)).to.equal(240);
      expect(clampDetailDockWidth(5000, 1860)).to.equal(1860);
      expect(clampDetailDockWidth(500, 1860)).to.equal(500);
    });

    it('dock file column clamps to [200, 400]', () => {
      expect(clampDetailDockFileWidth(50)).to.equal(200);
      expect(clampDetailDockFileWidth(900)).to.equal(400);
      expect(clampDetailDockFileWidth(280)).to.equal(280);
    });

    it('dock header height clamps to [120, measured max]', () => {
      expect(clampDetailDockHeaderHeight(50, 520)).to.equal(120);
      expect(clampDetailDockHeaderHeight(900, 520)).to.equal(520);
      expect(clampDetailDockHeaderHeight(400, 520)).to.equal(400);
    });

    it('output panel height clamps to [120, 600]', () => {
      expect(clampOutputPanelHeight(10)).to.equal(120);
      expect(clampOutputPanelHeight(800)).to.equal(600);
      expect(clampOutputPanelHeight(440)).to.equal(440);
    });
  });

  describe('default width constants', () => {
    const descriptor = Object.getOwnPropertyDescriptor(window, 'innerWidth');

    function stubInnerWidth(value: number): void {
      Object.defineProperty(window, 'innerWidth', {
        value,
        configurable: true,
        writable: true,
      });
    }

    afterEach(() => {
      if (descriptor) {
        Object.defineProperty(window, 'innerWidth', descriptor);
      } else {
        // jsdom-style window without an own innerWidth: delete the stub.
        delete (window as unknown as Record<string, unknown>).innerWidth;
      }
    });

    it('MAX_DETAIL_DOCK_WIDTH is the 8K-clearing persistence guard', () => {
      // 7680 (8K) - 200 (left floor) - 420 (center reserve) = 7060; the
      // bound must clear that with headroom while rejecting garbage probes.
      expect(MAX_DETAIL_DOCK_WIDTH).to.equal(8192);
      expect(MAX_DETAIL_DOCK_WIDTH).to.be.greaterThan(7060);
    });

    it('defaultDetailDockWidth widens only at >= 1800px', () => {
      stubInnerWidth(1800);
      expect(defaultDetailDockWidth()).to.equal(480);
      stubInnerWidth(1799);
      expect(defaultDetailDockWidth()).to.equal(360);
      stubInnerWidth(2560);
      expect(defaultDetailDockWidth()).to.equal(480);
    });
  });
});