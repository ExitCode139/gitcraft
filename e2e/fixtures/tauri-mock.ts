import type { Page } from '@playwright/test';

/**
 * Mock data types matching the Rust backend responses
 */
export interface MockRepository {
  path: string;
  name: string;
  isValid: boolean;
  isBare: boolean;
  headRef: string | null;
  /** Commit HEAD points at when detached; absent/null while on a branch. */
  detachedHeadOid?: string | null;
  state: string;
}

export interface MockBranch {
  name: string;
  shorthand: string;
  isHead: boolean;
  isRemote: boolean;
  upstream: string | null;
  targetOid: string;
  aheadBehind?: { ahead: number; behind: number };
  lastCommitTimestamp?: number;
  isStale: boolean;
}

export interface MockCommit {
  oid: string;
  shortId: string;
  message: string;
  summary: string;
  body: string | null;
  author: { name: string; email: string; timestamp: number };
  committer: { name: string; email: string; timestamp: number };
  parentIds: string[];
  timestamp: number;
}

export interface MockStatusEntry {
  path: string;
  status: string;
  isStaged: boolean;
  isConflicted: boolean;
}

export interface MockStash {
  index: number;
  message: string;
  oid: string;
}

export interface MockTag {
  name: string;
  targetOid: string;
  message: string | null;
  tagger: { name: string; email: string; timestamp: number } | null;
  isAnnotated: boolean;
}

export interface MockRemote {
  name: string;
  url: string;
  pushUrl: string | null;
}

export interface MockRefInfo {
  name: string;
  shorthand: string;
  type: 'localBranch' | 'remoteBranch' | 'tag' | 'detachedHead';
  targetOid: string;
  isHead: boolean;
}

export interface MockNote {
  commitOid: string;
  message: string;
  notesRef: string;
}

/**
 * Default mock data for a typical repository state
 */
export const defaultMockData = {
  // Repository info
  repository: {
    path: '/tmp/test-repo',
    name: 'test-repo',
    isValid: true,
    isBare: false,
    headRef: 'main',
    state: 'clean',
  } as MockRepository,

  // Branches
  branches: [
    {
      name: 'main',
      shorthand: 'main',
      isHead: true,
      isRemote: false,
      upstream: 'origin/main',
      targetOid: 'abc123def456',
      aheadBehind: { ahead: 0, behind: 0 },
      lastCommitTimestamp: Date.now() / 1000,
      isStale: false,
    },
    {
      name: 'feature/test',
      shorthand: 'feature/test',
      isHead: false,
      isRemote: false,
      upstream: null,
      targetOid: 'def456abc789',
      isStale: false,
    },
    {
      name: 'origin/main',
      shorthand: 'origin/main',
      isHead: false,
      isRemote: true,
      upstream: null,
      targetOid: 'abc123def456',
      isStale: false,
    },
  ] as MockBranch[],

  // Commit history
  commits: [
    {
      oid: 'abc123def456',
      shortId: 'abc123d',
      message: 'Initial commit\n\nThis is the first commit.',
      summary: 'Initial commit',
      body: 'This is the first commit.',
      author: { name: 'Test User', email: 'test@example.com', timestamp: Date.now() / 1000 },
      committer: { name: 'Test User', email: 'test@example.com', timestamp: Date.now() / 1000 },
      parentIds: [],
      timestamp: Date.now() / 1000,
    },
    {
      oid: 'def456abc789',
      shortId: 'def456a',
      message: 'Add feature\n\nImplemented new feature.',
      summary: 'Add feature',
      body: 'Implemented new feature.',
      author: { name: 'Test User', email: 'test@example.com', timestamp: Date.now() / 1000 - 3600 },
      committer: {
        name: 'Test User',
        email: 'test@example.com',
        timestamp: Date.now() / 1000 - 3600,
      },
      parentIds: ['abc123def456'],
      timestamp: Date.now() / 1000 - 3600,
    },
  ] as MockCommit[],

  // Total commits reachable from any ref (the all-branches walk the backend
  // caches). null = unknown → the graph keeps its "len >= commitCount"
  // heuristic for hasMoreCommits instead of an exact total.
  commitTotal: null as number | null,

  // Status
  status: {
    staged: [] as MockStatusEntry[],
    unstaged: [
      { path: 'src/main.ts', status: 'modified', isStaged: false, isConflicted: false },
      { path: 'README.md', status: 'modified', isStaged: false, isConflicted: false },
    ] as MockStatusEntry[],
  },

  // Stashes
  stashes: [] as MockStash[],

  // Tags
  tags: [
    {
      name: 'v1.0.0',
      targetOid: 'abc123def456',
      message: 'Release v1.0.0',
      tagger: { name: 'Test User', email: 'test@example.com', timestamp: Date.now() / 1000 },
      isAnnotated: true,
    },
  ] as MockTag[],

  // Remotes
  remotes: [{ name: 'origin', url: 'https://github.com/test/repo.git', pushUrl: null }] as MockRemote[],

  // Forks (Forks bulk-sync center mode): the two the account owns. `tool` is
  // behind its parent (drives the Sync All flow); `docs` is up to date.
  forks: [
    {
      owner: 'test',
      name: 'tool',
      fullName: 'test/tool',
      defaultBranch: 'main',
      htmlUrl: 'https://github.com/test/tool',
      pushedAt: '2026-12-01T00:00:00Z',
      parentFullName: 'up/tool',
      parentOwner: 'up',
      parentDefaultBranch: 'main',
    },
    {
      owner: 'test',
      name: 'docs',
      fullName: 'test/docs',
      defaultBranch: 'main',
      htmlUrl: 'https://github.com/test/docs',
      pushedAt: '2026-11-01T00:00:00Z',
      parentFullName: 'up/docs',
      parentOwner: 'up',
      parentDefaultBranch: 'main',
    },
  ],

  // Git notes (refs/notes/*) — empty by default, like a fresh clone
  notes: [] as MockNote[],
  // Git Flow config — an UNINITIALIZED repo (a read that succeeded). Without
  // this case the command falls through to the unmocked default (null), which
  // the panel reports as a config READ FAILURE.
  gitflowConfig: {
    initialized: false,
    masterBranch: 'main',
    developBranch: 'develop',
    featurePrefix: 'feature/',
    releasePrefix: 'release/',
    hotfixPrefix: 'hotfix/',
    supportPrefix: 'support/',
    versionTagPrefix: 'v',
  },

  // Settings
  settings: {
    theme: 'dark' as const,
    vimMode: false,
    showAvatars: true,
    showCommitSize: true,
    wordWrap: false,
    confirmBeforeDiscard: true,
  },

  // Commit→ref map for the tower list's HEAD detection (P2b slice 2 reorder
  // targets are HEAD-only). Keyed by commit oid → RefInfo[].
  refsByCommit: {} as Record<string, MockRefInfo[]>,
};

