import { useFrame } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import type { NetClient } from '../net/NetClient'
import { padLongitude } from '../net/protocol'
import type { Preset, SimClient } from '../sim/client'
import { I } from '../sim/layout'
import { Boarding, crewArm } from './Boarding'
import { useSim } from './Rocket'
import { coreIndex, stackHeight, stageLayout } from './vehicle'
import { relThree, toThree, view } from './view'

// Pad local frame: X east, Y up, Z south. The flame trench runs east to west and
// the tower stands on the north side.
const APRON = 150

function apronTexture() {
  const S = 1024
  const c = document.createElement('canvas')
  c.width = S
  c.height = S
  const g = c.getContext('2d')!
  let seed = 3
  const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646
  g.fillStyle = '#86837c'
  g.fillRect(0, 0, S, S)
  for (let k = 0; k < 60000; k++) {
    const v = 105 + Math.floor(rand() * 50)
    g.fillStyle = `rgba(${v},${v - 2},${v - 6},0.35)`
    g.fillRect(rand() * S, rand() * S, 1 + rand() * 2, 1 + rand() * 2)
  }
  g.filter = 'blur(10px)'
  for (let k = 0; k < 70; k++) {
    g.fillStyle = `rgba(70,66,60,${0.05 + rand() * 0.1})`
    g.beginPath()
    g.ellipse(rand() * S, rand() * S, 10 + rand() * 60, 6 + rand() * 30, rand() * 3, 0, Math.PI * 2)
    g.fill()
  }
  g.filter = 'none'
  g.strokeStyle = 'rgba(60,58,54,0.55)'
  g.lineWidth = 2
  const slab = S / 15
  for (let i = 1; i < 15; i++) {
    g.beginPath()
    g.moveTo(i * slab, 0)
    g.lineTo(i * slab, S)
    g.moveTo(0, i * slab)
    g.lineTo(S, i * slab)
    g.stroke()
  }
  // Scorch from past launches, stretched along the trench.
  g.save()
  g.translate(S / 2, S / 2)
  g.scale(2.4, 1)
  const burn = g.createRadialGradient(0, 0, 4, 0, 0, S * 0.2)
  burn.addColorStop(0, 'rgba(22,20,18,0.85)')
  burn.addColorStop(0.5, 'rgba(40,36,32,0.45)')
  burn.addColorStop(1, 'rgba(60,55,50,0)')
  g.fillStyle = burn
  g.beginPath()
  g.arc(0, 0, S * 0.2, 0, Math.PI * 2)
  g.fill()
  g.restore()
  // Trench opening along X through the middle.
  g.fillStyle = '#1b1a19'
  g.fillRect(S * 0.3, S / 2 - S * 0.03, S * 0.4, S * 0.06)
  g.fillStyle = 'rgba(80,78,72,0.9)'
  for (let x = S * 0.3; x < S * 0.7; x += 10) g.fillRect(x, S / 2 - S * 0.03, 3, S * 0.06)
  // Painted safety lines and a tie down ring.
  g.strokeStyle = 'rgba(230,226,214,0.7)'
  g.lineWidth = 3
  g.strokeRect(S * 0.08, S * 0.08, S * 0.84, S * 0.84)
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = 8
  return tex
}

// The apron is coplanar with the ground under it; the offset keeps it on top.
function apronTop() {
  return new THREE.MeshStandardMaterial({ map: apronTexture(), roughness: 0.92, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 })
}

const steel = new THREE.MeshStandardMaterial({ color: '#7d8084', roughness: 0.55, metalness: 0.7 })
const darkSteel = new THREE.MeshStandardMaterial({ color: '#3b3c3e', roughness: 0.5, metalness: 0.75 })
const painted = new THREE.MeshStandardMaterial({ color: '#d9d6cf', roughness: 0.6 })
const asphalt = new THREE.MeshStandardMaterial({ color: '#2d2c2a', roughness: 0.95, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 })
const wire = new THREE.LineBasicMaterial({ color: '#55575a', transparent: true, opacity: 0.35 })

