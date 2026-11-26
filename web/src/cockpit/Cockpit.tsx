import { useFrame } from '@react-three/fiber'
import { useEffect, useMemo, useRef, type RefObject } from 'react'
import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'
import type { NetClient } from '../net/NetClient'
import { makeAstronaut } from '../scene/astronaut'
import { walking } from '../scene/Boarding'
import { useSim } from '../scene/Rocket'
import { view } from '../scene/view'
import type { SimClient } from '../sim/client'
import { I, Mode, Phase } from '../sim/layout'
import { drawFlight, drawPropulsion, drawTrajectory, palette, SCREEN_H, SCREEN_W } from './instruments'

// A four seat capsule modelled on current crew vehicles: a conical pressure shell
// with padded wall panels and deep windows, a slanted console with three glass
// displays and a strip of hardware buttons, and the crew seats in one row.
//
// Cabin frame: the capsule axis is Z (nose toward −Z), the seat row sits at z = 0
// and each crew member's eyes are at SEATS[i].

export const SEATS: [number, number, number][] = [
  [-0.31, -0.12, 0],
  [0.31, -0.12, 0],
  [-0.93, -0.12, 0.04],
  [0.93, -0.12, 0.04],
]

const FRONT_Z = -1.45
const BACK_Z = 0.9
const FRONT_R = 0.92
const BACK_R = 1.72
const LENGTH = BACK_Z - FRONT_Z
const SLANT = Math.hypot(LENGTH, BACK_R - FRONT_R)
const radiusAt = (z: number) => FRONT_R + ((z - FRONT_Z) / LENGTH) * (BACK_R - FRONT_R)

interface Window { theta: number; z: number; r: number }
const WINDOWS: Window[] = [
  { theta: Math.PI / 2, z: -0.5, r: 0.14 },
  { theta: -Math.PI / 2, z: -0.5, r: 0.14 },
  { theta: 0.62, z: -1.0, r: 0.1 },
  { theta: -0.62, z: -1.0, r: 0.1 },
]
const HATCH_R = 0.24

const TEX_W = 2048
const TEX_H = 1024

function canvas(w: number, h: number) {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const ctx = c.getContext('2d') as CanvasRenderingContext2D
  return { c, ctx }
}

// Window centre and inward normal on the cone, in cabin coordinates.
function windowFrame(w: Window) {
  const r = radiusAt(w.z)
  const radial = new THREE.Vector3(Math.sin(w.theta), Math.cos(w.theta), 0)
  const p = radial.clone().multiplyScalar(r).setZ(w.z)
  const drdz = (BACK_R - FRONT_R) / LENGTH
  const outward = radial.clone().setZ(-drdz).normalize()
  return { p, outward }
}

