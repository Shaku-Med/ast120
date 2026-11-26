import { useFrame } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import type { NetClient } from '../net/NetClient'
import type { Preset, SimClient } from '../sim/client'
import { I, Phase } from '../sim/layout'
import { makeAstronaut, type Astronaut } from './astronaut'
import { coreIndex, stackHeight } from './vehicle'
import { view } from './view'

// Crew who are still walking out to the capsule, by player slot. The cockpit
// leaves their seats empty until they arrive.
export const walking = new Set<number>()

const SPEED = 1.25 // m/s, a suited walk
const WAIT = 1.2 // s in the elevator doorway before stepping out
const GAP = 1.6 // s between crew members leaving together

// crewArm works out the crew access arm walkway for a vessel, in the pad frame
// (X east, Y up, Z south). It must agree with the arm built in Pad.tsx.
export function crewArm(preset: Preset) {
  const tall = stackHeight(preset)
  const core = preset.stages[coreIndex(preset)]
  const r = core.diameter / 2
  const towerW = Math.max(4, core.diameter * 1.6)
  const towerZ = -(r + towerW / 2 + 4)
  const floor = tall - preset.payloadLength * 0.8 - 1.0
  return { floor, from: towerZ + towerW / 4, to: -r - 0.15 }
}

interface Walker {
  slot: number
  figure: Astronaut
  start: number // seconds on the walk clock
}

function crewSlots(client: SimClient): number[] {
  if (!client.online) return [0]
  const net = client as NetClient
  return net.vessel < 0 ? [] : net.crewOf(net.vessel).map((r) => r.slot)
}

// Boarding walks each newly arrived crew member out along the access arm and
// into the hatch, while the rocket is still on the pad. It lives in the pad group.
export function Boarding({ client, preset }: { client: SimClient; preset: Preset }) {
  const group = useRef<THREE.Group>(null)
  const walkers = useRef<Walker[]>([])
  const seen = useRef(new Set<number>())
  const vessel = useRef<number | null>(null)
  const clock = useRef(0)
  const arm = useMemo(() => crewArm(preset), [preset])

  useEffect(() => () => {
    for (const w of walkers.current) walking.delete(w.slot)
    walkers.current = []
    view.boarding = 0
  }, [])

  useFrame((_, delta) => {
    const g = group.current
    if (!g) return
    clock.current += Math.min(delta, 0.1)
    const now = clock.current
    const onPad = client.t[I.phase] !== Phase.Flying && client.t[I.phase] !== Phase.Ended
    const crew = crewSlots(client)
    const id = client.online ? (client as NetClient).vessel : 0

    // A different rocket: everyone already aboard stays seated, only you walk.
    if (vessel.current !== id) {
      vessel.current = id
      const self = client.online ? (client as NetClient).slot : 0
      seen.current = new Set(crew.filter((s) => s !== self))
      for (const w of walkers.current) {
        g.remove(w.figure.group)
        walking.delete(w.slot)
      }
      walkers.current = []
    }

    for (const slot of crew) {
      if (seen.current.has(slot)) continue
      seen.current.add(slot)
      if (!onPad) continue
      const last = walkers.current.at(-1)
      const figure = makeAstronaut()
      g.add(figure.group)
      walkers.current.push({ slot, figure, start: Math.max(now, (last?.start ?? -Infinity) + GAP) })
      walking.add(slot)
    }
    for (const slot of seen.current) if (!crew.includes(slot)) seen.current.delete(slot)

    const len = arm.to - arm.from
    walkers.current = walkers.current.filter((w) => {
      const s = (now - w.start - WAIT) * SPEED
      const gone = !crew.includes(w.slot) || !onPad || s > len + 0.6
      if (gone) {
        g.remove(w.figure.group)
        walking.delete(w.slot)
        return false
      }
      const f = w.figure.group
      f.visible = now >= w.start
      // Walk south along the arm, then duck through the hatch into the capsule.
      const along = Math.max(0, Math.min(len, s))
      const duck = Math.max(0, s - len)
      f.position.set(0, arm.floor - duck * 0.5, arm.from + along + duck)
      f.rotation.set(duck * 0.6, 0, 0)
      const moving = s > 0 && s < len + 0.6 ? 1 : 0
      w.figure.walk(s * 4.2, moving)
      return true
    })

    // Ease the chase camera in on the arm while anyone is walking out.
    const want = walkers.current.length > 0 && client.t[I.phase] === Phase.Prelaunch ? 1 : 0
    view.armHeight = arm.floor + 1
    view.boarding += Math.sign(want - view.boarding) * Math.min(Math.abs(want - view.boarding), delta / 1.5)
  })

  return <group ref={group} />
}
