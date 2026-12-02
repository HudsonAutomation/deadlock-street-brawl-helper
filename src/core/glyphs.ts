/**
 * Choice and round digits. The glyph is thresholded, cropped to its ink, and resampled
 * onto an 8 by 12 occupancy grid. Templates were measured from the demo frames, not copied
 * from another recogniser. Round 4 and round 5 have no photographed sample here.
 */

import { CHOICE_BOX, ROUND_BOX, SLACK } from './layout'
import { rgbAt, scaledRect, type FrameView, type PixelRect } from './frame'

type Ink = (r: number, g: number, b: number) => boolean

const CHOICE: Record<number, string[]> = {
  1: rows([
    '00039790',
    '97779770',
    '93339770',
    '00009770',
    '00009770',
    '00009770',
    '00009770',
    '00009770',
    '00009770',
    '00009770',
    '00009770',
    '00009777',
  ]),
  2: rows([
    '79975200',
    '79999970',
    '00027950',
    '00005950',
    '00005950',
    '00007950',
    '00079700',
    '00299000',
    '02992000',
    '29920000',
    '99755592',
    '99999995',
  ]),
  3: rows([
    '99999550',
    '00059550',
    '00000550',
    '00000990',
    '00059500',
    '00059500',
    '00005999',
    '00000555',
    '00000555',
    '95505995',
    '05559500',
    '00055000',
  ]),
}

const ROUND: Record<number, string[]> = {
  1: rows([
    '00799000',
    '77779000',
    '77779000',
    '70079000',
    '00079000',
    '00079000',
    '00079000',
    '00079000',
    '00079000',
    '00779700',
    '77779777',
    '97779777',
  ]),
  2: rows([
    '09999900',
    '90000990',
    '00000000',
    '00000990',
    '00009900',
    '00000000',
    '00090000',
    '00900000',
    '00000000',
    '99999990',
    '99999990',
    '00000000',
  ]),
  3: rows([
    '09999900',
    '09909990',
    '00000000',
    '00000990',
    '00099900',
    '00000000',
    '00999900',
    '00000990',
    '00000000',
    '99000990',
    '99999990',
    '00000000',
  ]),
}

const magenta = (r: number, g: number, b: number) => r > 140 && b > 140 && g < 130
const light = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b > 165

function rows(lines: string[]): string[] {
  return lines
}

export function readChoice(frame: FrameView): number {
  const rect = scaledRect(frame.width, frame.height, CHOICE_BOX, SLACK)
  return readDigit(frame, rect, magenta, CHOICE)
}

/** The probe grabs only the choice box, so the glyph fills that buffer. */
export function readChoiceCrop(frame: FrameView): number {
  return readDigit(frame, { x0: 0, y0: 0, x1: frame.width, y1: frame.height }, magenta, CHOICE)
}

export function readRound(frame: FrameView): number {
  const rect = scaledRect(frame.width, frame.height, ROUND_BOX, SLACK)
  return readDigit(frame, rect, light, ROUND)
}

/** A grab that is already just the round-digit box. */
export function readRoundCrop(frame: FrameView): number {
  return readDigit(frame, { x0: 0, y0: 0, x1: frame.width, y1: frame.height }, light, ROUND)
}

export function occupancy(frame: FrameView, rect: PixelRect, ink: Ink, ignoreSpeck: boolean): string[] | null {
  const cols = rect.x1 - rect.x0
  const rowCount = rect.y1 - rect.y0
  if (cols < 2 || rowCount < 2) return null
  const columnCount = new Array<number>(cols).fill(0)
  const points: [number, number][] = []
  for (let y = 0; y < rowCount; y++) {
    for (let x = 0; x < cols; x++) {
      const [r, g, b] = rgbAt(frame, rect.x0 + x, rect.y0 + y)
      if (!ink(r, g, b)) continue
      columnCount[x]++
      points.push([x, y])
    }
  }
  let used = ignoreSpeck ? points.filter(([x]) => (columnCount[x] ?? 0) > 1) : points
  if (used.length < 8) return null
  let minX = cols
  let maxX = 0
  let minY = rowCount
  let maxY = 0
  for (const [x, y] of used) {
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }
  const tall = maxY - minY + 1
  const wide = maxX - minX + 1
  if (wide > tall * 2.2) {
    let started = false
    let end = maxX
    for (let x = minX; x <= maxX; x++) {
      const count = columnCount[x] ?? 0
      const on = count > (ignoreSpeck ? 1 : 0)
      if (on) started = true
      else if (started) {
        end = x - 1
        break
      }
    }
    used = used.filter(([x]) => x >= minX && x <= end)
    if (used.length < 8) return null
    minX = cols
    maxX = 0
    minY = rowCount
    maxY = 0
    for (const [x, y] of used) {
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
  }
  const gw = 8
  const gh = 12
  const bw = maxX - minX + 1
  const bh = maxY - minY + 1
  const cells = Array.from({ length: gh }, () => new Array<number>(gw).fill(0))
  for (const [x, y] of used) {
    const cx = Math.min(gw - 1, Math.floor(((x - minX) * gw) / bw))
    const cy = Math.min(gh - 1, Math.floor(((y - minY) * gh) / bh))
    cells[cy][cx]++
  }
  const area = Math.max(1, (bw / gw) * (bh / gh))
  return cells.map((line) => line.map((count) => String(Math.min(9, Math.round((9 * count) / area)))).join(''))
}

function readDigit(frame: FrameView, rect: PixelRect, ink: Ink, templates: Record<number, string[]>): number {
  const first = matchGrid(occupancy(frame, rect, ink, false), templates)
  if (first) return first
  return matchGrid(occupancy(frame, rect, ink, true), templates)
}

export function matchGrid(grid: string[] | null, templates: Record<number, string[]>): number {
  if (!grid || grid.length !== 12) return 0
  let bestN = 0
  let best = Infinity
  let second = Infinity
  for (const [key, template] of Object.entries(templates)) {
    const err = mse(grid, template)
    if (err < best) {
      second = best
      best = err
      bestN = Number(key)
    } else if (err < second) second = err
  }
  if (best > 1400) return 0
  if (second < Infinity && second - best < 80) return 0
  return bestN
}

function mse(grid: string[], template: string[]): number {
  let sum = 0
  for (let y = 0; y < 12; y++) {
    const a = grid[y] ?? ''
    const b = template[y] ?? ''
    for (let x = 0; x < 8; x++) {
      const delta = Number(a[x] ?? 0) - Number(b[x] ?? 0)
      sum += delta * delta
    }
  }
  return sum
}