function wallTextures() {
  const { c, ctx } = canvas(TEX_W, TEX_H)
  const base = '#d6d7d9'
  ctx.fillStyle = base
  ctx.fillRect(0, 0, TEX_W, TEX_H)
  const cols = 28
  const rows = [0, 0.16, 0.42, 0.7, 0.86, 1]
  let seed = 11
  const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646
  for (let i = 0; i < cols; i++) {
    for (let j = 0; j < rows.length - 1; j++) {
      const x = (i / cols) * TEX_W + 5
      const y = rows[j] * TEX_H + 5
      const w = TEX_W / cols - 10
      const h = (rows[j + 1] - rows[j]) * TEX_H - 10
      // Padded panels: lighter in the middle, a soft seam all round.
      const g = ctx.createLinearGradient(x, y, x, y + h)
      g.addColorStop(0, '#cfd0d2')
      g.addColorStop(0.5, '#e2e3e4')
      g.addColorStop(1, '#c9cacc')
      ctx.fillStyle = g
      ctx.beginPath()
      ctx.roundRect(x, y, w, h, 10)
      ctx.fill()
      ctx.strokeStyle = '#b4b5b8'
      ctx.lineWidth = 3
      ctx.stroke()
      if (j === 2 && i % 3 === 0) {
        // Quilted hex stitching on the mid panels.
        ctx.save()
        ctx.beginPath()
        ctx.roundRect(x + 6, y + 6, w - 12, h - 12, 8)
        ctx.clip()
        ctx.strokeStyle = 'rgba(120,122,128,0.22)'
        ctx.lineWidth = 1.5
        const s = 14
        for (let yy = y; yy < y + h; yy += s * 1.5) {
          for (let xx = x + ((yy / (s * 1.5)) % 2) * s * 0.866; xx < x + w; xx += s * 1.732) {
            ctx.beginPath()
            for (let k = 0; k < 6; k++) {
              const a = (Math.PI / 3) * k + Math.PI / 6
              ctx.lineTo(xx + Math.cos(a) * s, yy + Math.sin(a) * s)
            }
            ctx.closePath()
            ctx.stroke()
          }
        }
        ctx.restore()
      }
      if (rand() < 0.16) {
        ctx.fillStyle = '#3d3e42'
        ctx.beginPath()
        ctx.roundRect(x + w * 0.3, y + h * 0.35, w * 0.4, Math.min(28, h * 0.25), 4)
        ctx.fill()
      }
      if (rand() < 0.12) {
        ctx.fillStyle = '#f4f4f2'
        ctx.fillRect(x + 10, y + h - 30, w * 0.7, 18)
        ctx.strokeStyle = '#8a8b8f'
        ctx.lineWidth = 1
        ctx.strokeRect(x + 10, y + h - 30, w * 0.7, 18)
        ctx.fillStyle = '#26272a'
        ctx.font = '600 11px ui-monospace, Consolas, monospace'
        const labels = ['STOWAGE C' + (i % 9), 'HANDHOLD', 'VENT', 'PNL A' + (10 + j), 'FIRE PORT', 'CABLE RUN']
        ctx.fillText(labels[Math.floor(rand() * labels.length)], x + 14, y + h - 17)
      }
    }
  }

  const { c: a, ctx: actx } = canvas(TEX_W, TEX_H)
  actx.fillStyle = '#fff'
  actx.fillRect(0, 0, TEX_W, TEX_H)
  for (const w of WINDOWS) {
    const u = (((w.theta / (Math.PI * 2)) % 1) + 1) % 1
    const v = (w.z - FRONT_Z) / LENGTH
    const rx = (w.r / (2 * Math.PI * radiusAt(w.z))) * TEX_W
    const ry = (w.r / SLANT) * TEX_H
    actx.fillStyle = '#000'
    actx.beginPath()
    actx.ellipse(u * TEX_W, v * TEX_H, rx, ry, 0, 0, Math.PI * 2)
    actx.fill()
    // Darker gasket around each opening.
    ctx.fillStyle = '#7d7e82'
    ctx.beginPath()
    ctx.ellipse(u * TEX_W, v * TEX_H, rx * 1.5, ry * 1.5, 0, 0, Math.PI * 2)
    ctx.fill()
  }
  const map = new THREE.CanvasTexture(c)
  map.colorSpace = THREE.SRGBColorSpace
  map.anisotropy = 8
  map.wrapS = THREE.RepeatWrapping
  const alpha = new THREE.CanvasTexture(a)
  alpha.wrapS = THREE.RepeatWrapping
  return { map, alpha }
}

function stripeTexture() {
  const { c, ctx } = canvas(128, 32)
  ctx.fillStyle = '#e8e8e6'
  ctx.fillRect(0, 0, 128, 32)
  ctx.fillStyle = '#18181a'
  for (let x = -32; x < 160; x += 24) {
    ctx.beginPath()
    ctx.moveTo(x, 32)
    ctx.lineTo(x + 12, 32)
    ctx.lineTo(x + 44, 0)
    ctx.lineTo(x + 32, 0)
    ctx.fill()
  }
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  return t
}

