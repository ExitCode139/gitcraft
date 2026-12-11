/**
 * Divider-drag session signal.
 *
 * FUNCTIONAL state, not instrumentation: while a panel divider is being
 * dragged, the graph canvas defers its commit catch-up chain — mid-drag
 * catch-up batches (IPC fetch + lane append + layout) fight the drag for the
 * main thread (measured 7 batches / 932ms overlapping one 4.7s gesture) —
 * and resumes when the gesture ends (app-shell dispatches
 * 'divider-drag-end'; the canvas listens).
 *
 * History: this signal lived inside the temporary divider-drag jank
 * diagnostics (utils/resize-diag.ts, bug reports 2026-12-09/10). The root
 * cause landed (chase deferral, commit 723dc1c) and the diagnostics were
 * removed; the session flag they hosted is all that survived, renamed to
 * what it actually is.
 */

let dragActive = false;

/** Whether a divider drag is in progress right now. */
export function isDividerDragActive(): boolean {
  return dragActive;
}

/** Mark the start of a divider drag. Idempotent. */
export function startDividerDrag(): void {
  dragActive = true;
}

/** Mark the end of a divider drag. Idempotent. */
export function endDividerDrag(): void {
  dragActive = false;
}