// A square lattice tower from thin boxes, drawn as one instanced mesh.
function latticeTower(width: number, height: number) {
  const level = 4
  const levels = Math.ceil(height / level)
  const parts: THREE.Matrix4[] = []
  const beam = 0.28
  const m = new THREE.Matrix4()
  const q = new THREE.Quaternion()
  const s = new THREE.Vector3()
  const p = new THREE.Vector3()
  const add = (a: THREE.Vector3, b: THREE.Vector3, thick: number) => {
    const d = new THREE.Vector3().subVectors(b, a)
    const len = d.length()
    q.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize())
    p.addVectors(a, b).multiplyScalar(0.5)
    s.set(thick, len, thick)
    parts.push(m.clone().compose(p, q, s))
  }
  const h = width / 2
  const corners = [
    [-h, -h],
    [h, -h],
    [h, h],
    [-h, h],
  ]
  for (const [x, z] of corners) add(new THREE.Vector3(x, 0, z), new THREE.Vector3(x, levels * level, z), beam * 1.8)
  for (let k = 0; k <= levels; k++) {
    const y = k * level
    for (let c = 0; c < 4; c++) {
      const [x0, z0] = corners[c]
      const [x1, z1] = corners[(c + 1) % 4]
      add(new THREE.Vector3(x0, y, z0), new THREE.Vector3(x1, y, z1), beam)
      if (k < levels) {
        const flip = (k + c) % 2 === 0
        add(new THREE.Vector3(x0, flip ? y : y + level, z0), new THREE.Vector3(x1, flip ? y + level : y, z1), beam * 0.7)
      }
    }
  }
  const geo = new THREE.BoxGeometry(1, 1, 1)
  const mesh = new THREE.InstancedMesh(geo, steel, parts.length)
  parts.forEach((pm, i) => mesh.setMatrixAt(i, pm))
  mesh.castShadow = true
  mesh.receiveShadow = true
  return mesh
}

function catenary(a: THREE.Vector3, b: THREE.Vector3, sag: number) {
  const pts: THREE.Vector3[] = []
  for (let i = 0; i <= 24; i++) {
    const f = i / 24
    const pt = new THREE.Vector3().lerpVectors(a, b, f)
    pt.y -= sag * 4 * f * (1 - f)
    pts.push(pt)
  }
  return new THREE.BufferGeometry().setFromPoints(pts)
}

// The crew access arm: an open grated walkway with handrails, ending in a small
// white room that seals against the capsule hatch.
function crewWalkway(arm: ReturnType<typeof crewArm>, z0: number, z1: number) {
  const g = new THREE.Group()
  const len = z1 - z0
  const room = 2.2
  const add = (w: number, h: number, d: number, x: number, y: number, z: number, m: THREE.Material) => {
    const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m)
    b.position.set(x, y, z)
    b.castShadow = true
    b.receiveShadow = true
    g.add(b)
  }
  add(1.6, 0.18, len, 0, arm.floor - 0.09, z0 + len / 2, darkSteel)
  for (const side of [-1, 1]) {
    add(0.06, 0.06, len - room, side * 0.78, arm.floor + 1.05, z0 + (len - room) / 2, darkSteel)
    add(0.04, 0.04, len - room, side * 0.78, arm.floor + 0.55, z0 + (len - room) / 2, darkSteel)
    for (let s = 0; s <= len - room; s += 1.5) add(0.05, 1.05, 0.05, side * 0.78, arm.floor + 0.52, z0 + s, darkSteel)
    add(0.12, 0.6, len, side * 0.7, arm.floor - 0.45, z0 + len / 2, darkSteel)
  }
  // White room walls and roof, open toward the tower.
  for (const side of [-1, 1]) add(0.08, 2.3, room, side * 0.8, arm.floor + 1.15, z1 - room / 2, painted)
  add(1.68, 0.08, room, 0, arm.floor + 2.3, z1 - room / 2, painted)
  return g
}