// Console layout, in console space: x across, y up, front face at z = +0.03.
const CONSOLE_W = 1.44
const CONSOLE_H = 0.44
const SCREEN = { w: 0.38, h: 0.38 * (SCREEN_H / SCREEN_W), y: 0.05 }
const SCREEN_X = [-0.42, 0, 0.42]
const STRIP_Y = -0.15

interface Button { x: number; label: string; lit?: (t: Float64Array) => number }
const burning = (t: Float64Array) => t[I.phase] === Phase.Flying && t[I.throttle] > 0 && t[I.stageFuel] > 0
const BUTTONS: Button[] = [
  ...['CAB LT', 'PNL LT', 'AUDIO', 'COMM', 'FANS', 'CO2 SCR'].map((label, i) => ({ x: -0.64 + i * 0.05, label })),
  { x: -0.29, label: 'MAN', lit: (t) => +(t[I.mode] === Mode.Manual) },
  { x: -0.24, label: 'ASC', lit: (t) => +(t[I.mode] === Mode.Ascent) },
  { x: -0.19, label: 'PRO', lit: (t) => +(t[I.mode] === Mode.Prograde) },
  { x: -0.14, label: 'RET', lit: (t) => +(t[I.mode] === Mode.Retrograde) },
  { x: 0.14, label: 'ENG', lit: (t) => +burning(t) },
  { x: 0.19, label: 'STG', lit: (t) => +(t[I.phase] === Phase.Flying && t[I.stage] < t[I.stages] - 1) },
  { x: 0.24, label: 'WARP', lit: (t) => +(t[I.warp] > 1) },
  { x: 0.29, label: 'CAUT', lit: (t) => (burning(t) && t[I.stageFuel] < 0.1) || t[I.q] > 35000 ? 2 : 0 },
  ...['DOCK', 'CAM', 'SAFE', 'DEORB', 'TRUNK', 'ABORT ARM'].map((label, i) => ({ x: 0.39 + i * 0.05, label })),
]

function labelTexture() {
  const W = 4096
  const H = 64
  const { c, ctx } = canvas(W, H)
  ctx.clearRect(0, 0, W, H)
  ctx.font = '600 15px ui-sans-serif, system-ui, "Segoe UI", sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const toPx = (x: number) => ((x + CONSOLE_W / 2) / CONSOLE_W) * W
  for (const b of BUTTONS) {
    ctx.fillStyle = '#d9d9d6'
    ctx.fillText(b.label, toPx(b.x), H / 2, 120)
  }
  ctx.fillStyle = '#e5484d'
  ctx.font = '700 17px ui-sans-serif, system-ui, sans-serif'
  ctx.fillText('ABORT', toPx(0), H / 2)
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  t.anisotropy = 8
  return t
}

const shellPlain = new THREE.MeshStandardMaterial({ color: '#d4d5d7', roughness: 0.85, side: THREE.DoubleSide })
const darkTrim = new THREE.MeshStandardMaterial({ color: '#3a3b3f', roughness: 0.45, metalness: 0.4 })
const consoleMat = new THREE.MeshStandardMaterial({ color: '#25262a', roughness: 0.55, metalness: 0.25 })
const bezelMat = new THREE.MeshStandardMaterial({ color: '#0c0c0e', roughness: 0.28, metalness: 0.2 })
const capMat = new THREE.MeshStandardMaterial({ color: '#4a4b50', roughness: 0.5, metalness: 0.2 })
const seatShell = new THREE.MeshStandardMaterial({ color: '#e6e6e3', roughness: 0.55 })
const cushion = new THREE.MeshStandardMaterial({ color: '#2a2b2f', roughness: 0.92 })
const metal = new THREE.MeshStandardMaterial({ color: '#9a9ca1', roughness: 0.35, metalness: 0.7 })
const ledMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(3, 3.05, 3.2), toneMapped: false })

function shadowed<T extends THREE.Object3D>(o: T) {
  o.traverse((m) => {
    if ((m as THREE.Mesh).isMesh) {
      m.castShadow = true
      m.receiveShadow = true
    }
  })
  return o
}