/**
 * Setup Tauri mocks on a Playwright page
 *
 * @param page - Playwright page instance
 * @param customMocks - Optional custom mock data to merge with defaults
 */
export async function setupTauriMocks(
  page: Page,
  customMocks?: Partial<typeof defaultMockData>
): Promise<void> {
  const mocks = { ...defaultMockData, ...customMocks };

  // Inject the mock before any page scripts run
  await page.addInitScript(
    ({ mockData }) => {
      // Pin the platform to Windows so every spec exercises the HTML-menu
      // code path even on macOS hosts (the shell hides the HTML menubar
      // there). configurable: true so individual specs can override it.
      Object.defineProperty(navigator, 'platform', { value: 'Win32', configurable: true });

      // Deep clone mock data into mutable state that mutations can update
      const state = JSON.parse(JSON.stringify(mockData)) as typeof defaultMockData;

      // === Backend event delivery ===
      // Tauri's `listen()` registers a JS callback through `transformCallback`
      // and then invokes `plugin:event|listen` with that callback's id. Keep
      // both so tests can emit backend events the app really listens to.
      const eventCallbacks = new Map<number, (e: unknown) => void>();
      const eventListeners = new Map<number, { event: string; cb: (e: unknown) => void }>();
      let nextCallbackId = 1;

      // `unlisten()` from @tauri-apps/api calls into the event plugin's own
      // internals before the IPC round trip, so it has to exist for teardown.
      (window as unknown as Record<string, unknown>).__TAURI_EVENT_PLUGIN_INTERNALS__ = {
        unregisterListener: () => {},
      };

      (window as unknown as Record<string, unknown>).__EMIT_TAURI_EVENT__ = (
        event: string,
        payload: unknown
      ) => {
        for (const listener of eventListeners.values()) {
          if (listener.event === event) {
            listener.cb({ event, id: 0, payload });
          }
        }
      };

      const commandHandler = (command: string, args?: Record<string, unknown>): unknown => {
        switch (command) {
          case 'open_repository':
            return state.repository;
          case 'get_recent_repositories':
            return [state.repository];
          case 'get_branches':
            return state.branches;
          case 'get_current_branch':
            return state.branches.find((b: MockBranch) => b.isHead) || null;
          case 'compare_branches': {
            const compareArgs = (args ?? {}) as {
              base?: string;
              compare?: string;
              includeCommits?: boolean;
              includeFiles?: boolean;
            };
            return {
              baseRef: compareArgs.base ?? '',
              compareRef: compareArgs.compare ?? '',
              ahead: 1,
              behind: 0,
              mergeBase: 'abc123def456',
              commitsAhead: compareArgs.includeCommits
                ? [
                    {
                      oid: 'def456abc789',
                      shortOid: 'def456a',
                      message: 'Add the feature',
                      authorName: 'Test User',
                      authorDate: Math.floor(Date.now() / 1000),
                    },
                  ]
                : null,
              commitsBehind: compareArgs.includeCommits ? [] : null,
              filesChanged: compareArgs.includeFiles
                ? [
                    {
                      path: 'src/feature.ts',
                      status: 'modified',
                      additions: 12,
                      deletions: 4,
                      oldPath: null,
                    },
                  ]
                : null,
              totalAdditions: 12,
              totalDeletions: 4,
            };
          }
          case 'get_remote_status': {
            const headBranch = state.branches.find((b: MockBranch) => b.isHead);
            if (headBranch?.aheadBehind) {
              return { ahead: headBranch.aheadBehind.ahead, behind: headBranch.aheadBehind.behind };
            }
            return { ahead: 0, behind: 0 };
          }
          case 'get_commit_history': {
            // Contract with the backend: paginate when asked ({ limit, skip }
            // over the full walk), otherwise return everything — legacy callers
            // and small-repo tests rely on the unpaginated shape.
            const historyArgs = (args ?? {}) as { limit?: number; skip?: number };
            const limit = historyArgs.limit;
            if (limit == null) return state.commits;
            const skip = historyArgs.skip ?? 0;
            return state.commits.slice(skip, skip + limit);
          }
          case 'get_commit_total':
            // null = unknown total; the component's `typeof number` guard then
            // leaves commitTotal/hasMoreCommits untouched (same as unmocked).
            return state.commitTotal ?? null;
          case 'get_commit':
            return (
              state.commits.find((c: MockCommit) => c.oid === (args as { oid?: string })?.oid) ||
              state.commits[0]
            );
          case 'get_refs_by_commit':
            // The tower list asks for the WHOLE commit→refs map (keyed by oid)
            // to find HEAD; the service passes { path } only.
            return state.refsByCommit;
          case 'get_status':
            return [...state.status.staged, ...state.status.unstaged];
          case 'get_staged_files':
            return state.status.staged;
          case 'get_unstaged_files':
            return state.status.unstaged;
          case 'get_stashes':
            return state.stashes;
          case 'get_tags':
            return state.tags;
          case 'get_remotes':
            return state.remotes;
          // See the other builder's switch: an explicit `remote` wins, and
          // this is the ONLY arm for these three commands.
          case 'get_fetch_remote':
          case 'get_pull_remote':
          case 'get_push_remote':
            return (
              (args as { remote?: string })?.remote ??
              state.remotes[0]?.name ??
              'origin'
            );
          case 'get_active_profile':
            return {
              id: 'default',
              name: 'Default',
              gitName: 'Test User',
              gitEmail: 'test@example.com',
            };
          case 'get_integration_accounts':
            return [];
          case 'get_ai_model_status':
            return { available: false, downloading: false };
          case 'check_github_connection':
            return { connected: false, user: null, scopes: [] };
          case 'detect_github_repo':
            return null;
          // Forks bulk-sync (Forks center mode)
          case 'list_github_forks':
            return { forks: state.forks, hasMore: false };
          case 'get_fork_sync_status': {
            const repo = (args as { repo?: string })?.repo;
            if (repo === 'tool') {
              return { status: 'diverged', behindBy: 3, aheadBy: 1 };
            }
            return { status: 'identical', behindBy: 0, aheadBy: 0 };
          }
          case 'sync_fork_branch':
            return { mergeType: 'merge', message: 'Merged', baseBranch: 'main' };
          case 'get_settings':
            return state.settings;
          case 'get_diff':
          case 'get_file_diff': {
            // get_file_diff sends { path: repoPath, filePath, staged }
            const filePathArg = (args as { filePath?: string; path?: string })?.filePath || (args as { path?: string })?.path || 'src/main.ts';
            // Check if this is an image file
            const imageExtensions = ['.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.bmp'];
            const isImage = imageExtensions.some(ext => filePathArg.toLowerCase().endsWith(ext));
            const imageType = isImage ? filePathArg.split('.').pop()?.toLowerCase() || 'png' : null;
            return {
              path: filePathArg,
              oldPath: null,
              status: 'modified',
              hunks: [],
              isBinary: isImage,
              isImage,
              imageType,
              additions: isImage ? 0 : 1,
              deletions: isImage ? 0 : 1,
            };
          }
          case 'get_image_versions': {
            // Return mock image data - small 2x2 red/green PNG images encoded in base64
            // Old image: 2x2 red pixels
            const oldImageBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAADklEQVQI12P4z8DwHwAFAAH/plkKSgAAAABJRU5ErkJggg==';
            // New image: 2x2 green pixels
            const newImageBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAADklEQVQI12Ng+M/AAAADhAH/hc2rNAAAAABJRU5ErkJggg==';
            // get_image_versions sends { path: repoPath, filePath, staged }
            const imageFilePath = (args as { filePath?: string; path?: string })?.filePath || (args as { path?: string })?.path || 'image.png';
            const imageType = imageFilePath.split('.').pop()?.toLowerCase() || 'png';
            return {
              path: imageFilePath,
              oldData: oldImageBase64,
              newData: newImageBase64,
              oldSize: [2, 2] as [number, number],
              newSize: [2, 2] as [number, number],
              imageType,
            };
          }
          // === Staging mutations ===
          case 'stage_files': {
            const paths = ((args as { paths?: string[] })?.paths) || [];
            const toStage = state.status.unstaged.filter((f: MockStatusEntry) => paths.includes(f.path));
            state.status.unstaged = state.status.unstaged.filter((f: MockStatusEntry) => !paths.includes(f.path));
            state.status.staged.push(...toStage.map((f: MockStatusEntry) => ({ ...f, isStaged: true })));
            return null;
          }
          case 'unstage_files': {
            const paths = ((args as { paths?: string[] })?.paths) || [];
            const toUnstage = state.status.staged.filter((f: MockStatusEntry) => paths.includes(f.path));
            state.status.staged = state.status.staged.filter((f: MockStatusEntry) => !paths.includes(f.path));
            state.status.unstaged.push(...toUnstage.map((f: MockStatusEntry) => ({ ...f, isStaged: false })));
            return null;
          }
          case 'stage_all': {
            const all = state.status.unstaged.map((f: MockStatusEntry) => ({ ...f, isStaged: true }));
            state.status.staged.push(...all);
            state.status.unstaged = [];
            return null;
          }
          case 'unstage_all': {
            const all = state.status.staged.map((f: MockStatusEntry) => ({ ...f, isStaged: false }));
            state.status.unstaged.push(...all);
            state.status.staged = [];
            return null;
          }

          // === Branch mutations ===
          case 'checkout':
          case 'checkout_branch': {
            const refName = ((args as { refName?: string })?.refName) || ((args as { name?: string })?.name) || '';
            // Clear isHead on all branches
            state.branches.forEach((b: MockBranch) => { b.isHead = false; });
            const remoteBranch = state.branches.find((b: MockBranch) => b.name === refName && b.isRemote);
            if (remoteBranch) {
              // Remote branch checkout: create local tracking branch
              const firstSlash = refName.indexOf('/');
              const localName = firstSlash > 0 ? refName.substring(firstSlash + 1) : refName;
              const targetOid = remoteBranch.targetOid || 'checkout-oid';
              const existingLocal = state.branches.find((b: MockBranch) => b.name === localName && !b.isRemote);
              if (existingLocal) {
                existingLocal.isHead = true;
                existingLocal.upstream = refName;
              } else {
                state.branches.push({
                  name: localName,
                  shorthand: localName,
                  isHead: true,
                  isRemote: false,
                  upstream: refName,
                  targetOid,
                  isStale: false,
                } as MockBranch);
              }
            } else {
              const branch = state.branches.find((b: MockBranch) => b.name === refName);
              if (branch) branch.isHead = true;
            }
            const newHead = state.branches.find((b: MockBranch) => b.isHead);
            if (newHead) state.repository.headRef = newHead.name;
            return null;
          }
          case 'create_branch': {
            const name = (args as { name?: string })?.name || '';
            const startPoint = (args as { startPoint?: string })?.startPoint || state.commits[0]?.oid || 'abc123';
            state.branches.push({
              name,
              shorthand: name,
              isHead: false,
              isRemote: false,
              upstream: null,
              targetOid: startPoint,
              isStale: false,
            } as MockBranch);
            return null;
          }
          case 'delete_branch': {
            const branchName = (args as { name?: string })?.name || '';
            state.branches = state.branches.filter(
              (b: MockBranch) => b.name !== branchName && b.shorthand !== branchName
            );
            return null;
          }
          case 'rename_branch':
            return null;
          case 'checkout_with_autostash': {
            const refName = ((args as { refName?: string })?.refName) || '';
            // Clear isHead on all branches
            state.branches.forEach((b: MockBranch) => { b.isHead = false; });
            const remoteBranch = state.branches.find((b: MockBranch) => b.name === refName && b.isRemote);
            if (remoteBranch) {
              const firstSlash = refName.indexOf('/');
              const localName = firstSlash > 0 ? refName.substring(firstSlash + 1) : refName;
              const targetOid = remoteBranch.targetOid || 'checkout-oid';
              const existingLocal = state.branches.find((b: MockBranch) => b.name === localName && !b.isRemote);
              if (existingLocal) {
                existingLocal.isHead = true;
                existingLocal.upstream = refName;
              } else {
                state.branches.push({
                  name: localName,
                  shorthand: localName,
                  isHead: true,
                  isRemote: false,
                  upstream: refName,
                  targetOid,
                  isStale: false,
                } as MockBranch);
              }
            } else {
              const branch = state.branches.find((b: MockBranch) => b.name === refName);
              if (branch) branch.isHead = true;
            }
            const newHead = state.branches.find((b: MockBranch) => b.isHead);
            if (newHead) state.repository.headRef = newHead.name;
            return { success: true, stashed: false, stashApplied: false, stashConflict: false, message: 'Switched branch' };
          }

          // === Commit mutations ===
          case 'create_commit': {
            const oid = 'new-commit-' + Date.now().toString(36);
            const shortId = oid.substring(0, 7);
            const message = (args as { message?: string })?.message || '';
            const summary = message.split('\n')[0];
            state.commits.unshift({
              oid,
              shortId,
              message,
              summary,
              body: message.includes('\n') ? message.substring(message.indexOf('\n') + 1).trim() : null,
              author: { name: 'Test User', email: 'test@example.com', timestamp: Date.now() / 1000 },
              committer: { name: 'Test User', email: 'test@example.com', timestamp: Date.now() / 1000 },
              parentIds: state.commits.length > 0 ? [state.commits[0].oid] : [],
              timestamp: Date.now() / 1000,
            } as MockCommit);
            state.status.staged = [];
            return oid;
          }

          // === Tag mutations ===
          case 'create_tag': {
            const tagName = (args as { name?: string; tagName?: string })?.name || (args as { tagName?: string })?.tagName || '';
            const targetOid = (args as { targetOid?: string })?.targetOid || state.commits[0]?.oid || 'abc123';
            state.tags.push({
              name: tagName,
              targetOid,
              message: (args as { message?: string })?.message || null,
              tagger: (args as { message?: string })?.message
                ? { name: 'Test User', email: 'test@example.com', timestamp: Date.now() / 1000 }
                : null,
              isAnnotated: !!(args as { message?: string })?.message,
            } as MockTag);
            return null;
          }
          case 'delete_tag': {
            const tagToDelete = (args as { name?: string; tagName?: string })?.name || (args as { tagName?: string })?.tagName || '';
            state.tags = state.tags.filter((t: MockTag) => t.name !== tagToDelete);
            return null;
          }
          case 'push_tag':
            return null;
          // See the other builder's switch — tag delete offers the remote too.
          case 'delete_remote_tag':
            return null;

          // `git describe` names a commit after the nearest tag below it. The
          // default answer is built from the seeded tag list so the dialog has
          // something real to render; specs that need the untagged repository
          // case override this command with a NO_TAGS_REACHABLE failure.
          case 'describe': {
            const describeTag = state.tags[0]?.name ?? 'v1.0.0';
            return {
              description: `${describeTag}-2-gabc123d`,
              tag: describeTag,
              commitsAhead: 2,
              commitHash: 'abc123d',
              isDirty: false,
            };
          }

          // === Stash mutations ===
          case 'create_stash': {
            const stashMsg = (args as { message?: string })?.message || `WIP on ${state.repository.headRef || 'HEAD'}`;
            state.stashes.unshift({
              index: 0,
              message: stashMsg,
              oid: 'stash-' + Date.now().toString(36),
            } as MockStash);
            state.stashes.forEach((s: MockStash, i: number) => { s.index = i; });
            state.status.unstaged = [];
            return null;
          }
          case 'apply_stash':
            return null;
          case 'pop_stash': {
            const popIndex = (args as { index?: number })?.index ?? 0;
            state.stashes = state.stashes.filter((s: MockStash) => s.index !== popIndex);
            state.stashes.forEach((s: MockStash, i: number) => { s.index = i; });
            return null;
          }
          case 'drop_stash': {
            const dropIndex = (args as { index?: number })?.index ?? 0;
            state.stashes = state.stashes.filter((s: MockStash) => s.index !== dropIndex);
            state.stashes.forEach((s: MockStash, i: number) => { s.index = i; });
            return null;
          }
          case 'stash_show': {
            const showIndex = (args as { index?: number })?.index ?? 0;
            return {
              index: showIndex,
              // Echoed like the real command: the panel checks it first.
              oid: state.stashes[showIndex]?.oid ?? '',
              message: state.stashes[showIndex]?.message ?? '',
              files: [
                { path: 'src/app.ts', additions: 4, deletions: 2, status: 'modified' },
                { path: 'src/new.ts', additions: 7, deletions: 0, status: 'added' },
              ],
              totalAdditions: 11,
              totalDeletions: 2,
              patch: null,
            };
          }

          // === Remote mutations ===
          case 'fetch':
            return null;
          case 'push': {
            const headForPush = state.branches.find((b: MockBranch) => b.isHead);
            if (headForPush?.aheadBehind) headForPush.aheadBehind.ahead = 0;
            return null;
          }
          case 'pull': {
            const headForPull = state.branches.find((b: MockBranch) => b.isHead);
            if (headForPull?.aheadBehind) headForPull.aheadBehind.behind = 0;
            return null;
          }

          // === Rewrite commands ===
          case 'reorder_commits':
            // P2b slice 2: commit→commit reorder. Returns the backend's
            // ReorderResult shape (camelCase over the wire).
            return {
              success: true,
              newTip: 'reordered-tip',
              reorderedCount: (args as { commitOrder?: unknown[] })?.commitOrder?.length ?? 0,
              hasConflicts: false,
            };
          case 'cherry_pick':
          case 'revert':
          case 'reset':
          case 'merge':
          case 'rebase':
          case 'abort_cherry_pick':
          case 'abort_merge':
          case 'abort_rebase':
          case 'abort_revert':
            return null;

          // === Template commands ===
          case 'list_templates':
            return [];
          case 'save_template':
            return (args as { template?: unknown })?.template || null;
          case 'get_commit_template':
            return null;
          case 'get_conventional_types':
            return [
              { typeName: 'feat', description: 'A new feature', emoji: null },
              { typeName: 'fix', description: 'A bug fix', emoji: null },
              { typeName: 'docs', description: 'Documentation only changes', emoji: null },
              { typeName: 'style', description: 'Code style changes', emoji: null },
              { typeName: 'refactor', description: 'Code refactoring', emoji: null },
              { typeName: 'test', description: 'Adding tests', emoji: null },
              { typeName: 'chore', description: 'Maintenance tasks', emoji: null },
            ];

          // === AI commands ===
          case 'is_ai_available':
            return false;
          case 'ai_unavailable_reason':
            return null;
          case 'generate_commit_message':
          case 'generate_commit_message_stream':
            return { summary: 'Auto-generated commit', body: null };
          case 'get_ai_providers':
            // The real backend returns all thirteen providers (eight API/local
            // plus the five CLI proxies); this mock keeps a representative
            // subset, none available in a test env.
            return [
              { providerType: 'ollama', name: 'Ollama', available: false, probed: true, requiresApiKey: false, hasApiKey: false, endpoint: 'http://localhost:11434', models: [], selectedModel: null },
              { providerType: 'unsloth', name: 'Unsloth', available: false, probed: true, requiresApiKey: true, hasApiKey: false, endpoint: 'http://localhost:8888', models: [], selectedModel: null },
              { providerType: 'strata', name: 'Strata', available: false, probed: true, requiresApiKey: false, hasApiKey: false, endpoint: 'http://127.0.0.1:8080/v1', models: [], selectedModel: null },
              { providerType: 'anthropic', name: 'Anthropic Claude', available: false, probed: true, requiresApiKey: true, hasApiKey: false, endpoint: 'https://api.anthropic.com', models: [], selectedModel: null },
              { providerType: 'open_ai', name: 'OpenAI', available: false, probed: true, requiresApiKey: true, hasApiKey: false, endpoint: 'https://api.openai.com/v1', models: [], selectedModel: null },
              { providerType: 'claude_cli', name: 'Claude Code CLI', available: false, probed: true, requiresApiKey: false, hasApiKey: false, endpoint: 'https://api.anthropic.com', models: [], selectedModel: null },
              { providerType: 'codex_cli', name: 'Codex CLI', available: false, probed: true, requiresApiKey: false, hasApiKey: false, endpoint: 'https://api.openai.com', models: [], selectedModel: null },
              { providerType: 'gemini_cli', name: 'Gemini CLI', available: false, probed: true, requiresApiKey: false, hasApiKey: false, endpoint: 'https://generativelanguage.googleapis.com', models: [], selectedModel: null },
              { providerType: 'opencode_cli', name: 'OpenCode CLI', available: false, probed: true, requiresApiKey: false, hasApiKey: false, endpoint: 'https://ai-cli-proxy.invalid', models: [], selectedModel: null },
            ];
          case 'get_active_ai_provider':
            return null;
          case 'set_ai_provider':
          case 'set_ai_api_key':
          case 'set_ai_model':
          case 'test_ai_provider':
            return null;


          // === Identity commands ===
          case 'get_user_identity':
            return { name: 'Test User', email: 'test@example.com' };

          // === Unified profile commands ===
          case 'get_unified_profiles_config':
            return { version: 3, profiles: [], accounts: [], repositoryAssignments: {} };
          case 'save_global_account':
            return args;
          case 'update_global_account_cached_user':
          case 'load_unified_profile_for_repository':
            return null;

          // === Credential/vault commands ===
          case 'get_machine_vault_password':
            return 'test-vault-password';
          case 'store_git_credentials':
          case 'delete_git_credentials':
            return null;

          // === Statistics commands ===
          case 'get_repo_statistics':
            return {
              totalCommits: 0,
              totalBranches: 0,
              totalTags: 0,
              totalContributors: 0,
              totalFiles: 0,
              repoSizeBytes: 0,
              firstCommitDate: null,
              lastCommitDate: null,
              repoAgeDays: 0,
              activityByMonth: [],
              activityByWeekday: [],
              activityByHour: [],
              topContributors: [],
              fileTypes: [],
              totalLinesAdded: 0,
              totalLinesDeleted: 0,
            };

          // === Git notes commands ===
          case 'get_notes_refs': {
            const refs = [...new Set(state.notes.map((n: MockNote) => n.notesRef))];
            // Mirrors the backend: the default ref is always reported, even
            // when the repo only keeps notes in custom refs, so the selector
            // always has a valid write target.
            if (!refs.includes('refs/notes/commits')) refs.push('refs/notes/commits');
            return refs;
          }
          case 'get_note': {
            const ref = (args?.notesRef as string) ?? 'refs/notes/commits';
            return (
              state.notes.find(
                (n: MockNote) => n.notesRef === ref && n.commitOid === args?.commitOid,
              ) ?? null
            );
          }
          case 'get_notes': {
            const ref = (args?.notesRef as string) ?? 'refs/notes/commits';
            return state.notes.filter((n: MockNote) => n.notesRef === ref);
          }
          case 'set_note': {
            const note: MockNote = {
              commitOid: args?.commitOid as string,
              message: args?.message as string,
              notesRef: (args?.notesRef as string) ?? 'refs/notes/commits',
            };
            const existing = state.notes.findIndex(
              (n: MockNote) => n.notesRef === note.notesRef && n.commitOid === note.commitOid,
            );
            if (existing >= 0) state.notes[existing] = note;
            else state.notes.push(note);
            return note;
          }
          case 'remove_note': {
            const ref = (args?.notesRef as string) ?? 'refs/notes/commits';
            state.notes = state.notes.filter(
              (n: MockNote) => !(n.notesRef === ref && n.commitOid === args?.commitOid),
            );
            return null;
          }
          // === Application menu bar ===
          // The frontend pushes enabled state and accelerators on startup and
          // whenever a repository opens or closes; there is no native menu in
          // the browser, so the call just succeeds.
          case 'sync_app_menu':
            return null;

          // === Git Flow ===
          case 'get_gitflow_config':
            return state.gitflowConfig;

          // === Integration detection commands ===
          case 'detect_ado_repo':
          case 'detect_gitlab_repo':
          case 'detect_bitbucket_repo':
            return null;

          // === Integration connection commands ===
          case 'check_ado_connection':
          case 'check_gitlab_connection':
          case 'check_bitbucket_connection':
          case 'check_bitbucket_connection_with_token':
            return { connected: false, user: null };

          // Checkpoints and the Claude Code hooks bridge (#607, #608)
          case 'list_checkpoints':
            return [];
          case 'get_worktrees':
            return [
              {
                path: state.repository.path,
                branch: state.repository.headRef,
                isMain: true,
                isLocked: false,
                lockReason: null,
                commit: state.commits[0]?.oid ?? 'abc123def456',
                isBare: false,
                isPrunable: false,
                isCurrent: true,
              },
            ];
          case 'get_agent_hooks_status':
            return { installed: false, partial: false, settingsPath: '/tmp/test-repo/.claude/settings.local.json', scriptPath: '/tmp/test-repo/.git/gitcraft/agent-checkpoint.sh' };
          case 'get_agent_attribution':
            return null;

          // Graph visible-data batches, watcher and message rules. These run
          // continuously in the background (visible-window fetches retry on
          // failure); leaving them unmocked floods the console with huge
          // arg dumps and retries that pollute perf traces. Empty arrays are
          // the same shape the unit-test mocks use ("no data found").
          case 'get_commits_stats':
          case 'get_commits_signatures':
          case 'get_submodules':
          case 'get_commit_message_rules':
            return [];
          case 'start_watching':
          case 'stop_watching':
            return null;

          default:
            console.warn(`[Tauri Mock] Unmocked command: ${command}`, args);
            return null;
        }
      };

      const handler = (command: string, args?: Record<string, unknown>): unknown => {
        switch (command) {
          case 'plugin:event|listen': {
            const cb = eventCallbacks.get(args?.handler as number);
            const id = nextCallbackId++;
            if (cb) eventListeners.set(id, { event: args?.event as string, cb });
            return id;
          }
          case 'plugin:event|unlisten':
            eventListeners.delete(args?.eventId as number);
            return null;
        }
        return commandHandler(command, args);
      };

      // Set up the Tauri internals mock
      (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
        invoke: async (command: string, args?: Record<string, unknown>) => {
          return handler(command, args);
        },
        transformCallback: (cb: (e: unknown) => void) => {
          const id = nextCallbackId++;
          eventCallbacks.set(id, cb);
          return id;
        },
        convertFileSrc: (path: string) => path,
      };

      // Also mock the event system
      (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
        ...((window as unknown as Record<string, Record<string, unknown>>)
          .__TAURI_INTERNALS__ ?? {}),
        metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
      };
    },
    { mockData: mocks }
  );
}

