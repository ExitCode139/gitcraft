/**
 * Repo Telemetry Service (D4 Task 2)
 *
 * The watcher/badge/auto-fetch telemetry layer extracted from ui-shell:
 * file-watcher routing, tab-badge hydration (debounced, queued, seq-guarded),
 * remotes reload after `.git/config` changes, refs-changed debounced refresh,
 * auto-fetch start/stop chaining with failure reporting, the focus fetch, and
 * the settings subscription that keeps per-repo auto-fetch loops in step.
 *
 * The shell keeps the SURFACES its contract tests pin (delegates + the two
 * timer-map getters) and the two repo-set fields the tests assign/mutate
 * (`watchedRepoPaths`, `staleRepoPaths`); the service reaches those through
 * the host interface, dereferenced on every call because the tests replace
 * the whole Set object. `dispose()` owns the teardown counterparts that used
 * to sit in disconnectedCallback.
 */

import { msg, str } from '@lit/localize';
import { emit, type UnlistenFn } from '@tauri-apps/api/event';
import * as gitService from './git.service.ts';
import * as watcherService from './watcher.service.ts';
import { repositoryStore, type OpenRepository } from '../stores/index.ts';
import { settingsStore } from '../stores/settings.store.ts';
import { listenToEvent, safeUnlisten } from './tauri-api.ts';
import { showToast } from './notification.service.ts';
import { emitSecuritySettings } from './security-sync.service.ts';
import { isRefOpRunning } from '../utils/ref-lock.ts';
import { loggers } from '../utils/logger.ts';

const log = loggers.app;

/**
 * The shell-side surface the service needs. Every accessor dereferences the
 * shell at call time: the contract tests assign fresh Sets to the shell's
 * `watchedRepoPaths`/`staleRepoPaths` fields, so a cached reference would
 * read the stale object.
 */
export interface RepoTelemetryHost {
  /** The active tab's repository path, or undefined when no repo is open. */
  getActiveRepositoryPath(): string | undefined;
  /** The shell's watched-set, dereferenced on every call. */
  getWatchedRepoPaths(): Set<string>;
  /** The shell's stale-set, dereferenced on every call (mutated in place). */
  getStaleRepoPaths(): Set<string>;
  /** The shell's handleRefresh (an assignable own property; R-D4-17). */
  requestRefresh(): void;
}

export class RepoTelemetryService {
  constructor(private readonly host: RepoTelemetryHost) {}

  // ---------------------------------------------------------------------------
  // Owned state
  // ---------------------------------------------------------------------------

  readonly badgeHydrationTimers = new Map<string, ReturnType<typeof setTimeout>>();
  readonly remotesReloadTimers = new Map<string, ReturnType<typeof setTimeout>>();

  // Per-path monotonic sequence for badge hydration: a superseded hydration
  // (an older watcher tick's) must not overwrite a newer one's store write.
  private badgeHydrationSeq = new Map<string, number>();
  private autoFetchStartSeq = new Map<string, number>();
  private autoFetchOperationChains = new Map<string, Promise<void>>();

  // Badge hydrations run through a small queue: restoring N tabs must not
  // fire 2×N git walks into the IPC pool at the same instant (the same
  // stampede lazy indexes and staggered auto-fetch exist to avoid).
  private badgeHydrationQueue: string[] = [];
  private badgeHydrationActive = 0;
  private readonly badgeHydrationConcurrency = 2;

  private focusFetchInFlight = new Set<string>();
  private lastOfflineMode = false;
  private lastAutoFetchInterval = 0;
  private lastRemoteAllowlistKey = '';
  private refsChangedDebounceTimer?: ReturnType<typeof setTimeout>;
  private deferredRefsRefreshPending = false;
  private autoFetchUnsubscribe?: () => void;
  private focusHandler?: () => void;
  private eventUnlisteners: UnlistenFn[] = [];

  // ---------------------------------------------------------------------------
  // Watcher surface
  // ---------------------------------------------------------------------------