function buildSeat(own: boolean) {
  const g = new THREE.Group()
  const back = new THREE.Mesh(new RoundedBoxGeometry(0.5, 0.78, 0.07, 3, 0.03), seatShell)
  back.position.set(0, -0.36, 0.17)
  const pad = new THREE.Mesh(new RoundedBoxGeometry(0.4, 0.66, 0.05, 3, 0.02), cushion)
  pad.position.set(0, -0.34, 0.12)
  const headrest = new THREE.Mesh(new RoundedBoxGeometry(0.34, 0.26, 0.1, 3, 0.04), seatShell)
  headrest.position.set(0, 0.02, 0.15)
  const wings = [-1, 1].map((s) => {
    const w = new THREE.Mesh(new RoundedBoxGeometry(0.05, 0.24, 0.2, 3, 0.02), seatShell)
    w.position.set(s * 0.19, 0.0, 0.07)
    return w
  })
  const thigh = new THREE.Mesh(new RoundedBoxGeometry(0.46, 0.07, 0.5, 3, 0.03), seatShell)
  thigh.position.set(0, -0.76, -0.12)
  thigh.rotation.x = -0.25
  const rails = [-1, 1].map((s) => {
    const r = new THREE.Mesh(new RoundedBoxGeometry(0.04, 0.05, 0.42, 2, 0.015), metal)
    r.position.set(s * 0.27, -0.42, -0.06)
    return r
  })
  g.add(headrest, ...wings, ...rails)
  if (!own) g.add(back, pad, thigh)
  return shadowed(g)
}

export interface CockpitCrew {
  seat: number // the viewer's seat
  others: number[] // seats taken by other crew members already aboard
}

function useCabinCrew(client: SimClient): CockpitCrew {
  useSim(client)
  if (!client.online) return { seat: 0, others: [] }
  const net = client as NetClient
  const crew = net.crewOf(net.vessel)
  const seat = crew.find((r) => r.slot === net.slot)?.seat ?? 0
  return { seat, others: crew.filter((r) => r.slot !== net.slot && !walking.has(r.slot)).map((r) => r.seat) }
}

const shake = new THREE.Vector3()

