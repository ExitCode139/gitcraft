/**
 * Shared branch color resolver.
 *
 * The graph needs branch colors for far more lanes than the 16-color core
 * palette (CSS vars `--color-branch-1..16`). This module is the single place
 * that decides how an out-of-range `colorIndex` becomes a color, so the
 * canvas renderer, the minimap, and the SVG/PNG export can never drift apart
 * again (they used to each inline `laneColors[i % laneColors.length]`).
 *
 * Rules (see docs/superpowers/specs/2026-12-08-p1-s3-graph-optimization-design.md):
 * - `colorIndex` within the palette → palette entry verbatim (unchanged behavior).
 * - Beyond the palette → golden-angle hue: `h = (colorIndex * 137.508) % 360`.
 *   If that hue sits < 24° from any core hue — or was already handed to an
 *   earlier generated index — advance by the golden angle until it doesn't
 *   (max 64 attempts; fallback: candidate farthest from core). Indices are
 *   generated in ascending order so results stay order-independent.
 * - Saturation/lightness = median of the parseable core palette colors
 *   (fallback s=65, l=60 when nothing parses).
 * - Deterministic: same (colorIndex, palette contents) → same color, even
 *   across different array instances (theme/scheme switches rebuild the array).
 */

const GOLDEN_ANGLE = 137.508;
const MIN_HUE_DISTANCE = 24;
const MAX_HUE_ATTEMPTS = 64;
const FALLBACK_S = 65;
const FALLBACK_L = 60;

/**
 * Canonical 16-entry lane palette — identical to the renderer's CSS-variable
 * fallbacks (canvas-renderer getThemeFromCSS/DEFAULT_THEME), so the desaturated
 * default theme and the export renderer derive from one source.
 */
export const LANE_COLORS_BASE: string[] = [
  '#4fc3f7', '#81c784', '#ef5350', '#ffb74d',
  '#ce93d8', '#4dd0e1', '#ff8a65', '#aed581',
  '#f48fb1', '#80cbc4', '#9fa8da', '#bcaaa4',
  '#dce775', '#90a4ae', '#ffd54f', '#b39ddb',
];

/**
 * Mix every channel of each `#rrggbb` color toward gray (#808080) by `factor`
 * (clamped to 0..1). S4a lane discipline: keeps hue identity for lane
 * recognition while calming saturation. Unparseable entries pass through
 * unchanged. Pure function.
 */
export function desaturateLanePalette(colors: string[], factor: number): string[] {
  const f = Math.min(1, Math.max(0, factor));
  return colors.map((color) => {
    const m = color.trim().match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
    if (!m) return color;
    const mix = (channel: number) =>
      Math.round(channel + (0x80 - channel) * f)
        .toString(16)
        .padStart(2, '0');
    return `#${mix(parseInt(m[1], 16))}${mix(parseInt(m[2], 16))}${mix(parseInt(m[3], 16))}`;
  });
}

type Hsl = { h: number; s: number; l: number };

/** Parse `#rgb`, `#rrggbb`, or `hsl(h, s%, l%)` into HSL; null when unparseable. */
function parseColor(color: string): Hsl | null {
  const trimmed = color.trim();

  const hex3 = trimmed.match(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/i);
  if (hex3) {
    return hexToHsl(
      parseInt(hex3[1] + hex3[1], 16),
      parseInt(hex3[2] + hex3[2], 16),
      parseInt(hex3[3] + hex3[3], 16),
    );
  }

  const hex6 = trimmed.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  if (hex6) {
    return hexToHsl(
      parseInt(hex6[1], 16),
      parseInt(hex6[2], 16),
      parseInt(hex6[3], 16),
    );
  }

  const hslMatch = trimmed.match(
    /^hsl\(\s*(-?\d+(?:\.\d+)?)(?:deg)?\s*,\s*(-?\d+(?:\.\d+)?)%\s*,\s*(-?\d+(?:\.\d+)?)%\s*\)$/i,
  );
  if (hslMatch) {
    return {
      h: ((parseFloat(hslMatch[1]) % 360) + 360) % 360,
      s: parseFloat(hslMatch[2]),
      l: parseFloat(hslMatch[3]),
    };
  }

  return null;
}

