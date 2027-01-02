/**
 * Shared provider-list fetch controller (D4 Task 1).
 *
 * The twelve provider list loads (four dialogs x PR/MR, issues,
 * pipelines/runs) share one skeleton: an entry guard, a 3-field identity
 * capture (repo path, detected repo, selected account), a service call,
 * a staleness re-check AFTER the await in BOTH the try and the catch
 * paths, success/error application, and a finally flag-clear under a
 * guard. This module owns that skeleton. What it deliberately does NOT
 * own:
 *
 * - Page bookkeeping. Counter append (github PR/runs: `hasMore =
 *   len === pageSize`), cursor append (github issues: `{ issues,
 *   nextPage }`), and capped lists (the other nine) all ride the
 *   dialog's onSuccess closure -- the controller hands the payload
 *   through untouched and never sees a page ref.
 * - Loading-flag shapes. The three tiers (primary fetches manage
 *   `isLoading`; github's secondaries manage `isLoadingMoreX` only on
 *   append; the capped secondaries touch no flag) ride the onStart /
 *   onSettled hooks, which the dialog supplies as closures.
 * - User-facing strings. The module is msg-free: the dialog passes its
 *   `msg(...)`-resolved fallback in, so message ids (hashes of source
 *   text) survive the move verbatim.
 *
 * The per-body variants the controller carries rather than averages:
 *
 * - errorBranch: 'any-miss' is the bare `else` (errors also when
 *   success carries falsy data -- github PR, gitlab MR, bitbucket PR,
 *   azure PR); 'unsuccessful-only' is `else if (!result.success)` (the
 *   other eight).
 * - requestId: github-only, and PER LIST (pr/runs/issues each bump
 *   their own counter); the others have no requestId axis.
 * - settledGuard: the finally gate. Default is the 3-field identity
 *   check; github PR passes a weaker guard (requestId + account only --
 *   its counter/list survive a repo switch for the retry button), and
 *   github's secondaries additionally require `append`.
 */

export interface ProviderListTarget {
  repoPath: string | null;
  detectedRepo: unknown;
  accountId: string | null;
}

/**
 * A per-list request counter (github's `prRequestId` & friends).
 * `next()` must have `++counter` semantics; the controller compares the
 * id it received against `current()` after every await.
 */
export interface ProviderListRequestId {
  next(): number;
  current(): number;
}

export interface ProviderListResult<TData> {
  success: boolean;
  data?: TData;
  error?: { message?: string };
}

export interface ProviderListLoadOptions<TData> {
  /** Identity snapshot taken BEFORE the call. */
  capture: () => ProviderListTarget;
  /** Entry predicate; the load is skipped entirely when false. */
  canLoad: (target: ProviderListTarget) => boolean;
  /** Post-await identity re-check; true discards the result. */
  isStale: (target: ProviderListTarget) => boolean;
  /**
   * Account id handed to the service call. Four shapes: github
   * `isAnonymous ? null : captured`, gitlab `accountServingInstance`,
   * azure `accountServingOrg`, bitbucket pass-through.
   */
  resolveAccountId: (target: ProviderListTarget) => string | null;
  /** The provider service call with this list's args. */
  call: (
    target: ProviderListTarget,
    accountId: string | null,
  ) => Promise<ProviderListResult<TData>>;
  /** Apply the payload (assign + page bookkeeping, dialog-side). */
  onSuccess: (data: TData, target: ProviderListTarget) => void;
  /** The msg()-resolved fallback, resolved dialog-side. */
  errorFallback: string;
  /** Writes `this.error` (null on the success path is the dialog's call). */
  setError: (message: string | null) => void;
  /**
   * Pre-call hook: flag setup and the error pre-clear. Which bodies
   * pre-clear `error = null` is intentionally NOT unified (github x3
   * and azure x3 do; gitlab/bitbucket only their primary does) -- each
   * descriptor preserves its body's current behavior.
   */
  onStart?: (target: ProviderListTarget) => void;
  /**
   * Finally hook: the flag clear, invoked under the settle gate.
   */
  onSettled?: (target: ProviderListTarget) => void;
  /**
   * The finally gate. Default: the 3-field identity check (`!isStale`).
   * github PR passes `(target) => this.selectedAccountId === target.accountId`
   * (the controller's requestId gate covers the rest); github's
   * secondaries pass `(target) => append && this.selectedAccountId === target.accountId`.
   */
  settledGuard?: (target: ProviderListTarget) => boolean;
  /** github-only, per list. Absent means no requestId axis. */
  requestId?: ProviderListRequestId;
  /** Default 'any-miss' (the bare else); 'unsuccessful-only' for the guarded eight. */
  errorBranch?: 'any-miss' | 'unsuccessful-only';
}

export async function runProviderListLoad<TData>(
  options: ProviderListLoadOptions<TData>,
): Promise<void> {
  const target = options.capture();
  if (!options.canLoad(target)) return;

  const requestId = options.requestId?.next() ?? 0;
  const isCurrent = (): boolean =>
    (options.requestId === undefined ||
      options.requestId.current() === requestId) &&
    !options.isStale(target);

  options.onStart?.(target);

  try {
    const accountId = options.resolveAccountId(target);
    const result = await options.call(target, accountId);

    if (!isCurrent()) return;

    if (result.success && result.data) {
      options.onSuccess(result.data, target);
    } else if (
      options.errorBranch !== 'unsuccessful-only' ||
      !result.success
    ) {
      options.setError(result.error?.message ?? options.errorFallback);
    }
  } catch (err) {
    if (!isCurrent()) return;
    options.setError(
      err instanceof Error ? err.message : options.errorFallback,
    );
  } finally {
    const requestIdCurrent =
      options.requestId === undefined || options.requestId.current() === requestId;
    const settled =
      requestIdCurrent &&
      (options.settledGuard ? options.settledGuard(target) : !options.isStale(target));
    if (settled) options.onSettled?.(target);
  }
}