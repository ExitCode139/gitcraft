/**
 * Graph display density tiers (S3a).
 *
 * The user picks a density in the graph toolbar; it drives the base row
 * height (before zoom) and which right-hand columns the canvas renderer
 * draws (see `CanvasRenderer`'s column derivation). The choice is persisted
 * in localStorage so it survives reloads.
 */

export type GraphDensity = 'compact' | 'standard' | 'rich';

/**
 * Base row height in pixels per density tier, before zoom scaling. Pinned
 * by the S3a design: compact 18 / standard 22 / rich 32.
 */
export const DENSITY_ROW_HEIGHT: Record<GraphDensity, number> = {
  compact: 18,
  standard: 22,
  rich: 32,
};

export const GRAPH_DENSITY_STORAGE_KEY = 'gitcraft-graph-density';

const VALID_DENSITIES: readonly string[] = ['compact', 'standard', 'rich'];

/**
 * Load the persisted density. Missing key, unreadable storage or an unknown
 * value all fall back to 'standard' — a corrupt entry can never brick the
 * graph view.
 */
export function loadGraphDensity(): GraphDensity {
  try {
    const raw = localStorage.getItem(GRAPH_DENSITY_STORAGE_KEY);
    if (raw !== null && VALID_DENSITIES.includes(raw)) {
      return raw as GraphDensity;
    }
  } catch {
    // localStorage unavailable (private mode, sandboxed webview) — fall back
  }
  return 'standard';
}

/**
 * Persist the density. Never throws: a full or unavailable storage backend
 * degrades to "applies for this session only".
 */
export function saveGraphDensity(density: GraphDensity): void {
  try {
    localStorage.setItem(GRAPH_DENSITY_STORAGE_KEY, density);
  } catch {
    // Storage full or unavailable — the in-memory value still applies
  }
}