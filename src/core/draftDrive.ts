/** One step from a frame observation to an overlay scene. No pixels, no timers, no IPC. */

import { evidenceLine, activeOrder, POINT_BUDGETS, standardOrder } from './abilities'
import { freshGate, freshPanel, panelVisible, resyncText, stepGate, stepPanel, type AdviceView, type GateState, type PanelState, type SlotView } from './gate'
import type { AbilityDef, HeroBrawl } from './model'
import { fingerprintDistance, type Observation } from './observe'
import { buildScene, emptyScene, type OverlayScene, type PanelView, type Tip } from './overlayScene'
import type { Advice, AdviseInput } from './score'

export interface DraftEngine {
  gate: GateState
  panel: PanelState
  known: Map<string, number | null>
  pendingFp: string | null
  lastRound: number | null
  adviceKey: string
  scored: Advice | null
}

export interface DriveInput {
  now: number
  frameW: number
  frameH: number
  obs: Observation
  ocr: { fingerprint: string; itemId: number | null } | null
  allowRead: boolean
  heroId: number
  fallbackRound: number | null
  advise: ((input: AdviseInput) => Advice) | null
  picks: ('main' | 'secondary' | null)[]
  suppressed: boolean
  dot: OverlayScene['dot']
  heroNote: string | null
  problem: string | null
  panelView: PanelView | null
  showPanel: boolean
}

export interface ReadRequest {
  slot: number
  fingerprint: string
  dim: boolean
}

export interface DriveResult {
  engine: DraftEngine
  scene: OverlayScene
  read: ReadRequest | null
  draftUp: boolean
  advising: boolean
  resync: string | null
}

export function freshDrive(): DraftEngine {
  return {
    gate: freshGate(),
    panel: freshPanel(),
    known: new Map(),
    pendingFp: null,
    lastRound: null,
    adviceKey: '',
    scored: null,
  }
}

export function stepDraft(engine: DraftEngine, input: DriveInput): DriveResult {
  if (input.ocr) {
    remember(engine, input.ocr.fingerprint, input.ocr.itemId)
    if (engine.pendingFp === input.ocr.fingerprint) engine.pendingFp = null
  }
  const draftUp = input.obs.choice >= 1 && input.obs.choice <= 3
  const round = input.obs.round >= 1 && input.obs.round <= 5 ? input.obs.round : engine.lastRound ?? input.fallbackRound
  if (input.obs.round >= 1 && input.obs.round <= 5) engine.lastRound = input.obs.round
  const slots = input.obs.slots.map((slot, index) => slotView(engine, slot, index)) as [SlotView, SlotView, SlotView]
  let read: ReadRequest | null = null
  if (draftUp && input.allowRead && !engine.pendingFp) {
    read = nextRead(engine, input.obs)
    if (read) engine.pendingFp = read.fingerprint
  }
  if (read) {
    const slot = slots[read.slot]
    slots[read.slot] = { ...slot, readPending: true }
  }
  engine.gate = stepGate(engine.gate, {
    t: input.now,
    round,
    choice: draftUp ? input.obs.choice : null,
    slots,
    rerolls: input.obs.rerolls,
    ownedIds: engine.gate.owned,
    gridReliable: false,
  })
  engine.panel = stepPanel(engine.panel, draftUp, input.now)
  const advice = engine.gate.advice
  const scene = draftUp && advice
    ? sceneFromAdvice(engine, input, advice, draftUp)
    : buildScene({
        frameW: input.frameW,
        frameH: input.frameH,
        draft: draftUp,
        ids: [null, null, null],
        scores: [null, null, null],
        grades: [],
        names: [],
        enhancedBonus: [],
        takeId: null,
        reroll: false,
        expected: null,
        current: null,
        picks: input.picks,
        tips: [],
        suppressed: input.suppressed,
        panel: input.showPanel && panelVisible(engine.panel, input.now),
        panelView: input.panelView,
        dot: input.dot,
        heroNote: input.heroNote,
        problem: input.problem,
        showUnknown: false,
      })
  if (!draftUp && !input.dot?.show && !panelVisible(engine.panel, input.now)) {
    scene.visible = input.suppressed ? false : scene.visible
  }
  return {
    engine,
    scene: input.suppressed ? { ...scene, visible: false } : scene,
    read,
    draftUp,
    advising: scene.plates.length > 0,
    resync: resyncText(engine.gate, input.now),
  }
}

export function buildPanel(
  abilities: AbilityDef[],
  brawl: HeroBrawl | null,
  heroName: string,
  custom: number[] | null,
  round: number,
): PanelView {
  const plan = standardOrder(abilities, brawl)
  const shown = activeOrder(custom, plan)
  const names = abilities.length === 4 ? abilities.map((ability) => ability.name) : ['Ability 1', 'Ability 2', 'Ability 3', 'Ability 4']
  const costs = [5, 2, 1]
  const tiers = [2, 1, 0]
  const safeRound = Math.min(5, Math.max(1, round))
  return {
    title: `Round ${safeRound}: ${POINT_BUDGETS[safeRound - 1]} points`,
    evidence: evidenceLine(custom, plan),
    columns: names.map((name, slot) => ({
      name,
      label: String(slot + 1),
      pills: tiers.map((tier, visual) => {
        const bought = shown[slot * 3 + tier] ?? 0
        return { text: bought ? `R${bought}` : String(costs[visual]), bought: bought > 0, past: bought > 0 && bought < safeRound }
      }),
    })),
  }
}

