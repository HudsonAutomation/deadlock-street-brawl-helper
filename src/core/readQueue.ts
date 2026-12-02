/** One OCR crop in flight, plus at most one waiting. A newer crop replaces the waiting one. */

export class ReadError extends Error {
  constructor(readonly code: 'down' | 'timeout' | 'dropped' | 'exit') {
    super(code === 'down' ? 'Name reader not running' : code)
    this.name = 'ReadError'
  }
}

export interface OcrRow {
  id: string
  text: string
  ms: number
}

interface Job {
  id: string
  width: number
  height: number
  rgba: string
  resolve: (row: OcrRow) => void
  reject: (err: Error) => void
  timer: unknown
  timeoutMs?: number
}

export interface ReadQueueOptions {
  write: (line: string) => boolean
  onDrain: (cb: () => void) => void
  setTimer: (fn: () => void, ms: number) => unknown
  clearTimer: (timer: unknown) => void
  timeoutMs?: number
}

const MAX_RGBA = 2_000_000

export class ReadQueue {
  private inflight: Job | null = null
  private queued: Job | null = null
  private drainWait = false
  writes = 0

  constructor(private readonly opts: ReadQueueOptions) {}

  get inFlight(): number {
    return this.inflight ? 1 : 0
  }

  get queuedCount(): number {
    return this.queued ? 1 : 0
  }

  submit(id: string, width: number, height: number, rgba: string, timeoutMs?: number): Promise<OcrRow> {
    if (rgba.length > MAX_RGBA) return Promise.reject(new ReadError('dropped'))
    return new Promise((resolve, reject) => {
      const job: Job = { id, width, height, rgba, resolve, reject, timer: null, timeoutMs }
      if (!this.inflight) {
        this.begin(job)
        return
      }
      if (this.queued) {
        this.opts.clearTimer(this.queued.timer)
        this.queued.reject(new ReadError('dropped'))
      }
      this.queued = job
    })
  }

  settle(row: OcrRow): void {
    const job = this.inflight
    if (!job || job.id !== row.id) return
    this.opts.clearTimer(job.timer)
    this.inflight = null
    this.drainWait = false
    job.resolve(row)
    this.pump()
  }

  failAll(code: 'down' | 'exit'): void {
    const err = new ReadError(code)
    for (const job of [this.inflight, this.queued]) {
      if (!job) continue
      this.opts.clearTimer(job.timer)
      job.reject(err)
    }
    this.inflight = null
    this.queued = null
    this.drainWait = false
  }

  private begin(job: Job): void {
    this.inflight = job
    job.timer = this.opts.setTimer(() => {
      if (this.inflight !== job) return
      this.inflight = null
      job.reject(new ReadError('timeout'))
      if (!this.drainWait) this.pump()
    }, job.timeoutMs ?? this.opts.timeoutMs ?? 3000)
    let accepted = false
    try {
      accepted = this.opts.write(`${job.id} ${job.width} ${job.height} ${job.rgba}\n`)
    } catch {
      this.opts.clearTimer(job.timer)
      this.inflight = null
      job.reject(new ReadError('down'))
      this.pump()
      return
    }
    this.writes++
    if (!accepted) {
      this.drainWait = true
      this.opts.onDrain(() => {
        this.drainWait = false
        if (!this.inflight) this.pump()
      })
    }
  }

  private pump(): void {
    if (this.inflight || this.drainWait) return
    const next = this.queued
    this.queued = null
    if (next) this.begin(next)
  }
}
