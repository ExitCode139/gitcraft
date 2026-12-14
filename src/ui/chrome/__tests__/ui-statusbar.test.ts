/**
 * Tower statusbar (Tower UI rewrite, Task 3).
 *
 * The prototype's #statusbar (docs/prototypes/2026-12-13-tower-replica.html):
 * a 25px footer with the branch, the ahead/behind counts, a spacer and the
 * repository path. This replaces the shell's inline footer.status-bar.
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: () => Promise.resolve(null),
  transformCallback: () => 0,
};

// ── Imports (after Tauri mock) ─────────────────────────────────────────────
import { expect } from '@open-wc/testing';
import type { UiStatusbar } from '../ui-statusbar.ts';
import '../ui-statusbar.ts';

function create(el: Partial<UiStatusbar>): UiStatusbar {
  const node = document.createElement('ui-statusbar') as UiStatusbar;
  Object.assign(node, el);
  return node;
}

describe('ui-statusbar', () => {
  afterEach(() => {
    document.querySelectorAll('ui-statusbar').forEach((n) => n.remove());
  });

  it('shows the branch, the repository path and the dirty count', async () => {
    const el = create({
      repositoryPath: '/repo/demo',
      headRef: 'main',
      dirtyCount: 3,
    });
    document.body.appendChild(el);
    await el.updateComplete;

    const text = el.shadowRoot!.textContent ?? '';
    expect(text, 'branch').to.contain('main');
    expect(text, 'path').to.contain('/repo/demo');
    expect(text, 'dirty count').to.contain('3');
  });

  it('shows ahead/behind counts when the branch diverges', async () => {
    const el = create({
      repositoryPath: '/repo/demo',
      headRef: 'main',
      dirtyCount: 0,
      aheadCount: 2,
      behindCount: 5,
    });
    document.body.appendChild(el);
    await el.updateComplete;

    const text = el.shadowRoot!.textContent ?? '';
    expect(text, 'ahead').to.contain('2');
    expect(text, 'behind').to.contain('5');
  });

  it('omits the ahead/behind segment for an in-sync branch', async () => {
    const el = create({
      repositoryPath: '/repo/demo',
      headRef: 'main',
      dirtyCount: 0,
      aheadCount: 0,
      behindCount: 0,
    });
    document.body.appendChild(el);
    await el.updateComplete;

    const text = el.shadowRoot!.textContent ?? '';
    expect(text, 'no counts when in sync').to.not.contain('↑');
    expect(text, 'no counts when in sync').to.not.contain('↓');
  });

  it('renders the prototype footer anatomy (25px, s-branch first)', async () => {
    const el = create({ repositoryPath: '/repo/demo', headRef: 'main', dirtyCount: 0 });
    document.body.appendChild(el);
    await el.updateComplete;

    const bar = el.shadowRoot!.querySelector('.statusbar') as HTMLElement;
    expect(bar, 'footer root').to.exist;
    expect(bar.querySelector('.s-branch'), 'branch segment first').to.exist;
    const height = getComputedStyle(bar).height;
    expect(height, '25px footer').to.equal('25px');
  });
});