  handleWatcherEvent = (event: watcherService.FileChangeEvent): void => {
    if (event.repoPath !== this.host.getActiveRepositoryPath()) {
      if (this.host.getWatchedRepoPaths().has(event.repoPath)) {
        this.host.getStaleRepoPaths().add(event.repoPath);
        this.scheduleBadgeHydration(event.repoPath);
      }
      return;
    }
    // The ACTIVE repo's tab badges must stay live too. The shell is the only
    // surface that mirrors status into the store any more (the right panel's
    // gn-file-status used to do this while mounted, which is why the old code
    // skipped hydration then — S5b Task 8 retired the panel).
    this.scheduleBadgeHydration(event.repoPath);
    if (event.eventType === 'refs-changed') {
      this.handleRefsChanged();
    }
    // `.git/config` changed under us — most importantly, a remote added or
    // removed from a terminal. `remotes` in the store is what greys out
    // Fetch/Pull/Push on both button surfaces and what the runner REFUSES on,
    // and its other writers are a refresh (which the Remotes dialog asks for)
    // and tab activation. Neither fires for the repository the user is looking
    // at, so `git remote add origin …` left all five surfaces still insisting
    // the repository had none — while the refusal's own "Add a remote…" button
    // opened a dialog that listed it. A background repo self-heals through
    // `staleRepoPaths`; the active one, the common case, did not.
    if (event.eventType === 'config-changed') {
      this.scheduleRemotesReload(event.repoPath);
    }
  };

  /**
   * Re-read a repository's remotes after its `.git/config` changed.
   *
   * Debounced like the badge hydration above and for the same reason: git
   * rewrites `.git/config` for a great many operations, and this is the
   * narrowest possible answer to one — a single local `get_remotes`, not a
   * `handleRefresh` that would re-read the repository, the graph and the
   * search index on every `git config` line the user types. The other
   * config-dependent state (branch upstreams, identity) already rides in on
   * the `refs-changed` refresh those operations also produce.
   *
   * Leading call suppressed, trailing call kept, so a burst of writes settles
   * into one read; the repo may have been closed by the time it fires, which
   * `watchedRepoPaths` is the check for.
   */
  scheduleRemotesReload(repoPath: string): void {
    if (this.remotesReloadTimers.has(repoPath)) return;
    this.remotesReloadTimers.set(
      repoPath,
      setTimeout(() => {
        this.remotesReloadTimers.delete(repoPath);
        if (this.host.getWatchedRepoPaths().has(repoPath)) {
          void this.loadRepositoryRemotes(repoPath);
        }
      }, 300),
    );
  }

  /**
   * Load remotes for a repository and update the store
   */
  async loadRepositoryRemotes(repoPath: string): Promise<void> {
    try {
      const remotesResult = await gitService.getRemotes(repoPath);
      // Only a successful read is written, so a failed one leaves
      // `remotesLoaded` false rather than recording "no remotes": the
      // no-remote rule refuses on a KNOWN absence, and a repository whose
      // remotes could not be read must keep its buttons and fall back to
      // git's own error rather than be told it has nowhere to push.
      if (remotesResult.success && remotesResult.data) {
        repositoryStore.getState().updateRepoData(repoPath, { remotes: remotesResult.data });
      }
    } catch (error) {
      console.warn(`Failed to load remotes for ${repoPath}:`, error);
    }
  }

  // Handle refs-changed from file watcher (debounced)
  private handleRefsChanged = (): void => {
    if (this.refsChangedDebounceTimer) {
      clearTimeout(this.refsChangedDebounceTimer);
    }
    this.refsChangedDebounceTimer = setTimeout(() => {
      const activePath = this.host.getActiveRepositoryPath();
      if (activePath && isRefOpRunning(activePath)) {
        // A multi-step ref operation (such as batch branch cleanup) is currently
        // in flight for the active repo. Defer the full refresh until the ref
        // lock is released so we don't fire a storm of graph/index/merge-scan
        // refreshes after every individual ref deletion.
        this.deferredRefsRefreshPending = true;
        return;
      }
      this.deferredRefsRefreshPending = false;
      this.host.requestRefresh();
    }, 200);
  };

