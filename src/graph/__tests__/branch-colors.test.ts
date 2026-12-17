/**
 * Unit tests for branch-colors: the shared branch color resolver.
 * Covers palette pass-through, golden-angle extension beyond the palette,
 * hue-distance constraint against core colors, and determinism.
 */
import { expect } from '@open-wc/testing';
import { resolveBranchColor, desaturateLanePalette, LANE_COLORS_BASE } from '../branch-colors.ts';

function parseHsl(color: string): { h: number; s: number; l: number } | null {
  const m = color.match(/^hsl\((\d+(?:\.\d+)?),\s*(\d+(?:\.\d+)?)%,\s*(\d+(?:\.\d+)?)%\)$/);
  if (!m) return null;
  return { h: parseFloat(m[1]), s: parseFloat(m[2]), l: parseFloat(m[3]) };
}

/** Parse and fail loudly when the color is not an hsl() string. */
function requireHsl(color: string, label = ''): { h: number; s: number; l: number } {
  const hsl = parseHsl(color);
  if (!hsl) throw new Error(`expected hsl() string${label ? ` (${label})` : ''}, got: ${color}`);
  return hsl;
}

function hueDiff(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

const CORE_HUES = [0, 210, 130, 35, 280, 190, 95, 15, 245, 55, 165, 320, 75, 260, 115, 300];

describe('resolveBranchColor', () => {
  it('returns core palette colors verbatim for indices within range', () => {
    const palette = ['#ff0000', '#00ff00', '#0000ff', 'rgb(1, 2, 3)'];
    expect(resolveBranchColor(0, palette)).to.equal('#ff0000');
    expect(resolveBranchColor(1, palette)).to.equal('#00ff00');
    expect(resolveBranchColor(2, palette)).to.equal('#0000ff');
    expect(resolveBranchColor(3, palette)).to.equal('rgb(1, 2, 3)');
  });

  it('generates hsl() colors beyond the palette end', () => {
    const palette = CORE_HUES.map((h) => `hsl(${h}, 60%, 55%)`);
    const color = resolveBranchColor(16, palette);
    const hsl = requireHsl(color);
    expect(hsl).to.not.equal(null);
  });

  it('generated colors stay >= 24 deg from every core hue (sparse palette)', () => {
    // Sparse core hues 120 deg apart: a >= 24 deg slot always exists.
    const palette = ['hsl(0, 60%, 55%)', 'hsl(120, 60%, 55%)', 'hsl(240, 60%, 55%)'];
    for (let i = 16; i < 40; i++) {
      const hsl = requireHsl(resolveBranchColor(i, palette), `index ${i}`);
      for (const core of [0, 120, 240]) {
        expect(
          hueDiff(hsl.h, core),
          `index ${i} hue ${hsl.h} too close to core ${core}`,
        ).to.be.at.least(24);
      }
    }
  });

  it('never throws or loops forever on a dense real-world palette', () => {
    // The shipped 16-color palette has hues closer than 24 deg apart, so the
    // constraint is infeasible there; the resolver must still terminate and
    // return a parseable color (fallback: farthest-from-core candidate).
    const dense = [
      '#4fc3f7', '#81c784', '#ef5350', '#ffb74d',
      '#ce93d8', '#4dd0e1', '#ff8a65', '#aed581',
      '#f48fb1', '#80cbc4', '#9fa8da', '#bcaaa4',
      '#dce775', '#90a4ae', '#ffd54f', '#b39ddb',
    ];
    for (let i = 16; i < 30; i++) {
      // requireHsl throws on a non-hsl() string; the loop only asserts every
      // generated color parses, so the parsed result is deliberately dropped.
      requireHsl(resolveBranchColor(i, dense), `index ${i}`);
    }
  });

  it('is deterministic across calls and palette array instances', () => {
    const paletteA = CORE_HUES.map((h) => `hsl(${h}, 60%, 55%)`);
    const paletteB = CORE_HUES.map((h) => `hsl(${h}, 60%, 55%)`);
    for (let i = 16; i < 30; i++) {
      expect(resolveBranchColor(i, paletteB), `index ${i} unstable`).to.equal(
        resolveBranchColor(i, paletteA),
      );
    }
    // Same reference, repeated calls: identical.
    for (let i = 16; i < 30; i++) {
      expect(resolveBranchColor(i, paletteA)).to.equal(resolveBranchColor(i, paletteA));
    }
  });

  it('generated colors use median saturation/lightness of core palette', () => {
    // Mixed S/L so the median differs from the naive defaults.
    const palette = [
      'hsl(0, 20%, 30%)',
      'hsl(210, 80%, 70%)',
      'hsl(130, 50%, 40%)',
      'hsl(35, 50%, 40%)',
      'hsl(280, 50%, 40%)',
    ];
    const hsl = requireHsl(resolveBranchColor(16, palette));
    expect(hsl).to.not.equal(null);
    // Median S = 50, median L = 40.
    expect(hsl.s).to.equal(50);
    expect(hsl.l).to.equal(40);
  });

  it('falls back to s=65 l=60 when no core color is parseable', () => {
    const palette = ['not-a-color', 'var(--x)', ''];
    const hsl = requireHsl(resolveBranchColor(16, palette));
    expect(hsl).to.not.equal(null);
    expect(hsl.s).to.equal(65);
    expect(hsl.l).to.equal(60);
  });

  it('skips unparseable palette entries when computing median S/L', () => {
    const palette = ['hsl(0, 30%, 40%)', 'garbage', 'hsl(210, 70%, 60%)', 'hsl(130, 50%, 40%)'];
    const hsl = requireHsl(resolveBranchColor(16, palette));
    expect(hsl).to.not.equal(null);
    // Median of S [30,70,50] = 50, median of L [40,60,40] = 40.
    expect(hsl.s).to.equal(50);
    expect(hsl.l).to.equal(40);
  });

  it('handles #rgb shorthand palette entries', () => {
    const palette = ['#f00', '#0f0', '#00f'];
    // #f00 -> hsl(0,100%,50%), median s=100 l=50.
    const hsl = requireHsl(resolveBranchColor(16, palette));
    expect(hsl).to.not.equal(null);
    expect(hsl.s).to.equal(100);
    expect(hsl.l).to.equal(50);
  });

  it('first eight generated colors (16..23) have pairwise distinct hues', () => {
    // Real dense palette: hue adjustment can land two indices on the same
    // orbit point, so generated hues must be de-duplicated.
    const dense = [
      '#4fc3f7', '#81c784', '#ef5350', '#ffb74d',
      '#ce93d8', '#4dd0e1', '#ff8a65', '#aed581',
      '#f48fb1', '#80cbc4', '#9fa8da', '#bcaaa4',
      '#dce775', '#90a4ae', '#ffd54f', '#b39ddb',
    ];
    const hues: number[] = [];
    for (let i = 16; i < 24; i++) {
      hues.push(requireHsl(resolveBranchColor(i, dense)).h);
    }
    expect(new Set(hues).size, `hues not distinct: ${hues.join(', ')}`).to.equal(8);
  });

  it('generates with fallback s/l for an empty palette', () => {
    const hsl = requireHsl(resolveBranchColor(16, []));
    expect(hsl).to.not.equal(null);
    expect(hsl.s).to.equal(65);
    expect(hsl.l).to.equal(60);
  });

  it('empty-palette generated colors stay distinct across indices', () => {
    const hues: number[] = [];
    for (let i = 16; i < 24; i++) {
      hues.push(requireHsl(resolveBranchColor(i, [])).h);
    }
    expect(new Set(hues).size).to.equal(8);
  });
});

describe('desaturateLanePalette', () => {
  it('mixes each channel toward gray by factor', () => {
    expect(desaturateLanePalette(['#ff0000'], 0)).to.deep.equal(['#ff0000']);
    expect(desaturateLanePalette(['#ff0000'], 1)).to.deep.equal(['#808080']);
    // r: 255 + (128 - 255) * 0.5 = 191.5 -> 192 (0xc0); g/b: 0 + 128 * 0.5 = 64 (0x40)
    expect(desaturateLanePalette(['#ff0000'], 0.5)).to.deep.equal(['#c04040']);
    expect(desaturateLanePalette([], 0.5)).to.deep.equal([]);
  });

  it('clamps factor outside 0..1', () => {
    expect(desaturateLanePalette(['#ff0000'], -1)).to.deep.equal(['#ff0000']);
    expect(desaturateLanePalette(['#ff0000'], 2)).to.deep.equal(['#808080']);
  });

  it('passes unparseable colors through unchanged', () => {
    expect(desaturateLanePalette(['rgb(1, 2, 3)'], 0.5)).to.deep.equal(['rgb(1, 2, 3)']);
  });
});

describe('LANE_COLORS_BASE', () => {
  it('has 16 distinct entries', () => {
    expect(LANE_COLORS_BASE).to.have.length(16);
    expect(new Set(LANE_COLORS_BASE).size).to.equal(16);
  });
});