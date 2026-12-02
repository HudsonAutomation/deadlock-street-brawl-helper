/**
 * Capture session. Main stays the window owner. This module grabs, reads, and
 * publishes an overlay scene only when the picture changes.
 */

import { BufferPool } from '../src/core/bufferPool'
import { CaptureLoop, type FrameSource, type GameTarget, type Pace } from '../src/core/captureLoop'
import {
  detectFrame,
  detectStart,
  freshCapture,
  idleStop,
  IDLE_STOP_MS,
  probeHit,
  probeMiss,
  releaseHold,
  type CapturePolicy,
} from '../src/core/capturePolicy'
import { buildPanel, freshDrive, stepDraft, type DraftEngine } from '../src/core/draftDrive'
import { rgbAt, type FrameView } from '../src/core/frame'
import { readChoiceCrop, readRoundCrop } from '../src/core/glyphs'
import { isDraftable, type Catalog } from '../src/core/model'
import { matchHeroName, matchName, nameList, type CatalogName } from '../src/core/names'
import { loadingBox, mostlyBlack, observeFrame, regionRgba, type Observation } from '../src/core/observe'
import { presentOverlay, type OverlayScene } from '../src/core/overlayScene'
import { cream, dark, looksLikeLoadingName } from '../src/core/pixels'
import { prepareHero, prepareName } from '../src/core/prepare'
import { ReadError } from '../src/core/readQueue'
import { advise, buildHeroModel, itemGrades, type HeroModel } from '../src/core/score'
import { loadCatalog } from '../src/core/load'
import { log } from '../src/core/log'
import { panelVisible } from '../src/core/gate'
import { ROUND_BOX, SLACK, scaleBox } from '../src/core/layout'
import type { PooledBuffer } from '../src/core/bufferPool'
import { CHANNELS } from './channels'
import { createFrameSource, type TestTarget } from './capture/win32'

const BLACK_MS = 10000
const LOADING_GAP_MS = 2500
const LOADING_MAX = 12

export interface LiveStatus {
  gameFound: boolean
  testMode: boolean
  draftUp: boolean
  advising: boolean
  detecting: boolean
  detectMiss: boolean
  readerDown: boolean
  black: boolean
  tooSmall: boolean
  captureDenied: boolean
  resync: string | null
  heroSource: 'pinned' | 'loading' | 'window'
  heroName: string
  heroId: number
  borderless: boolean | null
}

export interface SessionHost {
  send(channel: string, payload: unknown): void
  overlay(scene: OverlayScene, bounds: { x: number; y: number; width: number; height: number } | null): void
  /** Follow the game window even when the drawn picture has not changed. */
  place(bounds: { x: number; y: number; width: number; height: number } | null): void
  keepTop(): void
  game(present: boolean): void
}

export interface LiveSession {
  start(): void
  stop(): void
  setWanted(on: boolean): void
  detect(): void
  setTestTarget(target: TestTarget | null): void
  setHero(id: number, pinned: boolean): void
  setRound(round: number): void
  setOrder(rounds: number[] | null): void
  setPanels(ability: boolean, dot: boolean): void
  suppressed: boolean
}

interface OcrReader {
  status: string
  read(id: string, width: number, height: number, rgba: string): Promise<{ id: string; text: string; ms: number }>
}

