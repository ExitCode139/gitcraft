/**
 * Divider-drag diagnostics wiring (user-reported jank on the graph-area
 * dividers: left / right / dock). The aggregation contract itself is pinned
 * in src/utils/__tests__/resize-diag.test.ts; this file pins the *wiring*:
 *
 *   - handleResizeStart opens a diag session (isResizeDiagActive),
 *   - a full drag produces a finished record retrievable for debugging,
 *   - handleResizeEnd closes the session and is safe without one,
 *   - the coalesced-rAF flush path records without throwing.
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
type MockInvoke = (command: string, args?: unknown) => Promise<unknown>;

let cbId = 0;
const mockInvoke: MockInvoke = () => Promise.resolve(null);

(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: unknown) => mockInvoke(command, args),
  transformCallback: () => cbId++,
};

// ── Imports (after Tauri mock) ─────────────────────────────────────────────
import { expect } from '@open-wc/testing';
import type { AppShell } from '../app-shell.ts';
import '../app-shell.ts';
import { finishResizeDiag, isResizeDiagActive } from '../utils/resize-diag.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */

function createAppShell(): AppShell {
  return document.createElement('gn-app-shell') as AppShell;
}

/** Drive the shared resize machinery without real pointer events. */
function dragDivider(
  el: AppShell,
  type: 'left' | 'right' | 'dock' | 'dockFile' | 'output',
  from: number,
  to: number,
  horizontal = true
) {
  const shell = el as any;
  shell.handleResizeStart(
    { preventDefault() {}, clientX: horizontal ? from : 0, clientY: horizontal ? 0 : from },
    type
  );
  shell.handleResizeMove(
    new MouseEvent('mousemove', {
      clientX: horizontal ? to : 0,
      clientY: horizontal ? 0 : to,
    })
  );
  // Flush the coalesced frame synchronously (rAF may not fire in test env).
  shell.resizePendingClientX = horizontal ? to : 0;
  shell.resizePendingClientY = horizontal ? null : to;
  shell.applyPendingResize();
  shell.handleResizeEnd();
}

beforeEach(() => {
  localStorage.clear();
  // Guarantee no session leaks into the next test.
  finishResizeDiag();
});

describe('app-shell divider-drag diagnostics', () => {
  it('opens a diag session on resize start and closes it on end', () => {
    const el = createAppShell();
    const shell = el as any;
    shell.handleResizeStart({ preventDefault() {}, clientX: 0, clientY: 0 }, 'left');
    expect(isResizeDiagActive()).to.equal(true);
    shell.handleResizeEnd();
    expect(isResizeDiagActive()).to.equal(false);
  });

  it('records a full divider drag with kind, moves and applies', () => {
    const el = createAppShell();
    dragDivider(el, 'left', 280, 320);
    const rec = (el as any).getLastResizeDiagRecord?.();
    expect(rec !== null).to.equal(true);
    expect(rec!.kind).to.equal('left');
    expect(rec!.moves).to.equal(1);
    expect(rec!.applies).to.equal(1);
    // The drag must still resize the panel (diagnostics are side-effect free).
    expect((el as any).leftPanelWidth).to.equal(320);
  });

  it('records every divider kind independently', () => {
    const el = createAppShell();
    const shell = el as any;
    const kinds: Array<'right' | 'dock' | 'dockFile' | 'output'> = [
      'right',
      'dock',
      'dockFile',
      'output',
    ];
    for (const kind of kinds) {
      dragDivider(el, kind, 300, 340, kind !== 'dock' && kind !== 'output');
      const rec = shell.getLastResizeDiagRecord();
      expect(rec!.kind).to.equal(kind);
    }
  });

  it('is safe to end a drag without an open session', () => {
    const el = createAppShell();
    const shell = el as any;
    // No handleResizeStart: the end path must not throw nor fabricate a record.
    shell.resizePendingClientX = 100;
    shell.applyPendingResize();
    shell.handleResizeEnd();
    expect(isResizeDiagActive()).to.equal(false);
  });

  it('keeps the session inert between gestures', () => {
    const el = createAppShell();
    const shell = el as any;
    dragDivider(el, 'left', 280, 300);
    // After the gesture nothing is active, so recorders are no-ops and
    // finishResizeDiag yields null (the shell already consumed the session).
    expect(isResizeDiagActive()).to.equal(false);
    expect(finishResizeDiag()).to.equal(null);
  });
});