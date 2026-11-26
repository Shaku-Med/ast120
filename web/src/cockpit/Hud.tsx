import { useState, useSyncExternalStore, type ReactNode } from 'react'
import { isMuted, setMuted } from '../audio'
import * as fmt from '../format'
import type { NetClient } from '../net/NetClient'
import { useSim } from '../scene/Rocket'
import { getMode, setCamMode, subscribeMode, type CamMode } from '../scene/view'
import type { SimClient } from '../sim/client'
import { Body, BODY_NAMES, I, Mode, Phase, WARP_LEVELS } from '../sim/layout'
import { toggleTheme } from '../theme'
import { Readout, Timeline } from './Broadcast'
import { ChecksPanel } from './ChecksPanel'
import { SunMarker } from './SunMarker'
import { Crew, Destination, Labels } from './Labels'
import { Transfer, transferStatus } from './Transfer'

function Row({ label, value, dim }: { label: string; value: string; dim?: boolean }) {
  return (
    <div className={`row${dim ? ' dim' : ''}`}>
      <span className="label">{label}</span>
      <span className="value">{value}</span>
    </div>
  )
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="group">
      <h3>{title}</h3>
      {children}
    </div>
  )
}

const KEYS: [string, string][] = [
  ['Space', 'Launch, then stage'],
  ['W S', 'Pitch toward horizon, vertical'],
  ['A D', 'Heading left, right'],
  ['R F', 'Throttle up, down'],
  ['Z X', 'Full throttle, cut'],
  ['1 to 5', 'Manual, Ascent, Prograde, Retro, Transfer'],
  [', .', 'Time warp down, up'],
  ['C', 'Next camera'],
  ['Drag', 'Orbit camera, look around inside'],
  ['H', 'This list'],
]

const MODES = [
  { value: Mode.Manual, key: '1', label: 'Manual' },
  { value: Mode.Ascent, key: '2', label: 'Ascent' },
  { value: Mode.Prograde, key: '3', label: 'Prograde' },
  { value: Mode.Retrograde, key: '4', label: 'Retro' },
  { value: Mode.Transfer, key: '5', label: 'Transfer' },
]

const CAMERAS: { value: CamMode; label: string }[] = [
  { value: 'chase', label: 'Chase' },
  { value: 'track', label: 'Track' },
  { value: 'map', label: 'Map' },
  { value: 'cockpit', label: 'Cockpit' },
]

