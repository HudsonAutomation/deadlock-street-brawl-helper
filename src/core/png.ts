/** Minimal non-interlaced 8-bit PNG decode, used to test capture against the demo frames. */

import { inflateSync } from 'node:zlib'

export interface DecodedPng {
  width: number
  height: number
  data: Uint8Array
}

export function decodePng(buf: Buffer): DecodedPng {
  if (buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47) throw new Error('png signature')
  let offset = 8
  let width = 0
  let height = 0
  let colorType = 0
  let bitDepth = 0
  let interlace = 0
  const idat: Buffer[] = []
  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset)
    const type = buf.toString('ascii', offset + 4, offset + 8)
    const data = buf.subarray(offset + 8, offset + 8 + length)
    offset += 12 + length
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      bitDepth = data[8] ?? 0
      colorType = data[9] ?? 0
      interlace = data[12] ?? 0
    } else if (type === 'IDAT') {
      idat.push(data)
    } else if (type === 'IEND') break
  }
  if (bitDepth !== 8 || interlace !== 0 || (colorType !== 6 && colorType !== 2)) {
    throw new Error('png format')
  }
  const bpp = colorType === 6 ? 4 : 3
  const stride = width * bpp
  const raw = inflateSync(Buffer.concat(idat))
  const out = new Uint8Array(width * height * 4)
  let source = 0
  let previous = new Uint8Array(stride)
  for (let y = 0; y < height; y++) {
    const filter = raw[source] ?? 0
    source++
    const row = raw.subarray(source, source + stride)
    source += stride
    const current = new Uint8Array(stride)
    for (let i = 0; i < stride; i++) {
      const left = i >= bpp ? current[i - bpp] : 0
      const up = previous[i] ?? 0
      const upLeft = i >= bpp ? previous[i - bpp] ?? 0 : 0
      const value = row[i] ?? 0
      if (filter === 0) current[i] = value
      else if (filter === 1) current[i] = (value + left) & 255
      else if (filter === 2) current[i] = (value + up) & 255
      else if (filter === 3) current[i] = (value + ((left + up) >> 1)) & 255
      else current[i] = (value + paeth(left, up, upLeft)) & 255
    }
    for (let x = 0; x < width; x++) {
      const di = (y * width + x) * 4
      const si = x * bpp
      out[di] = current[si] ?? 0
      out[di + 1] = current[si + 1] ?? 0
      out[di + 2] = current[si + 2] ?? 0
      out[di + 3] = bpp === 4 ? current[si + 3] ?? 255 : 255
    }
    previous = current
  }
  return { width, height, data: out }
}

function paeth(left: number, up: number, upLeft: number): number {
  const estimate = left + up - upLeft
  const dl = Math.abs(estimate - left)
  const du = Math.abs(estimate - up)
  const dlu = Math.abs(estimate - upLeft)
  if (dl <= du && dl <= dlu) return left
  if (du <= dlu) return up
  return upLeft
}

/** Demo frames are RGBA. GDI frames are BGRA, so tests swap once. */
export function rgbaToBgra(rgba: Uint8Array): Uint8Array {
  const out = new Uint8Array(rgba.length)
  for (let i = 0; i < rgba.length; i += 4) {
    out[i] = rgba[i + 2] ?? 0
    out[i + 1] = rgba[i + 1] ?? 0
    out[i + 2] = rgba[i] ?? 0
    out[i + 3] = rgba[i + 3] ?? 255
  }
  return out
}
