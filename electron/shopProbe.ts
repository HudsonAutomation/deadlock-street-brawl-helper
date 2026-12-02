// The cheap "is the item draft screen up" check main.ts runs instead of capturing the game window: read only the
// "CHOICE n OF 3" glyph's few hundred pixels off the screen and hand them to the recogniser. Pure apart from the
// injected `grab`, so it is testable without Windows.
import {
  isShopScreen,
  loadingNameRect,
  looksLikeLoadingName,
  readRoundDigit,
  roundProbeRect,
  shopProbeRect,
} from '../src/brawl/recognise';
import type { Rect } from './gameWindow';
import { reusePool } from './reusePool';

/** Reads a screen rectangle (physical px) as BGRA bytes, or null if it cannot. */
export type GrabRegion = (x: number, y: number, width: number, height: number) => Uint8Array | null;

// One RGBA scratch per crop size. The probes run every tick and finish with the pixels before the next grab, so the
// same array is painted again instead of allocating a fresh one each time. The loading-name hit is the exception: that
// buffer is handed to another process, so it gets its own copy.
const rgbaScratch = reusePool<number, Uint8ClampedArray>(4);

function scratchRgba(byteLength: number): Uint8ClampedArray {
  const hit = rgbaScratch.get(byteLength);
  if (hit) return hit;
  const data = new Uint8ClampedArray(byteLength);
  rgbaScratch.put(byteLength, data, byteLength);
  return data;
}

/** BGRA (GDI) to RGBA in `into`, which must be at least `n` bytes. */
function paintRgba(bgra: Uint8Array, into: Uint8ClampedArray, n: number) {
  for (let i = 0; i < n; i += 4) {
    into[i] = bgra[i + 2]!;
    into[i + 1] = bgra[i + 1]!;
    into[i + 2] = bgra[i]!;
    into[i + 3] = 255;
  }
}

/** How many RGBA scratch buffers the probes are holding. Stays flat while the game window keeps its size. */
export function probeBufferStats(): { slots: number; bytes: number } {
  return rgbaScratch.stats();
}

/** Drops the scratch buffers. The next probe allocates them again. */
export function releaseProbeBuffers(): void {
  rgbaScratch.clear();
}

export function probeShopScreen(game: Rect, grab: GrabRegion): boolean {
  const r = shopProbeRect(game.width, game.height);
  if (r.width <= 0 || r.height <= 0) return false;
  const bgra = grab(game.x + r.x, game.y + r.y, r.width, r.height);
  const n = r.width * r.height * 4;
  if (!bgra || bgra.length < n) return false;
  const data = scratchRgba(n);
  paintRgba(bgra, data, n);
  return isShopScreen({
    width: r.width,
    height: r.height,
    data,
    channels: 4,
    origin: { x: r.x, y: r.y, fullWidth: game.width, fullHeight: game.height },
  });
}

/** True when the probe region of the game window reads as solid black: what a capture of an exclusive fullscreen game
 *  returns. A black loading screen does the same for a moment, so the caller waits before it says anything. */
export function probeIsBlack(game: Rect, grab: GrabRegion): boolean {
  const r = shopProbeRect(game.width, game.height);
  if (r.width <= 0 || r.height <= 0) return false;
  const bgra = grab(game.x + r.x, game.y + r.y, r.width, r.height);
  if (!bgra || bgra.length < r.width * r.height * 4) return false;
  for (let i = 0; i < r.width * r.height * 4; i += 4)
    if (bgra[i]! > 8 || bgra[i + 1]! > 8 || bgra[i + 2]! > 8) return false;
  return true;
}

/** The loading screen's hero name box as RGBA bytes when the screen shows it, else null. Reads one small box. */
export function probeLoadingName(
  game: Rect,
  grab: GrabRegion,
): { width: number; height: number; buffer: ArrayBuffer } | null {
  const r = loadingNameRect(game.width, game.height);
  if (r.width <= 0 || r.height <= 0) return null;
  const bgra = grab(game.x + r.x, game.y + r.y, r.width, r.height);
  const n = r.width * r.height * 4;
  if (!bgra || bgra.length < n) return null;
  const scratch = scratchRgba(n);
  paintRgba(bgra, scratch, n);
  if (!looksLikeLoadingName({ width: r.width, height: r.height, data: scratch, channels: 4 })) return null;
  // The page keeps this buffer (it goes out over IPC). Copy it off the scratch, which the next tick overwrites.
  const data = new Uint8ClampedArray(scratch);
  return { width: r.width, height: r.height, buffer: data.buffer };
}

/** The round number the ROUND label shows (the round banner at a round's start), 0 when it does not read. One small
 *  region of the screen, the same kind of grab as `probeShopScreen`. */
export function probeRound(game: Rect, grab: GrabRegion): number {
  const r = roundProbeRect(game.width, game.height);
  if (r.width <= 0 || r.height <= 0) return 0;
  const bgra = grab(game.x + r.x, game.y + r.y, r.width, r.height);
  const n = r.width * r.height * 4;
  if (!bgra || bgra.length < n) return 0;
  const data = scratchRgba(n);
  paintRgba(bgra, data, n);
  return readRoundDigit({
    width: r.width,
    height: r.height,
    data,
    channels: 4,
    origin: { x: r.x, y: r.y, fullWidth: game.width, fullHeight: game.height },
  });
}
