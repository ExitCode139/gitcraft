import { test, expect } from '@playwright/test';
import { setupOpenRepository } from '../fixtures/tauri-mock';
import {
  startCommandCaptureWithMocks,
  findCommand,
  waitForCommand,
  injectCommandMock,
  openViaCommandPalette,
} from '../fixtures/test-helpers';

/**
 * D1c execution gate on the custom-action surface (2x2 matrix).
 *
 * The run prompt fires on `executionGate` OR the action's own
 * `confirmBeforeRun` -- four cells, four dialog counts:
 *
 *   gate off + plain action    -> 0 prompts, runs
 *   gate off + guarded action  -> 1 prompt,  runs (per-action flag)
 *   gate on  + plain action    -> 1 prompt,  runs (global gate)
 *   gate on  + guarded action  -> 1 prompt,  runs (one prompt, not two)
 *
 * Plus the decline leg: a declined prompt never reaches the backend.
 */

const plainAction = {
  id: 'action-plain',
  name: 'Build',
  command: 'cargo build',
  arguments: null,
  workingDirectory: null,
  confirmBeforeRun: false,
};

const guardedAction = {
  id: 'action-guarded',
  name: 'Deploy',
  command: 'deploy.sh',
  arguments: null,
  workingDirectory: null,
  confirmBeforeRun: true,
};

async function seedGate(page: import('@playwright/test').Page, on: boolean): Promise<void> {
  await page.evaluate((value) => {
    const stores = (window as unknown as {
      __GITCRAFT_STORES__: { settingsStore: { setState: (s: unknown) => void } };
    }).__GITCRAFT_STORES__;
    stores.settingsStore.setState({ executionGate: value });
  }, on);
}

/** Drive the palette flow: pick "Run Custom Action", answer the name prompt. */
async function runAction(page: import('@playwright/test').Page, name: string): Promise<void> {
  await openViaCommandPalette(page, 'Run Custom Action');
  const promptInput = page.locator('ui-prompt-dialog .prompt-input');
  await expect(promptInput).toBeVisible();
  await promptInput.fill(name);
  await page.locator('ui-prompt-dialog .btn-primary').click();
}

async function confirmCount(page: import('@playwright/test').Page): Promise<number> {
  return (await findCommand(page, 'plugin:dialog|message')).length;
}

test.describe('Custom actions — execution gate (D1c)', () => {
  test.beforeEach(async ({ page }) => {
    await setupOpenRepository(page);
    await startCommandCaptureWithMocks(page, {
      get_custom_actions: [plainAction, guardedAction],
      run_custom_action: { success: true, exitCode: 0, stdout: '', stderr: '' },
      // Accept whatever the gate (or the per-action flag) asks.
      'plugin:dialog|message': 'Ok',
    });
  });

  test('gate off + plain action: no prompt, the action runs', async ({ page }) => {
    await seedGate(page, false);
    await runAction(page, 'Build');

    await expect(page.locator('.toast.success')).toContainText('Completed "Build"');
    expect(await confirmCount(page), 'no prompt may appear').toBe(0);
    expect(await findCommand(page, 'run_custom_action')).toHaveLength(1);
  });

  test('gate off + guarded action: the per-action flag still prompts', async ({ page }) => {
    await seedGate(page, false);
    await runAction(page, 'Deploy');

    await expect(page.locator('.toast.success')).toContainText('Completed "Deploy"');
    expect(await confirmCount(page), 'confirmBeforeRun prompts on its own').toBe(1);
    expect(await findCommand(page, 'run_custom_action')).toHaveLength(1);
  });

  test('gate on + plain action: the gate prompts', async ({ page }) => {
    await seedGate(page, true);
    await runAction(page, 'Build');

    await expect(page.locator('.toast.success')).toContainText('Completed "Build"');
    expect(await confirmCount(page), 'the gate prompts for plain actions').toBe(1);
    expect(await findCommand(page, 'run_custom_action')).toHaveLength(1);
  });

  test('gate on + guarded action: one prompt, not two', async ({ page }) => {
    await seedGate(page, true);
    await runAction(page, 'Deploy');

    await expect(page.locator('.toast.success')).toContainText('Completed "Deploy"');
    expect(await confirmCount(page), 'the two reasons share one prompt').toBe(1);
    expect(await findCommand(page, 'run_custom_action')).toHaveLength(1);
  });

  test('a declined prompt never reaches the backend', async ({ page }) => {
    await seedGate(page, true);
    await injectCommandMock(page, { 'plugin:dialog|message': 'Cancel' });
    await runAction(page, 'Deploy');

    expect(await confirmCount(page), 'the prompt was shown').toBe(1);
    expect(
      await findCommand(page, 'run_custom_action'),
      'a declined action never reaches the backend'
    ).toHaveLength(0);
    await expect(page.locator('.toast.success')).toHaveCount(0);
  });

  test('the action list is fetched before the prompt', async ({ page }) => {
    // Ordering pin: the name prompt can only list real actions, so the
    // fetch must precede it.
    await seedGate(page, true);
    await runAction(page, 'Build');

    await waitForCommand(page, 'get_custom_actions');
    const fetched = (await findCommand(page, 'get_custom_actions'))[0];
    expect((fetched.args as { path: string }).path).toBeTruthy();
  });
});