function sceneFromAdvice(engine: DraftEngine, input: DriveInput, advice: AdviceView, draftUp: boolean): OverlayScene {
  const enhanced = input.obs.slots.map((slot) => slot.enhanced)
  const key = `${advice.round}:${advice.choice}:${advice.ids.join(',')}:${enhanced.join('')}`
  if (key !== engine.adviceKey) {
    engine.adviceKey = key
    engine.scored = input.advise
      ? input.advise({
          heroId: input.heroId,
          round: advice.round,
          choice: advice.choice,
          cards: advice.ids.map((itemId, index) => ({
            itemId,
            rare: input.obs.slots[index]?.rare ?? false,
            enhanced: input.obs.slots[index]?.enhanced ?? false,
          })),
          owned: engine.gate.owned,
          enemies: [],
          rerollsLeft: engine.gate.rerollsLeft,
        })
      : null
  }
  const scored = engine.scored
  const showUnknown = advice.ids.some((id) => id == null) || !scored
  const ids = advice.ids
  const scores = ids.map((id, index) => (id == null || !scored ? null : scored.cards[index]?.score ?? null))
  const grades = ids.map((id, index) => (id == null || !scored ? '?' : scored.cards[index]?.grade || '-'))
  const names = ids.map((id, index) => (id == null || !scored ? '?' : scored.cards[index]?.name ?? '?'))
  const bonus = ids.map((id, index) => (id == null || !scored ? 0 : scored.cards[index]?.enhancedBonus ?? 0))
  const tips: (Tip | null)[] = ids.map((id, index) => {
    const card = scored?.cards[index]
    if (id == null || !card || card.unknown) return null
    const rows = card.rows.map((row) => ({ label: row.label, text: row.text }))
    rows.push({ label: 'Score', text: card.score.toFixed(2) })
    return { title: `${card.name} ${card.grade}`, rows }
  })
  if (!scored) {
    return buildScene({
      frameW: input.frameW,
      frameH: input.frameH,
      draft: draftUp,
      ids,
      scores: ids.map(() => null),
      grades: ids.map(() => '?'),
      names: ids.map(() => '?'),
      enhancedBonus: ids.map(() => 0),
      takeId: null,
      reroll: false,
      expected: null,
      current: null,
      picks: input.picks,
      tips: [],
      suppressed: input.suppressed,
      panel: input.showPanel && panelVisible(engine.panel, input.now),
      panelView: input.panelView,
      dot: input.dot,
      heroNote: input.heroNote,
      problem: input.problem,
      showUnknown: true,
    })
  }
  return buildScene({
    frameW: input.frameW,
    frameH: input.frameH,
    draft: draftUp,
    ids,
    scores,
    grades,
    names,
    enhancedBonus: bonus,
    takeId: scored.takeId,
    reroll: scored.reroll,
    expected: scored.reroll ? scored.expectedBest : null,
    current: scored.reroll ? scored.currentBest : null,
    picks: input.picks,
    tips,
    suppressed: input.suppressed,
    panel: false,
    panelView: null,
    dot: input.dot,
    heroNote: input.heroNote,
    problem: input.problem,
    showUnknown,
  })
}

function slotView(engine: DraftEngine, slot: Observation['slots'][number], index: number): SlotView {
  const known = engine.known.get(slot.fingerprint)
  const lock = engine.gate.locks[index]
  return {
    id: known === undefined ? null : known,
    fingerprint: slot.fingerprint,
    empty: slot.empty,
    present: slot.present && !slot.empty,
    dim: slot.dim,
    covered: slot.covered,
    enhanced: slot.enhanced,
    rare: slot.rare,
    readPending: engine.pendingFp === slot.fingerprint,
    cellDelta: lock ? fingerprintDistance(slot.fingerprint, lock.fingerprint) : 0,
  }
}

function nextRead(engine: DraftEngine, obs: Observation): ReadRequest | null {
  for (let index = 0; index < obs.slots.length; index++) {
    const slot = obs.slots[index]
    if (!slot || slot.empty || !slot.present) continue
    if (engine.known.has(slot.fingerprint)) continue
    if (slot.covered && engine.gate.locks[index]) continue
    if (engine.pendingFp === slot.fingerprint) continue
    return { slot: index, fingerprint: slot.fingerprint, dim: slot.dim }
  }
  return null
}

function remember(engine: DraftEngine, fingerprint: string, itemId: number | null): void {
  if (!engine.known.has(fingerprint)) engine.known.set(fingerprint, itemId)
  while (engine.known.size > 64) {
    const oldest = engine.known.keys().next().value
    if (oldest === undefined) break
    engine.known.delete(oldest)
  }
}

export function blankScene(): OverlayScene {
  return emptyScene()
}
