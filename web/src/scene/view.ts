import * as THREE from 'three'
import { I } from '../sim/layout'
import { motion } from './motion'

export type CamMode = 'chase' | 'track' | 'map' | 'cockpit'
export type V3 = [number, number, number]

// Sim frame: Z is the planet's spin axis. Three.js is Y up. (x, y, z) → (x, z, −y) is a proper rotation.
export const toThree = (out: THREE.Vector3, x: number, y: number, z: number) => out.set(x, z, -y)

// Floating origin: the camera is always at the render origin. Everything is placed
// at (world − camera), computed in float64 before it is handed to the GPU as float32.
export const view = {
  mode: 'chase' as CamMode,
  chase: { az: 0.55, el: 0.08, dist: 90 },
  boarding: 0, // 0 to 1: how far the chase camera has eased in on the crew arm
  armHeight: 0, // m above the pad where the crew walk in
  map: { az: 0.4, el: 0.45, dist: 3.4e7 },
  look: { yaw: 0, pitch: 0 },
  cam: [0, 0, 0] as V3,
  camDistance: 0,
  fov: 60, // degrees, vertical
  target: 0, // m from camera to the vessel, for the depth split
  shake: 0, // 0..1, set from loads and engine noise
  kick: 0, // 0..1, a one-off jolt such as an explosion
  nearLimit: 9500, // m, objects beyond this are left to the far pass
  quat: new THREE.Quaternion(),
  cockpitQuat: new THREE.Quaternion(),
  cockpitFov: 62, // wheel zooms in to read the displays
}

export function relThree(out: THREE.Vector3, x: number, y: number, z: number) {
  const c = view.cam
  return toThree(out, x - c[0], y - c[1], z - c[2])
}

const modeListeners = new Set<() => void>()
export const subscribeMode = (fn: () => void) => {
  modeListeners.add(fn)
  return () => modeListeners.delete(fn)
}
export const getMode = () => view.mode
export function setCamMode(m: CamMode) {
  view.mode = m
  view.look.yaw = 0
  view.look.pitch = 0
  modeListeners.forEach((fn) => fn())
}
export function cycleCamMode() {
  const order: CamMode[] = ['chase', 'track', 'map', 'cockpit']
  setCamMode(order[(order.indexOf(view.mode) + 1) % order.length])
}

const r = new THREE.Vector3()
const d = new THREE.Vector3()
const up = new THREE.Vector3()
const east = new THREE.Vector3()
const north = new THREE.Vector3()
const target = new THREE.Vector3()
const off = new THREE.Vector3()
const cam = new THREE.Vector3()
const fwd = new THREE.Vector3()
const upHint = new THREE.Vector3()
const hdg = new THREE.Vector3()
const f3 = new THREE.Vector3()
const u3 = new THREE.Vector3()
const zero = new THREE.Vector3()
const m = new THREE.Matrix4()
const lookQ = new THREE.Quaternion()
const euler = new THREE.Euler(0, 0, 0, 'YXZ')
const Z = new THREE.Vector3(0, 0, 1)
const site = new THREE.Vector3()
const prim = new THREE.Vector3()
const shakeQ = new THREE.Quaternion()
const shakeE = new THREE.Euler()

// The tracking camera sits on the ground 2.8 km west south west of the pad and
// turns with the planet, like a long lens at a press site.
const TRACK_WEST = 2600
const TRACK_SOUTH = 1100
const TRACK_HEIGHT = 4

// The chase camera's frame follows local up at a limited rate. At high warp up
// sweeps round once per orbit, many times a second, and a frame glued to it
// would whirl the sky round the vessel; held back, it drifts like a free camera.
const frameUp = new THREE.Vector3()
const frameEast = new THREE.Vector3()
const frameNorth = new THREE.Vector3()
const turnAxis = new THREE.Vector3()
let frameAt = 0

function followUp(want: THREE.Vector3, warp: number) {
  const now = performance.now() / 1000
  const dt = Math.min(Math.max(now - frameAt, 0), 0.1)
  frameAt = now
  const angle = frameUp.lengthSq() ? frameUp.angleTo(want) : Infinity
  const fast = warp > 4
  if (!fast && angle > 1.2) frameUp.copy(want)
  else if (angle > 1e-9) {
    const step = (fast ? 0.25 : 2.5) * dt
    if (angle <= step) frameUp.copy(want)
    else {
      turnAxis.crossVectors(frameUp, want)
      if (turnAxis.lengthSq() < 1e-18) frameUp.copy(want)
      else frameUp.applyAxisAngle(turnAxis.normalize(), step).normalize()
    }
  }
  frameEast.crossVectors(Z, frameUp)
  if (frameEast.lengthSq() < 1e-12) frameEast.set(0, 1, 0)
  frameEast.normalize()
  frameNorth.crossVectors(frameUp, frameEast)
}

