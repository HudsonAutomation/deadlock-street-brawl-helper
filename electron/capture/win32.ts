/**
 * Win32 game window and GDI capture.
 *
 * BitBlt + GetDIBits is the same screen-reading technique as Deadlock Street Brawl Helper,
 * copyright 2026 Jaxon Lee, MIT License. Device contexts, bitmaps, and the title buffer
 * are created once per size and released on close. Pixel bytes come from the buffer pool.
 */

import { createRequire } from 'node:module'
import type { BufferPool, PooledBuffer } from '../../src/core/bufferPool'
import type { FrameSource, GameTarget } from '../../src/core/captureLoop'

const require = createRequire(import.meta.url)

export interface TestTarget extends GameTarget {
  hwnd: bigint
}

export interface Win32Options {
  pool: BufferPool
  getTest: () => TestTarget | null
  exclude: () => bigint[]
}

interface Native {
  koffi: {
    proto: (definition: string) => unknown
    register: (cb: Function, type: unknown) => unknown
    unregister: (cb: unknown) => void
    pointer: (type: unknown) => unknown
    address: (value: unknown) => bigint
    load: (file: string) => { func: Function }
  }
  user32: User32
  gdi32: Gdi32
  dwm: Dwm
  enumProto: unknown
}

interface User32 {
  EnumWindows: (cb: unknown, param: number) => boolean
  GetWindowTextW: (hwnd: unknown, buf: Buffer, max: number) => number
  IsWindow: (hwnd: unknown) => boolean
  IsWindowVisible: (hwnd: unknown) => boolean
  IsIconic: (hwnd: unknown) => boolean
  GetForegroundWindow: () => unknown
  GetWindowLongPtrW: (hwnd: unknown, index: number) => number | bigint
  GetWindowRect: (hwnd: unknown, rect: Buffer) => boolean
  GetDC: (hwnd: unknown) => unknown
  ReleaseDC: (hwnd: unknown, dc: unknown) => number
}

interface Gdi32 {
  CreateCompatibleDC: (dc: unknown) => unknown
  CreateCompatibleBitmap: (dc: unknown, w: number, h: number) => unknown
  SelectObject: (dc: unknown, obj: unknown) => unknown
  BitBlt: (dst: unknown, x: number, y: number, w: number, h: number, src: unknown, sx: number, sy: number, rop: number) => boolean
  GetDIBits: (dc: unknown, bmp: unknown, start: number, lines: number, bits: Buffer, bmi: Buffer, usage: number) => number
  DeleteObject: (obj: unknown) => boolean
  DeleteDC: (dc: unknown) => boolean
}

interface Dwm {
  DwmGetWindowAttribute: (hwnd: unknown, attr: number, rect: Buffer, size: number) => number
}

interface Slot {
  mem: unknown
  bmp: unknown
  old: unknown
  bmi: Buffer
}

const SRCCOPY = 0x00cc0020
const GWL_STYLE = -16
const WS_CAPTION = 0x00c00000
const DWMWA_EXTENDED_FRAME_BOUNDS = 9
const TITLE = 'Deadlock'

export function createFrameSource(options: Win32Options): { source: FrameSource; available: boolean } {
  if (process.platform !== 'win32') {
    return {
      available: false,
      source: {
        target: () => options.getTest(),
        grab: () => null,
        close() {},
      },
    }
  }
  try {
    const native = loadNative()
    if (!native) {
      return {
        available: false,
        source: {
          target: () => options.getTest(),
          grab: () => null,
          close() {},
        },
      }
    }
    return { available: true, source: new Win32Source(options, native) }
  } catch {
    return {
      available: false,
      source: {
        target: () => options.getTest(),
        grab: () => null,
        close() {},
      },
    }
  }
}

class Win32Source implements FrameSource {
  private readonly titleBuf = Buffer.alloc(512)
  private readonly enumCb: unknown
  private cached: unknown = null
  private cachedAddr: bigint | null = null
  private current: (GameTarget & { hwnd: unknown }) | null = null
  private screenDc: unknown = null
  private readonly slots = new Map<string, Slot>()
  private closed = false
  private found: unknown = null

  constructor(
    private readonly options: Win32Options,
    private readonly native: Native,
  ) {
    this.enumCb = native.koffi.register((hwnd: unknown) => this.onEnum(hwnd), native.koffi.pointer(native.enumProto))
  }

  target(): GameTarget | null {
    if (this.closed) return null
    try {
      const test = this.options.getTest()
      if (test) {
        this.current = { ...test, hwnd: test.hwnd, id: `test:${test.hwnd}`, test: true, foreground: true }
        return this.current
      }
      const found = this.find()
      this.current = found
      return found
    } catch {
      this.current = null
      return null
    }
  }

