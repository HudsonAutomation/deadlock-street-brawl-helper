import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BufferPool } from './bufferPool'
import { AWAY_MS, CaptureLoop, PACE_MS, PROBE_MS, type FrameSource, type GameTarget } from './captureLoop'
import { freshDrive, stepDraft, type DriveInput } from './draftDrive'
import { buildScene, emptyScene, presentOverlay } from './overlayScene'
import { decodePng, rgbaToBgra } from './png'
import { prepareName } from './prepare'
import { ReadError, ReadQueue } from './readQueue'
import type { Advice, AdviseInput } from './score'
import type { FrameView } from './frame'
import { readChoice, readRound } from './glyphs'
import { observeFrame } from './observe'

function sourceFor(pool: BufferPool, game: GameTarget | null): FrameSource & { grabs: { w: number; h: number }[]; closed: boolean } {
  const api = {
    grabs: [] as { w: number; h: number }[],
    closed: false,
    target: () => game,
    grab(_x: number, _y: number, width: number, height: number) {
      api.grabs.push({ w: width, h: height })
      return pool.acquire(width, height)
    },
    close() {
      api.closed = true
    },
  }
  return api
}

describe('buffer pool', () => {
  it('reuses a buffer and stays capped when the size changes', () => {
    const pool = new BufferPool({ maxBuffers: 2, maxBytes: 64 * 1024 })
    const first = pool.acquire(20, 10)
    expect(first).not.toBeNull()
    const same = first!.bgra
    first!.release()
    const again = pool.acquire(20, 10)
    expect(again!.bgra).toBe(same)
    again!.release()
    pool.discardExcept(8, 8)
    expect(pool.stats().bytes).toBe(0)
    expect(pool.stats().inUse).toBe(0)
    expect(pool.acquire(8, 8)).not.toBeNull()
    expect(pool.acquire(8, 8)).not.toBeNull()
    expect(pool.acquire(9, 9)).toBeNull()
    expect(pool.stats().dropped).toBeGreaterThan(0)
  })
})

describe('capture loop', () => {
  it('probes a small box, then grabs the window, and releases every buffer', () => {
    const pool = new BufferPool()
    const game: GameTarget = { x: 0, y: 0, width: 320, height: 180, foreground: true, id: 'g' }
    const source = sourceFor(pool, game)
    const loop = new CaptureLoop({
      source,
      probe: true,
      schedule: () => 0,
      cancel: () => {},
      onEvent: () => {},
    })
    expect(loop.step()).toBe(PROBE_MS)
    expect(source.grabs[0].w).toBeLessThan(game.width)
    expect(pool.stats().inUse).toBe(0)
    loop.wanted = true
    loop.pace = 'draft'
    expect(loop.step()).toBe(PACE_MS.draft)
    expect(source.grabs.at(-1)).toEqual({ w: 320, h: 180 })
    expect(pool.stats().inUse).toBe(0)
    expect(pool.stats().allocated).toBeLessThanOrEqual(2)
    loop.stop()
    expect(source.closed).toBe(true)
  })

  it('does not probe the desktop when the game is in the background', () => {
    const pool = new BufferPool()
    const source = sourceFor(pool, { x: 0, y: 0, width: 100, height: 100, foreground: false })
    const loop = new CaptureLoop({ source, probe: true, schedule: () => 0, cancel: () => {}, onEvent: () => {} })
    expect(loop.step()).toBe(AWAY_MS)
    expect(source.grabs).toHaveLength(0)
  })

  it('keeps allocations flat across hundreds of capture cycles', () => {
    const pool = new BufferPool()
    const source = sourceFor(pool, { x: 0, y: 0, width: 640, height: 360, foreground: true })
    const loop = new CaptureLoop({ source, probe: true, schedule: () => 0, cancel: () => {}, onEvent: () => {} })
    loop.wanted = true
    loop.pace = 'draft'
    loop.step()
    const before = pool.stats()
    const bytes = process.memoryUsage().arrayBuffers
    for (let i = 0; i < 300; i++) loop.step()
    const after = pool.stats()
    expect(after.allocated).toBe(before.allocated)
    expect(after.bytes).toBe(before.bytes)
    expect(after.inUse).toBe(0)
    expect(process.memoryUsage().arrayBuffers - bytes).toBeLessThan(256 * 1024)
  })
})

