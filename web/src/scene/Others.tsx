import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import type { NetClient, OtherVessel } from '../net/NetClient'
import { Phase } from '../sim/layout'
import { labels, project, type LabelSpot } from './labels'
import { useSim, plumeGeometry, plumeMaterial } from './Rocket'
import { burningEngines, makeStack, orientAlong } from './vehicle'
import { relThree, toThree, view } from './view'
import { I } from '../sim/layout'

const axis = new THREE.Vector3()
const pos: [number, number, number] = [0, 0, 0]
const center = new THREE.Vector3()
const ray = new THREE.Vector3()

// behindPlanet reports whether the planet blocks the line of sight to a
// camera-relative point, so tags do not show through the Earth.
function behindPlanet(rel: THREE.Vector3, r: number) {
  relThree(center, 0, 0, 0)
  const len = rel.length()
  if (len === 0) return false
  ray.copy(rel).divideScalar(len)
  const tca = center.dot(ray)
  const d2 = center.lengthSq() - tca * tca
  if (d2 >= r * r) return false
  const t0 = tca - Math.sqrt(r * r - d2)
  return t0 > 0 && t0 < len - 2000
}

function Vessel({ client, slot }: { client: NetClient; slot: number }) {
  const other = client.others.find((o) => o.slot === slot) as OtherVessel
  const preset = client.presets[other.preset]
  const stack = useMemo(() => makeStack(preset), [preset])
  const engines = useMemo(() => preset.stages.map((_, i) => burningEngines(preset, i)), [preset])
  const most = Math.max(...engines.map((e) => e.spots.length))
  const material = useMemo(plumeMaterial, [])
  const group = useRef<THREE.Group>(null)
  const nozzles = useRef<(THREE.Mesh | null)[]>([])
  const size = useThree((s) => s.size)
  const spot = useMemo<LabelSpot>(() => ({ x: 0, y: 0, visible: false, distance: 0 }), [])

  useEffect(() => () => material.dispose(), [material])
  useEffect(() => {
    labels.set(slot, spot)
    return () => {
      labels.delete(slot)
    }
  }, [slot, spot])

  useFrame((state) => {
    const g = group.current
    const o = client.others.find((x) => x.slot === slot)
    if (!g || !o) return
    const stage = Math.max(0, Math.min(o.stage, preset.stages.length - 1))
    stack.setStage(stage)
    client.otherPosition(o, pos)
    relThree(g.position, pos[0], pos[1], pos[2])
    toThree(axis, o.dir[0], o.dir[1], o.dir[2])
    if (axis.lengthSq() > 0) orientAlong(g.quaternion, axis.normalize())
    g.visible = g.position.length() < view.nearLimit
    const t = client.t
    project(g.position, size.width, size.height, spot)
    if (spot.visible && behindPlanet(g.position, t[I.bodyRadius])) spot.visible = false
    spot.distance = Math.hypot(pos[0] - t[I.rx], pos[1] - t[I.ry], pos[2] - t[I.rz])

    const burning = o.burning && o.phase === Phase.Flying
    const { spots, lay } = engines[stage]
    nozzles.current.forEach((m, k) => {
      if (!m) return
      m.visible = burning && k < spots.length
      if (m.visible) m.position.set(spots[k].x, 0.02, spots[k].z)
    })
    if (burning) {
      const r = preset.stages[stage].diameter / 2
      const exit = lay.engines[0].exit
      const u = material.uniforms
      u.uExit.value = exit
      u.uLen.value = lay.vacuum ? exit * 20 : r * 6
      u.uExpand.value = lay.vacuum ? 5 : 2
      u.uBright.value = (lay.vacuum ? 0.8 : 2) * o.throttle
      u.uTime.value = state.clock.elapsedTime
      u.uSolid.value = lay.solid ? 1 : 0
    }
  }, -1)

  return (
    <group ref={group}>
      <primitive object={stack.group} />
      {Array.from({ length: most }, (_, k) => (
        <mesh
          key={k}
          ref={(m) => { nozzles.current[k] = m }}
          geometry={plumeGeometry}
          material={material}
          visible={false}
          frustumCulled={false}
          renderOrder={5}
        />
      ))}
    </group>
  )
}

// Others draws every other pilot in the room from the server's traffic snapshots.
export function Others({ client }: { client: NetClient }) {
  useSim(client)
  return (
    <>
      {client.others.map((o) => (
        <Vessel key={`${o.slot}-${o.preset}`} client={client} slot={o.slot} />
      ))}
    </>
  )
}

const dot = new THREE.SphereGeometry(1, 12, 6)
const dotMaterial = new THREE.MeshBasicMaterial({ color: '#a1a1aa' })

// OthersOnMap marks other vessels in the map view.
export function OthersOnMap({ client }: { client: NetClient }) {
  useSim(client)
  const refs = useRef<(THREE.Mesh | null)[]>([])
  useFrame(() => {
    const show = view.mode === 'map'
    client.others.forEach((o, i) => {
      const m = refs.current[i]
      if (!m) return
      m.visible = show
      if (!show) return
      client.otherPosition(o, pos)
      relThree(m.position, pos[0], pos[1], pos[2])
      m.scale.setScalar(view.camDistance * 0.003)
    })
  }, -1)
  return (
    <>
      {client.others.map((o, i) => (
        <mesh key={o.slot} ref={(m) => { refs.current[i] = m }} geometry={dot} material={dotMaterial} frustumCulled={false} />
      ))}
    </>
  )
}