const smooth = (t: number) => Math.sin(t * 1.7) * 0.5 + Math.sin(t * 3.1 + 1.3) * 0.3 + Math.sin(t * 7.3 + 0.4) * 0.2

export function updateCamera(t: Float64Array) {
  r.set(t[I.rx], t[I.ry], t[I.rz])
  // Local up and the ground clamp follow the body the vessel is orbiting.
  prim.set(t[I.primaryX], t[I.primaryY], t[I.primaryZ])
  d.set(t[I.dx], t[I.dy], t[I.dz]).normalize()
  up.subVectors(r, prim).normalize()
  east.crossVectors(Z, up)
  if (east.lengthSq() < 1e-12) east.set(0, 1, 0)
  east.normalize()
  north.crossVectors(up, east)
  const stack = t[I.stackLength]

  followUp(up, t[I.warp])

  if (view.mode === 'chase') {
    const { az, el } = view.chase
    const b = view.boarding * view.boarding * (3 - 2 * view.boarding)
    const dist = view.chase.dist + (Math.min(view.chase.dist, 22) - view.chase.dist) * b
    target.copy(r).addScaledVector(d, stack * 0.5 + (view.armHeight - stack * 0.5) * b)
    off.copy(frameEast).multiplyScalar(Math.cos(az)).addScaledVector(frameNorth, Math.sin(az))
    off.multiplyScalar(Math.cos(el)).addScaledVector(frameUp, Math.sin(el)).multiplyScalar(dist)
    cam.copy(target).add(off)
    fwd.copy(off).negate()
    upHint.copy(frameUp)
  } else if (view.mode === 'track') {
    const R = t[I.bodyRadius]
    const a = t[I.bodyRotation] + t[I.padLon]
    site.set(R, -TRACK_WEST, -TRACK_SOUTH).setLength(R + TRACK_HEIGHT)
    cam.set(site.x * Math.cos(a) - site.y * Math.sin(a), site.x * Math.sin(a) + site.y * Math.cos(a), site.z)
    target.copy(r).addScaledVector(d, stack * 0.5)
    fwd.subVectors(target, cam)
    upHint.copy(cam).normalize()
  } else if (view.mode === 'map') {
    const { az, el, dist } = view.map
    // The map looks at whatever the vessel orbits, so a lunar orbit is centred too.
    off.set(Math.cos(el) * Math.cos(az), Math.cos(el) * Math.sin(az), Math.sin(el)).multiplyScalar(dist)
    cam.copy(prim).add(off)
    fwd.copy(off).negate()
    upHint.copy(Z)
  } else {
    cam.copy(r).addScaledVector(d, Math.max(stack - 1.2, 1))
    fwd.copy(d)
    const p = t[I.pitch]
    const h = t[I.heading]
    hdg.copy(north).multiplyScalar(Math.cos(h)).addScaledVector(east, Math.sin(h))
    upHint.copy(up).multiplyScalar(Math.sin(p)).addScaledVector(hdg, -Math.cos(p))
  }

  if (view.mode === 'chase') {
    // Keep the chase camera above the ground.
    const R = t[I.primaryRadius] || t[I.bodyRadius]
    off.subVectors(cam, prim)
    if (off.length() < R + 2) {
      cam.copy(prim).add(off.setLength(R + 2))
      fwd.subVectors(target, cam)
    }
  }

  const dist = view.mode === 'map' ? 0 : fwd.length()
  view.target = view.mode === 'track' ? dist : 0
  if (view.mode === 'track') {
    const want = THREE.MathUtils.radToDeg(2 * Math.atan((Math.max(stack, 8) * 1.8) / (2 * Math.max(dist, 1))))
    view.fov += (THREE.MathUtils.clamp(want, 0.4, 45) - view.fov) * 0.08
  } else {
    view.fov = view.mode === 'cockpit' ? view.cockpitFov : 60
  }

  view.cam[0] = cam.x
  view.cam[1] = cam.y
  view.cam[2] = cam.z
  view.camDistance = cam.length()

  toThree(f3, fwd.x, fwd.y, fwd.z)
  toThree(u3, upHint.x, upHint.y, upHint.z)
  m.lookAt(zero, f3, u3)
  view.quat.setFromRotationMatrix(m)
  if (view.mode === 'cockpit') {
    view.cockpitQuat.copy(view.quat)
    euler.set(view.look.pitch + motion.pitch, view.look.yaw + motion.yaw, motion.roll)
    view.quat.multiply(lookQ.setFromEuler(euler))
  }
  const jolt = Math.max(view.shake, view.kick * 2.5)
  if (jolt > 0.001 && view.mode !== 'map') {
    // A long lens magnifies shake, so scale it with the field of view.
    const k = jolt * 0.006 * (view.mode === 'track' ? view.fov / 30 : 1)
    const now = performance.now() / 1000
    shakeE.set(smooth(now * 9) * k, smooth(now * 8 + 5) * k, smooth(now * 6 + 9) * k * 0.5)
    view.quat.multiply(shakeQ.setFromEuler(shakeE))
  }
}