/**
 * Create mock data with modified files in the working directory
 */
export function withModifiedFiles(files: MockStatusEntry[]): Partial<typeof defaultMockData> {
  return {
    status: {
      staged: [],
      unstaged: files,
    },
  };
}

/**
 * Create mock data with staged files ready to commit
 */
export function withStagedFiles(files: MockStatusEntry[]): Partial<typeof defaultMockData> {
  return {
    status: {
      staged: files.map((f) => ({ ...f, isStaged: true })),
      unstaged: [],
    },
  };
}

/**
 * Create mock data for an empty/new repository
 */
export function emptyRepository(): Partial<typeof defaultMockData> {
  return {
    repository: {
      ...defaultMockData.repository,
      headRef: null,
    },
    branches: [],
    commits: [],
    status: { staged: [], unstaged: [] },
    stashes: [],
    tags: [],
  };
}

/**
 * Create mock data for a repository with conflicts
 */
export function withConflicts(): Partial<typeof defaultMockData> {
  return {
    repository: {
      ...defaultMockData.repository,
      state: 'merge',
    },
    status: {
      staged: [],
      unstaged: [{ path: 'CONFLICT.md', status: 'conflicted', isStaged: false, isConflicted: true }],
    },
  };
}

/**
 * Initialize the repository store with mock data.
 * Call this after page.goto() to simulate an open repository.
 *
 * @param page - Playwright page instance
 * @param customMocks - Optional custom mock data
 */