describe('overlay wiring', () => {
  it('sends a scene once and places the take plate on the advised card', () => {
    const scene = buildScene({
      frameW: 2560,
      frameH: 1440,
      draft: true,
      ids: [1, 2, 3],
      scores: [2, 1, 0.4],
      grades: ['S', 'A', 'B'],
      names: ['One', 'Two', 'Three'],
      enhancedBonus: [0, 0, 0],
      takeId: 1,
      reroll: false,
      expected: null,
      current: null,
      picks: [null, null, null],
      tips: [null, null, null],
      suppressed: false,
      panel: false,
      panelView: null,
      dot: null,
      heroNote: null,
      problem: null,
      showUnknown: false,
    })
    expect(scene.plates).toHaveLength(3)
    expect(scene.plates[0].kind).toBe('take')
    expect(scene.plates[0].left).toBeGreaterThan(10)
    expect(scene.plates[0].left).toBeLessThan(40)
    expect(scene.reading).toBeNull()
    const sent: unknown[] = []
    const key = presentOverlay(null, scene, (next) => sent.push(next))
    presentOverlay(key, scene, (next) => sent.push(next))
    presentOverlay(key, emptyScene(), (next) => sent.push(next))
    expect(sent).toHaveLength(2)
  })
})

describe('draft drive', () => {
  it('asks for one name at a time and draws plates after the names settle', () => {
    const engine = freshDrive()
    const obs = {
      choice: 1,
      round: 1,
      black: false,
      rerolls: 1,
      slots: [0, 1, 2].map((slot) => ({
        present: true,
        empty: false,
        rare: false,
        enhanced: false,
        dim: false,
        covered: false,
        fingerprint: `fp-${slot}`,
        name: { x: 0, y: 0, w: 10, h: 10 },
      })),
    } as DriveInput['obs']
    const base = {
      frameW: 2560,
      frameH: 1440,
      obs,
      heroId: 1,
      fallbackRound: 1,
      advise: fakeAdvise,
      picks: [null, null, null] as DriveInput['picks'],
      suppressed: false,
      dot: null,
      heroNote: null,
      problem: null,
      panelView: null,
      showPanel: false,
    }
    let step = stepDraft(engine, { ...base, now: 0, ocr: null, allowRead: true })
    expect(step.read?.slot).toBe(0)
    expect(step.scene.reading).not.toBeNull()
    expect(step.scene.plates).toHaveLength(0)
    step = stepDraft(step.engine, { ...base, now: 20, allowRead: false, ocr: { fingerprint: 'fp-0', itemId: 10 } })
    step = stepDraft(step.engine, { ...base, now: 40, allowRead: true, ocr: null })
    expect(step.read?.fingerprint).toBe('fp-1')
    step = stepDraft(step.engine, { ...base, now: 60, allowRead: false, ocr: { fingerprint: 'fp-1', itemId: 11 } })
    step = stepDraft(step.engine, { ...base, now: 80, allowRead: true, ocr: null })
    expect(step.read?.fingerprint).toBe('fp-2')
    step = stepDraft(step.engine, { ...base, now: 100, allowRead: false, ocr: { fingerprint: 'fp-2', itemId: 12 } })
    step = stepDraft(step.engine, { ...base, now: 250, allowRead: true, ocr: null })
    expect(step.read).toBeNull()
    expect(step.scene.plates).toHaveLength(3)
    expect(step.scene.plates.some((plate) => plate.kind === 'take')).toBe(true)
    expect(step.advising).toBe(true)
  })
})