  /**
   * The ref-lock subscription's callback body (the shell subscribes in
   * connectedCallback and forwards here). The ref lock is module state shared
   * with the sidebar lists, so a claim taken there must re-render this
   * component's ?disabled bindings too -- that part stays on the shell; the
   * deferred-refresh decision below is telemetry.
   */
  onRefOpsChanged(): void {
    const activePath = this.host.getActiveRepositoryPath();
    if (this.deferredRefsRefreshPending && (!activePath || !isRefOpRunning(activePath))) {
      this.deferredRefsRefreshPending = false;
      this.handleRefsChanged();
    }
  }

  // ---------------------------------------------------------------------------
  // Badge hydration
  // ---------------------------------------------------------------------------

  /**
   * Load a repo's status (and, for background repos, branches) into the
   * path-keyed store so its tab badges (dirty dot, ahead/behind) render
   * without the repo ever having been activated. Deliberately light: cheap
   * queries, no graph or index work.
   *
   * For the ACTIVE repo the always-mounted branch list already mirrors
   * branches into the store, so hydrating branches here too would race that
   * (guarded) writer — hydrate only status for the active repo.
   */
  async hydrateRepoBadges(repoPath: string): Promise<void> {
    const seq = (this.badgeHydrationSeq.get(repoPath) ?? 0) + 1;
    this.badgeHydrationSeq.set(repoPath, seq);
    const isActive = repoPath === this.host.getActiveRepositoryPath();
    try {
      const [statusResult, branchesResult] = await Promise.all([
        gitService.getStatus(repoPath),
        isActive ? Promise.resolve(null) : gitService.getBranches(repoPath),
      ]);
      // A newer hydration for this path superseded us while we were loading
      if (this.badgeHydrationSeq.get(repoPath) !== seq) return;
      const data: Partial<Omit<OpenRepository, 'repository'>> = {};
      if (statusResult.success && statusResult.data) {
        data.status = statusResult.data;
        data.stagedFiles = statusResult.data.filter((s) => s.isStaged);
        data.unstagedFiles = statusResult.data.filter((s) => !s.isStaged);
      }
      if (branchesResult && branchesResult.success && branchesResult.data) {
        data.branches = branchesResult.data;
        data.currentBranch = branchesResult.data.find((b) => b.isHead) ?? null;
      }
      if (Object.keys(data).length > 0) {
        repositoryStore.getState().updateRepoData(repoPath, data);
      }
    } catch (err) {
      log.warn('Failed to hydrate tab badges for', repoPath, err);
    }
  }

  enqueueBadgeHydration(repoPath: string): void {
    if (this.badgeHydrationQueue.includes(repoPath)) return;
    this.badgeHydrationQueue.push(repoPath);
    this.pumpBadgeHydration();
  }

  private pumpBadgeHydration(): void {
    while (
      this.badgeHydrationActive < this.badgeHydrationConcurrency &&
      this.badgeHydrationQueue.length > 0
    ) {
      const repoPath = this.badgeHydrationQueue.shift()!;
      // The repo may have been closed while queued. Checked against the
      // store (not watchedRepoPaths, which the subscription only updates
      // AFTER enqueueing newly opened repos).
      const stillOpen = repositoryStore
        .getState()
        .openRepositories.some((r) => r.repository.path === repoPath);
      if (!stillOpen) continue;
      this.badgeHydrationActive++;
      this.hydrateRepoBadges(repoPath).finally(() => {
        this.badgeHydrationActive--;
        this.pumpBadgeHydration();
      });
    }
  }