function buildComplex(preset: Preset) {
  const g = new THREE.Group()
  const tall = stackHeight(preset)
  const ci = coreIndex(preset)
  const base = preset.stages[ci]
  const r = base.diameter / 2
  const bell = stageLayout(base, ci, preset).bell

  const apron = new THREE.Mesh(
    new THREE.BoxGeometry(APRON, 1.2, APRON),
    [painted, painted, apronTop(), painted, painted, painted],
  )
  apron.position.y = -0.5
  apron.receiveShadow = true
  g.add(apron)

  // Trench walls just below the grate so the opening has depth.
  const trench = new THREE.Mesh(new THREE.BoxGeometry(APRON * 0.4, 6, APRON * 0.06), new THREE.MeshStandardMaterial({ color: '#141312', roughness: 1 }))
  trench.position.y = -3.05
  g.add(trench)

  // Launch mount: four hold down posts around the engines and a ring at the skirt.
  const postH = bell * 0.85
  for (let k = 0; k < 4; k++) {
    const a = (k * Math.PI) / 2 + Math.PI / 4
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.5, postH, 0.5), darkSteel)
    post.position.set(Math.cos(a) * (r + 0.5), postH / 2, Math.sin(a) * (r + 0.5))
    post.castShadow = true
    g.add(post)
  }
  const ring = new THREE.Mesh(new THREE.TorusGeometry(r + 0.45, 0.18, 10, 48), darkSteel)
  ring.rotation.x = Math.PI / 2
  ring.position.y = postH
  ring.castShadow = true
  g.add(ring)

  const towerW = Math.max(4, base.diameter * 1.6)
  const towerH = tall * 1.12
  const towerZ = -(r + towerW / 2 + 4)
  const tower = latticeTower(towerW, towerH)
  tower.position.set(0, 0, towerZ)
  g.add(tower)

  // Swing arms: crew access near the top, umbilicals lower down.
  const reach = -towerZ - towerW / 2 - r
  const arms = [tall - preset.payloadLength * 0.8, tall * 0.55, tall * 0.22]
  arms.forEach((y, k) => {
    if (k === 0) return
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.6, reach), darkSteel)
    arm.position.set(0, y, towerZ + towerW / 2 + reach / 2)
    arm.castShadow = true
    g.add(arm)
  })
  g.add(crewWalkway(crewArm(preset), towerZ + towerW / 2, -r))
  const cab = new THREE.Mesh(new THREE.BoxGeometry(towerW * 0.9, 3.2, towerW * 0.9), painted)
  cab.position.set(0, towerH + 1.6, towerZ)
  cab.castShadow = true
  g.add(cab)

  // Lightning protection: three masts on a wide triangle with catenary wires.
  const mastH = towerH * 1.45
  const mastR = 70
  const tops: THREE.Vector3[] = []
  for (let k = 0; k < 3; k++) {
    const a = (k / 3) * Math.PI * 2 + 0.4
    const x = Math.cos(a) * mastR
    const z = Math.sin(a) * mastR
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 1.4, mastH, 10), steel)
    mast.position.set(x, mastH / 2, z)
    mast.castShadow = true
    g.add(mast)
    tops.push(new THREE.Vector3(x, mastH, z))
  }
  for (let k = 0; k < 3; k++) {
    g.add(new THREE.Line(catenary(tops[k], tops[(k + 1) % 3], mastH * 0.25), wire))
    const ground = tops[k].clone().multiplyScalar(1.7)
    ground.y = 0
    g.add(new THREE.Line(catenary(tops[k], ground, 4), wire))
  }

  // Water tower for the deluge system.
  const wt = new THREE.Group()
  const legs = 18
  for (let k = 0; k < 4; k++) {
    const a = (k * Math.PI) / 2 + Math.PI / 4
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.5, legs, 8), steel)
    leg.position.set(Math.cos(a) * 5, legs / 2, Math.sin(a) * 5)
    leg.rotation.z = Math.cos(a) * -0.05
    leg.rotation.x = Math.sin(a) * 0.05
    wt.add(leg)
  }
  const tank = new THREE.Mesh(new THREE.SphereGeometry(7.5, 32, 20), painted)
  tank.position.y = legs + 6
  tank.castShadow = true
  wt.add(tank)
  wt.position.set(-170, 0, 120)
  g.add(wt)

  // Access road heading south west.
  const road = new THREE.Mesh(new THREE.PlaneGeometry(9, 700), asphalt)
  road.rotation.x = -Math.PI / 2
  road.rotation.z = 0.6
  road.position.set(-APRON / 2 - 0.565 * 350, 0.02, APRON / 2 + 0.825 * 350)
  road.receiveShadow = true
  g.add(road)

  // Flood light poles on the apron corners.
  for (let k = 0; k < 4; k++) {
    const a = (k * Math.PI) / 2 + Math.PI / 4
    const x = Math.cos(a) * APRON * 0.46
    const z = Math.sin(a) * APRON * 0.46
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.25, 22, 8), steel)
    pole.position.set(x, 11, z)
    pole.castShadow = true
    const head = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.8, 0.6), darkSteel)
    head.position.set(x, 22, z)
    head.lookAt(0, 0, 0)
    g.add(pole, head)
  }
  return g
}

