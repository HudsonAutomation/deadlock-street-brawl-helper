import { describe, expect, it } from 'vitest';
import { shouldWarn } from '../memoryWatch';

describe('memory warning', () => {
  it('stays quiet under the threshold and does not repeat inside the cooldown', () => {
    expect(shouldWarn(null, 11, 12, 4, 60_000, 1_000)).toBe(false);
    expect(shouldWarn(null, 12, 12, 4, 60_000, 1_000)).toBe(true);
    expect(shouldWarn({ at: 1_000, gb: 12 }, 13, 12, 4, 60_000, 2_000)).toBe(false);
    expect(shouldWarn({ at: 1_000, gb: 12 }, 16, 12, 4, 60_000, 2_000)).toBe(true);
    expect(shouldWarn({ at: 1_000, gb: 12 }, 12.5, 12, 4, 60_000, 70_000)).toBe(true);
  });
});
