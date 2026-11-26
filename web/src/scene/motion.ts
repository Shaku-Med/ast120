import * as THREE from 'three'

// Motion look: in the cockpit a phone becomes a window into the cabin. Turning
// or tilting the phone turns your head, measured from where it was held when
// motion look was switched on (or last re-centred).

export const motion = { on: false, yaw: 0, pitch: 0, roll: 0 }

const euler = new THREE.Euler()
const device = new THREE.Quaternion()
const base = new THREE.Quaternion()
const rel = new THREE.Quaternion()
const screenTurn = new THREE.Quaternion()
// The camera looks out of the back of the phone, not out of its top edge.
const backOfPhone = new THREE.Quaternion(-Math.sqrt(0.5), 0, 0, Math.sqrt(0.5))
const Z = new THREE.Vector3(0, 0, 1)
let haveBase = false

type PermissionAPI = { requestPermission?: () => Promise<'granted' | 'denied'> }

export const motionSupported = () =>
  typeof window !== 'undefined' && 'DeviceOrientationEvent' in window && matchMedia('(pointer: coarse)').matches

function screenAngle() {
  const a = screen.orientation?.angle
  return THREE.MathUtils.degToRad(typeof a === 'number' ? a : 0)
}

function onOrient(e: DeviceOrientationEvent) {
  if (e.alpha === null || e.beta === null || e.gamma === null) return
  const d = THREE.MathUtils.degToRad
  euler.set(d(e.beta), d(e.alpha), -d(e.gamma), 'YXZ')
  device.setFromEuler(euler).multiply(backOfPhone).multiply(screenTurn.setFromAxisAngle(Z, -screenAngle()))
  if (!haveBase) {
    base.copy(device).invert()
    haveBase = true
  }
  rel.multiplyQuaternions(base, device)
  euler.setFromQuaternion(rel, 'YXZ')
  motion.yaw = euler.y
  motion.pitch = THREE.MathUtils.clamp(euler.x, -1.3, 1.3)
  motion.roll = euler.z
}

// enableMotion asks for the sensors (iOS needs a tap to ask) and starts
// listening. It resolves false when the browser says no or has no sensors.
export async function enableMotion() {
  if (!motionSupported() || !window.isSecureContext) return false
  const api = DeviceOrientationEvent as unknown as PermissionAPI
  if (typeof api.requestPermission === 'function') {
    try {
      if ((await api.requestPermission()) !== 'granted') return false
    } catch {
      return false
    }
  }
  haveBase = false
  window.addEventListener('deviceorientation', onOrient)
  motion.on = true
  return true
}

export function disableMotion() {
  window.removeEventListener('deviceorientation', onOrient)
  motion.on = false
  motion.yaw = motion.pitch = motion.roll = 0
}

// recenterMotion makes the way the phone points right now count as straight ahead.
export function recenterMotion() {
  haveBase = false
}
