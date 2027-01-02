/**
 * Command Palette Loader Tests (D4 Task 4)
 *
 * Covers the sequences that moved out of ui-shell with the palette bodies:
 * the request-id race guard on the async branch/file load, the command-table
 * memo (modifier + locale key), the toolbar dispatch route, and the
 * no-repository open path. IPC is the __TAURI_INTERNALS__.invoke mock with
 * per-command deferred queues the other service tests use.
 */

import { expect } from '@open-wc/testing';
import type { Branch } from '../../types/git.types.ts';

// ---------------------------------------------------------------------------
// IPC mock
// ---------------------------------------------------------------------------

const deferredResponses: Record<string, Array<Record<string, never>>> = {};

/** Entries the mock has shifted and is holding open for a later resolve. */
interface InFlight {
  command: string;
  resolve: (value: unknown) => void;
}
const inFlight: InFlight[] = [];

const mockInvoke = (command: string, _args?: Record<string, unknown>): Promise<unknown> => {
  const queue = deferredResponses[command];
  if (queue && queue.length > 0) {
    queue.shift();
    return new Promise((resolve) => {
      inFlight.push({ command, resolve });
    });
  }
  return Promise.resolve(null);
};

/** Pop the oldest in-flight entry for `command` (FIFO = call order). */
function takeInFlight(command: string): InFlight | undefined {
  const index = inFlight.findIndex((f) => f.command === command);
  if (index === -1) return undefined;
  return inFlight.splice(index, 1)[0];
}

/** Let the deferred IPC calls fire (the invoke chain is promise-deep). */
async function flush(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}

(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: mockInvoke,
  transformCallback: (_callback: unknown, _once?: boolean) => 0,
};

import {
  CommandPaletteLoader,
  type CommandPaletteLoaderHost,
} from '../command-palette-loader.ts';
import type { PaletteCommandHost } from '../../palette-commands.ts';

// ---------------------------------------------------------------------------
// Host fixture
// ---------------------------------------------------------------------------

interface HostRecorder {
  branches: Branch[][];
  files: string[][];
  repoPaths: Array<string | null>;
  openedQueries: string[];
  closed: number;
  toggles: number;
  toolbar: HTMLElement | null;
  dispatchedEvents: string[];
  activeRepo: { repository: { path: string }; branches?: Branch[] } | null;
}

