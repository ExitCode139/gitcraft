import type { Page } from '@playwright/test';

/**
 * Shared in-page orchestration for the S3b perf scenarios (baseline + T2
 * attribution). Both scenarios drive the SAME T1→T2 sequence so their numbers
 * stay comparable; only the collection layer (JSON metrics vs CDP tracing)
 * differs. Keep the phase order and waits stable across specs.
 */

export interface SnapshotShape {
  lastComputeMs: number;
  computeSamplesMs: number[];
  totalLoadedCommits: number;
  commitTotal: number | null;
  fps: number;
  avgFrameMs: number;
  minimap: { redraws: number; avgMs: number };
}

/** Page-side view of <gn-graph-canvas> (private fields stay private). */
export interface CanvasHandle extends HTMLElement {
  isLoading: boolean;
  getGraphPerfSnapshot(): SnapshotShape;
}

/**
 * Phase T1: register the repository (the real "open" trigger), wait for the
 * graph canvas steady state (≥1 layout sample, not loading, two extra frames),
 * and return the wall time plus the snapshot at that moment.
 */
export async function runT1Phase(
  page: Page,
  repository: unknown,
  branches: unknown[]
): Promise<{ t1Ms: number; snapshot: SnapshotShape }> {
  return page.evaluate(
    async ({ repository, branches }: { repository: unknown; branches: unknown[] }) => {
      const w = window as unknown as Record<string, unknown>;
      const waitFor = (fn: () => boolean, timeoutMs: number): Promise<void> =>
        new Promise<void>((resolve, reject) => {
          const started = performance.now();
          const tick = () => {
            if (fn()) return resolve();
            if (performance.now() - started > timeoutMs) {
              return reject(new Error('wait timed out'));
            }
            requestAnimationFrame(tick);
          };
          tick();
        });
      const findInDeep = (root: ParentNode): Element | null => {
        const found = root.querySelector('gn-graph-canvas');
        if (found) return found;
        for (const el of Array.from(root.querySelectorAll('*'))) {
          if (el.shadowRoot) {
            const deep = findInDeep(el.shadowRoot);
            if (deep) return deep;
          }
        }
        return null;
      };
      // Share with the T2 evaluate (same page, sequential phases).
      w.__perfFindInDeep = findInDeep;

      await waitFor(
        () =>
          typeof w.__GITCRAFT_STORES__ !== 'undefined' &&
          (w.__GITCRAFT_STORES__ as { repositoryStore?: unknown }).repositoryStore !==
            undefined,
        30_000
      );
      const state = (w.__GITCRAFT_STORES__ as {
        repositoryStore: {
          getState: () => {
            addRepository: (repo: unknown) => void;
            setBranches: (b: unknown[]) => void;
            setCurrentBranch: (b: unknown) => void;
          };
        };
      }).repositoryStore.getState();

      const t1Start = performance.now();
      state.addRepository(repository);
      state.setBranches(branches);
      const currentBranch = (branches as Array<{ isHead?: boolean }>).find((b) => b.isHead);
      if (currentBranch) state.setCurrentBranch(currentBranch);

      await waitFor(() => findInDeep(document) !== null, 30_000);

      // Steady state: at least one layout sample, not loading…
      await waitFor(() => {
        const canvas = findInDeep(document) as CanvasHandle | null;
        if (!canvas) return false;
        return (
          canvas.getGraphPerfSnapshot().computeSamplesMs.length >= 1 && !canvas.isLoading
        );
      }, 120_000);
      // …plus two more frames so the first paint has actually landed.
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

      const canvas = findInDeep(document) as CanvasHandle;
      return {
        t1Ms: performance.now() - t1Start,
        snapshot: canvas.getGraphPerfSnapshot(),
      };
    },
    { repository, branches }
  );
}

/**
 * Phase T2: programmatic scroll (viewport × 3 per step) driving load-more
 * until totalLoadedCommits === commitTotal (timeoutMs cap; on timeout
 * `completed` is false and the caller reports partial metrics). Frame pacing
 * during the scroll is sampled with a self-scheduling rAF loop.
 */
export async function runT2Phase(
  page: Page,
  timeoutMs: number
): Promise<{
  t2Ms: number;
  completed: boolean;
  intervals: number[];
  frameCount: number;
  snapshot: SnapshotShape;
}> {
  return page.evaluate(
    async ({ timeoutMs }) => {
      const w = window as unknown as Record<string, unknown>;
      const findInDeep = w.__perfFindInDeep as
        | ((root: ParentNode) => Element | null)
        | undefined;
      if (!findInDeep) throw new Error('T1 phase did not run (no shared finder)');
      const canvas = findInDeep(document) as CanvasHandle | null;
      if (!canvas) throw new Error('graph canvas not found');
      const scroller = canvas.shadowRoot?.querySelector('.scroll-container');
      if (!scroller) throw new Error('graph scroller not found');

      // Self-scheduling rAF recorder: measures how fast the page can
      // actually paint while load-more batches stream in.
      const frames: number[] = [];
      let recording = true;
      const tick = (t: number): void => {
        if (!recording) return;
        frames.push(t);
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);

      const step = Math.max(200, scroller.clientHeight * 3);
      const t2Start = performance.now();
      let completed = false;
      while (performance.now() - t2Start < timeoutMs) {
        const snap = canvas.getGraphPerfSnapshot();
        if (snap.commitTotal !== null && snap.totalLoadedCommits >= snap.commitTotal) {
          completed = true;
          break;
        }
        scroller.scrollTop += step;
        await new Promise((r) => setTimeout(r, 8));
      }
      // Let the trailing frames of the last batch land.
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      recording = false;

      const intervals: number[] = [];
      for (let i = 1; i < frames.length; i++) intervals.push(frames[i] - frames[i - 1]);
      return {
        t2Ms: performance.now() - t2Start,
        completed,
        intervals,
        frameCount: frames.length,
        snapshot: canvas.getGraphPerfSnapshot(),
      };
    },
    { timeoutMs }
  );
}

export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

export function summarizeFrameIntervals(intervals: number[]): {
  droppedFrameRate: number;
  p95FrameMs: number;
} {
  if (intervals.length === 0) return { droppedFrameRate: 0, p95FrameMs: 0 };
  const sorted = [...intervals].sort((a, b) => a - b);
  const median = percentile(sorted, 50);
  // A frame counts as dropped when its gap exceeds 1.5× the median pacing —
  // robust against both idle stalls and single slow frames.
  const dropped = intervals.filter((gap) => gap > median * 1.5).length;
  return {
    droppedFrameRate: Math.round((dropped / intervals.length) * 1000) / 1000,
    p95FrameMs: Math.round(percentile(sorted, 95) * 100) / 100,
  };
}

/** JSHeapUsedSize via a CDP session (loosely typed — we only need metrics). */
export async function getHeapBytes(cdp: object): Promise<number> {
  const session = cdp as unknown as {
    send(method: string): Promise<unknown>;
  };
  const result = (await session.send('Performance.getMetrics')) as {
    metrics: Array<{ name: string; value: number }>;
  };
  const metric = result.metrics.find((m) => m.name === 'JSHeapUsedSize');
  return Math.round(metric?.value ?? 0);
}