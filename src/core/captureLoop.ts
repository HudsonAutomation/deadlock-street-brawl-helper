/**
 * When to probe and when to grab a frame. The loop does not own pixels: the source
 * grabs into a pooled buffer and the loop releases it before the next arm.
 * A slow listener delays the next grab, so frames cannot pile up.
 */

import type { PooledBuffer } from './bufferPool'
import { CHOICE_BOX, SLACK, scaleBox } from './layout'

export const PACE_MS = { draft: 66, slow: 125, idle: 250 } as const
export const PROBE_MS = 500
export const AWAY_MS = 5000

export type Pace = keyof typeof PACE_MS

export interface GameTarget {
  x: number
  y: number
  width: number
  height: number
  foreground: boolean
  borderless?: boolean | null
  test?: boolean
  /** Stable window identity. A move does not change it. */
  id?: string
}

export interface FrameSource {
  target(): GameTarget | null
  grab(x: number, y: number, width: number, height: number): PooledBuffer | null
  close(): void
}

export interface CaptureEvent {
  type: 'away' | 'probe' | 'frame'
  game: GameTarget | null
  image: PooledBuffer | null
}

export interface CaptureLoopOptions {
  source: FrameSource
  probe: boolean
  schedule: (fn: () => void, ms: number) => unknown
  cancel: (handle: unknown) => void
  onEvent: (event: CaptureEvent) => void
}

export class CaptureLoop {
  wanted = false
  pace: Pace = 'idle'
  private started = false
  private generation = 0
  private timer: unknown = null

  constructor(private readonly opts: CaptureLoopOptions) {}

  start(): void {
    if (this.started) return
    this.started = true
    const generation = ++this.generation
    const run = () => {
      if (!this.started || generation !== this.generation) return
      const delay = this.step()
      this.timer = this.opts.schedule(run, delay)
    }
    run()
  }

  stop(): void {
    this.started = false
    this.generation++
    if (this.timer != null) this.opts.cancel(this.timer)
    this.timer = null
    this.opts.source.close()
  }

  /** One grab. Tests call this directly. Returns the delay until the next one. */
  step(): number {
    const game = this.opts.source.target()
    if (!game || game.width < 2 || game.height < 2) {
      this.emit({ type: 'away', game, image: null })
      return AWAY_MS
    }
    if (!this.wanted) {
      if (!this.opts.probe || !game.foreground) {
        this.emit({ type: 'away', game, image: null })
        return game.foreground ? PROBE_MS : AWAY_MS
      }
      const box = scaleBox(game.width, game.height, CHOICE_BOX, SLACK)
      const width = Math.max(1, Math.round(box.w))
      const height = Math.max(1, Math.round(box.h))
      const image = this.opts.source.grab(game.x + Math.round(box.x), game.y + Math.round(box.y), width, height)
      this.emit({ type: 'probe', game, image })
      return PROBE_MS
    }
    const image = this.opts.source.grab(game.x, game.y, Math.round(game.width), Math.round(game.height))
    if (!image) {
      this.emit({ type: 'away', game, image: null })
      return 2000
    }
    this.emit({ type: 'frame', game, image })
    return PACE_MS[this.pace]
  }

  private emit(event: CaptureEvent): void {
    try {
      this.opts.onEvent(event)
    } finally {
      event.image?.release()
    }
  }
}
