/**
 * Build-info module pins (build marker, spec 2026-12-21-build-marker).
 *
 * Under web-test-runner there is no vite `define`, so `__GITCRAFT_BUILD__`
 * is undeclared and getBuildInfo() must fall back — this suite runs in
 * exactly that degraded context and pins the fallback plus the pure
 * formatters the title and Settings>About consume.
 */
import { expect } from '@open-wc/testing';

import {
  BUILD_INFO_FALLBACK,
  composeMarker,
  composeTitle,
  formatBuiltAt,
  getBuildInfo,
} from '../build-info.ts';

describe('build-info', () => {
  it('falls back when no build info was injected', () => {
    // web-test-runner has no vite define: the bare reference is undeclared
    // and the module must degrade instead of throwing.
    expect(getBuildInfo()).to.equal(BUILD_INFO_FALLBACK);
    expect(BUILD_INFO_FALLBACK).to.deep.equal({
      version: '0.0.0',
      commitCount: 0,
      sha: '0000000',
      dirty: false,
      builtAt: null,
      dev: false,
    });
  });

  it('composeMarker renders version+sub-version and the dirty flag', () => {
    expect(
      composeMarker({ ...BUILD_INFO_FALLBACK, version: '0.1.0', commitCount: 235, sha: '8f3e2a1' })
    ).to.equal('0.1.0+235.g8f3e2a1');
    expect(
      composeMarker({
        ...BUILD_INFO_FALLBACK,
        version: '0.1.0',
        commitCount: 235,
        sha: '8f3e2a1',
        dirty: true,
      })
    ).to.equal('0.1.0+235.g8f3e2a1.dirty');
  });

  it('formatBuiltAt reformats the local ISO stamp for display', () => {
    expect(formatBuiltAt('2026-12-21T04:12:33+08:00')).to.equal('2026-12-21 04:12:33');
    expect(formatBuiltAt('2026-12-21T04:12:33+08:00', false)).to.equal('2026-12-21 04:12');
    expect(formatBuiltAt(null)).to.equal('unknown');
    expect(formatBuiltAt('nonsense')).to.equal('unknown');
  });

  it('composeTitle assembles the window title', () => {
    const base = {
      ...BUILD_INFO_FALLBACK,
      version: '0.1.0',
      commitCount: 235,
      sha: '8f3e2a1',
      builtAt: '2026-12-21T04:12:33+08:00',
    };
    expect(composeTitle(base)).to.equal('GitCraft 0.1.0+235.g8f3e2a1 · 2026-12-21 04:12');
    expect(composeTitle({ ...base, dev: true })).to.equal(
      'GitCraft 0.1.0+235.g8f3e2a1 · 2026-12-21 04:12 (dev)'
    );
    // No timestamp (fallback) -> no time part at all.
    expect(composeTitle(BUILD_INFO_FALLBACK)).to.equal('GitCraft 0.0.0+0.g0000000');
  });
});