  // Debounced badge refresh for watcher events — they can fire in bursts
  // (builds, npm install), one status query per second per repo is plenty
  scheduleBadgeHydration(repoPath: string): void {
    if (this.badgeHydrationTimers.has(repoPath)) return;
    this.badgeHydrationTimers.set(
      repoPath,
      setTimeout(() => {
        this.badgeHydrationTimers.delete(repoPath);
        if (this.host.getWatchedRepoPaths().has(repoPath)) {
          this.enqueueBadgeHydration(repoPath);
        }
      }, 1000),
    );
  }

  // ---------------------------------------------------------------------------
  // Per-repo teardown (called by the shell's teardownRepoServices coordinator)
  // ---------------------------------------------------------------------------

  /**
   * Drop the telemetry state the shell's per-repo teardown owns: the focus
   * fetch marker and the two debounce timers. The coordinator
   * (teardownRepoServices) keeps the backend-side work (stop watching, drop
   * the search index, stop auto-fetch, evict the graph cache, stale-set
   * delete) so the closed-tab and disconnected paths cannot drift.
   */
  teardownRepoTelemetry(path: string): void {
    this.focusFetchInFlight.delete(path);
    const pendingHydration = this.badgeHydrationTimers.get(path);
    if (pendingHydration) {
      clearTimeout(pendingHydration);
      this.badgeHydrationTimers.delete(path);
    }
    const pendingRemotesReload = this.remotesReloadTimers.get(path);
    if (pendingRemotesReload) {
      clearTimeout(pendingRemotesReload);
      this.remotesReloadTimers.delete(path);
    }
  }

  // ---------------------------------------------------------------------------
  // Auto-fetch
  // ---------------------------------------------------------------------------

  // Auto-fetch start/stop are fire-and-forget, but a failure must not be
  // fully silent — log it (matching the watcher-start error handling) so a
  // repo silently not auto-fetching is diagnosable.
  startAutoFetchLogged(
    path: string,
    intervalMinutes: number,
    immediate = false,
  ): void {
    const sequence = (this.autoFetchStartSeq.get(path) ?? 0) + 1;
    this.autoFetchStartSeq.set(path, sequence);
    const previous = this.autoFetchOperationChains.get(path) ?? Promise.resolve();
    const operation = previous
      .catch(() => undefined)
      .then(async () => {
        if (this.autoFetchStartSeq.get(path) !== sequence) return;
        const r = await gitService.startAutoFetch(path, intervalMinutes);
        if (!r.success) {
          log.warn('Failed to start auto-fetch for', path, r.error?.message);
          // `immediate` means this is the restart after the backend reported
          // FETCH_REMOTE_CHANGED. That loop is still alive and still parked on
          // its timer, so a failed restart leaves it re-reporting the same
          // change every interval while the ahead/behind badge stays frozen —
          // and, without this, saying nothing at all. Clear the dead loop and
          // tell the user their counts are stale.
          //
          // Only while this restart is still the current one, the same guard
          // the success path below applies: `startAutoFetch` is several IPC
          // round trips, and the repo can be closed — or the loop legitimately
          // restarted — while they are in flight. Reporting a superseded
          // restart's failure toasts about a repo the user has already shut,
          // and stops a loop somebody else just started.
          if (immediate && this.autoFetchStartSeq.get(path) === sequence) {
            this.reportAutoFetchFailure(path, r.error?.message);
            await gitService.stopAutoFetch(path);
          }
          return;
        }
        if (this.autoFetchStartSeq.get(path) !== sequence) {
          await gitService.stopAutoFetch(path);
        } else if (immediate) {
          const triggered = await gitService.triggerAutoFetch(path);
          if (!triggered.success) {
            log.warn('Failed to trigger auto-fetch for', path, triggered.error?.message);
          }
        }
      })
      .catch((err) => log.warn('Failed to start auto-fetch for', path, err))
      .finally(() => {
        if (this.autoFetchOperationChains.get(path) === operation) {
          this.autoFetchOperationChains.delete(path);
        }
      });
    this.autoFetchOperationChains.set(path, operation);
  }