export async function initializeRepositoryStore(
  page: Page,
  customMocks?: Partial<typeof defaultMockData>
): Promise<void> {
  const mocks = { ...defaultMockData, ...customMocks };

  // Wait for stores to be available
  await page.waitForFunction(() => {
    return typeof (window as unknown as Record<string, unknown>).__GITCRAFT_STORES__ !== 'undefined';
  }, { timeout: 10000 });

  // Initialize the repository store with mock data
  await page.evaluate(
    ({ repository, branches, stashes, tags, status }) => {
      const stores = (window as unknown as Record<string, unknown>).__GITCRAFT_STORES__ as {
        repositoryStore: {
          getState: () => {
            addRepository: (repo: unknown) => void;
            setBranches: (branches: unknown[]) => void;
            setStashes: (stashes: unknown[]) => void;
            setTags: (tags: unknown[]) => void;
            setStatus: (status: unknown[]) => void;
            setCurrentBranch: (branch: unknown) => void;
          };
        };
      };

      if (!stores?.repositoryStore) {
        throw new Error('Repository store not available');
      }

      const state = stores.repositoryStore.getState();

      // Add the repository to open it
      state.addRepository(repository);

      // Set branches, stashes, tags, and status
      state.setBranches(branches);
      state.setStashes(stashes);
      state.setTags(tags);
      state.setStatus([...status.staged, ...status.unstaged]);

      // Set current branch
      const currentBranch = branches.find((b: { isHead?: boolean }) => b.isHead);
      if (currentBranch) {
        state.setCurrentBranch(currentBranch);
      }
    },
    {
      repository: mocks.repository,
      branches: mocks.branches,
      stashes: mocks.stashes,
      tags: mocks.tags,
      status: mocks.status,
    }
  );

  await page.waitForFunction(() => {
    const stores = (window as unknown as Record<string, unknown>).__GITCRAFT_STORES__ as {
      repositoryStore?: { getState: () => { openRepositories: unknown[] } };
    } | undefined;
    return (stores?.repositoryStore?.getState()?.openRepositories?.length ?? 0) > 0;
  });
}

