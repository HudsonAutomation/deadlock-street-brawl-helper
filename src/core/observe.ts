/** What one grabbed frame says about the draft. Samples sub-rectangles of the BGRA buffer. */

import { rgbAt, type FrameView } from './frame'
import { readChoice, readRound } from './glyphs'
import { cardSquare, scaleBox, REROLL_CAPTION, type Box } from './layout'
import { blueDominant, greenDominant, rerollGlyphIsOne, type Rgba } from './pixels'

export interface SlotObs {
  present: boolean
  empty: boolean
  rare: boolean
  enhanced: boolean
  dim: boolean
  covered: boolean
  fingerprint: string
  name: Box
}

export interface Observation {
  choice: number
  round: number
  black: boolean
  rerolls: number | null
  slots: [SlotObs, SlotObs, SlotObs]
}

const EMPTY_SPREAD = 12

export function observeFrame(frame: FrameView): Observation {
  const slots = [0, 1, 2].map((slot) => readSlot(frame, slot)) as [SlotObs, SlotObs, SlotObs]
  return {
    choice: readChoice(frame),
    round: readRound(frame),
    black: mostlyBlack(frame),
    rerolls: readReroll(frame),
    slots,
  }
}

export function mostlyBlack(frame: FrameView): boolean {
  let seen = 0
  let dark = 0
  const stepX = Math.max(1, Math.floor(frame.width / 32))
  const stepY = Math.max(1, Math.floor(frame.height / 24))
  for (let y = 0; y < frame.height; y += stepY) {
    for (let x = 0; x < frame.width; x += stepX) {
      const [r, g, b] = rgbAt(frame, x, y)
      seen++
      if (r < 8 && g < 8 && b < 8) dark++
    }
  }
  return seen > 0 && dark / seen > 0.98
}

export function regionRgba(frame: FrameView, box: Box): Rgba {
  const x0 = clamp(Math.round(box.x), 0, frame.width - 1)
  const y0 = clamp(Math.round(box.y), 0, frame.height - 1)
  const x1 = clamp(Math.round(box.x + box.w), x0 + 1, frame.width)
  const y1 = clamp(Math.round(box.y + box.h), y0 + 1, frame.height)
  const width = x1 - x0
  const height = y1 - y0
  const data = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = rgbAt(frame, x0 + x, y0 + y)
      const i = (y * width + x) * 4
      data[i] = r
      data[i + 1] = g
      data[i + 2] = b
      data[i + 3] = 255
    }
  }
  return { width, height, data }
}

export function fingerprintDistance(a: string, b: string): number {
  if (a.length !== b.length || a.length === 0) return 99
  let changed = 0
  for (let i = 0; i < a.length; i++) if (a.charCodeAt(i) !== b.charCodeAt(i)) changed++
  return changed
}

export function loadingBox(frameW: number, frameH: number): Box {
  return {
    x: frameW * 0.07,
    y: frameH * 0.37,
    w: frameW * 0.34,
    h: frameH * 0.16,
  }
}

function readSlot(frame: FrameView, slot: number): SlotObs {
  const square = cardSquare(frame.width, frame.height, slot)
  const name = nameBox(square)
  const spread = lumaSpread(frame, inset(square, 0.15))
  const empty = spread < EMPTY_SPREAD
  const ink = lineInk(frame, name)
  return {
    present: !empty,
    empty,
    rare: fraction(frame, above(square), greenDominant) > 0.08,
    enhanced: fraction(frame, below(name), blueDominant) > 0.06,
    dim: ink.dim && !ink.bright,
    covered: ink.covered,
    fingerprint: empty ? 'empty' : fingerprint(frame, name),
    name,
  }
}

function nameBox(square: Box): Box {
  const edge = square.w
  const half = edge * 1.15
  return {
    x: square.x + edge / 2 - half,
    y: square.y + edge * 1.12,
    w: half * 2,
    h: edge * 0.3,
  }
}

function above(square: Box): Box {
  const h = square.h * 0.18
  return { x: square.x, y: square.y - h, w: square.w, h }
}

