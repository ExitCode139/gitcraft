/**
 * Panel geometry persistence primitives for the P1 layout shell.
 *
 * Every panel dimension/visibility flag that survives a restart goes through
 * these helpers so the localStorage contract lives in exactly one place:
 * out-of-range, NaN, or corrupt stored values must fall back to the default
 * instead of bricking the layout on next launch, and storage access errors
 * (private mode, quota) must never throw.
 */
import { expect } from '@open-wc/testing';
import {
  loadNumber,
  saveNumber,
  loadBoolean,
  saveBoolean,
  loadJson,
  saveJson,
  loadString,
  saveString,
} from '../panel-persistence.ts';

describe('panel-persistence', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  describe('loadNumber', () => {
    it('returns the stored value when finite and in range', () => {
      localStorage.setItem('k', '300');
      expect(loadNumber('k', 280, 200, 520)).to.equal(300);
    });

    it('falls back when the stored value is out of range', () => {
      localStorage.setItem('k', '9999');
      expect(loadNumber('k', 280, 200, 520)).to.equal(280);
      localStorage.setItem('k', '1');
      expect(loadNumber('k', 280, 200, 520)).to.equal(280);
    });

    it('falls back on NaN or non-numeric content', () => {
      localStorage.setItem('k', 'NaN');
      expect(loadNumber('k', 280, 200, 520)).to.equal(280);
      localStorage.setItem('k', 'abc');
      expect(loadNumber('k', 280, 200, 520)).to.equal(280);
      localStorage.setItem('k', '');
      expect(loadNumber('k', 280, 200, 520)).to.equal(280);
    });

    it('falls back when the key is missing', () => {
      expect(loadNumber('missing', 7, 1, 10)).to.equal(7);
    });

    it('accepts the range boundaries', () => {
      localStorage.setItem('lo', '200');
      localStorage.setItem('hi', '520');
      expect(loadNumber('lo', 280, 200, 520)).to.equal(200);
      expect(loadNumber('hi', 280, 200, 520)).to.equal(520);
    });
  });

  describe('saveNumber', () => {
    it('stores the string form so loadNumber round-trips', () => {
      saveNumber('w', 342);
      expect(localStorage.getItem('w')).to.equal('342');
      expect(loadNumber('w', 280, 200, 520)).to.equal(342);
    });
  });

  describe('loadBoolean / saveBoolean', () => {
    it("round-trips true via '1'", () => {
      saveBoolean('v', true);
      expect(localStorage.getItem('v')).to.equal('1');
      expect(loadBoolean('v', false)).to.be.true;
    });

    it("round-trips false via '0'", () => {
      saveBoolean('v', false);
      expect(localStorage.getItem('v')).to.equal('0');
      expect(loadBoolean('v', true)).to.be.false;
    });

    it('falls back on missing or corrupt values', () => {
      expect(loadBoolean('missing', true)).to.be.true;
      expect(loadBoolean('missing', false)).to.be.false;
      localStorage.setItem('v', 'maybe');
      expect(loadBoolean('v', true)).to.be.true;
      expect(loadBoolean('v', false)).to.be.false;
    });
  });

  describe('loadJson / saveJson', () => {
    it('round-trips an object through JSON', () => {
      const value = { '/repo/a': ['branches', 'tags'] };
      saveJson('m', value);
      expect(loadJson('m', {})).to.deep.equal(value);
    });

    it('round-trips an array', () => {
      saveJson('arr', ['x', 'y']);
      expect(loadJson('arr', [])).to.deep.equal(['x', 'y']);
    });

    it('falls back when the key is missing', () => {
      expect(loadJson('missing', { d: 1 })).to.deep.equal({ d: 1 });
    });

    it('falls back on corrupt JSON', () => {
      localStorage.setItem('k', '{');
      expect(loadJson('k', { d: 1 })).to.deep.equal({ d: 1 });
      localStorage.setItem('k', 'not json');
      expect(loadJson('k', ['a'])).to.deep.equal(['a']);
    });

    it('falls back when the parsed value is null or a scalar', () => {
      localStorage.setItem('k', 'null');
      expect(loadJson('k', { d: 1 })).to.deep.equal({ d: 1 });
      localStorage.setItem('k', '42');
      expect(loadJson('k', { d: 1 })).to.deep.equal({ d: 1 });
      localStorage.setItem('k', '"str"');
      expect(loadJson('k', { d: 1 })).to.deep.equal({ d: 1 });
    });

    it('accepts arrays and objects as valid payloads', () => {
      localStorage.setItem('obj', '{"a":1}');
      expect(loadJson('obj', {})).to.deep.equal({ a: 1 });
      localStorage.setItem('arr2', '[1,2]');
      expect(loadJson('arr2', [])).to.deep.equal([1, 2]);
    });
  });

  describe('loadString / saveString', () => {
    it('round-trips a string value', () => {
      saveString('k', 'working-copy');
      expect(localStorage.getItem('k')).to.equal('working-copy');
      expect(loadString('k', 'graph')).to.equal('working-copy');
    });

    it('falls back when the key is missing', () => {
      expect(loadString('missing', 'graph')).to.equal('graph');
    });

    it('tolerates broken storage', () => {
      const original = window.localStorage;
      const broken = {
        getItem(): string | null {
          throw new Error('storage disabled');
        },
        setItem(): void {
          throw new Error('storage disabled');
        },
      };
      Object.defineProperty(window, 'localStorage', {
        configurable: true,
        writable: true,
        value: broken,
      });
      try {
        expect(loadString('k', 'graph')).to.equal('graph');
        expect(() => saveString('k', 'v')).to.not.throw();
      } finally {
        Object.defineProperty(window, 'localStorage', {
          configurable: true,
          writable: true,
          value: original,
        });
      }
    });
  });

  describe('storage failure tolerance', () => {
    /** Swap in a storage-like object whose every access throws. */
    function withBrokenStorage<T>(fn: () => T): T {
      const original = window.localStorage;
      const broken = {
        getItem(): string | null {
          throw new Error('storage disabled');
        },
        setItem(): void {
          throw new Error('storage disabled');
        },
      };
      Object.defineProperty(window, 'localStorage', {
        configurable: true,
        writable: true,
        value: broken,
      });
      try {
        return fn();
      } finally {
        Object.defineProperty(window, 'localStorage', {
          configurable: true,
          writable: true,
          value: original,
        });
      }
    }

    it('loadNumber returns the fallback instead of throwing', () => {
      const result = withBrokenStorage(() => loadNumber('k', 280, 200, 520));
      expect(result).to.equal(280);
    });

    it('loadBoolean returns the fallback instead of throwing', () => {
      const result = withBrokenStorage(() => loadBoolean('k', true));
      expect(result).to.be.true;
    });

    it('saveNumber and saveBoolean never throw', () => {
      expect(() => withBrokenStorage(() => saveNumber('k', 1))).to.not.throw();
      expect(() => withBrokenStorage(() => saveBoolean('k', false))).to.not.throw();
    });

    it('loadJson and saveJson tolerate broken storage', () => {
      expect(withBrokenStorage(() => loadJson('k', { d: 1 }))).to.deep.equal({ d: 1 });
      expect(() => withBrokenStorage(() => saveJson('k', { d: 1 }))).to.not.throw();
    });
  });
});