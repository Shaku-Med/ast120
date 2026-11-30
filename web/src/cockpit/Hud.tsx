import { Alert, Button, Card, Dropdown, Kbd, ToggleButton, ToggleButtonGroup } from '@heroui/react'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { isMuted, setMuted } from '../audio'
import * as fmt from '../format'
import type { NetClient } from '../net/NetClient'
import { useSim } from '../scene/Rocket'
import { getMode, setCamMode, subscribeMode, type CamMode } from '../scene/view'
import type { SimClient, World } from '../sim/client'
import { Body, BODY_NAMES, I, Mode, Phase, WARP_LEVELS } from '../sim/layout'
import { toggleTheme } from '../theme'
import { Readout, Timeline } from './Broadcast'
import { Calculators } from './Calculators'
import { ChecksPanel } from './ChecksPanel'
import { Crew, Destination, Labels } from './Labels'
import { Results } from './Results'
import { SunMarker } from './SunMarker'
import { Transfer, transferStatus } from './Transfer'
import { Panel, Picker, Row } from './ui'
import { WorldLab } from './WorldLab'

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

type Sheet = 'none' | 'room' | 'data'
type Dialog = 'none' | 'checks' | 'lab' | 'calc'

export function Hud({ client, help, onHelp, onMultiplayer, onWorldApplied, notice }: {
  client: SimClient
  help: boolean
  onHelp: (v: boolean) => void
  onMultiplayer: () => void
  onWorldApplied: (w: World) => void
  notice: string | null
}) {
  useSim(client)
  const cam = useSyncExternalStore(subscribeMode, getMode)
  const [dialog, setDialog] = useState<Dialog>('none')
  const [muted, setMutedState] = useState(isMuted())
  const [hideNotice, setHideNotice] = useState<string | null>(null)
  const [sheet, setSheet] = useState<Sheet>('none')
  const t = client.t
  const phase = t[I.phase]
  const flying = phase === Phase.Flying
  // Solo, the flight report knows the world: with no air any periapsis above
  // the ground is an orbit.
  const inOrbit = flying && (client.online ? t[I.periapsis] > 140e3 : (client.report()?.inOrbit ?? false))
  const orb = (fn: () => string) => (flying ? fn() : '—')
  const net = client.online ? (client as NetClient) : null
  const actualWarp = net ? (WARP_LEVELS[net.sessionWarp] ?? 1) : t[I.warp] || 1
  const wantWarp = WARP_LEVELS[client.warpRequest()] ?? 1
  const inside = cam === 'cockpit'
  const toggleSheet = (s: Sheet) => setSheet(sheet === s ? 'none' : s)
  const dialogState = (d: Dialog) => (open: boolean) => setDialog(open ? d : 'none')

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

  const labButtons = (
    <div className="lab-wide flex shrink-0 items-center gap-1">
      <Button size="sm" variant="ghost" onPress={() => setDialog('lab')}>World lab</Button>
      <Button size="sm" variant="ghost" onPress={() => setDialog('calc')}>Calculators</Button>
      <Button size="sm" variant="ghost" onPress={() => setDialog('checks')}>Physics checks</Button>
    </div>
  )
  const toggleSound = () => { setMuted(!muted); setMutedState(!muted) }

  // On narrower screens everything that is not flying the rocket folds into one menu.
  const moreMenu = (
    <Dropdown>
      <Button size="sm" variant="ghost" className="lab-narrow" aria-label="More">More</Button>
      <Dropdown.Popover placement="bottom end">
        <Dropdown.Menu
          aria-label="More"
          onAction={(key) => {
            if (key === 'lab' || key === 'calc' || key === 'checks') setDialog(key)
            else if (key === 'sound') toggleSound()
            else if (key === 'theme') toggleTheme()
            else if (key === 'keys') onHelp(!help)
          }}
        >
          <Dropdown.Item id="lab" textValue="World lab">World lab</Dropdown.Item>
          <Dropdown.Item id="calc" textValue="Calculators">Calculators</Dropdown.Item>
          <Dropdown.Item id="checks" textValue="Physics checks">Physics checks</Dropdown.Item>
          <Dropdown.Item id="sound" textValue="Sound">{muted ? 'Turn sound on' : 'Mute sound'}</Dropdown.Item>
          <Dropdown.Item id="theme" textValue="Theme">Switch theme</Dropdown.Item>
          <Dropdown.Item id="keys" textValue="Keys" className="hide-touch">{help ? 'Hide keys' : 'Show keys'}</Dropdown.Item>
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  )

  // The band grows to fit its controls; everything that sits above it reads its real height.
  const hudRef = useRef<HTMLDivElement>(null)
  const bandRef = useRef<HTMLElement>(null)
  useEffect(() => {
    const hud = hudRef.current
    const band = bandRef.current
    if (!hud || !band) return
    const ro = new ResizeObserver(() => hud.style.setProperty('--band-h', `${Math.ceil(band.getBoundingClientRect().height)}px`))
    ro.observe(band)
    return () => ro.disconnect()
  }, [])

  const flightGroups = (
    <>
      <Panel title="Flight">
        <Row label="Altitude" value={fmt.distance(t[I.altitude])} />
        <Row label="Vertical speed" value={fmt.speed(t[I.verticalSpeed])} />
        <Row label="Surface speed" value={fmt.speed(t[I.surfaceSpeed])} />
        <Row label="Orbital speed" value={fmt.speed(t[I.orbitalSpeed])} />
        <Row label="Dynamic pressure" value={fmt.pressure(t[I.q])} />
      </Panel>
      <Panel title="Vehicle">
        <Row label="Mass" value={fmt.mass(t[I.mass])} />
        <Row label="TWR at full" value={fmt.fixed(t[I.twr])} />
        <Row label="Δv left" value={fmt.speed(t[I.dv])} />
        <Row label="Δv spent" value={fmt.speed(t[I.dvSpent])} />
      </Panel>
    </>
  )
  const orbitGroup = (
    <Panel title="Orbit" aside={around ?? undefined}>
      <Row label="Apoapsis" value={orb(() => fmt.distance(t[I.apoapsis]))} dim={!flying} />
      <Row label="Periapsis" value={orb(() => fmt.distance(t[I.periapsis]))} dim={!flying} />
      <Row label="Semi-major axis" value={orb(() => fmt.distance(t[I.sma]))} dim={!flying} />
      <Row label="Eccentricity" value={orb(() => fmt.fixed(t[I.ecc], 4))} dim={!flying} />
      <Row label="Inclination" value={orb(() => fmt.degrees(t[I.inc]))} dim={!flying} />
      <Row label="Period" value={orb(() => fmt.duration(t[I.period]))} dim={!flying} />
      <Row label="To apoapsis" value={orb(() => fmt.duration(t[I.timeToApo]))} dim={!flying} />
    </Panel>
  )

  return (
    <div ref={hudRef} className={`hud${inside ? ' inside' : ''}`}>
      {/* first, so every panel paints over the name tags */}
      {net && <Labels client={net} />}
      <SunMarker client={client} />
      <header className="strip glass">
        <div className="strip-left flex min-w-0 items-center gap-1">
          <span className="wordmark px-2">Orbital</span>
          <Picker
            label="Vessel"
            hideLabel
            variant="secondary"
            className="w-40"
            value={String(client.preset)}
            isDisabled={!client.canFly}
            options={client.presets.map((p, i) => ({ id: String(i), label: p.name }))}
            onChange={(id) => client.reset(Number(id))}
          />
          <Button size="sm" variant="ghost" className="optional" isDisabled={!client.canFly} onPress={() => client.reset(client.preset)}>
            Revert
          </Button>
          <span className="lab-wide mx-1 h-4 w-px bg-separator" />
          {labButtons}
        </div>

        <div className="flex items-baseline gap-2.5">
          <span className="value text-[17px] font-semibold tracking-wide">{clock}</span>
          <span className="caps">{status}</span>
        </div>

        <div className="strip-right flex min-w-0 items-center justify-end gap-1">
          <div role="group" className="flex items-center" aria-label={net ? 'Time warp. The room runs at the lowest warp anyone asked for' : 'Time warp'}>
            <Button size="sm" variant="ghost" isIconOnly isDisabled={!pilot} aria-label="Slower" onPress={() => client.setWarp(client.warpRequest() - 1)}>−</Button>
            <span className="value inline-flex min-w-14 items-center justify-center px-1 text-sm">
              {fmt.warp(actualWarp)}
              {wantWarp !== actualWarp && <span className="text-muted">&nbsp;/ {fmt.warp(wantWarp)}</span>}
            </span>
            <Button size="sm" variant="ghost" isIconOnly isDisabled={!pilot} aria-label="Faster" onPress={() => client.setWarp(client.warpRequest() + 1)}>+</Button>
          </div>
          <ToggleButton size="sm" variant="ghost" className="narrow-only" isSelected={sheet === 'data'} onChange={() => toggleSheet('data')}>
            Data
          </ToggleButton>
          {net?.voice.state === 'on' && (
            <ToggleButton size="sm" variant="ghost" isSelected={!net.voice.muted} onChange={(on) => net.voice.setMuted(!on)}>
              {net.voice.muted ? 'Muted' : 'Mic'}
            </ToggleButton>
          )}
          {net ? (
            <ToggleButton size="sm" variant="ghost" isSelected={sheet === 'room'} onChange={() => toggleSheet('room')}>
              Room {net.room || '…'}
            </ToggleButton>
          ) : (
            <Button size="sm" variant="ghost" onPress={onMultiplayer}>Solo</Button>
          )}
          <ToggleButton size="sm" variant="ghost" className="lab-wide" isSelected={!muted} onChange={toggleSound}>
            {muted ? 'Muted' : 'Sound'}
          </ToggleButton>
          <Button size="sm" variant="ghost" className="lab-wide" onPress={toggleTheme}>Theme</Button>
          <ToggleButton size="sm" variant="ghost" className="lab-wide hide-touch" isSelected={help} onChange={onHelp}>Keys</ToggleButton>
          {moreMenu}
        </div>
      </header>

      {notice && notice !== hideNotice && (
        <Alert status="default" className="glass absolute left-1/2 top-[calc(var(--strip-h)+10px)] w-[min(560px,calc(100%-24px))] -translate-x-1/2 items-center">
          <Alert.Content><Alert.Description>{notice}</Alert.Description></Alert.Content>
          <Button size="sm" variant="ghost" onPress={onMultiplayer}>Try again</Button>
          <Button size="sm" variant="ghost" onPress={() => setHideNotice(notice)}>Dismiss</Button>
        </Alert>
      )}

      {!inside && (
        <>
          <aside className="column left">{flightGroups}</aside>
          <aside className="column right">
            <Results client={client} />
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

      <footer ref={bandRef} className="band glass">
        {!inside && <Readout client={client} />}
        {!inside && <Timeline client={client} />}
        <div className="controls flex flex-col gap-1.5">
          <ToggleButtonGroup
            aria-label="Autopilot"
            size="sm"
            fullWidth
            selectionMode="single"
            disallowEmptySelection
            isDisabled={!pilot}
            selectedKeys={[String(t[I.mode])]}
            onSelectionChange={(keys) => {
              const k = [...keys][0]
              if (k === undefined) return
              // Solo, the Moon is the only open destination, so Transfer picks it.
              if (Number(k) === Mode.Transfer && !t[I.target] && !net) client.setTarget(Body.Moon)
              client.setMode(Number(k))
            }}
          >
            {MODES.map((m) => (
              <ToggleButton key={m.value} id={String(m.value)} isDisabled={m.value === Mode.Transfer && !t[I.target] && !!net}>
                <Kbd className="hide-touch">{m.key}</Kbd>
                {m.label}
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
          <ToggleButtonGroup
            aria-label="Camera"
            size="sm"
            fullWidth
            selectionMode="single"
            disallowEmptySelection
            selectedKeys={[cam]}
            onSelectionChange={(keys) => {
              const k = [...keys][0]
              if (k !== undefined) setCamMode(k as CamMode)
            }}
          >
            {CAMERAS.map((c) => <ToggleButton key={c.value} id={c.value}>{c.label}</ToggleButton>)}
          </ToggleButtonGroup>
        </div>
        <Button
          variant="primary"
          className="primary-action h-16 min-w-32 flex-col gap-0.5 text-[15px] font-semibold"
          isDisabled={primary.disabled}
          onPress={primary.run}
        >
          {primary.label}
          {pilot && <span className="hide-touch text-[10.5px] font-normal opacity-60">Space</span>}
        </Button>
      </footer>

      {help && (
        <Card className="floating glass left-[calc(var(--col-w)+20px)] gap-0 p-3">
          <span className="caps mb-1">Controls</span>
          {KEYS.map(([k, v]) => (
            <div className="row items-center" key={k}>
              <span className="label">{v}</span>
              <Kbd>{k}</Kbd>
            </div>
          ))}
        </Card>
      )}

      {net && sheet === 'room' && (
        <Card className="floating glass right-[10px] gap-3 p-3">
          <Destination client={net} />
          <div className="flex flex-col gap-1">
            <span className="caps">Room {net.room || '…'} · {net.roster.length}/8</span>
            <Crew client={net} bare />
          </div>
          <div className="flex justify-between">
            <Button size="sm" variant="ghost" onPress={() => { setSheet('none'); onMultiplayer() }}>Leave and fly solo</Button>
            <Button size="sm" variant="ghost" onPress={() => setSheet('none')}>Close</Button>
          </div>
        </Card>
      )}

      {sheet === 'data' && (
        <div className="floating right-[10px] flex flex-col gap-2" aria-label="Flight data">
          <Transfer client={client} />
          <Results client={client} />
          {orbitGroup}
          {flightGroups}
          <Button size="sm" variant="secondary" onPress={() => setSheet('none')}>Close</Button>
        </div>
      )}

      <ChecksPanel client={client} isOpen={dialog === 'checks'} onOpenChange={dialogState('checks')} />
      <WorldLab
        client={client}
        isOpen={dialog === 'lab'}
        onOpenChange={dialogState('lab')}
        onApplied={(w) => { setDialog('none'); onWorldApplied(w) }}
      />
      <Calculators client={client} isOpen={dialog === 'calc'} onOpenChange={dialogState('calc')} />
    </div>
  )
}
