import * as fmt from '../format'
import type { SimClient } from '../sim/client'
import { I } from '../sim/layout'

function Meter({ label, frac, low }: { label: string; frac: number; low?: boolean }) {
  const f = Math.max(0, Math.min(1, Number.isFinite(frac) ? frac : 0))
  return (
    <div className="meter">
      <span className="label">{label}</span>
      <div className="meter-track">
        <div className={`meter-fill${low ? ' low' : ''}`} style={{ transform: `scaleX(${f})` }} />
      </div>
      <span className="value">{fmt.percent(f)}</span>
    </div>
  )
}

// The two numbers a launch broadcast keeps on screen, and the stage they belong to.
export function Readout({ client }: { client: SimClient }) {
  const t = client.t
  const preset = client.presets[client.preset]
  const n = preset.stages.length
  const i = Math.min(t[I.stage], n - 1)
  const speed = t[I.altitude] < 60e3 ? t[I.surfaceSpeed] : t[I.orbitalSpeed]
  const alt = Math.max(0, t[I.altitude])
  return (
    <div className="readout">
      <div className="readout-head">
        <span>{preset.stages[i]?.name}</span>
        <span className="dim">Stage {i + 1} of {n}</span>
      </div>
      <div className="figures">
        <div>
          <span className="label">{t[I.altitude] < 60e3 ? 'Speed' : 'Orbital speed'}</span>
          <span className="figure value">{Math.round(speed).toLocaleString('en-US')}<small>m/s</small></span>
        </div>
        <div>
          <span className="label">Altitude</span>
          <span className="figure value">{(alt / 1000).toFixed(alt < 10e3 ? 2 : 1)}<small>km</small></span>
        </div>
      </div>
      <Meter label="Throttle" frac={t[I.throttle]} />
      <Meter label="Propellant" frac={t[I.stageFuel]} low={t[I.stageFuel] < 0.1} />
    </div>
  )
}

interface Step {
  label: string
  kinds: string[]
}

function steps(stages: number): Step[] {
  if (stages < 2) {
    return [
      { label: 'Liftoff', kinds: ['liftoff'] },
      { label: 'Max Q', kinds: ['maxq'] },
      { label: 'Burnout', kinds: ['burnout'] },
      { label: 'Touchdown', kinds: ['landed', 'crash'] },
    ]
  }
  return [
    { label: 'Liftoff', kinds: ['liftoff'] },
    { label: 'Max Q', kinds: ['maxq'] },
    { label: 'MECO', kinds: ['meco', 'burnout'] },
    { label: 'Separation', kinds: ['stage'] },
    { label: 'Orbit', kinds: ['orbit'] },
  ]
}

// Timeline is the mission strip: each event shows the time it actually happened.
export function Timeline({ client }: { client: SimClient }) {
  const t = client.t
  const list = steps(client.presets[client.preset].stages.length)
  const launch = t[I.time] - t[I.met]
  const at = list.map((s) => {
    for (const k of s.kinds) {
      const v = client.milestones.get(k)
      if (v !== undefined) return v
    }
    return undefined
  })
  const done = at.filter((v) => v !== undefined).length
  const next = at.findIndex((v) => v === undefined)
  const span = list.length - 1
  const fill = done === 0 ? 0 : (Math.min(done, list.length) - 1) / span
  return (
    <ol className="timeline" aria-label="Mission timeline">
      <li className="track" aria-hidden="true">
        <span className="track-fill" style={{ transform: `scaleX(${fill})` }} />
      </li>
      {list.map((s, i) => (
        <li
          key={s.label}
          className={`step${at[i] !== undefined ? ' done' : ''}${i === next ? ' next' : ''}`}
          style={{ left: `${(i / span) * 100}%` }}
        >
          <span className="tick" />
          <span className="step-label">{s.label}</span>
          <span className="step-time value">{at[i] !== undefined ? `T+${fmt.clock(Math.max(0, (at[i] as number) - launch))}` : ''}</span>
        </li>
      ))}
    </ol>
  )
}