function hexToHsl(r: number, g: number, b: number): Hsl {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;
  const l = (max + min) / 2;

  if (delta === 0) {
    return { h: 0, s: 0, l: l * 100 };
  }

  const s = delta / (1 - Math.abs(2 * l - 1));
  let h: number;
  if (max === rn) {
    h = 60 * (((gn - bn) / delta) % 6);
  } else if (max === gn) {
    h = 60 * ((bn - rn) / delta + 2);
  } else {
    h = 60 * ((rn - gn) / delta + 4);
  }
  if (h < 0) h += 360;

  return { h, s: s * 100, l: l * 100 };
}

function hueDiff(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Per-palette state: generated colors plus the set of hues already handed
 * out. Indices are generated in ascending order (lazily filled up to the
 * requested index), so the result for a given (palette contents, index) is
 * independent of call order — theme/scheme switches rebuild the palette
 * array and still reproduce identical colors.
 */
interface PaletteState {
  stats: PaletteStats;
  usedHues: Set<number>;
  colors: Map<number, string>;
  nextIndex: number;
}

const paletteStates = new WeakMap<string[], PaletteState>();

interface PaletteStats {
  coreHues: number[];
  s: number;
  l: number;
}

function paletteStats(laneColors: string[]): PaletteStats {
  const coreHues: number[] = [];
  const sats: number[] = [];
  const lights: number[] = [];
  for (const color of laneColors) {
    const parsed = parseColor(color);
    if (!parsed) continue;
    coreHues.push(parsed.h);
    sats.push(parsed.s);
    lights.push(parsed.l);
  }
  return {
    coreHues,
    s: sats.length > 0 ? Math.round(median(sats)) : FALLBACK_S,
    l: lights.length > 0 ? Math.round(median(lights)) : FALLBACK_L,
  };
}

/**
 * Pick a hue for `colorIndex`: >= 24 deg from every core hue and not already
 * used by an earlier generated index. Advances by the golden angle; after
 * MAX_HUE_ATTEMPTS falls back to the farthest-from-core unused candidate
 * (dense real-world palettes can make the constraint infeasible everywhere).
 */
function generateHue(colorIndex: number, stats: PaletteStats, usedHues: Set<number>): number {
  let h = ((colorIndex * GOLDEN_ANGLE) % 360 + 360) % 360;
  let bestUnused = -1;
  let bestUnusedDist = -1;
  let bestAny = -1;
  let bestAnyDist = -1;

  for (let attempt = 0; attempt < MAX_HUE_ATTEMPTS; attempt++) {
    const hr = Math.round(h) % 360;
    let minDist = Infinity;
    for (const core of stats.coreHues) {
      const d = hueDiff(h, core);
      if (d < minDist) minDist = d;
    }

    if (minDist >= MIN_HUE_DISTANCE && !usedHues.has(hr)) {
      return hr;
    }
    if (minDist > bestAnyDist) {
      bestAnyDist = minDist;
      bestAny = hr;
    }
    if (!usedHues.has(hr) && minDist > bestUnusedDist) {
      bestUnusedDist = minDist;
      bestUnused = hr;
    }
    h = (h + GOLDEN_ANGLE) % 360;
  }

  return bestUnused !== -1 ? bestUnused : bestAny;
}

function getState(laneColors: string[]): PaletteState {
  let state = paletteStates.get(laneColors);
  if (!state) {
    state = {
      stats: paletteStats(laneColors),
      usedHues: new Set<number>(),
      colors: new Map<number, string>(),
      nextIndex: laneColors.length,
    };
    paletteStates.set(laneColors, state);
  }
  return state;
}

/**
 * Resolve a branch color for `colorIndex` against `laneColors`.
 * Pure function: no DOM access, deterministic for identical inputs.
 */
export function resolveBranchColor(colorIndex: number, laneColors: string[]): string {
  if (colorIndex >= 0 && colorIndex < laneColors.length) {
    return laneColors[colorIndex];
  }

  const state = getState(laneColors);

  // Fill every index between the generation frontier and the request, in
  // ascending order, so results never depend on call order.
  while (state.nextIndex <= colorIndex) {
    const i = state.nextIndex;
    const h = generateHue(i, state.stats, state.usedHues);
    state.usedHues.add(h);
    state.colors.set(i, `hsl(${h}, ${state.stats.s}%, ${state.stats.l}%)`);
    state.nextIndex = i + 1;
  }

  return state.colors.get(colorIndex)!;
}