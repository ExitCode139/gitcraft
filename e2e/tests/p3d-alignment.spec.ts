import { test, expect } from '@playwright/test';
import { setupOpenRepository, withConflicts, defaultMockData } from '../fixtures/tauri-mock';
import {
  startCommandCapture,
  waitForCommand,
  injectCommandMock,
} from '../fixtures/test-helpers';

/**
 * E2E coverage for the P3-d alignment batch:
 *  - R1: the Manage Todo banner button and the rebase dialog's resume mode.
 *  - R2-R4: the four specialized command-palette entries.
 *  - C1: keyboard control (block cursor + o/t/b) in the merge editor.
 *  - K8/K9: the shortcuts dialog's a11y chrome and local-key help section.
 */

const REBASE_STATE = {
  inProgress: true,
  headName: 'feature/test',
  onto: 'main',
  currentCommit: 'bbb2222222222',
  doneCount: 1,
  totalCount: 3,
  hasConflicts: false,
};
const DONE_ENTRIES = [
  { action: 'pick', commitOid: 'aaa1111111111', commitShort: 'aaa1111', message: 'Add feature A' },
];
const PENDING_ENTRIES = [
  { action: 'pick', commitOid: 'bbb2222222222', commitShort: 'bbb2222', message: 'Fix bug in feature A' },
  { action: 'pick', commitOid: 'ccc3333333333', commitShort: 'ccc3333', message: 'Add feature B' },
];

test.describe('P3-d R1 — in-progress rebase todo', () => {
  test.beforeEach(async ({ page }) => {
    // The operation state nests under `repository` (see withConflicts()).
    await setupOpenRepository(page, {
      repository: { ...defaultMockData.repository, state: 'rebase' },
    });
    await startCommandCapture(page);
    await injectCommandMock(page, {
      get_rebase_state: REBASE_STATE,
      get_rebase_todo: { entries: PENDING_ENTRIES, done: DONE_ENTRIES },
      update_rebase_todo: null,
      continue_rebase: 1,
    });
  });

  test('the banner offers Manage Todo and resume mode renders done/pending', async ({ page }) => {
    const manageTodo = page.locator('.operation-btn.manage-todo-btn', { hasText: 'Manage Todo' });
    await expect(manageTodo).toBeVisible();
    await manageTodo.click();

    const dialog = page.locator('ui-interactive-rebase-dialog ui-modal[open]');
    await expect(dialog).toBeVisible();

    // Done entries render read-only; pending entries keep the action select.
    await expect(page.locator('ui-interactive-rebase-dialog .done-entry')).toHaveCount(1);
    await expect(page.locator('ui-interactive-rebase-dialog .commits-list .commit-row')).toHaveCount(2);
    await expect(page.locator('ui-interactive-rebase-dialog .resume-header')).toContainText('1/3');

    await waitForCommand(page, 'get_rebase_state');
    await waitForCommand(page, 'get_rebase_todo');
  });

  test('Save & Continue rewrites the todo and continues the rebase', async ({ page }) => {
    await page.locator('.operation-btn.manage-todo-btn').click();
    await expect(page.locator('ui-interactive-rebase-dialog ui-modal[open]')).toBeVisible();
    await expect(page.locator('ui-interactive-rebase-dialog .commits-list .commit-row')).toHaveCount(2);

    // Squash the second pending entry.
    const secondSelect = page.locator('ui-interactive-rebase-dialog .commits-list .commit-row select').nth(1);
    await secondSelect.selectOption('squash');

    await page.locator('ui-interactive-rebase-dialog .resume-save').click();

    await waitForCommand(page, 'update_rebase_todo');
    await waitForCommand(page, 'continue_rebase');
  });
});

test.describe('P3-d R2-R4 — specialized palette entries', () => {
  test.beforeEach(async ({ page }) => {
    await setupOpenRepository(page);
    await startCommandCapture(page);
  });

  test('the four P3-d entries are present in the palette', async ({ page }) => {
    for (const name of ['Interactive Rebase', 'Toggle Blame', 'Open Pull Requests', 'Resolve Conflicts']) {
      await page.keyboard.press('Meta+p');
      const palette = page.locator('ui-command-palette[open]');
      await expect(palette).toBeVisible();
      await palette.locator('.search-input').fill(name);
      const entry = palette.locator('.command', { hasText: name }).first();
      await expect(entry).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(palette).toBeHidden();
    }
  });

  test('Interactive Rebase guides instead of opening empty when no commit is selected', async ({ page }) => {
    await page.keyboard.press('Meta+p');
    const palette = page.locator('ui-command-palette[open]');
    await expect(palette).toBeVisible();
    await palette.locator('.search-input').fill('Interactive Rebase');
    await page.keyboard.press('Enter');

    await expect(page.locator('.toast')).toContainText('Select a commit', { timeout: 5000 });
    // No dialog opened — the guidance IS the behavior.
    await expect(page.locator('ui-interactive-rebase-dialog ui-modal[open]')).toBeHidden();
  });
});