function disposeComplex(o: THREE.Object3D) {
  const shared = new Set<THREE.Material>([steel, darkSteel, painted, asphalt, wire])
  o.traverse((c) => {
    if (c instanceof THREE.Mesh || c instanceof THREE.Line) {
      c.geometry.dispose()
      const mats = Array.isArray(c.material) ? c.material : [c.material]
      for (const m of mats) {
        if (shared.has(m)) continue
        ;(m as THREE.MeshStandardMaterial).map?.dispose()
        m.dispose()
      }
    }
  })
}

const up = new THREE.Vector3()
const east = new THREE.Vector3()
const south = new THREE.Vector3()
const basis = new THREE.Matrix4()

// The pad is fixed to the ground at longitude 0 on the equator and turns with the planet.
export function Pad({ client }: { client: SimClient }) {
  useSim(client)
  const ref = useRef<THREE.Group>(null)
  const preset = client.presets[client.preset]
  const complex = useMemo(() => buildComplex(preset), [preset])
  useEffect(() => () => disposeComplex(complex), [complex])

  useFrame(() => {
    const t = client.t
    const g = ref.current
    if (!g) return
    const a = t[I.bodyRotation] + t[I.padLon]
    const R = t[I.bodyRadius]
    relThree(g.position, R * Math.cos(a), R * Math.sin(a), 0)
    toThree(up, Math.cos(a), Math.sin(a), 0)
    toThree(east, -Math.sin(a), Math.cos(a), 0)
    south.crossVectors(east, up)
    basis.makeBasis(east, up, south)
    g.quaternion.setFromRotationMatrix(basis)
    g.visible = g.position.length() < view.nearLimit + 500
  }, -1)

  return (
    <group ref={ref}>
      <primitive object={complex} />
      <Boarding client={client} preset={preset} />
    </group>
  )
}

const complexes = new Map<string, THREE.Group>()

// Other people's pads in the same complex share one build per vessel type;
// each pad is a clone that reuses its geometry and textures.
function sharedComplex(preset: Preset) {
  let c = complexes.get(preset.name)
  if (!c) {
    c = buildComplex(preset)
    complexes.set(preset.name, c)
  }
  return c
}

function OtherPad({ client, id, preset }: { client: SimClient; id: number; preset: Preset }) {
  const ref = useRef<THREE.Group>(null)
  const model = useMemo(() => sharedComplex(preset).clone(), [preset])
  const lon = padLongitude(id)
  useFrame(() => {
    const t = client.t
    const g = ref.current
    if (!g) return
    const a = t[I.bodyRotation] + lon
    const R = t[I.bodyRadius]
    relThree(g.position, R * Math.cos(a), R * Math.sin(a), 0)
    toThree(up, Math.cos(a), Math.sin(a), 0)
    toThree(east, -Math.sin(a), Math.cos(a), 0)
    south.crossVectors(east, up)
    basis.makeBasis(east, up, south)
    g.quaternion.setFromRotationMatrix(basis)
    g.visible = g.position.length() < view.nearLimit + 500
  }, -1)
  return (
    <group ref={ref}>
      <primitive object={model} />
    </group>
  )
}

// OtherPads draws the pad under every other rocket in the room, so you can see
// their towers across the complex and watch them lift off.
export function OtherPads({ client }: { client: NetClient }) {
  useSim(client)
  return (
    <>
      {client.others.map((o) => {
        const preset = client.presets[o.preset]
        return preset ? <OtherPad key={`${o.slot}-${preset.name}`} client={client} id={o.slot} preset={preset} /> : null
      })}
    </>
  )
}
