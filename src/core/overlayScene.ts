/** Overlay scene. The window is sent a new scene only when this picture changes. */

import { drawAdvice, platesWouldTouch, type PlateDraw } from './overlayModel'
import { cardSquare, scaleBox, REROLL_PILL, scaleX } from './layout'

export interface Tip {
  title: string
  rows: { label: string; text: string }[]
}

export interface ScenePlate {
  slot: number
  kind: 'take' | 'other' | 'unknown'
  badge: string
  scoreText: string
  enhancedLabel: string | null
  left: number
  top: number
  width: number
  height: number
  circle: PercentBox | null
  veil: PercentBox | null
  tip: Tip | null
}

export interface PercentBox {
  left: number
  top: number
  width: number
  height: number
}

export interface PanelPill {
  text: string
  bought: boolean
  past: boolean
}

export interface PanelView {
  title: string
  evidence: string
  columns: { name: string; label: string; pills: PanelPill[] }[]
}

export interface OverlayScene {
  visible: boolean
  reading: { left: number; top: number } | null
  plates: ScenePlate[]
  reroll: PercentBox | null
  rerollOutline: PercentBox | null
  rerollText: { text: string; left: number; top: number } | null
  picks: { slot: number; tier: 'main' | 'secondary'; left: number; top: number; size: number }[]
  dot: { show: boolean; mode: 'watching' | 'reading' | 'failed' } | null
  heroNote: string | null
  problem: string | null
  panel: PanelView | null
}

export interface SceneInput {
  frameW: number
  frameH: number
  draft: boolean
  ids: (number | null)[]
  scores: (number | null)[]
  grades: string[]
  names: string[]
  enhancedBonus: number[]
  takeId: number | null
  reroll: boolean
  expected: number | null
  current: number | null
  picks: ('main' | 'secondary' | null)[]
  tips: (Tip | null)[]
  suppressed: boolean
  panel: boolean
  panelView: PanelView | null
  dot: OverlayScene['dot']
  heroNote: string | null
  problem: string | null
  /** Fallback: draw grey plates even when every score is unknown. */
  showUnknown: boolean
}

export function emptyScene(): OverlayScene {
  return {
    visible: false,
    reading: null,
    plates: [],
    reroll: null,
    rerollOutline: null,
    rerollText: null,
    picks: [],
    dot: null,
    heroNote: null,
    problem: null,
    panel: null,
  }
}

export function buildScene(input: SceneInput): OverlayScene {
  const scores = input.showUnknown ? input.scores.map((score) => score ?? 0) : input.scores
  const loose = drawAdvice({
    draft: input.draft,
    ids: input.ids,
    scores,
    grades: input.grades,
    names: input.names,
    enhancedBonus: input.enhancedBonus,
    takeId: input.takeId,
    reroll: input.reroll,
    expected: input.expected,
    current: input.current,
    picks: input.picks,
    tight: false,
    panel: input.panel,
    dot: Boolean(input.dot?.show),
    suppressed: input.suppressed,
  })
  const widths = loose.plates.map(plateWidth)
  const gap = plateGap(input.frameW, input.frameH)
  const tight = widths.length > 1 && platesWouldTouch(widths, gap)
  const drawn = tight
    ? drawAdvice({
        draft: input.draft,
        ids: input.ids,
        scores,
        grades: input.grades,
        names: input.names,
        enhancedBonus: input.enhancedBonus,
        takeId: input.takeId,
        reroll: input.reroll,
        expected: input.expected,
        current: input.current,
        picks: input.picks,
        tight: true,
        panel: input.panel,
        dot: Boolean(input.dot?.show),
        suppressed: input.suppressed,
      })
    : loose
  const plates = drawn.plates.map((plate, index) => placePlate(input, plate, plateWidth(plate), index))
  const reading = drawn.reading ? readingAt(input.frameW, input.frameH) : null
  const pill = scaleBox(input.frameW, input.frameH, REROLL_PILL)
  const reroll = drawn.reroll ? percentBox(input.frameW, input.frameH, pill.x + pill.w / 2 - 70, pill.y - 32, 140, 24) : null
  return {
    visible: drawn.visible || Boolean(input.panelView),
    reading,
    plates,
    reroll,
    rerollOutline: drawn.reroll ? percentBox(input.frameW, input.frameH, pill.x, pill.y, pill.w, pill.h) : null,
    rerollText:
      drawn.rerollText != null
        ? { text: drawn.rerollText.toUpperCase(), left: 62, top: 40 }
        : null,
    picks: drawn.myPicks.map((pick) => {
      const square = cardSquare(input.frameW, input.frameH, pick.slot)
      return {
        slot: pick.slot,
        tier: pick.tier,
        left: pct(square.x, input.frameW),
        top: pct(square.y, input.frameH),
        size: pct(square.w, input.frameW),
      }
    }),
    dot: input.dot?.show ? input.dot : null,
    heroNote: input.heroNote,
    problem: input.problem,
    panel: input.panel && input.panelView ? input.panelView : null,
  }
}

export function sceneKey(scene: OverlayScene): string {
  return JSON.stringify(scene)
}

/** Sends the scene only when its picture changed. Returns the key to keep. */
export function presentOverlay(previous: string | null, scene: OverlayScene, send: (scene: OverlayScene) => void): string {
  const key = sceneKey(scene)
  if (key !== previous) send(scene)
  return key
}

function placePlate(input: SceneInput, plate: PlateDraw, width: number, index: number): ScenePlate {
  const square = cardSquare(input.frameW, input.frameH, plate.slot)
  const height = 22
  const x = square.x + square.w / 2 - width / 2
  const lift = Math.max(6, height * 0.35)
  let y = square.y - height - lift
  if (y < 0) y = square.y + square.h + lift
  const box = percentBox(input.frameW, input.frameH, x, y, width, height)
  const mark = percentBox(input.frameW, input.frameH, square.x, square.y, square.w, square.h)
  return {
    slot: plate.slot,
    kind: plate.kind,
    badge: plate.badge,
    scoreText: plate.scoreText,
    enhancedLabel: plate.enhancedLabel,
    ...box,
    circle: plate.circle ? mark : null,
    veil: plate.veil ? mark : null,
    tip: input.tips[index] ?? null,
  }
}

function readingAt(frameW: number, frameH: number): { left: number; top: number } {
  const square = cardSquare(frameW, frameH, 1)
  const height = 22
  const lift = Math.max(6, height * 0.35)
  let y = square.y - height - lift
  if (y < 4) y = square.y + square.h + lift
  return { left: pct(square.x + square.w / 2, frameW), top: pct(y, frameH) }
}

function plateWidth(plate: PlateDraw): number {
  const text = `${plate.badge} ${plate.scoreText}${plate.enhancedLabel ? ` ${plate.enhancedLabel}` : ''}`
  return Math.min(420, Math.max(92, text.length * 7 + 16))
}

function plateGap(frameW: number, frameH: number): number {
  const left = cardSquare(frameW, frameH, 0)
  const top = cardSquare(frameW, frameH, 1)
  return Math.abs(top.x - left.x) || scaleX(frameW, 400)
}

function percentBox(frameW: number, frameH: number, x: number, y: number, w: number, h: number): PercentBox {
  return { left: pct(x, frameW), top: pct(y, frameH), width: pct(w, frameW), height: pct(h, frameH) }
}

function pct(value: number, total: number): number {
  if (total <= 0) return 0
  return Math.round((value / total) * 10000) / 100
}