  stopAutoFetchLogged(path: string): void {
    this.autoFetchStartSeq.set(path, (this.autoFetchStartSeq.get(path) ?? 0) + 1);
    const previous = this.autoFetchOperationChains.get(path) ?? Promise.resolve();
    const operation = previous
      .catch(() => undefined)
      .then(async () => {
        const r = await gitService.stopAutoFetch(path);
        if (!r.success) log.warn('Failed to stop auto-fetch for', path, r.error?.message);
      })
      .catch((err) => log.warn('Failed to stop auto-fetch for', path, err))
      .finally(() => {
        if (this.autoFetchOperationChains.get(path) === operation) {
          this.autoFetchOperationChains.delete(path);
        }
      });
    this.autoFetchOperationChains.set(path, operation);
  }

  async ensureAutoFetchRunning(path: string): Promise<void> {
    const initialSettings = settingsStore.getState();
    if (initialSettings.autoFetchInterval <= 0 || initialSettings.offlineMode) return;
    const running = await gitService.isAutoFetchRunning(path);
    const settings = settingsStore.getState();
    if (
      running.success &&
      running.data === false &&
      settings.autoFetchInterval > 0 &&
      !settings.offlineMode &&
      repositoryStore
        .getState()
        .openRepositories.some((repo) => repo.repository.path === path)
    ) {
      this.startAutoFetchLogged(path, settings.autoFetchInterval);
    }
  }

  /**
   * Set up auto-fetch for open repositories based on settings
   */
  setupAutoFetch(): void {
    const settings = settingsStore.getState();

    // Send initial tray settings to backend
    emit('update-tray-settings', { minimizeToTray: settings.minimizeToTray });
    // ...and the security settings the backend enforces for itself. The Rust
    // side keeps its own copy so the very first operation after launch is
    // guarded, but this push is what makes it agree with what Settings shows.
    emitSecuritySettings(settings);

    // Subscribe to settings changes to start/stop auto-fetch and update tray.
    // Newly OPENED repos get auto-fetch from the store subscription's
    // open-set diff (see the shell's connectedCallback); this handles interval
    // changes for repos that are already open. Only an ACTUAL interval change
    // may restart the timers — the subscription fires for every settings write
    // (theme, tray, ...) and each backend restart resets the fetch delay, so
    // reacting to unrelated changes would defer fetches indefinitely.
    this.lastAutoFetchInterval = settings.autoFetchInterval;
    this.lastOfflineMode = settings.offlineMode;
    this.lastRemoteAllowlistKey = settings.remoteAllowlist.join('\0');
    this.autoFetchUnsubscribe = settingsStore.subscribe((state) => {
      // Offline mode gates the START call, but the loop it started is a Tokio
      // task with no re-check: turning offline mode on left it fetching every
      // N minutes forever, and turning it back off never revived a repo whose
      // start had been refused. Treat an offline-mode flip like an interval
      // change.
      const offlineChanged = state.offlineMode !== this.lastOfflineMode;
      const allowlistKey = state.remoteAllowlist.join('\0');
      const allowlistChanged = allowlistKey !== this.lastRemoteAllowlistKey;
      if (
        state.autoFetchInterval !== this.lastAutoFetchInterval ||
        offlineChanged ||
        allowlistChanged
      ) {
        this.lastAutoFetchInterval = state.autoFetchInterval;
        this.lastOfflineMode = state.offlineMode;
        this.lastRemoteAllowlistKey = allowlistKey;
        const paths = repositoryStore
          .getState()
          .openRepositories.map((r) => r.repository.path);
        if (allowlistChanged) {
          for (const path of paths) {
            this.stopAutoFetchLogged(path);
          }
        }
        if (state.autoFetchInterval > 0 && !state.offlineMode) {
          for (const path of paths) {
            this.startAutoFetchLogged(path, state.autoFetchInterval);
          }
        } else {
          for (const path of paths) {
            this.stopAutoFetchLogged(path);
          }
        }
      }
      // Update tray settings
      emit('update-tray-settings', { minimizeToTray: state.minimizeToTray });
      // Offline mode and the allowlist are enforced in Rust as well as here,
      // so every change has to reach it — the backend has no way to read the
      // frontend's persisted settings.
      emitSecuritySettings(state);
    });
  }