export function startSession(reader: OcrReader, host: SessionHost, probe: boolean): LiveSession {
  const pool = new BufferPool()
  let test: TestTarget | null = null
  const opened = createFrameSource({
    pool,
    getTest: () => test,
    exclude: () => [],
  })
  const source = opened.source
  const engineHolder = { engine: freshDrive() }
  let policy: CapturePolicy = freshCapture()
  let heroId = 1
  let pinned = false
  let heroSource: LiveStatus['heroSource'] = 'window'
  let fallbackRound = 1
  let custom: number[] | null = null
  let showAbility = true
  let showDot = true
  let suppressed = false
  let catalog: Catalog | null = null
  let names: CatalogName[] = []
  let heroNames: CatalogName[] = []
  let grades = new Map<number, string>()
  const models = new Map<number, HeroModel>()
  let sceneKey: string | null = null
  let placed = ''
  let statusKey = ''
  let sawCapture = false
  let blackSince: number | null = null
  let black = false
  let windowId = ''
  let inMatch = false
  let lastDraftAt = 0
  let idleSince: number | null = null
  let topAt = 0
  let loadingSends = 0
  let loadingAt = 0
  let loadingMisses = 0
  let seq = 0
  let lastObs: Observation | null = null
  let lastSize = { w: 0, h: 0 }
  let stopped = false

  const loop = new CaptureLoop({
    source,
    probe,
    schedule: (fn, ms) => setTimeout(fn, ms),
    cancel: (handle) => clearTimeout(handle as NodeJS.Timeout),
    onEvent: (event) => {
      if (stopped) return
      if (event.type === 'probe' && event.game && event.image) onProbe(event.game, event.image)
      else if (event.type === 'frame' && event.game && event.image) onFrame(event.game, event.image)
      else onAway(event.game)
    },
  })

  function now(): number {
    return Date.now()
  }

  function ensureCatalog(): void {
    if (catalog) return
    try {
      catalog = loadCatalog()
      names = nameList(catalog.items.filter((item) => isDraftable(item)).map((item) => ({ id: item.id, name: item.name })))
      heroNames = nameList(catalog.heroes.map((hero) => ({ id: hero.id, name: hero.name })))
      grades = itemGrades(catalog)
    } catch (error) {
      log('catalog.missing', { message: error instanceof Error ? error.message : 'unreadable' })
      catalog = null
    }
  }

  function modelFor(id: number): HeroModel | null {
    if (!catalog) return null
    const cached = models.get(id)
    if (cached) return cached
    const model = buildHeroModel(catalog, id)
    models.set(id, model)
    return model
  }

  function heroName(): string {
    return catalog?.heroes.find((hero) => hero.id === heroId)?.name ?? 'Hero'
  }

  function publishStatus(game: GameTarget | null, draftUp: boolean, advising: boolean, resync: string | null): void {
    const status: LiveStatus = {
      gameFound: Boolean(game),
      testMode: Boolean(game?.test),
      draftUp,
      advising,
      detecting: policy.detectStarted != null,
      detectMiss: policy.holdOff,
      readerDown: reader.status === 'failed' || reader.status === 'off',
      black,
      tooSmall: Boolean(game && (game.width < 1280 || game.height < 720)),
      captureDenied: !opened.available && process.platform === 'win32',
      resync,
      heroSource,
      heroName: heroName(),
      heroId,
      borderless: game?.borderless ?? null,
    }
    const key = JSON.stringify(status)
    if (key === statusKey) return
    statusKey = key
    host.send(CHANNELS.live, status)
  }

  function publishScene(scene: OverlayScene, game: GameTarget | null): void {
    const bounds = game ? { x: game.x, y: game.y, width: game.width, height: game.height } : null
    const where = bounds ? `${bounds.x},${bounds.y},${bounds.width},${bounds.height}` : ''
    if (where !== placed) {
      placed = where
      host.place(bounds)
    }
    sceneKey = presentOverlay(sceneKey, scene, (next) => {
      host.overlay(next, bounds)
    })
    if (scene.visible && now() - topAt > 2000) {
      topAt = now()
      host.keepTop()
    }
  }

  function dotFor(game: GameTarget | null, draftUp: boolean): OverlayScene['dot'] {
    if (!showDot || !game || !game.foreground) return null
    if (draftUp) {
      inMatch = true
      lastDraftAt = now()
    }
    if (inMatch && now() - lastDraftAt > 10 * 60 * 1000) inMatch = false
    if (inMatch) return null
    const failed = reader.status === 'failed' || (!opened.available && process.platform === 'win32')
    const mode = failed ? 'failed' : loop.wanted ? 'reading' : 'watching'
    return { show: true, mode }
  }

  function noteWindow(game: GameTarget | null): void {
    const id = game?.id ?? (game ? `${game.test ? 'test' : 'game'}:${game.width}x${game.height}` : '')
    if (id === windowId) return
    const lost = windowId !== '' && !game
    windowId = id
    if (lost) inMatch = false
    if (game) policy = releaseHold(policy)
    host.game(Boolean(game))
  }

  function noteBlack(isBlack: boolean, foreground: boolean): void {
    if (!isBlack || !foreground) {
      blackSince = null
      black = false
      return
    }
    const t = now()
    if (blackSince == null) blackSince = t
    black = t - blackSince >= BLACK_MS
  }

  function drive(game: GameTarget, obs: Observation, allowRead: boolean, ocr: { fingerprint: string; itemId: number | null } | null) {
    ensureCatalog()
    const model = modelFor(heroId)
    const round = obs.round >= 1 ? obs.round : engineHolder.engine.lastRound ?? fallbackRound
    const showPanel = showAbility && panelVisible(engineHolder.engine.panel, now())
    const result = stepDraft(engineHolder.engine, {
      now: now(),
      frameW: game.width,
      frameH: game.height,
      obs,
      ocr,
      allowRead,
      heroId,
      fallbackRound,
      advise: catalog && model ? (input) => advise(catalog as Catalog, model, input, grades) : null,
      picks: [null, null, null],
      suppressed,
      dot: dotFor(game, obs.choice >= 1 && obs.choice <= 3),
      heroNote: null,
      problem: black ? 'Capture reads black. If Deadlock is in Fullscreen, switch to Borderless Windowed' : null,
      panelView: showPanel ? panelFor(round) : null,
      showPanel,
    })
    engineHolder.engine = result.engine
    if (result.read && lastObs) submitName(game, result.read.slot, result.read.fingerprint, result.read.dim)
    publishScene(result.scene, game)
    publishStatus(game, result.draftUp, result.advising, result.resync)
    if (result.draftUp || showPanel) idleSince = null
    else if (loop.wanted && policy.detectStarted == null) {
      if (idleSince == null) idleSince = now()
      else if (now() - idleSince >= IDLE_STOP_MS) {
        policy = idleStop(policy, now())
        loop.wanted = false
        sawCapture = false
        log('capture.stop', { reason: 'idle' })
      }
    }
    const pace: Pace = result.read || engineHolder.engine.pendingFp ? 'slow' : result.draftUp ? 'draft' : 'idle'
    loop.pace = pace
    return result
  }

  function panelFor(round: number) {
    if (!catalog) return null
    const abilities = catalog.abilities.filter((ability) => ability.heroId === heroId).sort((a, b) => a.slot - b.slot)
    const brawl = catalog.brawl.get(heroId) ?? null
    return buildPanel(abilities, brawl, heroName(), custom, round)
  }

  function submitName(game: GameTarget, slot: number, fingerprint: string, dim: boolean): void {
    const box = lastObs?.slots[slot]?.name
    if (!box || !lastFrame) {
      engineHolder.engine.pendingFp = null
      return
    }
    const prepared = prepareName(regionRgba(lastFrame, box), dim)
    if (!prepared) {
      engineHolder.engine.known.set(fingerprint, null)
      engineHolder.engine.pendingFp = null
      log('card.name.unsure', { slot, reason: 'empty' })
      return
    }
    const rgba = Buffer.from(prepared.data.buffer, prepared.data.byteOffset, prepared.data.byteLength).toString('base64')
    const id = `s${slot}-${seq++}`
    void reader.read(id, prepared.width, prepared.height, rgba).then(
      (row) => {
        if (stopped) return
        const hit = matchName(row.text, names)
        if (hit) log('card.name', { slot, item: hit.id, score: Number(hit.score.toFixed(3)), ms: row.ms })
        else log('card.name.unsure', { slot, reason: row.text ? 'no-item' : 'empty', ms: row.ms })
        applyOcr(fingerprint, hit?.id ?? null, game)
      },
      (error: unknown) => {
        if (stopped) return
        const code = error instanceof ReadError ? error.code : 'down'
        if (code === 'dropped') {
          if (engineHolder.engine.pendingFp === fingerprint) engineHolder.engine.pendingFp = null
          return
        }
        if (code === 'timeout') engineHolder.engine.known.set(fingerprint, null)
        if (engineHolder.engine.pendingFp === fingerprint) engineHolder.engine.pendingFp = null
      },
    )
  }

  let lastFrame: FrameView | null = null

  function applyOcr(fingerprint: string, itemId: number | null, game: GameTarget): void {
    if (!lastObs) {
      engineHolder.engine.known.set(fingerprint, itemId)
      return
    }
    drive(game, lastObs, false, { fingerprint, itemId })
  }

  function onProbe(game: GameTarget, image: PooledBuffer): void {
    noteWindow(game)
    const view = viewOf(image)
    const choice = readChoiceCrop(view)
    noteBlack(mostlyBlack(view), game.foreground)
    if (choice > 0) {
      const was = loop.wanted
      policy = probeHit(policy, now(), false)
      loop.wanted = policy.wanted
      if (policy.wanted && !was) log('capture.attempt', { via: 'probe' })
      loop.pace = 'draft'
    } else {
      policy = probeMiss(policy)
      probeRound(game)
      probeLoading(game)
    }
    publishStatus(game, false, false, null)
    const scene = holdScene(game, false)
    publishScene(scene, game)
  }

  function probeRound(game: GameTarget): void {
    const box = scaleBox(game.width, game.height, ROUND_BOX, SLACK)
    const image = source.grab(game.x + Math.round(box.x), game.y + Math.round(box.y), Math.max(1, Math.round(box.w)), Math.max(1, Math.round(box.h)))
    if (!image) return
    try {
      const digit = readRoundCrop(viewOf(image))
      if (digit >= 1 && digit <= 5 && digit !== engineHolder.engine.lastRound) {
        engineHolder.engine.lastRound = digit
        fallbackRound = digit
        inMatch = true
        lastDraftAt = now()
        host.send(CHANNELS.roundStart, digit)
        log('round.start', { round: digit })
      }
    } finally {
      image.release()
    }
  }

  function probeLoading(game: GameTarget): void {
    if (pinned || reader.status === 'failed' || reader.status === 'off') return
    const t = now()
    if (t - loadingAt < LOADING_GAP_MS || loadingSends >= LOADING_MAX) return
    const box = loadingBox(game.width, game.height)
    const image = source.grab(game.x + Math.round(box.x), game.y + Math.round(box.y), Math.max(1, Math.round(box.w)), Math.max(1, Math.round(box.h)))
    if (!image) return
    try {
      const view = viewOf(image)
      if (!loadingLooks(view)) {
        loadingMisses++
        if (loadingMisses > 2) loadingSends = 0
        return
      }
      loadingMisses = 0
      loadingAt = t
      loadingSends++
      const rgba = regionRgba(view, { x: 0, y: 0, w: view.width, h: view.height })
      if (!looksLikeLoadingName(rgba)) return
      const prepared = prepareHero(rgba)
      if (!prepared) return
      const encoded = Buffer.from(prepared.data.buffer, prepared.data.byteOffset, prepared.data.byteLength).toString('base64')
      const id = `hero-${seq++}`
      void reader.read(id, prepared.width, prepared.height, encoded).then(
        (row) => {
          if (stopped) return
          ensureCatalog()
          const hit = matchHeroName(row.text, heroNames)
          if (!hit || pinned) return
          heroId = hit.id
          heroSource = 'loading'
          log('hero.loading', { hero: hit.id, score: Number(hit.score.toFixed(3)) })
          publishStatus(game, false, false, null)
        },
        () => {},
      )
    } finally {
      image.release()
    }
  }

  function onFrame(game: GameTarget, image: PooledBuffer): void {
    noteWindow(game)
    if (!sawCapture) {
      sawCapture = true
      log('capture.start', { width: game.width, height: game.height })
    }
    pool.discardExcept(image.width, image.height)
    const view = viewOf(image)
    lastFrame = { width: view.width, height: view.height, bgra: view.bgra }
    lastSize = { w: view.width, h: view.height }
    const tooSmall = game.width < 1280 || game.height < 720
    noteBlack(mostlyBlack(view), game.foreground)
    if (tooSmall) {
      lastFrame = null
      publishStatus(game, false, false, null)
      publishScene(holdScene(game, true), game)
      return
    }
    const obs = observeFrame(view)
    lastObs = obs
    if (policy.detectStarted != null) {
      const isDraft = obs.choice >= 1 && obs.choice <= 3
      policy = detectFrame(policy, isDraft, now())
      loop.wanted = policy.wanted
      if (!policy.wanted) {
        sawCapture = false
        log('detect.manual', { result: 'miss' })
      } else if (isDraft) log('detect.manual', { result: 'hit' })
    }
    drive(game, obs, true, null)
    lastFrame = null
  }

  function onAway(game: GameTarget | null): void {
    noteWindow(game)
    if (!game) {
      inMatch = false
      publishStatus(null, false, false, null)
      publishScene({ ...holdScene(null, false), visible: false, dot: null }, null)
      return
    }
    publishStatus(game, false, false, null)
    publishScene(holdScene(game, false), game)
  }

  function holdScene(game: GameTarget | null, reading: boolean): OverlayScene {
    const dot = dotFor(game, reading)
    return {
      visible: Boolean(dot?.show),
      reading: null,
      plates: [],
      reroll: null,
      rerollOutline: null,
      rerollText: null,
      picks: [],
      dot,
      heroNote: null,
      problem: black ? 'Capture reads black. If Deadlock is in Fullscreen, switch to Borderless Windowed' : null,
      panel: null,
    }
  }

  function want(on: boolean, via: string): void {
    if (on && !loop.wanted) log('capture.attempt', { via })
    if (!on) sawCapture = false
    loop.wanted = on
  }

  const api: LiveSession = {
    start() {
      if (!opened.available && process.platform === 'win32') {
        log('capture.failed', { reason: 'gdi-unavailable' })
      }
      loop.start()
    },
    stop() {
      stopped = true
      loop.stop()
      pool.discardIdle()
      lastFrame = null
    },
    setWanted(on) {
      if (on) policy = releaseHold({ ...policy, holdOff: false })
      else if (loop.wanted) log('capture.stop', { reason: 'button' })
      want(on, 'button')
      if (on) loop.pace = 'draft'
    },
    detect() {
      policy = detectStart(policy, now())
      want(true, 'detect')
      loop.pace = 'draft'
    },
    setTestTarget(target) {
      test = target
      policy = releaseHold(policy)
      if (target) want(true, 'test')
    },
    setHero(id, isPinned) {
      if (!Number.isInteger(id) || id <= 0) return
      heroId = id
      if (isPinned) {
        pinned = true
        heroSource = 'pinned'
      } else if (pinned) {
        pinned = false
        heroSource = 'window'
      } else if (heroSource !== 'loading') {
        heroSource = 'window'
      }
      statusKey = ''
    },
    setRound(round) {
      if (round >= 1 && round <= 5) fallbackRound = round
    },
    setOrder(rounds) {
      custom = rounds
    },
    setPanels(ability, dot) {
      showAbility = ability
      showDot = dot
    },
    get suppressed() {
      return suppressed
    },
    set suppressed(value: boolean) {
      suppressed = value
      sceneKey = null
    },
  }
  return api
}

function viewOf(image: PooledBuffer): FrameView {
  return { width: image.width, height: image.height, bgra: image.bgra }
}

function loadingLooks(frame: FrameView): boolean {
  let creamCount = 0
  let darkCount = 0
  let seen = 0
  const step = Math.max(1, Math.floor(Math.min(frame.width, frame.height) / 40))
  for (let y = 0; y < frame.height; y += step) {
    for (let x = 0; x < frame.width; x += step) {
      const [r, g, b] = rgbAt(frame, x, y)
      seen++
      if (cream(r, g, b)) creamCount++
      if (dark(r, g, b)) darkCount++
    }
  }
  if (!seen) return false
  const creamFrac = creamCount / seen
  return creamFrac >= 0.1 && creamFrac <= 0.55 && darkCount / seen > 0.4
}
