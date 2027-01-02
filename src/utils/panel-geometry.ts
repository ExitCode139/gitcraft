/**
 * Panel Geometry (D4 Task 3)
 *
 * The pure math behind the shell's divider drags and window-resize scaling:
 * the detail-dock drag cap and every column's clamp bounds. Deliberately
 * number-in/number-out — the RAF coalescing, the document listeners, the
 * @state width fields and the persistence kick all stay on the shell; this
 * module only answers "what width is this delta allowed to produce".
 */

/**
 * Detail-dock width geometry.
 *
 * The drag ceiling used to be a fixed 640px. On a maximized 1920px+ screen
 * that left the center column a wall of whitespace the dock could never eat
 * into ("the right pane can't be dragged wider"), while the dock itself
 * stayed too narrow for comfortable commit-detail reading. The drag cap is
 * now window-proportional (see dockWidthCap); this persistence ceiling only
 * guards against garbage values, so it sits at a generous fixed bound.
 *
 * The bound MUST stay above the widest drag any real window can produce, or
 * a legitimate stored width is discarded on the next launch and the dock
 * reopens at its default (the bug this value used to cause: 1600 sat below
 * the ~1860 cap of a 2560px window, so every wide-screen drag was lost).
 * The widest consumer display is 8K (7680px): its cap is 7680 − 200 (left
 * floor) − 420 (center reserve) = 7060. 8192 clears that with headroom
 * while still rejecting garbage probes like 9999; a stored width beyond the
 * CURRENT window is not garbage — the dock's flex-shrink yields it down to
 * its 240px floor (see .main-content > ui-right-pane).
 */
export const MAX_DETAIL_DOCK_WIDTH = 8192;

/**
 * Fresh-install dock width: large monitors (>=1800px) get a wider dock so
 * commit details are readable without dragging; smaller windows keep the
 * historical 360. Only affects users with NO stored width — anyone who has
 * dragged the divider keeps their choice.
 */
export function defaultDetailDockWidth(): number {
  return window.innerWidth >= 1800 ? 480 : 360;
}

/**
 * The widest the detail dock may be dragged to on the CURRENT window: the
 * shell width minus the left panel and the center column's 400px minimum
 * (the 420px reserve covers the center floor plus both 4px handles and
 * borders). Floored at the historical 640px so narrow windows keep the old
 * limit; on a maximized screen the dock can now grow until the commit list
 * hits its minimum instead of stopping at a fixed 640px that leaves the
 * center a wall of whitespace. If a stored width later exceeds a smaller
 * window (un-maximize, smaller monitor), the dock's flex-shrink yields
 * gracefully down to its 240px floor — the same behavior a too-narrow
 * window already had.
 */
export function dockWidthCap(
  shellWidth: number,
  leftPanelVisible: boolean,
  leftPanelWidth: number,
): number {
  const leftWidth = leftPanelVisible ? leftPanelWidth : 0;
  return Math.max(640, Math.floor(shellWidth - leftWidth - 420));
}

/** Left panel: [200, 520]. */
export function clampLeftPanelWidth(next: number): number {
  return Math.max(200, Math.min(520, next));
}

/** Stable center column (non-graph mode): [400, 960]. */
export function clampCenterPanelWidth(next: number): number {
  return Math.max(400, Math.min(960, next));
}

/**
 * Detail dock (graph mode): [240, cap]. Dragging LEFT grows the dock — the
 * caller passes `startValue - deltaX`.
 */
export function clampDetailDockWidth(next: number, cap: number): number {
  return Math.max(240, Math.min(cap, next));
}

/** The dock's file column: [200, 400]. Dragging RIGHT widens it. */
export function clampDetailDockFileWidth(next: number): number {
  return Math.max(200, Math.min(400, next));
}

/**
 * The dock header's explicit height: [120, measured max]. The handle sits
 * at the header's BOTTOM edge, so dragging DOWN grows it.
 */
export function clampDetailDockHeaderHeight(next: number, headerResizeMax: number): number {
  return Math.max(120, Math.min(headerResizeMax, next));
}

/**
 * Expanded output panel height: [120, 600]. The panel hangs from the bottom,
 * so dragging UP (negative deltaY) grows it — the caller passes
 * `startValue - deltaY`.
 */
export function clampOutputPanelHeight(next: number): number {
  return Math.max(120, Math.min(600, next));
}