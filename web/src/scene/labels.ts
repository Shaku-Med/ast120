import * as THREE from 'three'
import { view } from './view'

// Screen positions for other pilots' name tags, written by the scene each frame
// and read by the DOM overlay. Kept outside React so nothing re-renders per frame.
export interface LabelSpot {
  x: number // CSS px
  y: number
  visible: boolean
  distance: number // m
}

export const labels = new Map<number, LabelSpot>()

const q = new THREE.Quaternion()
const v = new THREE.Vector3()

// project maps a camera-relative position to CSS pixels using the shared view.
export function project(rel: THREE.Vector3, width: number, height: number, out: LabelSpot) {
  v.copy(rel).applyQuaternion(q.copy(view.quat).invert())
  out.distance = rel.length()
  if (v.z >= -1) {
    out.visible = false
    return out
  }
  const f = 1 / Math.tan(THREE.MathUtils.degToRad(view.fov) / 2)
  const x = ((v.x / -v.z) * f) / (width / height)
  const y = (v.y / -v.z) * f
  out.visible = Math.abs(x) < 1.1 && Math.abs(y) < 1.1
  out.x = ((x + 1) / 2) * width
  out.y = ((1 - y) / 2) * height
  return out
}
