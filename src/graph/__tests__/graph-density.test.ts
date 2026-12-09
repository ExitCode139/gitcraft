/**
 * Density persistence (S3a Task 5): the toolbar density tier is stored in
 * localStorage under a dedicated key and must survive reloads. Anything
 * unreadable — missing key, corrupt value, unavailable storage — falls back
 * to 'standard' without throwing, so a bad entry can never brick the graph.
 */
import { expect } from '@open-wc/testing';
import {
  DENSITY_ROW_HEIGHT,
  GRAPH_DENSITY_STORAGE_KEY,
  loadGraphDensity,
  saveGraphDensity,
  type GraphDensity,
} from '../graph-density.ts';

describe('graph-density', () => {
  beforeEach(() => {
    localStorage.removeItem(GRAPH_DENSITY_STORAGE_KEY);
  });

  it('round-trips every tier through save/load', () => {
    for (const tier of ['compact', 'standard', 'rich'] as GraphDensity[]) {
      saveGraphDensity(tier);
      expect(localStorage.getItem(GRAPH_DENSITY_STORAGE_KEY), `stored ${tier}`).to.equal(tier);
      expect(loadGraphDensity(), `round-trip ${tier}`).to.equal(tier);
    }
  });

  it('falls back to standard when the key is missing', () => {
    expect(loadGraphDensity()).to.equal('standard');
  });

  it('falls back to standard on corrupt or unknown values', () => {
    localStorage.setItem(GRAPH_DENSITY_STORAGE_KEY, '{');
    expect(loadGraphDensity(), 'corrupt value').to.equal('standard');

    localStorage.setItem(GRAPH_DENSITY_STORAGE_KEY, 'huge');
    expect(loadGraphDensity(), 'unknown tier').to.equal('standard');

    localStorage.setItem(GRAPH_DENSITY_STORAGE_KEY, '');
    expect(loadGraphDensity(), 'empty value').to.equal('standard');
  });

  it('exposes the pinned base row heights', () => {
    expect(DENSITY_ROW_HEIGHT).to.deep.equal({ compact: 18, standard: 22, rich: 32 });
  });

  it('does not throw when localStorage writes fail', () => {
    const storage = localStorage as unknown as {
      setItem: (key: string, value: string) => void;
    };
    const originalSetItem = storage.setItem;
    storage.setItem = () => {
      throw new Error('QuotaExceededError');
    };
    try {
      expect(() => saveGraphDensity('rich')).to.not.throw();
    } finally {
      storage.setItem = originalSetItem;
    }
  });
});