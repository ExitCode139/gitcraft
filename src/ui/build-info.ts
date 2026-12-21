/**
 * Build marker (build marker project, spec 2026-12-21-build-marker).
 *
 * scripts/generate-build-info.mjs writes build-info.json at prebuild/predev
 * time; vite.config.ts injects it via `define` as a JSON string literal, so
 * no generated source file is ever committed. This module is the single
 * consumer: it validates the injected value and exposes the pure formatters
 * the window title (src/index.ts) and Settings > About render.
 *
 * Contexts without the define (web-test-runner uses esbuild, no define)
 * leave the identifier undeclared; the typeof guard keeps that safe and the
 * fallback applies, which is exactly what the unit pins exercise.
 */

export interface BuildInfo {
  /** Base release version, from package.json (e.g. "0.1.0"). */
  version: string;
  /** Git commit count at generation time (the sub-version's number part). */
  commitCount: number;
  /** Short git SHA at generation time, without the describe-style "g". */
  sha: string;
  /** True when tracked files were modified/staged at generation time. */
  dirty: boolean;
  /** Local ISO timestamp of generation, or null when unknown. */
  builtAt: string | null;
  /** True for dev-mode generation (predev passes --dev). */
  dev: boolean;
}

export const BUILD_INFO_FALLBACK: BuildInfo = {
  version: '0.0.0',
  commitCount: 0,
  sha: '0000000',
  dirty: false,
  builtAt: null,
  dev: false,
};

// Replaced by vite `define` with a JSON string literal at dev/build time.
declare const __GITCRAFT_BUILD__: string | undefined;

function parseInjected(): BuildInfo | null {
  if (typeof __GITCRAFT_BUILD__ === 'undefined') return null;
  try {
    const raw: unknown = JSON.parse(__GITCRAFT_BUILD__);
    if (typeof raw !== 'object' || raw === null) return null;
    const r = raw as Record<string, unknown>;
    if (
      typeof r.version !== 'string' ||
      typeof r.commitCount !== 'number' ||
      typeof r.sha !== 'string' ||
      typeof r.dirty !== 'boolean' ||
      typeof r.dev !== 'boolean' ||
      !(typeof r.builtAt === 'string' || r.builtAt === null)
    ) {
      return null;
    }
    return r as unknown as BuildInfo;
  } catch {
    return null;
  }
}

/** The injected build info, or the neutral fallback when absent/invalid. */
export function getBuildInfo(): BuildInfo {
  return parseInjected() ?? BUILD_INFO_FALLBACK;
}

/** "0.1.0+235.g8f3e2a1", plus ".dirty" when the tree was dirty at build. */
export function composeMarker(info: BuildInfo): string {
  return `${info.version}+${info.commitCount}.g${info.sha}${info.dirty ? '.dirty' : ''}`;
}

/**
 * Display form of the generation stamp: "2026-12-21 04:12:33" (or minute
 * precision with seconds=false). builtAt is stored as a local ISO string,
 * so this is a pure reformat — no timezone math. "unknown" when absent or
 * unparseable.
 */
export function formatBuiltAt(iso: string | null, seconds = true): string {
  if (!iso) return 'unknown';
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::(\d{2}))?/.exec(iso);
  if (!m) return 'unknown';
  return seconds ? `${m[1]} ${m[2]}:${m[3] ?? '00'}` : `${m[1]} ${m[2]}`;
}

/**
 * Window title: "GitCraft 0.1.0+235.g8f3e2a1 · 2026-12-21 04:12", with
 * " (dev)" appended for dev-mode builds. The time part is omitted when the
 * stamp is unknown. Never localized — it is a technical identifier.
 */
export function composeTitle(info: BuildInfo): string {
  const time = info.builtAt ? ` · ${formatBuiltAt(info.builtAt, false)}` : '';
  return `GitCraft ${composeMarker(info)}${time}${info.dev ? ' (dev)' : ''}`;
}