  grab(x: number, y: number, width: number, height: number): PooledBuffer | null {
    const game = this.current
    if (!game || this.closed || width <= 0 || height <= 0) return null
    try {
      if (game.test || !game.foreground) {
        const localX = Math.round(x - game.x)
        const localY = Math.round(y - game.y)
        if (localX < -2 || localY < -2) return null
        return this.blitWindow(game.hwnd, Math.max(0, localX), Math.max(0, localY), width, height)
      }
      return this.blitScreen(x, y, width, height)
    } catch {
      return null
    }
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    const { user32, gdi32, koffi } = this.native
    try {
      koffi.unregister(this.enumCb)
    } catch {
      /* already gone */
    }
    for (const slot of this.slots.values()) {
      try {
        if (slot.old) gdi32.SelectObject(slot.mem, slot.old)
        if (slot.bmp) gdi32.DeleteObject(slot.bmp)
        if (slot.mem) gdi32.DeleteDC(slot.mem)
      } catch {
        /* the process is leaving */
      }
    }
    this.slots.clear()
    if (this.screenDc) {
      try {
        user32.ReleaseDC(null, this.screenDc)
      } catch {
        /* already released */
      }
      this.screenDc = null
    }
  }

  private onEnum(hwnd: unknown): boolean {
    const { user32, koffi } = this.native
    let addr: bigint
    try {
      addr = koffi.address(hwnd)
    } catch {
      return true
    }
    const skip = this.options.exclude()
    if (skip.includes(addr)) return true
    if (!user32.IsWindowVisible(hwnd)) return true
    const len = user32.GetWindowTextW(hwnd, this.titleBuf, 256)
    if (len <= 0) return true
    const title = this.titleBuf.toString('utf16le', 0, len * 2).replace(/\0/g, '').trim()
    if (title !== TITLE) return true
    this.found = hwnd
    return false
  }

  private find(): (GameTarget & { hwnd: unknown }) | null {
    const { user32, koffi } = this.native
    let hwnd = this.cached
    if (hwnd && (!user32.IsWindow(hwnd) || !user32.IsWindowVisible(hwnd) || user32.IsIconic(hwnd))) hwnd = null
    if (hwnd) {
      const len = user32.GetWindowTextW(hwnd, this.titleBuf, 256)
      const title = len > 0 ? this.titleBuf.toString('utf16le', 0, len * 2).replace(/\0/g, '').trim() : ''
      if (title !== TITLE) hwnd = null
      else if (this.cachedAddr && this.options.exclude().includes(this.cachedAddr)) hwnd = null
    }
    if (!hwnd) {
      this.found = null
      user32.EnumWindows(this.enumCb, 0)
      hwnd = this.found
      this.cached = hwnd
      this.cachedAddr = hwnd ? koffi.address(hwnd) : null
    }
    if (!hwnd || user32.IsIconic(hwnd)) return null
    const bounds = this.bounds(hwnd)
    if (!bounds) return null
    const fg = user32.GetForegroundWindow()
    const foreground = !!fg && koffi.address(fg) === koffi.address(hwnd)
    let borderless: boolean | null = null
    try {
      const style = BigInt(user32.GetWindowLongPtrW(hwnd, GWL_STYLE))
      borderless = (style & BigInt(WS_CAPTION)) !== BigInt(WS_CAPTION)
    } catch {
      borderless = null
    }
    return {
      hwnd,
      id: (this.cachedAddr ?? koffi.address(hwnd)).toString(),
      ...bounds,
      foreground,
      borderless,
      test: false,
    }
  }

