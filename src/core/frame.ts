/** A grabbed frame in top-down BGRA. Callers sample it in place and do not copy the whole buffer. */

import type { Box } from './layout'

export interface FrameView {
  width: number
  height: number
  bgra: Uint8Array
}

export interface PixelRect {
  x0: number
  y0: number
  x1: number
  y1: number
}

export function rgbAt(frame: FrameView, x: number, y: number): [number, number, number] {
  if (x < 0 || y < 0 || x >= frame.width || y >= frame.height) return [0, 0, 0]
  const i = (y * frame.width + x) * 4
  return [frame.bgra[i + 2] ?? 0, frame.bgra[i + 1] ?? 0, frame.bgra[i] ?? 0]
}

/** Reference-frame box scaled onto this frame, edges rounded to pixels. */
export function scaledRect(frameW: number, frameH: number, box: Box, slack = 0): PixelRect {
  const x0 = Math.round(((box.x - slack) * frameW) / 2560)
  const y0 = Math.round(((box.y - slack) * frameH) / 1440)
  const x1 = Math.round(((box.x + box.w + slack) * frameW) / 2560)
  const y1 = Math.round(((box.y + box.h + slack) * frameH) / 1440)
  const left = clamp(x0, 0, Math.max(0, frameW - 1))
  const top = clamp(y0, 0, Math.max(0, frameH - 1))
  const right = clamp(Math.max(left + 1, x1), left + 1, frameW)
  const bottom = clamp(Math.max(top + 1, y1), top + 1, frameH)
  return { x0: left, y0: top, x1: right, y1: bottom }
}

function clamp(value: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, value))
}