describe('name reader queue', () => {
  it('keeps a single in-flight read and replaces the one waiting behind it', async () => {
    const writes: string[] = []
    const queue = new ReadQueue({
      write: (line) => {
        writes.push(line)
        return true
      },
      onDrain: () => {},
      setTimer: () => 1,
      clearTimer: () => {},
    })
    const first = queue.submit('a', 2, 2, 'aaa')
    const dropped = queue.submit('b', 2, 2, 'bbb').then(
      () => 'kept',
      (error: unknown) => (error instanceof ReadError ? error.code : 'other'),
    )
    const third = queue.submit('c', 2, 2, 'ccc')
    expect(queue.inFlight).toBe(1)
    expect(queue.queuedCount).toBe(1)
    expect(writes).toHaveLength(1)
    expect(writes[0].startsWith('a ')).toBe(true)
    queue.settle({ id: 'a', text: 'Alpha', ms: 4 })
    await expect(first).resolves.toMatchObject({ text: 'Alpha' })
    await expect(dropped).resolves.toBe('dropped')
    expect(writes[1].startsWith('c ')).toBe(true)
    queue.settle({ id: 'c', text: 'C', ms: 1 })
    await expect(third).resolves.toMatchObject({ text: 'C' })
    expect(queue.inFlight).toBe(0)
  })

  it('does not write the next crop until a blocked stdin drains', () => {
    let drained: (() => void) | null = null
    const writes: string[] = []
    const timers: (() => void)[] = []
    const queue = new ReadQueue({
      write: (line) => {
        writes.push(line)
        return false
      },
      onDrain: (cb) => {
        drained = cb
      },
      setTimer: (fn) => {
        timers.push(fn)
        return timers.length
      },
      clearTimer: () => {},
    })
    const pending = queue.submit('a', 1, 1, 'aa')
    queue.submit('b', 1, 1, 'bb').catch(() => {})
    expect(writes).toHaveLength(1)
    timers[0]()
    expect(writes).toHaveLength(1)
    drained!()
    expect(writes).toHaveLength(2)
    pending.catch(() => {})
    queue.failAll('down')
  })
})

describe('demo frames', () => {
  it('reads the choice and round digits on the labelled stills', () => {
    const choice1 = loadFrame('choice1.png')
    expect(readChoice(choice1)).toBe(1)
    expect(readRound(choice1)).toBe(1)
    const choice2 = loadFrame('choice2.png')
    expect(readChoice(choice2)).toBe(2)
    expect(readRound(choice2)).toBe(1)
    expect(readChoice(loadFrame('gameplay.png'))).toBe(0)
    expect(readChoice(loadFrame('draft-r2c3-reroll.png'))).toBe(3)
    expect(readRound(loadFrame('draft-r2c3-reroll.png'))).toBe(2)
  })

  it('sees cards on a draft frame and none on a black frame', () => {
    const draft = observeFrame(loadFrame('choice1.png'))
    expect(draft.choice).toBe(1)
    expect(draft.slots.every((slot) => slot.present && !slot.empty)).toBe(true)
    const black = new Uint8Array(80 * 40 * 4)
    const empty = observeFrame({ width: 80, height: 40, bgra: black })
    expect(empty.choice).toBe(0)
    expect(empty.slots.every((slot) => slot.empty)).toBe(true)
  })
})

describe('name preparation', () => {
  it('pads and scales a bright name line to at least 90 px', () => {
    const width = 80
    const height = 16
    const data = new Uint8Array(width * height * 4)
    for (let x = 10; x < 70; x++) {
      const i = (8 * width + x) * 4
      data[i] = 230
      data[i + 1] = 230
      data[i + 2] = 220
      data[i + 3] = 255
    }
    const prepared = prepareName({ width, height, data }, false)
    expect(prepared).not.toBeNull()
    expect(prepared!.height).toBeGreaterThanOrEqual(90)
  })
})

function loadFrame(name: string): FrameView {
  const decoded = decodePng(readFileSync(join(process.cwd(), 'public', 'demo', name)))
  return { width: decoded.width, height: decoded.height, bgra: rgbaToBgra(decoded.data) }
}

function fakeAdvise(input: AdviseInput): Advice {
  return {
    cards: input.cards.map((card, index) => ({
      itemId: card.itemId,
      name: `Item ${card.itemId ?? '?'}`,
      tier: 1,
      grade: card.itemId == null ? '?' : 'A',
      score: 3 - index,
      enhanced: false,
      rare: false,
      unknown: card.itemId == null,
      enhancedBonus: 0,
      enhancedNote: '',
      reasons: [],
      rows: [{ key: 'base', label: 'Base', text: '1.00', cents: 100 }],
      parts: {},
    })),
    takeId: input.cards.find((card) => card.itemId != null)?.itemId ?? null,
    reroll: false,
    expectedBest: 1,
    currentBest: 1,
    gain: 0,
    hold: 0,
    unknownCeiling: null,
    rerollsLeft: 1,
  }
}