function makeHost(overrides: Partial<HostRecorder> = {}): {
  host: CommandPaletteLoaderHost;
  rec: HostRecorder;
} {
  const rec: HostRecorder = {
    branches: [],
    files: [],
    repoPaths: [],
    openedQueries: [],
    closed: 0,
    toggles: 0,
    toolbar: null,
    dispatchedEvents: [],
    activeRepo: { repository: { path: '/tmp/palette-repo' } },
    ...overrides,
  };
  const host: CommandPaletteLoaderHost = {
    getActiveRepository: () => rec.activeRepo,
    setPaletteBranches: (branches) => rec.branches.push(branches),
    setPaletteTrackedFiles: (files) => rec.files.push(files),
    setPaletteRepositoryPath: (path) => rec.repoPaths.push(path),
    syncGraphPaletteData: () => {},
    openCommandPaletteDialog: (query) => rec.openedQueries.push(query),
    closeCommandPaletteDialog: () => rec.closed++,
    getToolbar: () => rec.toolbar,
    toggleDetailDock: () => rec.toggles++,
  };
  return { host, rec };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('command-palette-loader', () => {
  afterEach(() => {
    for (const key of Object.keys(deferredResponses)) {
      delete deferredResponses[key];
    }
    inFlight.length = 0;
  });

  describe('open()', () => {
    it('discards a late branch load when a newer request superseded it', async () => {
      const { host, rec } = makeHost();
      const loader = new CommandPaletteLoader(host);

      // Two opens back to back: each issues get_branches + list_tracked_files
      // (the store has no branches, so the IPC fallback fires).
      deferredResponses.get_branches = [{}, {}];
      deferredResponses.list_tracked_files = [{}, {}];
      const first = loader.open();
      const second = loader.open();
      await flush();

      // Resolve the FIRST pair late -- request id 1 lost to 2, so the guards
      // must drop it entirely: no setter, no dialog open.
      takeInFlight('get_branches')!.resolve([{ name: 'stale' } as Branch]);
      takeInFlight('list_tracked_files')!.resolve(null);
      await first;
      expect(rec.branches).to.have.length(0);
      expect(rec.files).to.have.length(0);
      expect(rec.openedQueries).to.have.length(0);

      // Resolve the SECOND pair: the winner applies everything.
      takeInFlight('get_branches')!.resolve([{ name: 'fresh' } as Branch]);
      takeInFlight('list_tracked_files')!.resolve(['f.txt']);
      await second;
      expect(rec.branches).to.deep.equal([[{ name: 'fresh' } as Branch]]);
      expect(rec.files).to.deep.equal([['f.txt']]);
      expect(rec.repoPaths).to.deep.equal(['/tmp/palette-repo']);
      expect(rec.openedQueries).to.deep.equal(['']);
    });

    it('clears the lists and nulls the path when no repository is active', async () => {
      const { host, rec } = makeHost({
        activeRepo: null,
      });
      const loader = new CommandPaletteLoader(host);

      await loader.open('Switch to ');
      expect(rec.branches).to.deep.equal([[]]);
      expect(rec.files).to.deep.equal([[]]);
      expect(rec.repoPaths).to.deep.equal([null]);
      expect(rec.openedQueries).to.deep.equal(['Switch to ']);
    });
  });

  describe('close()', () => {
    it('supersedes an in-flight load before closing the dialog', async () => {
      const { host, rec } = makeHost({
        // A fresh path: the race test above already filled the tracked-files
        // TTL cache for /tmp/palette-repo, and a cache hit would skip the
        // list_tracked_files IPC this test resolves by hand.
        activeRepo: { repository: { path: '/tmp/close-repo' } },
      });
      const loader = new CommandPaletteLoader(host);

      deferredResponses.get_branches = [{}];
      deferredResponses.list_tracked_files = [{}];
      const inflight = loader.open();
      await flush();

      loader.close();
      expect(rec.closed).to.equal(1);

      // The late load must not resurrect the palette (request id bumped).
      takeInFlight('get_branches')!.resolve([{ name: 'late' } as Branch]);
      takeInFlight('list_tracked_files')!.resolve(['late.txt']);
      await inflight;
      expect(rec.branches).to.have.length(0);
      expect(rec.openedQueries).to.have.length(0);
    });
  });

  describe('getCommands()', () => {
    const platformDescriptor = Object.getOwnPropertyDescriptor(
      navigator,
      'platform',
    );

    function stubPlatform(value: string): void {
      Object.defineProperty(navigator, 'platform', {
        value,
        configurable: true,
      });
    }

    afterEach(() => {
      if (platformDescriptor) {
        Object.defineProperty(navigator, 'platform', platformDescriptor);
      }
    });

    it('memoises the table; a cache-key change invalidates', () => {
      stubPlatform('MacIntel');
      const loader = new CommandPaletteLoader(makeHost().host);
      const hostStub = {
        requiresRepository: (action: () => void) => action,
      } as unknown as PaletteCommandHost;

      const first = loader.getCommands(hostStub);
      expect(first.some((c) => c.id === 'jira-issues')).to.be.true;
      expect(first.some((c) => c.id === 'toggle-detail-dock')).to.be.true;

      // Same platform + locale -> the memo hands back the SAME array identity
      // (the whole point of the cache: ui-command-palette must not re-filter).
      const second = loader.getCommands(hostStub);
      expect(second).to.equal(first);

      // A different modifier label -> a new cache key -> a fresh table.
      stubPlatform('X11');
      const third = loader.getCommands(hostStub);
      expect(third).to.not.equal(first);
    });
  });

  describe('dispatchToToolbar()', () => {
    it('routes the event to the toolbar; survives a missing toolbar', () => {
      const toolbar = document.createElement('div');
      const dispatched: string[] = [];
      toolbar.dispatchEvent = ((event: Event) => {
        dispatched.push(event.type);
        return true;
      }) as typeof toolbar.dispatchEvent;
      const { host, rec } = makeHost({ toolbar });
      const loader = new CommandPaletteLoader(host);

      loader.dispatchToToolbar('clone-repository', 'Clone Repository');
      expect(dispatched).to.deep.equal(['clone-repository']);
      expect(rec.toolbar).to.equal(toolbar);

      // No toolbar mounted: the unavailable-toast path must not throw.
      rec.toolbar = null;
      loader.dispatchToToolbar('init-repository', 'New Repository');
      expect(dispatched).to.deep.equal(['clone-repository']);
    });
  });
});