import { Spinner } from '@heroui/react'
import { Canvas } from '@react-three/fiber'
import { useCallback, useEffect, useRef, useState } from 'react'
import { countdownLine, lineForEvent, rocketEvent, say, unlockAudio } from './audio'
import { Hud } from './cockpit/Hud'
import { MotionLook } from './cockpit/MotionLook'
import { Lobby, savedPilot } from './cockpit/Lobby'
import { NetClient, type JoinOptions } from './net/NetClient'
import { bindKeys } from './input'
import { World } from './scene/World'
import { setAirDensity } from './scene/atmosphere'
import { cycleCamMode } from './scene/view'
import { loadSim, type OrbitalSim } from './sim/bridge'
import { SimClient, type World as WorldParams } from './sim/client'
import { I, Mode, Phase } from './sim/layout'

function useSimClient() {
  const [sim, setSim] = useState<OrbitalSim | null>(null)
  const [client, setClient] = useState<SimClient | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    loadSim()
      .then((s) => {
        if (!live) return
        setSim(s)
        setClient(new SimClient(s))
      })
      .catch((e: unknown) => live && setError(e instanceof Error ? e.message : String(e)))
    return () => {
      live = false
    }
  }, [])
  return { sim, client, setClient, error }
}

function useControls(client: SimClient | null, toggleHelp: () => void) {
  useEffect(() => {
    if (!client) return
    const t = client.t
    return bindKeys({
      Space: () => (t[I.phase] === Phase.Prelaunch ? client.launch() : client.stage()),
      KeyZ: () => client.setThrottle(1),
      KeyX: () => client.setThrottle(0),
      Digit1: () => client.setMode(Mode.Manual),
      Digit2: () => client.setMode(Mode.Ascent),
      Digit3: () => client.setMode(Mode.Prograde),
      Digit4: () => client.setMode(Mode.Retrograde),
      Digit5: () => client.setMode(Mode.Transfer),
      Comma: () => client.setWarp(client.warpRequest() - 1),
      Period: () => client.setWarp(client.warpRequest() + 1),
      KeyC: cycleCamMode,
      KeyH: toggleHelp,
    })
  }, [client, toggleHelp])
}

function useCallouts(client: SimClient | null) {
  useEffect(() => {
    if (!client) return
    let last = -1
    let pilots = -1
    const offEvent = client.onEvent((e) => {
      rocketEvent(e.kind)
      say(lineForEvent(e.kind), e.kind === 'ignition')
    })
    const offTick = client.subscribe(() => {
      if (client instanceof NetClient && client.status === 'live') {
        const n = client.roster.length
        if (pilots >= 0 && n > pilots) say('joined')
        pilots = n
      }
      if (client.t[I.phase] !== Phase.Countdown) {
        last = -1
        return
      }
      const n = Math.ceil(client.t[I.countdown])
      if (n !== last) say(countdownLine(n), true)
      last = n
    })
    return () => {
      offEvent()
      offTick()
    }
  }, [client])
}

// Audio can only start from a user gesture. On phones a touch only counts once
// the finger lifts (it might have been a scroll), so listen for the end of a
// tap too, and keep listening: iOS suspends audio again after a call or when
// the app goes to the background.
const GESTURES = ['pointerdown', 'pointerup', 'touchend', 'click', 'keydown'] as const

function useAudioUnlock() {
  useEffect(() => {
    const unlock = () => unlockAudio()
    for (const g of GESTURES) window.addEventListener(g, unlock, { capture: true, passive: true })
    return () => {
      for (const g of GESTURES) window.removeEventListener(g, unlock, { capture: true })
    }
  }, [])
}

export default function App() {
  const { sim, client, setClient, error } = useSimClient()
  const [help, setHelp] = useState(false)
  const [lobby, setLobby] = useState<'closed' | 'start' | 'open'>('closed')
  const [notice, setNotice] = useState<string | null>(null)
  const [gen, setGen] = useState(0)
  const booted = useRef(false)
  const toggleHelp = useCallback(() => setHelp((h) => !h), [])
  useControls(client, toggleHelp)
  // Closing on swap and on unmount means a dropped client never lingers as a ghost pilot.
  useEffect(() => () => {
    if (client instanceof NetClient) client.close()
  }, [client])
  useCallouts(client)
  useAudioUnlock()

  // A room always flies real Earth, so put the local core back to defaults first.
  const join = useCallback((opts: JoinOptions) => {
    if (!sim) return
    sim.setWorld(sim.worldDefaults())
    setAirDensity(1.225)
    setClient(new NetClient(sim, opts))
    setGen((g) => g + 1)
    setLobby('closed')
    setNotice(null)
  }, [sim, setClient])

  const flySolo = useCallback((preset: number) => {
    if (!sim) return
    sim.reset(preset)
    setClient(new SimClient(sim))
    setGen((g) => g + 1)
  }, [sim, setClient])

  const worldApplied = useCallback((w: WorldParams) => {
    setAirDensity(w.rho0)
    setGen((g) => g + 1)
  }, [])

  // Multiplayer is the default: rejoin with the saved callsign, or ask for one.
  useEffect(() => {
    if (!client || booted.current) return
    booted.current = true
    const saved = savedPilot()
    if (saved.name) join({ ...saved, preset: client.preset })
    else setLobby('start')
  }, [client, join])

  // If the server never answers, fall back to flying alone instead of a dead screen.
  useEffect(() => {
    if (!(client instanceof NetClient)) return
    let done = false
    const off = client.subscribe(() => {
      if (!done && client.status === 'closed' && client.slot < 0) {
        done = true
        setNotice('Multiplayer server unreachable. Flying solo.')
        flySolo(client.preset)
      }
    })
    return () => {
      off()
    }
  }, [client, flySolo])

  if (!client) {
    return (
      <div className="splash grid place-content-center justify-items-center gap-3 text-center">
        <span className="wordmark">Orbital</span>
        {!error && <Spinner size="sm" />}
        <p className="text-sm text-muted">{error ? `Could not start the physics core: ${error}` : 'Loading the physics core…'}</p>
      </div>
    )
  }

  return (
    <div className="app">
      <Canvas shadows dpr={[1, 1.5]} gl={{ antialias: false, powerPreference: 'high-performance' }}>
        <World key={gen} client={client} />
      </Canvas>
      <Hud
        client={client}
        help={help}
        onHelp={setHelp}
        notice={notice}
        onMultiplayer={() => (client.online ? flySolo(client.preset) : setLobby('open'))}
        onWorldApplied={worldApplied}
      />
      <MotionLook />
      {lobby !== 'closed' && (
        <Lobby
          first={lobby === 'start'}
          presets={client.presets}
          preset={client.preset}
          onJoin={join}
          onClose={() => setLobby('closed')}
        />
      )}
    </div>
  )
}