export function Cockpit({ client }: { client: SimClient }) {
  const crew = useCabinCrew(client)
  const root = useRef<THREE.Group>(null)
  const cabin = useRef<THREE.Group>(null)
  const lamps = useRef<THREE.InstancedMesh>(null)
  const { seat, others } = crew

  const screens = useMemo(
    () => [0, 1, 2].map(() => {
      const { c } = canvas(SCREEN_W, SCREEN_H)
      const tex = new THREE.CanvasTexture(c)
      tex.colorSpace = THREE.SRGBColorSpace
      tex.anisotropy = 8
      return { c, tex }
    }),
    [],
  )
  const walls = useMemo(wallTextures, [])
  const labels = useMemo(labelTexture, [])
  const stripes = useMemo(stripeTexture, [])
  const shellMat = useMemo(
    () => new THREE.MeshStandardMaterial({
      map: walls.map, alphaMap: walls.alpha, alphaTest: 0.5, side: THREE.DoubleSide, shadowSide: THREE.DoubleSide, roughness: 0.82,
    }),
    [walls],
  )

  const shell = useMemo(() => {
    const g = new THREE.CylinderGeometry(FRONT_R, BACK_R, LENGTH, 96, 24, true)
    g.rotateX(-Math.PI / 2)
    g.translate(0, 0, (FRONT_Z + BACK_Z) / 2)
    return g
  }, [])

  const windows = useMemo(() => WINDOWS.map((w) => {
    const { p, outward } = windowFrame(w)
    const ring = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), outward)
    const tube = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), outward)
    return { w, p, outward, ring, tube }
  }), [])

  const avatars = useMemo(() => [0, 1, 2, 3].map(() => {
    const a = makeAstronaut()
    a.seated()
    return a
  }), [])

  const seatModels = useMemo(() => SEATS.map((_, i) => buildSeat(i === seat)), [seat])
  const history = useRef<number[]>([])
  const frame = useRef(0)
  const acc = useRef(0)

  useEffect(() => () => {
    screens.forEach((s) => s.tex.dispose())
    walls.map.dispose()
    walls.alpha.dispose()
    labels.dispose()
    stripes.dispose()
    shellMat.dispose()
    shell.dispose()
  }, [screens, walls, labels, stripes, shellMat, shell])

  useFrame((_, dt) => {
    const g = root.current
    if (!g) return
    g.visible = view.mode === 'cockpit'
    const t = client.t

    // Altitude profile for the trajectory display, sampled every half second.
    const h = history.current
    if (t[I.phase] !== Phase.Flying || (h.length && t[I.met] < h[h.length - 2])) h.length = 0
    else if (!h.length || t[I.met] - h[h.length - 2] >= 0.5) {
      h.push(t[I.met], Math.max(0, t[I.altitude]) / 1000)
      if (h.length > 4000) h.splice(0, 2)
    }
    if (!g.visible) return
    g.quaternion.copy(view.cockpitQuat)

    // The cabin shakes with the vehicle; the viewer's head lags a little behind it.
    const k = view.shake * 0.004
    const now = performance.now() / 1000
    shake.set(Math.sin(now * 37) * k, Math.sin(now * 41 + 2) * k, Math.sin(now * 29 + 4) * k * 0.5)
    const s = SEATS[seat] ?? SEATS[0]
    cabin.current?.position.set(-s[0] + shake.x, -s[1] + shake.y, -s[2] + shake.z)

    acc.current += dt
    if (acc.current > 1 / 30) {
      acc.current = 0
      const c = palette()
      const i = frame.current++ % 3
      if (i === 0) drawFlight(screens[0].c, t, c)
      else if (i === 1) drawTrajectory(screens[1].c, t, c, client.orbit, client.orbitCount, h)
      else drawPropulsion(screens[2].c, t, c, client.presets[client.preset], client.milestones)
      screens[i].tex.needsUpdate = true

      const l = lamps.current
      if (l) {
        const col = new THREE.Color()
        BUTTONS.forEach((b, j) => {
          const lit = b.lit ? b.lit(t) : 0
          if (lit === 2) col.setRGB(2.4, 0.35, 0.3)
          else if (lit === 1) col.setRGB(2.2, 2.25, 2.3)
          else col.setRGB(0.05, 0.05, 0.055)
          l.setColorAt(j, col)
        })
        if (l.instanceColor) l.instanceColor.needsUpdate = true
      }
    }
  }, -1)

  const lampMatrices = useMemo(() => {
    const m = new THREE.Matrix4()
    return BUTTONS.map((b) => m.clone().setPosition(b.x, STRIP_Y + 0.006, 0.0405))
  }, [])

  return (
    <group ref={root}>
      <group ref={cabin}>
        <pointLight position={[0, 0.85, -0.45]} intensity={2.2} distance={4} decay={2} color="#f3f5ff" />
        <pointLight position={[0, -0.7, -0.6]} intensity={0.7} distance={3} decay={2} color="#f3f5ff" />

        <mesh geometry={shell} material={shellMat} castShadow receiveShadow />
        <mesh material={shellPlain} position={[0, 0, BACK_Z]} rotation={[0, Math.PI, 0]} receiveShadow castShadow>
          <circleGeometry args={[BACK_R, 64]} />
        </mesh>
        <mesh material={shellPlain} position={[0, 0, FRONT_Z]} receiveShadow castShadow>
          <ringGeometry args={[HATCH_R, FRONT_R + 0.01, 64]} />
        </mesh>
        {/* Forward hatch: window rim, hatch outline, latch handle, bolt ring. */}
        <mesh material={darkTrim} position={[0, 0, FRONT_Z + 0.01]} castShadow>
          <torusGeometry args={[HATCH_R + 0.02, 0.025, 12, 48]} />
        </mesh>
        <mesh material={darkTrim} position={[0, 0, FRONT_Z + 0.04]} rotation={[Math.PI / 2, 0, 0]}>
          <cylinderGeometry args={[HATCH_R, HATCH_R, 0.08, 48, 1, true]} />
        </mesh>
        <mesh material={metal} position={[0, 0, FRONT_Z + 0.008]}>
          <torusGeometry args={[0.52, 0.012, 8, 64]} />
        </mesh>
        <mesh material={metal} position={[0, -0.4, FRONT_Z + 0.05]} rotation={[0, 0, Math.PI / 2]} castShadow>
          <capsuleGeometry args={[0.014, 0.18, 4, 8]} />
        </mesh>
        {Array.from({ length: 16 }, (_, i) => {
          const a = (i / 16) * Math.PI * 2
          return (
            <mesh key={i} material={metal} position={[Math.cos(a) * 0.6, Math.sin(a) * 0.6, FRONT_Z + 0.01]} rotation={[Math.PI / 2, 0, 0]}>
              <cylinderGeometry args={[0.012, 0.012, 0.012, 10]} />
            </mesh>
          )
        })}

        {windows.map(({ w, p, outward, ring, tube }, i) => (
          <group key={i}>
            <mesh material={darkTrim} position={p.clone().addScaledVector(outward, 0.05)} quaternion={tube}>
              <cylinderGeometry args={[w.r, w.r * 0.9, 0.1, 40, 1, true]} />
            </mesh>
            <mesh material={darkTrim} position={p.clone().addScaledVector(outward, -0.006)} quaternion={ring} castShadow>
              <torusGeometry args={[w.r + 0.016, 0.02, 12, 48]} />
            </mesh>
            {/* Handhold beside each side window. */}
            {i < 2 && (
              <mesh material={metal} position={p.clone().addScaledVector(outward, -0.05).setZ(w.z + 0.3)} quaternion={ring} castShadow>
                <torusGeometry args={[0.06, 0.011, 8, 20, Math.PI]} />
              </mesh>
            )}
          </group>
        ))}

        {/* Overhead light bars. */}
        {[-0.15, -0.75].map((z) => (
          <mesh key={z} material={ledMat} position={[0, radiusAt(z) * 0.985, z]} rotation={[Math.PI / 2 + Math.atan2(BACK_R - FRONT_R, LENGTH), 0, 0]}>
            <planeGeometry args={[0.5, 0.035]} />
          </mesh>
        ))}

        <Console screens={screens.map((s) => s.tex)} labels={labels} stripes={stripes} lampsRef={lamps} lampMatrices={lampMatrices} />

        {SEATS.map((p, i) => (
          <group key={i} position={p}>
            <primitive object={seatModels[i]} />
          </group>
        ))}
        {others.filter((i) => i !== seat && SEATS[i]).map((i) => (
          <group key={`crew-${i}`} position={[SEATS[i][0], SEATS[i][1] - 0.84, SEATS[i][2]]} rotation={[0, Math.PI, 0]}>
            <primitive object={avatars[i].group} />
          </group>
        ))}
      </group>
    </group>
  )
}

