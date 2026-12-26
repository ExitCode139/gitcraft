/**
 * The IPC wrapper's error contract: whatever the backend rejects with, the
 * `error.message` handed back to callers must not carry credentials.
 *
 * Backend error messages routinely quote a remote URL — `user:token@host` is
 * what git prints when a push is rejected — and callers render that message
 * (toasts, dialogs, error panels). The Output panel copy was redacted first;
 * the copy the wrapper RETURNS was not, so the secret reached the UI through
 * the return path after all.
 */

// ── Tauri mock (must be set before any imports) ────────────────────────────
// `invoke` always rejects with whatever the test staged. A `get_`-prefixed
// command is used so the output-log machinery stays out of the test: the
// redaction under test must not depend on it.
let rejectWith: unknown = null;
(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: () => Promise.reject(rejectWith),
  transformCallback: () => 0,
};

import { expect } from '@open-wc/testing';
import { invokeCommand } from '../tauri-api.ts';
import type { CommandError } from '../../types/api.types.ts';

const TOKEN = 'ghp_0123456789abcdefghij';

/** The error a failed `get_config_value` call came back with. */
async function failedError(): Promise<CommandError> {
  const result = await invokeCommand('get_config_value');
  expect(result.success).to.equal(false);
  const error = result.error;
  expect(error, 'a failed call must carry an error').to.exist;
  return error as CommandError;
}

describe('tauri-api error redaction', () => {
  beforeEach(() => {
    rejectWith = null;
  });

  it('redacts a credential-bearing URL from a Rust error object', async () => {
    rejectWith = {
      code: 'OPERATION_FAILED',
      message: `remote: rejected https://user:${TOKEN}@github.com/o/r.git`,
    };
    const error = await failedError();
    expect(error.code).to.equal('OPERATION_FAILED');
    expect(error.message).to.not.contain(TOKEN);
    expect(error.message).to.contain('***');
    // The non-secret half of the message survives for the user to read.
    expect(error.message).to.contain('github.com');
  });

  it('redacts an Error instance too', async () => {
    rejectWith = new Error(
      `failed for https://x-access-token:v1.abcdef${TOKEN}@gitlab.example.com/g/r`,
    );
    const error = await failedError();
    expect(error.message).to.not.contain(TOKEN);
    expect(error.message).to.contain('***');
  });

  it('redacts a named secret in a plain-string rejection', async () => {
    rejectWith = `push failed (token: ${TOKEN}expired)`;
    const error = await failedError();
    expect(error.message).to.not.contain(TOKEN);
    expect(error.message).to.contain('***');
  });

  it('leaves a message without credentials untouched', async () => {
    rejectWith = { code: 'NOT_FOUND', message: 'repository not found' };
    const error = await failedError();
    expect(error.message).to.equal('repository not found');
  });
});