  /**
   * Listen for auto-fetch completion and remote update events
   */
  async setupAutoFetchListeners(): Promise<UnlistenFn[]> {
    const unlistenFetch = await listenToEvent<{
      repoPath: string;
      success: boolean;
      behind: number;
      ahead: number;
      message?: string;
    }>('autofetch-completed', this.handleAutoFetchCompleted);
    this.eventUnlisteners.push(unlistenFetch);

    const unlistenUpdates = await listenToEvent<{
      repoPath: string;
      behind: number;
      ahead: number;
    }>('remote-updates-available', this.handleRemoteUpdatesAvailable);
    this.eventUnlisteners.push(unlistenUpdates);

    // The shell's updateUnlisteners is the contract-test surface for
    // "the listeners attached" (app-shell-output-panel's teardown test
    // counts it); the returned closures let it push the same ones in.
    // Double-unlisten at teardown is idempotent (safeUnlisten swallows,
    // Tauri's unlisten is a map removal).
    return [unlistenFetch, unlistenUpdates];
  }

  /** Repos whose auto-fetch failure has already been reported. Auto-fetch
   * retries on a timer, so an un-deduped toast would repeat forever; a silent
   * failure is worse, though — it freezes the ahead/behind badge the user reads
   * before deciding to push or force-push. Report once per repo per outage. */
  private autoFetchFailureReported = new Set<string>();

  private reportAutoFetchFailure(repoPath: string, message?: string): void {
    if (this.autoFetchFailureReported.has(repoPath)) return;
    this.autoFetchFailureReported.add(repoPath);
    const repoName = repoPath.split(/[\\/]/).filter(Boolean).pop() || repoPath;
    showToast(
      msg(str`${repoName}: auto-fetch failed${message ? ` — ${message}` : ''}. Ahead/behind counts may be stale.`),
      'warning',
      6000,
    );
  }

  /**
   * Mirror freshly computed ahead/behind counts into a repo's store entry.
   *
   * Both remote badges — the tab bar's and the status bar's — render this one
   * field, so a writer that updates only one of them puts them out of step.
   * Path-keyed: a result belongs to the repo it was computed for, never to
   * whichever tab happens to be active when it lands.
   */
  private applyAheadBehind(repoPath: string, ahead: number, behind: number): void {
    const store = repositoryStore.getState();
    const repo = store.openRepositories.find((r) => r.repository.path === repoPath);
    if (!repo?.currentBranch) return;
    store.updateRepoData(repoPath, {
      currentBranch: { ...repo.currentBranch, aheadBehind: { ahead, behind } },
    });
  }

  // Auto-fetch runs for every open repo. Every successful result updates that
  // repo's ahead/behind in the store, which is the single field BOTH badges
  // (tab bar and status bar) render — so a background repo's result freshens
  // its own tab badge and can never paint under the active tab.
  handleAutoFetchCompleted = (event: {
    repoPath: string;
    success: boolean;
    behind: number;
    ahead: number;
    message?: string;
  }): void => {
    if (!event.success) {
      if (event.message === 'FETCH_REMOTE_CHANGED') {
        const settings = settingsStore.getState();
        const isOpen = repositoryStore
          .getState()
          .openRepositories.some((repo) => repo.repository.path === event.repoPath);
        if (isOpen && settings.autoFetchInterval > 0 && !settings.offlineMode) {
          this.startAutoFetchLogged(event.repoPath, settings.autoFetchInterval, true);
        }
        return;
      }
      this.reportAutoFetchFailure(event.repoPath, event.message);
      return;
    }
    // Recovered — let the next failure speak again.
    this.autoFetchFailureReported.delete(event.repoPath);

    this.applyAheadBehind(event.repoPath, event.ahead, event.behind);
  };

