/** Fixed pool of BGRA frame buffers. Capture reuses these instead of allocating one per grab. */

export interface PoolStats {
  allocated: number
  bytes: number
  inUse: number
  free: number
  dropped: number
  acquires: number
}

export interface PooledBuffer {
  width: number
  height: number
  /** Owned by the pool. Valid until release. */
  bgra: Buffer
  release(): void
}

export interface PoolOptions {
  maxBuffers?: number
  maxBytes?: number
}

export class BufferPool {
  private readonly free = new Map<string, Buffer[]>()
  private readonly maxBuffers: number
  private readonly maxBytes: number
  private allocated = 0
  private bytes = 0
  private inUse = 0
  private dropped = 0
  private acquires = 0

  constructor(options: PoolOptions = {}) {
    this.maxBuffers = options.maxBuffers ?? 6
    this.maxBytes = options.maxBytes ?? 64 * 1024 * 1024
  }

  stats(): PoolStats {
    let free = 0
    for (const list of this.free.values()) free += list.length
    return {
      allocated: this.allocated,
      bytes: this.bytes,
      inUse: this.inUse,
      free,
      dropped: this.dropped,
      acquires: this.acquires,
    }
  }

  acquire(width: number, height: number): PooledBuffer | null {
    if (width <= 0 || height <= 0) {
      this.dropped++
      return null
    }
    const bytes = width * height * 4
    if (bytes > this.maxBytes || width * height > 9000 * 5000) {
      this.dropped++
      return null
    }
    const key = `${width}x${height}`
    const bucket = this.free.get(key)
    const existing = bucket?.pop()
    if (existing) return this.wrap(width, height, key, existing)
    this.makeRoom(key, bytes)
    if (this.allocated + 1 > this.maxBuffers || this.bytes + bytes > this.maxBytes) {
      this.dropped++
      return null
    }
    const created = Buffer.allocUnsafe(bytes)
    this.allocated++
    this.bytes += bytes
    return this.wrap(width, height, key, created)
  }

  /** Drop idle buffers so a resolution change does not keep every size it has ever seen. */
  discardIdle(): void {
    for (const [key, list] of this.free) {
      this.forget(key, list.length)
    }
  }

  /** Drop idle buffers that are not the size currently on screen. */
  discardExcept(width: number, height: number): void {
    const keep = `${width}x${height}`
    for (const key of [...this.free.keys()]) {
      if (key === keep) continue
      this.forget(key, this.free.get(key)?.length ?? 0)
    }
  }

  private makeRoom(key: string, bytes: number): void {
    if (this.allocated + 1 <= this.maxBuffers && this.bytes + bytes <= this.maxBytes) return
    for (const [other, list] of this.free) {
      if (other === key) continue
      this.forget(other, list.length)
      if (this.allocated + 1 <= this.maxBuffers && this.bytes + bytes <= this.maxBytes) return
    }
  }

  private forget(key: string, count: number): void {
    const list = this.free.get(key)
    if (!list || count <= 0) return
    const dropped = list.splice(0, count)
    const bytes = dropped.reduce((sum, buf) => sum + buf.length, 0)
    this.allocated -= dropped.length
    this.bytes -= bytes
    if (list.length === 0) this.free.delete(key)
  }

  private wrap(width: number, height: number, key: string, bgra: Buffer): PooledBuffer {
    this.inUse++
    this.acquires++
    let released = false
    return {
      width,
      height,
      bgra,
      release: () => {
        if (released) return
        released = true
        this.inUse--
        const list = this.free.get(key) ?? []
        list.push(bgra)
        this.free.set(key, list)
      },
    }
  }
}
