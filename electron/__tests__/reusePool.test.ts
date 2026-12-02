import { describe, expect, it } from 'vitest';
import { reusePool } from '../reusePool';

describe('reusePool', () => {
  it('returns the same buffer for a size, and stays flat across thousands of takes', () => {
    const pool = reusePool<number, Buffer>(4);
    const take = (bytes: number) => {
      const hit = pool.get(bytes);
      if (hit) return hit;
      const buf = Buffer.allocUnsafe(bytes);
      pool.put(bytes, buf, bytes);
      return buf;
    };
    const a = take(800_000);
    const b = take(2_048);
    for (let i = 0; i < 5_000; i++) {
      expect(take(800_000)).toBe(a);
      expect(take(2_048)).toBe(b);
    }
    expect(pool.stats()).toEqual({ slots: 2, bytes: 802_048 });
  });

  it('drops the least recently used value past the cap', () => {
    const pool = reusePool<number, string>(2);
    const freed: string[] = [];
    const put = (key: number, value: string) => {
      for (const old of pool.put(key, value, key)) freed.push(old);
    };
    put(10, 'a');
    put(20, 'b');
    expect(pool.get(10)).toBe('a');
    put(30, 'c');
    expect(freed).toEqual(['b']);
    expect(pool.stats()).toEqual({ slots: 2, bytes: 40 });
    expect(pool.get(20)).toBeUndefined();
    expect(pool.get(10)).toBe('a');
    expect(pool.clear()).toEqual(['c', 'a']);
    expect(pool.stats()).toEqual({ slots: 0, bytes: 0 });
  });
});