export function Hud({ client, help, onHelp, onMultiplayer, notice }: {
  client: SimClient
  help: boolean
  onHelp: (v: boolean) => void
  onMultiplayer: () => void
  notice: string | null
}) {
  useSim(client)
  const cam = useSyncExternalStore(subscribeMode, getMode)
  const [checks, setChecks] = useState(false)
  const [muted, setMutedState] = useState(isMuted())
  const [hideNotice, setHideNotice] = useState<string | null>(null)
  const [roomOpen, setRoomOpen] = useState(false)
  const [dataOpen, setDataOpen] = useState(false)
  const t = client.t
  const phase = t[I.phase]
  const flying = phase === Phase.Flying
  const inOrbit = flying && t[I.periapsis] > 140e3
  const orb = (fn: () => string) => (flying ? fn() : '—')
  const net = client.online ? (client as NetClient) : null
  const actualWarp = net ? (WARP_LEVELS[net.sessionWarp] ?? 1) : t[I.warp] || 1
  const wantWarp = WARP_LEVELS[client.warpRequest()] ?? 1
  const inside = cam === 'cockpit'

  const clock =
    phase === Phase.Countdown ? `T−${fmt.clock(Math.ceil(t[I.countdown]))}`
      : phase === Phase.Prelaunch ? 'T−00:00:10'
      : `T+${fmt.clock(t[I.met])}`
  const status =
    phase === Phase.Prelaunch ? 'On the pad'
      : phase === Phase.Countdown ? 'Terminal count'
      : phase === Phase.Ended ? 'Flight ended'
      : transferStatus(t) ?? (inOrbit ? 'In orbit'
      : t[I.verticalSpeed] < 0 && t[I.altitude] > 1000 ? 'Descending'
      : 'Ascending')
  const around = t[I.primary] !== Body.Earth ? BODY_NAMES[t[I.primary]] : null

  const pilot = client.canFly
  const primary =
    !pilot ? { label: 'Passenger', run: () => {}, disabled: true }
      : phase === Phase.Prelaunch ? { label: 'Launch', run: () => client.launch(), disabled: false }
      : { label: 'Stage', run: () => client.stage(), disabled: !flying || t[I.stage] >= t[I.stages] - 1 }

  const flightGroups = (
    <>
      <Group title="Flight">
        <Row label="Altitude" value={fmt.distance(t[I.altitude])} />
        <Row label="Vertical speed" value={fmt.speed(t[I.verticalSpeed])} />
        <Row label="Surface speed" value={fmt.speed(t[I.surfaceSpeed])} />
        <Row label="Orbital speed" value={fmt.speed(t[I.orbitalSpeed])} />
        <Row label="Dynamic pressure" value={fmt.pressure(t[I.q])} />
      </Group>
      <Group title="Vehicle">
        <Row label="Mass" value={fmt.mass(t[I.mass])} />
        <Row label="TWR at full" value={fmt.fixed(t[I.twr])} />
        <Row label="Δv left" value={fmt.speed(t[I.dv])} />
        <Row label="Δv spent" value={fmt.speed(t[I.dvSpent])} />
      </Group>
    </>
  )
  const orbitGroup = (
    <Group title={around ? `Orbit · ${around}` : 'Orbit'}>
      <Row label="Apoapsis" value={orb(() => fmt.distance(t[I.apoapsis]))} dim={!flying} />
      <Row label="Periapsis" value={orb(() => fmt.distance(t[I.periapsis]))} dim={!flying} />
      <Row label="Semi-major axis" value={orb(() => fmt.distance(t[I.sma]))} dim={!flying} />
      <Row label="Eccentricity" value={orb(() => fmt.fixed(t[I.ecc], 4))} dim={!flying} />
      <Row label="Inclination" value={orb(() => fmt.degrees(t[I.inc]))} dim={!flying} />
      <Row label="Period" value={orb(() => fmt.duration(t[I.period]))} dim={!flying} />
      <Row label="To apoapsis" value={orb(() => fmt.duration(t[I.timeToApo]))} dim={!flying} />
    </Group>
  )

  return (
    <div className={`hud${inside ? ' inside' : ''}`}>
      {/* first, so every panel paints over the name tags */}
      {net && <Labels client={net} />}
      <SunMarker client={client} />
      <header className="strip">
        <div className="strip-left">
          <span className="wordmark">Orbital</span>
          <span className="rule" />
          <label className="vessel">
            <span className="sr">Vessel</span>
            <select value={client.preset} disabled={!client.canFly} onChange={(e) => client.reset(Number(e.target.value))}>
              {client.presets.map((p, i) => (
                <option key={p.name} value={i}>{p.name}</option>
              ))}
            </select>
          </label>
          <button className="text optional" disabled={!client.canFly} onClick={() => client.reset(client.preset)}>Revert</button>
        </div>

        <div className="strip-clock">
          <span className="value clock">{clock}</span>
          <span className="status">{status}</span>
        </div>

        <div className="strip-right">
          <div className="warp" title={net ? 'The room runs at the lowest warp anyone asked for' : 'Time warp'}>
            <button className="text" disabled={!pilot} onClick={() => client.setWarp(client.warpRequest() - 1)} aria-label="Slower">−</button>
            <span className="value">
              {fmt.warp(actualWarp)}
              {wantWarp !== actualWarp && <span className="dim"> / {fmt.warp(wantWarp)}</span>}
            </span>
            <button className="text" disabled={!pilot} onClick={() => client.setWarp(client.warpRequest() + 1)} aria-label="Faster">+</button>
          </div>
          <span className="rule" />
          <button className="text" onClick={() => { setMuted(!muted); setMutedState(!muted) }} aria-pressed={!muted}>
            {muted ? 'Muted' : 'Sound'}
          </button>
          <button className="text" onClick={toggleTheme}>Theme</button>
          <button className={`text optional${help ? ' on' : ''}`} onClick={() => onHelp(!help)} aria-pressed={help}>Keys</button>
          <button
            className={`text narrow-only${dataOpen ? ' on' : ''}`}
            onClick={() => { setDataOpen(!dataOpen); setRoomOpen(false) }}
            aria-expanded={dataOpen}
          >
            Data
          </button>
          <button
            className={`text${net ? ' on' : ''}`}
            onClick={net ? () => { setRoomOpen(!roomOpen); setDataOpen(false) } : onMultiplayer}
            aria-expanded={net ? roomOpen : undefined}
          >
            {net ? `Room ${net.room || '…'}` : 'Solo'}
          </button>
          <button className="text" onClick={() => setChecks(true)}>
            <span className="long">Physics checks</span><span className="short">Checks</span>
          </button>
        </div>
      </header>

      {notice && notice !== hideNotice && (
        <div className="notice" role="status">
          <span>{notice}</span>
          <button className="text" onClick={onMultiplayer}>Try again</button>
          <button className="text" onClick={() => setHideNotice(notice)} aria-label="Dismiss">Dismiss</button>
        </div>
      )}

      {!inside && (
        <>
          <aside className="column left">{flightGroups}</aside>

          <aside className="column right">
            {orbitGroup}
            <Transfer client={client} />
            {net && <Crew client={net} />}
          </aside>
        </>
      )}

      <ol className="log" aria-live="polite">
        {client.log.map((e) => (
          <li key={e.id}>
            <span className="value">T+{fmt.clock(Math.max(0, e.t - (t[I.time] - t[I.met])))}</span>
            <span>{e.text}</span>
          </li>
        ))}
      </ol>

      <footer className="band">
        {!inside && <Readout client={client} />}
        {!inside && <Timeline client={client} />}
        <div className="controls">
          <div className="keys" role="group" aria-label="Autopilot">
            {MODES.map((m) => (
              <button
                key={m.value}
                className={t[I.mode] === m.value ? 'on' : ''}
                disabled={!pilot || (m.value === Mode.Transfer && !t[I.target])}
                title={m.value === Mode.Transfer && !t[I.target] ? 'Pick a destination first' : undefined}
                onClick={() => client.setMode(m.value)}
              >
                <kbd>{m.key}</kbd>{m.label}
              </button>
            ))}
          </div>
          <div className="keys" role="group" aria-label="Camera">
            {CAMERAS.map((c) => (
              <button key={c.value} className={cam === c.value ? 'on' : ''} onClick={() => setCamMode(c.value)}>
                {c.label}
              </button>
            ))}
          </div>
        </div>
        <button className="go" onClick={primary.run} disabled={primary.disabled}>
          {primary.label}
          {pilot && <kbd>Space</kbd>}
        </button>
      </footer>

      {help && (
        <section className="sheet keys-sheet">
          <h3>Controls</h3>
          {KEYS.map(([k, v]) => (
            <div className="row" key={k}>
              <span className="label">{v}</span>
              <kbd>{k}</kbd>
            </div>
          ))}
        </section>
      )}

      {net && roomOpen && (
        <section className="sheet room-sheet">
          <Destination client={net} />
          <Crew client={net} />
          <div className="sheet-actions">
            <button className="text" onClick={() => { setRoomOpen(false); onMultiplayer() }}>Leave and fly solo</button>
            <button className="text" onClick={() => setRoomOpen(false)}>Close</button>
          </div>
        </section>
      )}

      {dataOpen && (
        <section className="sheet room-sheet data-sheet" aria-label="Flight data">
          {flightGroups}
          {orbitGroup}
          <Transfer client={client} />
          <div className="sheet-actions">
            <span />
            <button className="text" onClick={() => setDataOpen(false)}>Close</button>
          </div>
        </section>
      )}

      {checks && <ChecksPanel client={client} onClose={() => setChecks(false)} />}
    </div>
  )
}
