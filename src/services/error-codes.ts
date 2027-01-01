/**
 * Error code registry — the D6 contract.
 *
 * Every code that can arrive on a `CommandError.code` or the event
 * channel's `error_code` lives here in exactly one of two lists:
 *
 *   - BACKEND_ERROR_CODES: codes `error.rs`'s single `error_code()`
 *     mapping emits (the From/Serialize dedup of D6 Task 1 made that
 *     fn the only backend source). Pinned both directions against the
 *     Rust mapping by scripts/error-code-contract.test.mjs, so a variant
 *     added without its arm -- or an arm whose code nobody carries --
 *     fails the contract, not a user's click.
 *
 *   - FRONTEND_INVENTED_CODES: codes the renderer constructs itself,
 *     with each emitter named. Pinned against what the frontend scan
 *     actually constructs, so the list cannot rot in either direction.
 *
 * OPERATION_CANCELLED and REMOTE_NOT_FOUND are ALSO constructed on the
 * frontend (remotes.ts), but they are backend codes riding the wire --
 * no whitelist entry, the subtraction in the contract test absorbs them.
 *
 * Documented message-classification SURVIVORS (codes deliberately NOT
 * introduced for them, R-D6-5 / R-D6-10):
 *
 *   - error-suggestion.service's ~9 libgit2-prose rules (auth wording,
 *     fastforward vs non-fastforwardable, checkout conflict counts):
 *     libgit2 emits prose, not codes, for these.
 *   - abortFailedBecauseNoOperation's "no operation in progress" match
 *     (a rebase/merge abort path with no state variant).
 *   - ui-diff-view's stale-selection clear on FILE_NOT_FOUND (the code
 *     exists; the match is on the message because the clear must also
 *     fire on non-coded paths).
 *   - ui-stash-list / cherry-pick-dialog's hybrid conflict rungs: code
 *     first, prose fallback for the legacy git2 path (R-D6-2).
 */

/**
 * Codes `error_code()` in src-tauri/src/error.rs emits. Kept in mapping
 * order; OPERATION_TIMEOUT appears once for the two variants that share
 * it (OperationTimeout, OperationTimeoutAfterChange).
 */
export const BACKEND_ERROR_CODES = [
  'GIT_ERROR',
  'IO_ERROR',
  'DB_ERROR',
  'SERIALIZATION_ERROR',
  'REPO_NOT_FOUND',
  'REPO_NOT_OPEN',
  'INVALID_PATH',
  'FILE_NOT_FOUND',
  'BRANCH_NOT_FOUND',
  'BRANCH_NOT_MERGED',
  'COMMIT_NOT_FOUND',
  'TAG_NOT_FOUND',
  'REMOTE_NOT_FOUND',
  'OPERATION_FAILED',
  'AUTH_REQUIRED',
  'NO_CREDENTIAL',
  'MERGE_CONFLICT',
  'REBASE_IN_PROGRESS',
  'REBASE_CONFLICT',
  'REBASE_PAUSED',
  'CHERRY_PICK_CONFLICT',
  'CHERRY_PICK_IN_PROGRESS',
  'REVERT_CONFLICT',
  'REVERT_IN_PROGRESS',
  'INVALID_REFERENCE',
  'NO_TAGS_REACHABLE',
  'CUSTOM_ERROR',
  'OAUTH_ERROR',
  'OPERATION_TIMEOUT',
  'OPERATION_CANCELLED',
  'BLOCKED',
  'REMOTE_OPERATION_IN_FLIGHT',
  'WORKTREE_DIRTY',
];

/**
 * Codes the renderer constructs itself. Each entry names its emitter(s);
 * the contract test fails when this list and the scanned constructions
 * disagree.
 */
export const FRONTEND_INVENTED_CODES = [
  // tauri-api.ts's invokeCommand catch: the default for ANY thrown Error
  // that is not a serialized backend error object.
  'COMMAND_ERROR',
  // DUAL-ORIGIN: the backend's NetworkBlocked maps to BLOCKED, AND the
  // frontend constructs it at 7 sites -- the security-gate refusal in
  // git/shared.ts, the AI gate refusals (ai.service, ai-explain.service,
  // ai-review.service), mcp.service (x2), update.service.
  'BLOCKED',
  // git/shared.ts's provider-call cancellation path.
  'CANCELLED',
  // remotes.ts's list-remotes failure paths (x2).
  'REMOTE_LIST_FAILED',
  // providers.ts's credential-resolution failures (x8).
  'CREDENTIAL_ERROR',
  // ai-workspace.ts's clipboard write failure.
  'CLIPBOARD_ERROR',
];