/**
 * Combined setup: Tauri mocks + repository store initialization.
 * This is the recommended way to set up tests that need an open repository.
 *
 * @param page - Playwright page instance
 * @param customMocks - Optional custom mock data
 */
export async function setupOpenRepository(
  page: Page,
  customMocks?: Partial<typeof defaultMockData>
): Promise<void> {
  // First set up Tauri IPC mocks
  await setupTauriMocks(page, customMocks);

  // Navigate to the app
  await page.goto('/');

  // Wait for app to load
  await page.waitForLoadState('domcontentloaded');

  // Initialize the repository store
  await initializeRepositoryStore(page, customMocks);
}

/**
 * Helper to create mock data with vim mode enabled
 */
export function withVimMode(): Partial<typeof defaultMockData> {
  return {
    settings: {
      ...defaultMockData.settings,
      vimMode: true,
    },
  };
}

// =============================================================================
// Profile and Account Types for E2E Tests
// =============================================================================

export interface MockUnifiedProfile {
  id: string;
  name: string;
  gitName: string;
  gitEmail: string;
  signingKey: string | null;
  urlPatterns: string[];
  isDefault: boolean;
  color: string;
  defaultAccounts: Partial<Record<'github' | 'gitlab' | 'azure-devops' | 'bitbucket', string>>;
}