  private bounds(hwnd: unknown): { x: number; y: number; width: number; height: number } | null {
    const rect = Buffer.alloc(16)
    const hr = this.native.dwm.DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, rect, 16)
    if (hr !== 0 && !this.native.user32.GetWindowRect(hwnd, rect)) return null
    const left = rect.readInt32LE(0)
    const top = rect.readInt32LE(4)
    const right = rect.readInt32LE(8)
    const bottom = rect.readInt32LE(12)
    const width = right - left
    const height = bottom - top
    if (width < 2 || height < 2) return null
    return { x: left, y: top, width, height }
  }

  private blitScreen(x: number, y: number, width: number, height: number): PooledBuffer | null {
    const dc = this.screen()
    if (!dc) return null
    return this.blit(dc, x, y, width, height)
  }

  private blitWindow(hwnd: unknown, x: number, y: number, width: number, height: number): PooledBuffer | null {
    const dc = this.native.user32.GetDC(hwnd)
    if (!dc) return null
    try {
      return this.blit(dc, x, y, width, height)
    } finally {
      this.native.user32.ReleaseDC(hwnd, dc)
    }
  }

  private blit(src: unknown, x: number, y: number, width: number, height: number): PooledBuffer | null {
    const slot = this.slot(width, height)
    if (!slot) return null
    if (!this.native.gdi32.BitBlt(slot.mem, 0, 0, width, height, src, x, y, SRCCOPY)) return null
    const buffer = this.options.pool.acquire(width, height)
    if (!buffer) return null
    const lines = this.native.gdi32.GetDIBits(slot.mem, slot.bmp, 0, height, buffer.bgra, slot.bmi, 0)
    if (lines !== height) {
      buffer.release()
      return null
    }
    return buffer
  }

  private screen(): unknown {
    if (this.screenDc) return this.screenDc
    this.screenDc = this.native.user32.GetDC(null)
    return this.screenDc
  }

  private slot(width: number, height: number): Slot | null {
    const key = `${width}x${height}`
    const existing = this.slots.get(key)
    if (existing) return existing
    if (this.slots.size >= 4) {
      const oldest = this.slots.keys().next().value
      if (oldest) this.dropSlot(oldest)
    }
    const screen = this.screen()
    if (!screen) return null
    const { gdi32 } = this.native
    const mem = gdi32.CreateCompatibleDC(screen)
    const bmp = gdi32.CreateCompatibleBitmap(screen, width, height)
    if (!mem || !bmp) {
      if (bmp) gdi32.DeleteObject(bmp)
      if (mem) gdi32.DeleteDC(mem)
      return null
    }
    const old = gdi32.SelectObject(mem, bmp)
    const bmi = Buffer.alloc(40)
    bmi.writeUInt32LE(40, 0)
    bmi.writeInt32LE(width, 4)
    bmi.writeInt32LE(-height, 8)
    bmi.writeUInt16LE(1, 12)
    bmi.writeUInt16LE(32, 14)
    const slot = { mem, bmp, old, bmi }
    this.slots.set(key, slot)
    return slot
  }

  private dropSlot(key: string): void {
    const slot = this.slots.get(key)
    this.slots.delete(key)
    if (!slot) return
    try {
      if (slot.old) this.native.gdi32.SelectObject(slot.mem, slot.old)
      this.native.gdi32.DeleteObject(slot.bmp)
      this.native.gdi32.DeleteDC(slot.mem)
    } catch {
      /* size cache only */
    }
  }
}

function loadNative(): Native | null {
  let koffi: Native['koffi']
  try {
    koffi = require('koffi') as Native['koffi']
  } catch {
    return null
  }
  const enumProto = koffi.proto('bool __stdcall DiaEnumProc(void *hwnd, intptr_t lParam)')
  const user = koffi.load('user32.dll')
  const gdi = koffi.load('gdi32.dll')
  const dwmLib = koffi.load('dwmapi.dll')
  const user32: User32 = {
    EnumWindows: user.func('__stdcall', 'EnumWindows', 'bool', [koffi.pointer(enumProto), 'intptr_t']),
    GetWindowTextW: user.func('__stdcall', 'GetWindowTextW', 'int', ['void *', 'void *', 'int']),
    IsWindow: user.func('__stdcall', 'IsWindow', 'bool', ['void *']),
    IsWindowVisible: user.func('__stdcall', 'IsWindowVisible', 'bool', ['void *']),
    IsIconic: user.func('__stdcall', 'IsIconic', 'bool', ['void *']),
    GetForegroundWindow: user.func('__stdcall', 'GetForegroundWindow', 'void *', []),
    GetWindowLongPtrW: user.func('__stdcall', 'GetWindowLongPtrW', 'intptr', ['void *', 'int']),
    GetWindowRect: user.func('__stdcall', 'GetWindowRect', 'bool', ['void *', 'void *']),
    GetDC: user.func('__stdcall', 'GetDC', 'void *', ['void *']),
    ReleaseDC: user.func('__stdcall', 'ReleaseDC', 'int', ['void *', 'void *']),
  }
  const gdi32: Gdi32 = {
    CreateCompatibleDC: gdi.func('__stdcall', 'CreateCompatibleDC', 'void *', ['void *']),
    CreateCompatibleBitmap: gdi.func('__stdcall', 'CreateCompatibleBitmap', 'void *', ['void *', 'int', 'int']),
    SelectObject: gdi.func('__stdcall', 'SelectObject', 'void *', ['void *', 'void *']),
    BitBlt: gdi.func('__stdcall', 'BitBlt', 'bool', ['void *', 'int', 'int', 'int', 'int', 'void *', 'int', 'int', 'uint32']),
    GetDIBits: gdi.func('__stdcall', 'GetDIBits', 'int', ['void *', 'void *', 'uint32', 'uint32', 'void *', 'void *', 'uint32']),
    DeleteObject: gdi.func('__stdcall', 'DeleteObject', 'bool', ['void *']),
    DeleteDC: gdi.func('__stdcall', 'DeleteDC', 'bool', ['void *']),
  }
  const dwm: Dwm = {
    DwmGetWindowAttribute: dwmLib.func('__stdcall', 'DwmGetWindowAttribute', 'long', ['void *', 'uint32', 'void *', 'uint32']),
  }
  return { koffi, user32, gdi32, dwm, enumProto }
}