  // With several repos auto-fetching, an unattributed toast is noise — name
  // the repo the commits arrived in. Split on both separators: Windows is a
  // shipped target and its paths use backslashes.
  handleRemoteUpdatesAvailable = (event: {
    repoPath: string;
    behind: number;
    ahead: number;
  }): void => {
    const repoName = event.repoPath.split(/[\\/]/).filter(Boolean).pop() || event.repoPath;
    showToast(
      event.behind !== 1
        ? msg(str`${repoName}: remote has ${event.behind} new commits available`)
        : msg(str`${repoName}: remote has ${event.behind} new commit available`),
      'info',
      5000,
    );
  };

  // ---------------------------------------------------------------------------
  // Focus fetch
  // ---------------------------------------------------------------------------

  /**
   * Install the window-focus fetch handler (the shell registers it in
   * connectedCallback and removes it in disconnectedCallback; dispose owns
   * the removal side).
   */
  setupFocusFetch(): void {
    this.focusHandler = () => {
      if (!settingsStore.getState().fetchOnFocus) return;
      const repoPath = this.host.getActiveRepositoryPath();
      if (!repoPath) return;
      // "Fetch on Window Focus" used to call getRemoteStatus, which only runs
      // graph_ahead_behind over refs already on disk — no network. It
      // recomputed a number that could not have changed, so the setting never
      // did anything. Fetch first, then read the counts — via the background
      // route, because alt-tabbing back into the app is not a gesture that
      // should raise a native "Allow fetch?" modal.
      // Pinned: the user can switch tabs during the fetch; the result belongs
      // to the repo it was started for, so the write below is keyed by that
      // path rather than gated on whichever tab is active when it lands —
      // which is also why the focus fetch now refreshes that repo's TAB badge,
      // which it previously left stale.
      // Alt-tabbing repeatedly used to start a fetch per focus event; on a hung
      // remote they stacked with nothing to cancel them.
      if (this.focusFetchInFlight.has(repoPath)) return;
      this.focusFetchInFlight.add(repoPath);
      void (async () => {
        try {
          await gitService.fetchInBackground(repoPath);
          const result = await gitService.getRemoteStatus(repoPath);
          if (result.success && result.data) {
            this.applyAheadBehind(repoPath, result.data.ahead, result.data.behind);
          }
        } finally {
          this.focusFetchInFlight.delete(repoPath);
        }
      })();
    };
    window.addEventListener('focus', this.focusHandler);
  }

  // ---------------------------------------------------------------------------
  // Teardown
  // ---------------------------------------------------------------------------

  /**
   * The disconnectedCallback counterparts: the refs-changed debounce timer,
   * both timer maps, the settings subscription, the focus listener and the
   * auto-fetch event listeners. The per-repo backend teardown stays in the
   * shell's teardownRepoServices loop (which calls teardownRepoTelemetry per
   * path); this is the whole-service counterpart.
   */
  dispose(): void {
    if (this.refsChangedDebounceTimer) {
      clearTimeout(this.refsChangedDebounceTimer);
      this.refsChangedDebounceTimer = undefined;
    }
    for (const timer of this.badgeHydrationTimers.values()) {
      clearTimeout(timer);
    }
    this.badgeHydrationTimers.clear();
    for (const timer of this.remotesReloadTimers.values()) {
      clearTimeout(timer);
    }
    this.remotesReloadTimers.clear();
    this.autoFetchUnsubscribe?.();
    this.autoFetchUnsubscribe = undefined;
    if (this.focusHandler) {
      window.removeEventListener('focus', this.focusHandler);
      this.focusHandler = undefined;
    }
    for (const unlisten of this.eventUnlisteners) {
      safeUnlisten(unlisten);
    }
    this.eventUnlisteners = [];
  }
}