function below(name: Box): Box {
  return { x: name.x, y: name.y + name.h, w: name.w, h: name.h * 0.7 }
}

function inset(box: Box, margin: number): Box {
  const dx = box.w * margin
  const dy = box.h * margin
  return { x: box.x + dx, y: box.y + dy, w: box.w - dx * 2, h: box.h - dy * 2 }
}

function lumaSpread(frame: FrameView, box: Box): number {
  let n = 0
  let sum = 0
  let sum2 = 0
  const x0 = Math.round(box.x)
  const y0 = Math.round(box.y)
  const x1 = Math.round(box.x + box.w)
  const y1 = Math.round(box.y + box.h)
  for (let y = y0; y < y1; y += 2) {
    for (let x = x0; x < x1; x += 2) {
      const [r, g, b] = rgbAt(frame, x, y)
      const v = (r + g + b) / 3
      n++
      sum += v
      sum2 += v * v
    }
  }
  if (!n) return 0
  const mean = sum / n
  return Math.sqrt(Math.max(0, sum2 / n - mean * mean))
}

function lineInk(frame: FrameView, box: Box): { bright: boolean; dim: boolean; covered: boolean } {
  let bright = 0
  let dim = 0
  let weight = 0
  let mass = 0
  const x0 = Math.max(0, Math.round(box.x))
  const y0 = Math.max(0, Math.round(box.y))
  const x1 = Math.min(frame.width, Math.round(box.x + box.w))
  const y1 = Math.min(frame.height, Math.round(box.y + box.h))
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const [r, g, b] = rgbAt(frame, x, y)
      const hi = Math.max(r, g, b)
      const chroma = hi - Math.min(r, g, b)
      if (chroma >= 60) continue
      if (hi > 170) {
        bright++
        weight++
        mass += x
      } else if (hi > 105) {
        dim++
      }
    }
  }
  const centre = (x0 + x1) / 2
  const off = bright > 0 ? Math.abs(mass / weight - centre) / Math.max(1, (x1 - x0) / 2) : 0
  return { bright: bright >= 40, dim: dim >= 80, covered: bright >= 300 && off >= 0.3 }
}

function fingerprint(frame: FrameView, box: Box): string {
  const cols = 8
  const rows = 4
  let out = ''
  for (let gy = 0; gy < rows; gy++) {
    for (let gx = 0; gx < cols; gx++) {
      const x0 = box.x + (box.w * gx) / cols
      const x1 = box.x + (box.w * (gx + 1)) / cols
      const y0 = box.y + (box.h * gy) / rows
      const y1 = box.y + (box.h * (gy + 1)) / rows
      let n = 0
      let sum = 0
      for (let y = Math.round(y0); y < Math.round(y1); y += 2) {
        for (let x = Math.round(x0); x < Math.round(x1); x += 2) {
          const [r, g, b] = rgbAt(frame, x, y)
          sum += (r + g + b) / 3
          n++
        }
      }
      const level = n ? Math.min(15, Math.round((sum / n) / 16)) : 0
      out += level.toString(16)
    }
  }
  return out
}

function fraction(frame: FrameView, box: Box, pred: (r: number, g: number, b: number) => boolean): number {
  let n = 0
  let hit = 0
  const x0 = Math.round(box.x)
  const y0 = Math.round(box.y)
  const x1 = Math.round(box.x + box.w)
  const y1 = Math.round(box.y + box.h)
  for (let y = y0; y < y1; y += 2) {
    for (let x = x0; x < x1; x += 2) {
      const [r, g, b] = rgbAt(frame, x, y)
      n++
      if (pred(r, g, b)) hit++
    }
  }
  return n ? hit / n : 0
}

function readReroll(frame: FrameView): number | null {
  const box = scaleBox(frame.width, frame.height, REROLL_CAPTION)
  const sample = regionRgba(frame, box)
  if (sample.width < 2 || sample.height < 2) return null
  return rerollGlyphIsOne(sample) ? 1 : 0
}

function clamp(value: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, value))
}
