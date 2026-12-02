/** Crop preparation before the name reader. One small image, not the whole frame. */

import type { Rgba } from './pixels'
import { cream } from './pixels'

export interface Prepared {
  width: number
  height: number
  data: Uint8Array
}

const PAD = 20
const NAME_FLOOR = 170
const DIM_FLOOR = 105

export function prepareName(image: Rgba, dimOk: boolean): Prepared | null {
  const bright = bounds(image, (r, g, b) => neutralInk(r, g, b, NAME_FLOOR))
  const dim = bounds(image, (r, g, b) => neutralInk(r, g, b, DIM_FLOOR))
  const useDim = dimOk && (bright == null || bright.count < 40) && dim != null && dim.count >= 40
  const box = useDim ? dim : bright
  if (!box) return null
  return paint(image, box, (r, g, b) => neutralInk(r, g, b, useDim ? DIM_FLOOR : NAME_FLOOR), 90)
}

/** Loading-screen name: cream letters become dark on white, then about 60 px tall. */
export function prepareHero(image: Rgba): Prepared | null {
  const box = bounds(image, cream)
  if (!box || box.count < 20) return null
  return paint(image, box, cream, 60)
}

function neutralInk(r: number, g: number, b: number, floor: number): boolean {
  const hi = Math.max(r, g, b)
  return hi > floor && hi - Math.min(r, g, b) < 60
}

interface InkBox {
  x0: number
  y0: number
  x1: number
  y1: number
  count: number
}

function bounds(image: Rgba, ink: (r: number, g: number, b: number) => boolean): InkBox | null {
  let x0 = image.width
  let y0 = image.height
  let x1 = -1
  let y1 = -1
  let count = 0
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const i = (y * image.width + x) * 4
      if (!ink(image.data[i] ?? 0, image.data[i + 1] ?? 0, image.data[i + 2] ?? 0)) continue
      count++
      if (x < x0) x0 = x
      if (y < y0) y0 = y
      if (x > x1) x1 = x
      if (y > y1) y1 = y
    }
  }
  if (count < 8 || x1 < x0) return null
  return { x0, y0, x1, y1, count }
}

function paint(
  image: Rgba,
  box: InkBox,
  ink: (r: number, g: number, b: number) => boolean,
  minText: number,
): Prepared {
  const tw = box.x1 - box.x0 + 1
  const th = box.y1 - box.y0 + 1
  const scale = Math.max(1, Math.ceil(minText / th))
  const width = tw * scale + PAD * 2
  const height = th * scale + PAD * 2
  const data = new Uint8Array(width * height * 4)
  data.fill(255)
  for (let y = 0; y < th; y++) {
    for (let x = 0; x < tw; x++) {
      const si = ((box.y0 + y) * image.width + box.x0 + x) * 4
      if (!ink(image.data[si] ?? 0, image.data[si + 1] ?? 0, image.data[si + 2] ?? 0)) continue
      for (let dy = 0; dy < scale; dy++) {
        for (let dx = 0; dx < scale; dx++) {
          const di = ((PAD + y * scale + dy) * width + PAD + x * scale + dx) * 4
          data[di] = 0
          data[di + 1] = 0
          data[di + 2] = 0
          data[di + 3] = 255
        }
      }
    }
  }
  return { width, height, data }
}