// shakeFor turns throttle near the ground and dynamic pressure into a shake level.
export function shakeFor(t: Float64Array, flying: boolean) {
  if (!flying) return 0
  const rumble = t[I.throttle] * Math.exp(-Math.max(0, t[I.altitude]) / 1500)
  const load = Math.min(1, t[I.q] / 30000) * 0.6
  const near = view.mode === 'track' ? 0.5 : 1
  return Math.min(1, (rumble + load) * near)
}

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x))

// attachPointer turns drags, the wheel and two finger pinches into camera orbit,
// zoom and cockpit head look.
export function attachPointer(el: HTMLElement, bodyRadius: () => number) {
  const touches = new Map<number, { x: number; y: number }>()
  let spread = 0
  const zoom = (k: number) => {
    if (view.mode === 'chase') view.chase.dist = clamp(view.chase.dist * k, 12, 8000)
    else if (view.mode === 'map') view.map.dist = clamp(view.map.dist * k, bodyRadius() * 1.15, 2e9)
    else if (view.mode === 'cockpit') view.cockpitFov = clamp(view.cockpitFov * k, 24, 75)
  }
  const pinch = () => {
    const [a, b] = [...touches.values()]
    return Math.hypot(a.x - b.x, a.y - b.y)
  }
  const down = (e: PointerEvent) => {
    if (touches.size >= 2) return
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (touches.size === 2) spread = pinch()
    el.setPointerCapture(e.pointerId)
  }
  const move = (e: PointerEvent) => {
    const last = touches.get(e.pointerId)
    if (!last) return
    const dx = (e.clientX - last.x) * 0.005
    const dy = (e.clientY - last.y) * 0.005
    last.x = e.clientX
    last.y = e.clientY
    if (touches.size === 2) {
      const s = pinch()
      if (spread > 0 && s > 0) zoom(spread / s)
      spread = s
      return
    }
    if (view.mode === 'chase') {
      view.chase.az -= dx
      view.chase.el = clamp(view.chase.el + dy, -0.3, 1.45)
    } else if (view.mode === 'map') {
      view.map.az -= dx
      view.map.el = clamp(view.map.el + dy, -1.5, 1.5)
    } else if (view.mode === 'cockpit') {
      view.look.yaw = clamp(view.look.yaw - dx, -2.2, 2.2)
      view.look.pitch = clamp(view.look.pitch - dy, -1.3, 1.3)
    }
  }
  const up = (e: PointerEvent) => {
    touches.delete(e.pointerId)
    spread = 0
    if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId)
  }
  const wheel = (e: WheelEvent) => {
    e.preventDefault()
    zoom(Math.exp(clamp(e.deltaY, -200, 200) * 0.0015))
  }
  el.addEventListener('pointerdown', down)
  el.addEventListener('pointermove', move)
  el.addEventListener('pointerup', up)
  el.addEventListener('pointercancel', up)
  el.addEventListener('wheel', wheel, { passive: false })
  return () => {
    el.removeEventListener('pointerdown', down)
    el.removeEventListener('pointermove', move)
    el.removeEventListener('pointerup', up)
    el.removeEventListener('pointercancel', up)
    el.removeEventListener('wheel', wheel)
  }
}
