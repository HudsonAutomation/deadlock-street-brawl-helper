/**
 * A few reusable values, one per key. `get` returns the same value every time for a key, so a hot loop
 * (the screen probe, a few fixed crop sizes) does not allocate. Past `maxSlots` different keys, the least
 * recently used value is handed back from `put` for the caller to free. `clear` drops them all.
 */
export function reusePool<K, V>(maxSlots: number, same: (a: K, b: K) => boolean = Object.is) {
  const slots: { key: K; value: V; bytes: number }[] = [];
  return {
    /** The value stored for `key`, or undefined. Marks it most recently used. */
    get(key: K): V | undefined {
      const i = slots.findIndex((s) => same(s.key, key));
      if (i < 0) return undefined;
      const [s] = slots.splice(i, 1);
      slots.push(s!);
      return s!.value;
    },
    /** Stores `value`. Returns values that fell off the cap, oldest first, so the caller can free them. */
    put(key: K, value: V, bytes: number): V[] {
      const i = slots.findIndex((s) => same(s.key, key));
      if (i >= 0) slots.splice(i, 1);
      slots.push({ key, value, bytes });
      const dropped: V[] = [];
      while (slots.length > maxSlots) dropped.push(slots.shift()!.value);
      return dropped;
    },
    /** Removes one key. */
    delete(key: K): V | undefined {
      const i = slots.findIndex((s) => same(s.key, key));
      if (i < 0) return undefined;
      return slots.splice(i, 1)[0]!.value;
    },
    /** Drops every value and returns them. */
    clear(): V[] {
      const all = slots.map((s) => s.value);
      slots.length = 0;
      return all;
    },
    stats(): { slots: number; bytes: number } {
      return { slots: slots.length, bytes: slots.reduce((n, s) => n + s.bytes, 0) };
    },
  };
}
