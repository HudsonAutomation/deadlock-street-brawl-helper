import { describe, expect, it } from 'vitest';
import { captureCacheStats, grabScreenRegion, isGameWindowTitle, releaseCaptureResources } from '../gameWindow';

describe('isGameWindowTitle', () => {
  it('matches the game window exactly, not the app control window', () => {
    expect(isGameWindowTitle('Deadlock', 'Deadlock')).toBe(true);
    expect(isGameWindowTitle('Deadlock Street Brawl Helper', 'Deadlock')).toBe(false);
    expect(isGameWindowTitle(' deadlock ', 'Deadlock')).toBe(true);
  });
});

describe('grabScreenRegion', () => {
  it('releases cached screen buffers', () => {
    if (process.platform !== 'win32') expect(grabScreenRegion(0, 0, 8, 8)).toBeNull();
    else grabScreenRegion(0, 0, 8, 8);
    releaseCaptureResources();
    expect(captureCacheStats()).toEqual({ slots: 0, bytes: 0 });
  });
});
