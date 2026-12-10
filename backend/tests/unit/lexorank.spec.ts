import { between, head, tail, rebalance, needsRebalance, MAX_KEY_LENGTH } from '../../src/common/lexorank/lexorank';

describe('lexorank', () => {
  it('produces a key between -inf and +inf', () => {
    expect(between(null, null)).toBe('i');
  });

  it('inserts between two keys', () => {
    const k = between('a', 'c');
    expect(k > 'a' && k < 'c').toBe(true);
  });

  it('inserts between adjacent single characters', () => {
    const k = between('a', 'b');
    expect(k > 'a' && k < 'b').toBe(true);
  });

  it('inserts between a key and its extension', () => {
    const k = between('a', 'ab');
    expect(k > 'a' && k < 'ab').toBe(true);
  });

  it('head and tail stay ordered', () => {
    const first = head('i');
    const last = tail('i');
    expect(first < 'i').toBe(true);
    expect(last > 'i').toBe(true);
  });

  it('never generates keys ending in 0', () => {
    let prev: string | null = null;
    for (let i = 0; i < 200; i++) {
      const k = between(prev, null);
      expect(k.endsWith('0')).toBe(false);
      expect(prev === null || k > prev).toBe(true);
      prev = k;
    }
  });

  it('supports many inserts at the same spot (keys grow, order preserved)', () => {
    const keys = ['a', 'b'];
    for (let i = 0; i < 100; i++) {
      keys.splice(1, 0, between(keys[0], keys[1]));
    }
    const sorted = [...keys].sort();
    expect(keys).toEqual(sorted);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('flags keys that need rebalancing', () => {
    expect(needsRebalance('a'.repeat(MAX_KEY_LENGTH))).toBe(false);
    expect(needsRebalance('a'.repeat(MAX_KEY_LENGTH + 1))).toBe(true);
  });

  it('rebalance yields strictly increasing, short keys', () => {
    for (const n of [1, 2, 10, 100, 1000]) {
      const keys = rebalance(n);
      expect(keys).toHaveLength(n);
      for (let i = 1; i < keys.length; i++) expect(keys[i] > keys[i - 1]).toBe(true);
      for (const k of keys) {
        expect(k.endsWith('0')).toBe(false);
        expect(k.length).toBeLessThanOrEqual(4);
      }
      // keys can still be inserted between after rebalancing
      if (n >= 2) {
        const mid = between(keys[0], keys[1]);
        expect(mid > keys[0] && mid < keys[1]).toBe(true);
      }
    }
  });

  it('rejects inverted bounds', () => {
    expect(() => between('b', 'a')).toThrow();
  });
});
