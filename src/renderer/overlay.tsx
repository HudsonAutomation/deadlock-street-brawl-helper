import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ErrorBoundary } from './ErrorBoundary'
import type { OverlayScene, ScenePlate } from '../core/overlayScene'
import './styles.css'

const DOT: Record<string, { colour: string; line: string; hover: string }> = {
  watching: {
    colour: 'teal',
    line: 'Watching for the draft, F8',
    hover: 'Brawl Helper: watching for draft. F8 = detect now',
  },
  reading: {
    colour: 'amber',
    line: 'Reading the draft, F8',
    hover: 'Brawl Helper: reading draft. F8 = detect now',
  },
  failed: {
    colour: 'grey',
    line: 'Capture failed, F8',
    hover: 'Brawl Helper: capture failed. F8 = detect now',
  },
}

function OverlayApp() {
  const [state, setState] = useState<OverlayScene | null>(null)
  const [hover, setHover] = useState<ScenePlate | null>(null)
  const [badge, setBadge] = useState<string | null>(null)
  const sceneRef = useRef<OverlayScene | null>(null)
  const sceneKey = useRef('')
  useEffect(() => {
    const offOverlay = window.brawlAPI?.onOverlay((payload) => {
      const next = payload as OverlayScene
      const key = JSON.stringify(next)
      if (key === sceneKey.current) return
      sceneKey.current = key
      sceneRef.current = next
      setState(next)
    })
    const offCursor = window.brawlAPI?.onCursor((point) => {
      const scene = sceneRef.current
      if (!scene) return
      const plate = plateAt(scene, point.x, point.y)
      setHover((current) => (current?.slot === plate?.slot ? current : plate))
      const onBadge = point.x >= 0 && point.x <= 0.2 && point.y >= 0 && point.y <= 0.06 && scene.dot?.show
      const mode = scene.dot?.mode ?? 'watching'
      setBadge(onBadge ? DOT[mode]?.hover ?? null : null)
    })
    return () => {
      offOverlay?.()
      offCursor?.()
    }
  }, [])
  if (!state) return <div className="overlay-root" />
  const dot = state.dot?.show ? DOT[state.dot.mode] : null
  return (
    <div className="overlay-root">
      {dot && (
        <div className="badge" title={dot.hover}>
          <span className={`dot ${dot.colour}`} />
          <strong>STREET BRAWL ADVISOR</strong>
          <span>{dot.line}</span>
        </div>
      )}
      {badge && (
        <div className="tip" style={{ left: '4px', top: '40px' }}>
          {badge}
        </div>
      )}
      {state.reading && (
        <div className="plate" style={{ left: `${state.reading.left}%`, top: `${state.reading.top}%`, transform: 'translateX(-50%)' }}>
          Reading
        </div>
      )}
      {state.heroNote && <div className="plate notice">{state.heroNote}</div>}
      {state.problem && <div className="plate notice">{state.problem}</div>}
      {state.plates.map((plate) => (
        <div key={plate.slot}>
          {plate.veil && (
            <div
              className="veil"
              style={{ left: `${plate.veil.left}%`, top: `${plate.veil.top}%`, width: `${plate.veil.width}%`, height: `${plate.veil.height}%` }}
            />
          )}
          {plate.circle && (
            <div
              className="take-ring"
              style={{ left: `${plate.circle.left}%`, top: `${plate.circle.top}%`, width: `${plate.circle.width}%`, height: `${plate.circle.height}%` }}
            />
          )}
          <div
            className={`plate ${plate.kind}`}
            style={{ left: `${plate.left}%`, top: `${plate.top}%`, width: `${plate.width}%` }}
          >
            <span>{plate.badge}</span> {plate.scoreText}
            {plate.enhancedLabel && <span> {plate.enhancedLabel}</span>}
          </div>
        </div>
      ))}
      {state.picks.map((pick) => (
        <div
          key={`pick-${pick.slot}`}
          className={`ring ${pick.tier === 'main' ? 'main' : 'alt'}`}
          style={{ position: 'absolute', left: `${pick.left}%`, top: `${pick.top}%`, width: `${pick.size}%`, height: `${pick.size}%`, borderRadius: '50%' }}
        />
      ))}
      {hover?.tip && (
        <div className="tip" style={{ left: `${hover.left}%`, top: `${hover.top + hover.height + 1}%` }}>
          <strong>{hover.tip.title}</strong>
          {hover.tip.rows.map((row) => (
            <div key={row.label}>
              {row.label}: {row.text}
            </div>
          ))}
        </div>
      )}
      {state.rerollOutline && (
        <div
          className="reroll-outline"
          style={{
            left: `${state.rerollOutline.left}%`,
            top: `${state.rerollOutline.top}%`,
            width: `${state.rerollOutline.width}%`,
            height: `${state.rerollOutline.height}%`,
          }}
        />
      )}
      {state.reroll && (
        <div className="plate take" style={{ left: `${state.reroll.left}%`, top: `${state.reroll.top}%`, width: `${state.reroll.width}%` }}>
          RE-ROLL
        </div>
      )}
      {state.rerollText && (
        <div className="plate" style={{ left: `${state.rerollText.left}%`, top: `${state.rerollText.top}%` }}>
          {state.rerollText.text}
        </div>
      )}
      {state.panel && (
        <section className="ability-pop">
          <h3>{state.panel.title}</h3>
          <div className="ap">
            {state.panel.columns.map((column) => (
              <div className="col" key={column.label}>
                <div>{column.label}</div>
                {column.pills.map((pill, index) => (
                  <div key={index} className={`pill${pill.bought ? ' bought' : ''}${pill.past ? ' past' : ''}`}>
                    {pill.text}
                  </div>
                ))}
              </div>
            ))}
          </div>
          <p>{state.panel.evidence}</p>
        </section>
      )}
    </div>
  )
}

function plateAt(scene: OverlayScene, x: number, y: number): ScenePlate | null {
  const px = x * 100
  const py = y * 100
  return (
    scene.plates.find((plate) => px >= plate.left && px <= plate.left + plate.width && py >= plate.top && py <= plate.top + plate.height + 2) ??
    null
  )
}

const root = document.getElementById('root')
if (root) {
  createRoot(root).render(
    <ErrorBoundary>
      <OverlayApp />
    </ErrorBoundary>,
  )
}