test.describe('P3-d C1 — merge editor block keys', () => {
  const conflictMocks = {
    get_conflicts: [
      {
        path: 'src/conflict.ts',
        ancestor: { oid: 'ancestor_oid_123' },
        ours: { oid: 'ours_oid_456' },
        theirs: { oid: 'theirs_oid_789' },
      },
    ],
    get_blob_content: 'const value = "base";',
    read_file_content:
      '<<<<<<< HEAD\nconst value = "ours";\n=======\nconst value = "theirs";\n>>>>>>> feature-branch',
    resolve_conflict: null,
    abort_merge: null,
    auto_detect_merge_tool: null,
    is_ai_available: false,
  };

  test.beforeEach(async ({ page }) => {
    await setupOpenRepository(page, {
      ...withConflicts(),
      status: {
        staged: [],
        unstaged: [
          { path: 'src/conflict.ts', status: 'conflicted', isStaged: false, isConflicted: true },
        ],
      },
    });
    await injectCommandMock(page, conflictMocks);
  });

  async function openMergeEditor(page: import('@playwright/test').Page) {
    await page.locator('.operation-btn-primary', { hasText: 'Resolve Conflicts' }).click();
    await page.locator('ui-conflict-resolution-dialog[open]').waitFor({ state: 'visible' });
    await page.locator('ui-conflict-resolution-dialog .file-item').first().waitFor({ state: 'visible' });
    await expect(page.locator('ui-merge-editor .toolbar')).toBeVisible();
    await expect(page.locator('ui-merge-editor .code-conflict-block').first()).toBeVisible();
  }

  test('the block cursor marks the first conflict', async ({ page }) => {
    await openMergeEditor(page);
    // The cursor starts on the first unresolved conflict; the outline is the
    // only visible sign of where o/t/b would land.
    const current = page.locator('ui-merge-editor .code-conflict-block.current');
    await expect(current).toHaveCount(1);
  });

  test('o resolves the marked block without the mouse', async ({ page }) => {
    await openMergeEditor(page);

    // Dispatch on the editor host exactly like the unit tests: the listener
    // lives on the editor host, and a synthetic KeyboardEvent there is the
    // same event a focused descendant would bubble up as. The editor sits
    // two shadow roots deep (app-shell -> conflict dialog), so walk every
    // open shadow root to find it.
    await page.evaluate(() => {
      // Holder object, not a closure-local: TS narrows a `let` assigned only
      // inside a callback down to `null` at every later read.
      const holder: { editor: Element | null } = { editor: null };
      const visit = (root: Element | Document | ShadowRoot): void => {
        if (holder.editor) return;
        const found = root.querySelector('ui-merge-editor');
        if (found) {
          holder.editor = found;
          return;
        }
        const nodes = root.querySelectorAll('*');
        for (const node of Array.from(nodes)) {
          const shadow = (node as HTMLElement).shadowRoot;
          if (shadow) visit(shadow);
        }
      };
      visit(document);
      holder.editor?.dispatchEvent(new KeyboardEvent('keydown', { key: 'o', bubbles: true }));
    });

    // The conflict block becomes resolved output — the block count drops.
    await expect(page.locator('ui-merge-editor .code-conflict-block')).toHaveCount(0);
  });
});

test.describe('P3-d K8/K9 — shortcuts dialog accessibility', () => {
  test('the dialog renders through ui-modal with role/aria and local-key help', async ({ page }) => {
    await setupOpenRepository(page);
    await page.click('body');
    await page.keyboard.press('?');

    const dialog = page.locator('ui-keyboard-shortcuts-dialog[open]');
    await expect(dialog).toBeVisible();
    await expect(page.locator('ui-keyboard-shortcuts-dialog[open] ui-modal[open]')).toBeVisible();

    // The primitive's contract, verified from the outside.
    const modal = page.locator('ui-keyboard-shortcuts-dialog[open] [role="dialog"][aria-modal="true"]');
    await expect(modal.first()).toBeAttached();

    // K9: the local-key help section is real content, not a stub.
    await expect(
      page.locator('ui-keyboard-shortcuts-dialog .category-title', { hasText: 'Within views' }),
    ).toBeVisible();
    await expect(
      page.locator('ui-keyboard-shortcuts-dialog .shortcut-row', { hasText: 'Copy commit SHA' }),
    ).toBeVisible();

    // K8: rebind targets are real buttons (keyboard reachable), not divs.
    const rebindButtons = page.locator('ui-keyboard-shortcuts-dialog button.shortcut-keys.editable');
    expect(await rebindButtons.count()).toBeGreaterThan(0);
  });
});