function Console({ screens, labels, stripes, lampsRef, lampMatrices }: {
  screens: THREE.Texture[]
  labels: THREE.Texture
  stripes: THREE.Texture
  lampsRef: RefObject<THREE.InstancedMesh | null>
  lampMatrices: THREE.Matrix4[]
}) {
  const group = useRef<THREE.Group>(null)
  const caps = useRef<THREE.InstancedMesh>(null)
  const body = useMemo(() => new RoundedBoxGeometry(CONSOLE_W, CONSOLE_H, 0.06, 4, 0.02), [])
  const bezel = useMemo(() => new RoundedBoxGeometry(SCREEN.w + 0.024, SCREEN.h + 0.024, 0.014, 3, 0.006), [])
  const cap = useMemo(() => new RoundedBoxGeometry(0.034, 0.026, 0.012, 2, 0.004), [])
  const lamp = useMemo(() => new THREE.PlaneGeometry(0.024, 0.006), [])
  const lampMat = useMemo(() => new THREE.MeshBasicMaterial({ toneMapped: false }), [])

  useEffect(() => {
    const g = group.current
    if (g) {
      // Face the seat row. Done in cabin space; Object3D.lookAt would use world space.
      g.position.set(-0.1, -0.27, -0.88)
      const m = new THREE.Matrix4().lookAt(new THREE.Vector3(-0.15, -0.12, 0.1), g.position, new THREE.Vector3(0, 1, 0))
      g.quaternion.setFromRotationMatrix(m)
    }
    const m = new THREE.Matrix4()
    BUTTONS.forEach((b, i) => {
      caps.current?.setMatrixAt(i, m.clone().setPosition(b.x, STRIP_Y, 0.034))
      lampsRef.current?.setMatrixAt(i, lampMatrices[i])
    })
    if (caps.current) caps.current.instanceMatrix.needsUpdate = true
    if (lampsRef.current) {
      lampsRef.current.instanceMatrix.needsUpdate = true
      const c = new THREE.Color(0.05, 0.05, 0.055)
      BUTTONS.forEach((_, i) => lampsRef.current?.setColorAt(i, c))
    }
  }, [lampsRef, lampMatrices])

  useEffect(() => () => {
    body.dispose()
    bezel.dispose()
    cap.dispose()
    lamp.dispose()
    lampMat.dispose()
  }, [body, bezel, cap, lamp, lampMat])

  return (
    <group ref={group}>
      <mesh geometry={body} material={consoleMat} castShadow receiveShadow />
      {SCREEN_X.map((x, i) => (
        <group key={x} position={[x, SCREEN.y, 0.03]}>
          <mesh geometry={bezel} material={bezelMat} />
          <mesh position={[0, 0, 0.0075]}>
            <planeGeometry args={[SCREEN.w, SCREEN.h]} />
            <meshBasicMaterial map={screens[i]} toneMapped={false} />
          </mesh>
        </group>
      ))}
      <mesh position={[0, STRIP_Y + 0.026, 0.0305]}>
        <planeGeometry args={[CONSOLE_W, CONSOLE_W * (64 / 4096)]} />
        <meshBasicMaterial map={labels} transparent toneMapped={false} />
      </mesh>
      <instancedMesh ref={caps} args={[cap, capMat, BUTTONS.length]} castShadow />
      <instancedMesh ref={lampsRef} args={[lamp, lampMat, BUTTONS.length]} />
      {/* Guarded abort handle in the middle of the strip. */}
      <group position={[0, STRIP_Y, 0.04]}>
        <mesh material={darkTrim}>
          <boxGeometry args={[0.15, 0.06, 0.012]} />
        </mesh>
        <mesh position={[0, 0, 0.02]} rotation={[0, 0, Math.PI / 2]} castShadow>
          <capsuleGeometry args={[0.012, 0.09, 4, 12]} />
          <meshStandardMaterial map={stripes} roughness={0.5} />
        </mesh>
        {[-1, 1].map((s) => (
          <mesh key={s} material={metal} position={[s * 0.07, 0, 0.02]}>
            <boxGeometry args={[0.008, 0.06, 0.04]} />
          </mesh>
        ))}
      </group>
      {/* Rotary knobs at the console ends. */}
      {[-1, 1].flatMap((s) => [0.1, -0.02].map((y) => (
        <mesh key={`${s}${y}`} material={capMat} position={[s * 0.68, y, 0.045]} rotation={[Math.PI / 2, 0, 0]} castShadow>
          <cylinderGeometry args={[0.018, 0.02, 0.03, 20]} />
        </mesh>
      )))}
    </group>
  )
}