export interface MockIntegrationAccount {
  id: string;
  name: string;
  integrationType: 'github' | 'gitlab' | 'azure-devops' | 'bitbucket';
  config: { type: string; instanceUrl?: string; organization?: string; workspace?: string };
  color: string | null;
  cachedUser: { username: string; displayName: string; avatarUrl: string | null } | null;
  urlPatterns: string[];
  isDefault: boolean;
}

export interface ProfilesAndAccountsOptions {
  profiles: MockUnifiedProfile[];
  accounts: MockIntegrationAccount[];
  repositoryAssignments?: Record<string, string>;
  /** Account IDs that are connected (have valid tokens) */
  connectedAccounts?: string[];
}

/**
 * Initialize the unified profile store with profiles and accounts.
 * Call this after page.goto() to set up test profiles and accounts.
 *
 * @param page - Playwright page instance
 * @param options - Profiles and accounts configuration
 */
export async function initializeUnifiedProfileStore(
  page: Page,
  options: ProfilesAndAccountsOptions
): Promise<void> {
  // Wait for stores to be available
  await page.waitForFunction(() => {
    return typeof (window as unknown as Record<string, unknown>).__GITCRAFT_STORES__ !== 'undefined' &&
           typeof ((window as unknown as Record<string, unknown>).__GITCRAFT_STORES__ as Record<string, unknown>).unifiedProfileStore !== 'undefined';
  }, { timeout: 10000 });

  // Initialize the unified profile store with test data
  await page.evaluate(
    ({ profiles, accounts, repositoryAssignments, connectedAccounts }) => {
      const stores = (window as unknown as Record<string, unknown>).__GITCRAFT_STORES__ as {
        unifiedProfileStore: {
          getState: () => {
            setConfig: (config: unknown) => void;
            setProfiles: (profiles: unknown[]) => void;
            setAccounts: (accounts: unknown[]) => void;
            setActiveProfile: (profile: unknown) => void;
            setAccountConnectionStatus: (accountId: string, status: string) => void;
          };
        };
      };

      if (!stores?.unifiedProfileStore) {
        throw new Error('Unified profile store not available');
      }

      const state = stores.unifiedProfileStore.getState();

      // Set the full config
      const config = {
        version: 3,
        profiles,
        accounts,
        repositoryAssignments: repositoryAssignments ?? {},
      };
      state.setConfig(config);

      // Set the active profile (first default or first profile)
      const defaultProfile = profiles.find((p: { isDefault?: boolean }) => p.isDefault) || profiles[0];
      if (defaultProfile) {
        state.setActiveProfile(defaultProfile);
      }

      // Set connection status for connected accounts
      if (connectedAccounts && connectedAccounts.length > 0) {
        for (const accountId of connectedAccounts) {
          state.setAccountConnectionStatus(accountId, 'connected');
        }
      }
    },
    {
      profiles: options.profiles,
      accounts: options.accounts,
      repositoryAssignments: options.repositoryAssignments ?? {},
      connectedAccounts: options.connectedAccounts ?? [],
    }
  );

  await page.waitForFunction(() => {
    const stores = (window as unknown as Record<string, unknown>).__GITCRAFT_STORES__ as {
      unifiedProfileStore?: { getState: () => { profiles: unknown[] } };
    } | undefined;
    return (stores?.unifiedProfileStore?.getState()?.profiles?.length ?? 0) > 0;
  });
}

/**
 * Combined setup: Tauri mocks + repository store + unified profile store.
 * Use this to set up tests that need an open repository with specific profiles/accounts.
 *
 * @param page - Playwright page instance
 * @param options - Profiles and accounts configuration
 * @param customMocks - Optional custom mock data for repository
 */
export async function setupProfilesAndAccounts(
  page: Page,
  options: ProfilesAndAccountsOptions,
  customMocks?: Partial<typeof defaultMockData>
): Promise<void> {
  // First set up Tauri IPC mocks - include profile/account data in mocks
  await setupTauriMocks(page, customMocks);

  // Navigate to the app
  await page.goto('/');

  // Wait for app to load
  await page.waitForLoadState('domcontentloaded');

  // Initialize the repository store
  await initializeRepositoryStore(page, customMocks);

  // Initialize the unified profile store with profiles and accounts
  await initializeUnifiedProfileStore(page, options);
}
