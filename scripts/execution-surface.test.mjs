/**
 * Execution-surface contract test (batch D1c, audit defense-in-depth).
 *
 * The failure this exists to catch: the execution surfaces re-widen
 * silently. D1c narrowed them in two directions:
 *
 *  1. NARROWING: `PtySpawnOptions.command` (a caller-supplied program exec'd
 *     verbatim -- the arbitrary-program primitive a compromised webview got
 *     through `pty_spawn`) and the three dead `CustomAction` fields
 *     (shortcut/showInToolbar/openInTerminal -- shell plumbing with no
 *     consumer) must not come back without a reviewed decision.
 *  2. GATE: the `executionGate` settings field (the frontend-only "Confirm
 *     Command Execution" toggle, confirmNetworkOps shape) must exist in the
 *     store -- both the interface and the fresh default.
 *
 * Every absence is paired with a presence guard: a parser that silently
 * finds nothing would pass vacuously (the capability-scope.test.mjs lesson).
 *
 * Known limit: this pins the FILES, not runtime behavior -- the chokepoint
 * prompts are guarded by unit + e2e tests, this file only pins the shape.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { REPO_ROOT } from './security-lock.mjs';

const PTY_SERVICE = join(REPO_ROOT, 'src-tauri', 'src', 'services', 'pty.rs');
const CUSTOM_ACTIONS = join(REPO_ROOT, 'src-tauri', 'src', 'commands', 'custom_actions.rs');
const TERMINAL_SERVICE = join(REPO_ROOT, 'src', 'services', 'terminal.service.ts');
const AI_WORKSPACE = join(REPO_ROOT, 'src', 'services', 'git', 'ai-workspace.ts');
const SETTINGS_STORE = join(REPO_ROOT, 'src', 'stores', 'settings.store.ts');
const LIB_RS = join(REPO_ROOT, 'src-tauri', 'src', 'lib.rs');

const ptyService = readFileSync(PTY_SERVICE, 'utf8');
const customActions = readFileSync(CUSTOM_ACTIONS, 'utf8');
const terminalService = readFileSync(TERMINAL_SERVICE, 'utf8');
const aiWorkspace = readFileSync(AI_WORKSPACE, 'utf8');
const settingsStore = readFileSync(SETTINGS_STORE, 'utf8');
const libRs = readFileSync(LIB_RS, 'utf8');

/** The body of a Rust `pub struct <name> { ... }` block (brace-counted). */
function rustStruct(source, name, file) {
  const start = source.indexOf(`pub struct ${name}`);
  assert.ok(start !== -1, `${file}: struct ${name} not found -- parser sees nothing`);
  const open = source.indexOf('{', start);
  assert.ok(open !== -1, `${file}: struct ${name} has no body`);
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') {
      depth--;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`${file}: unbalanced struct ${name}`);
}

/** The body of a TS `interface <name> { ... }` block (brace-counted). */
function tsInterface(source, name, file) {
  const start = source.indexOf(`interface ${name}`);
  assert.ok(start !== -1, `${file}: interface ${name} not found -- parser sees nothing`);
  const open = source.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') {
      depth--;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`${file}: unbalanced interface ${name}`);
}

function assertFieldsAbsent(block, dead, present, what) {
  const returned = dead.filter((f) => block.includes(f));
  assert.deepEqual(
    returned,
    [],
    `${what}: D1c removed these; re-adding one re-widens the execution surface without a reviewed decision:\n` +
      returned.join('\n')
  );
  const missing = present.filter((f) => !block.includes(f));
  assert.deepEqual(
    missing,
    [],
    `${what}: the parser must see live fields; missing:\n` + missing.join('\n')
  );
}

// 1. PtySpawnOptions: no caller-supplied program (the shell is the program).
test('PtySpawnOptions has no command field', () => {
  const block = rustStruct(ptyService, 'PtySpawnOptions', 'services/pty.rs');
  assertFieldsAbsent(
    block,
    ['pub command'],
    ['pub cwd', 'pub cols', 'pub rows', 'pub env'],
    'PtySpawnOptions (services/pty.rs)'
  );
});

// 2. CustomAction (Rust): the three dead fields stay dead.
test('CustomAction struct has no dead fields', () => {
  const block = rustStruct(customActions, 'CustomAction', 'commands/custom_actions.rs');
  assertFieldsAbsent(
    block,
    ['pub shortcut', 'pub show_in_toolbar', 'pub open_in_terminal'],
    [
      'pub id',
      'pub name',
      'pub command',
      'pub arguments',
      'pub working_directory',
      'pub confirm_before_run',
    ],
    'CustomAction struct (commands/custom_actions.rs)'
  );
});

// 3. CustomAction (TS): same three, camelCase.
test('CustomAction interface has no dead fields', () => {
  const block = tsInterface(aiWorkspace, 'CustomAction', 'ai-workspace.ts');
  assertFieldsAbsent(
    block,
    ['shortcut:', 'showInToolbar:', 'openInTerminal:'],
    ['id:', 'name:', 'command:', 'arguments:', 'workingDirectory:', 'confirmBeforeRun:'],
    'CustomAction interface (ai-workspace.ts)'
  );
});

// 4. CreateTerminalOptions: no command plumbing on the frontend side.
test('CreateTerminalOptions has no command field', () => {
  const block = tsInterface(terminalService, 'CreateTerminalOptions', 'terminal.service.ts');
  assertFieldsAbsent(
    block,
    ['command?:'],
    ['repoPath:', 'cwd?:', 'env?:'],
    'CreateTerminalOptions (terminal.service.ts)'
  );
});

// 5. The pty_spawn payload carries no command key (the invoke block).
test('the pty_spawn payload has no command key', () => {
  const start = terminalService.indexOf("'pty_spawn'");
  assert.ok(start !== -1, "terminal.service.ts: no pty_spawn invoke -- parser sees nothing");
  const open = terminalService.indexOf('options: {', start);
  assert.ok(open !== -1, 'terminal.service.ts: pty_spawn invoke has no options block');
  const close = terminalService.indexOf('\n    },', open);
  assert.ok(close !== -1, 'terminal.service.ts: unterminated pty_spawn options block');
  const payload = terminalService.slice(open, close);
  assert.ok(!/^\s*command:/m.test(payload), `pty_spawn payload must not carry command:\n${payload}`);
  assert.ok(/cwd/.test(payload), 'pty_spawn payload must still carry cwd (parser guard)');
});

// 6. The three gated commands stay registered (over-narrowing guard).
test('the execution-surface commands stay registered', () => {
  for (const cmd of [
    'commands::pty::pty_spawn',
    'commands::terminal::open_terminal',
    'commands::custom_actions::run_custom_action',
  ]) {
    assert.ok(libRs.includes(cmd), `lib.rs must still register ${cmd}`);
  }
});

// 7. executionGate exists in the store (interface + fresh default).
test('executionGate exists in the settings store', () => {
  assert.ok(
    /executionGate: boolean/.test(settingsStore),
    'settings.store.ts must declare executionGate: boolean'
  );
  assert.ok(
    /executionGate: false/.test(settingsStore),
    'settings.store.ts defaultSettings must default executionGate to false'
  );
});
