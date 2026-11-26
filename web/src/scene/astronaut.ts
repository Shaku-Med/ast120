import * as THREE from 'three'

// A suited astronaut built from primitives, with jointed hips, knees, shoulders
// and elbows so it can walk the crew access arm or lie back in a seat.

const suit = new THREE.MeshStandardMaterial({ color: '#e9e9e6', roughness: 0.72 })
const trim = new THREE.MeshStandardMaterial({ color: '#2b2c30', roughness: 0.6 })
const visor = new THREE.MeshStandardMaterial({ color: '#0d0e10', roughness: 0.12, metalness: 0.85 })

const limb = (r: number, len: number) => new THREE.CapsuleGeometry(r, len, 4, 10).translate(0, -len / 2 - r, 0)
const thighGeo = limb(0.075, 0.34)
const shinGeo = limb(0.065, 0.34)
const upperArmGeo = limb(0.055, 0.24)
const foreArmGeo = limb(0.05, 0.22)
const torsoGeo = new THREE.CapsuleGeometry(0.17, 0.36, 6, 14)
const helmetGeo = new THREE.SphereGeometry(0.15, 28, 20)
const visorGeo = new THREE.SphereGeometry(0.152, 28, 20, -Math.PI * 0.32, Math.PI * 0.64, Math.PI * 0.3, Math.PI * 0.32)
const bootGeo = new THREE.BoxGeometry(0.12, 0.08, 0.24).translate(0, -0.04, 0.05)
const gloveGeo = new THREE.SphereGeometry(0.06, 12, 10)
const ringGeo = new THREE.TorusGeometry(0.12, 0.02, 8, 24).rotateX(Math.PI / 2)

export interface Astronaut {
  group: THREE.Group
  // walk sets the stride: phase in radians, amount 0 (standing) to 1.
  walk(phase: number, amount: number): void
  // seated folds the figure into a launch seat lying on its back.
  seated(): void
}

function mesh(g: THREE.BufferGeometry, m: THREE.Material) {
  const x = new THREE.Mesh(g, m)
  x.castShadow = true
  x.receiveShadow = true
  return x
}

function joint(parent: THREE.Object3D, x: number, y: number, z: number) {
  const j = new THREE.Group()
  j.position.set(x, y, z)
  parent.add(j)
  return j
}

// makeAstronaut builds one figure standing with its feet at the origin, facing +Z.
export function makeAstronaut(): Astronaut {
  const group = new THREE.Group()
  const pelvis = joint(group, 0, 0.92, 0)
  const torso = mesh(torsoGeo, suit)
  torso.position.y = 0.34
  pelvis.add(torso)
  const pack = mesh(new THREE.BoxGeometry(0.3, 0.36, 0.1), trim)
  pack.position.set(0, 0.36, -0.17)
  pelvis.add(pack)
  const neck = mesh(ringGeo, trim)
  neck.position.y = 0.7
  pelvis.add(neck)
  const head = joint(pelvis, 0, 0.84, 0.01)
  head.add(mesh(helmetGeo, suit))
  const v = mesh(visorGeo, visor)
  v.rotation.y = 0
  head.add(v)

  const legs = [-1, 1].map((side) => {
    const hip = joint(pelvis, side * 0.1, 0, 0)
    hip.add(mesh(thighGeo, suit))
    const knee = joint(hip, 0, -0.49, 0)
    knee.add(mesh(shinGeo, suit))
    const ankle = joint(knee, 0, -0.47, 0)
    ankle.add(mesh(bootGeo, trim))
    return { hip, knee }
  })
  const arms = [-1, 1].map((side) => {
    const shoulder = joint(pelvis, side * 0.23, 0.6, 0)
    shoulder.rotation.z = side * 0.12
    shoulder.add(mesh(upperArmGeo, suit))
    const elbow = joint(shoulder, 0, -0.35, 0)
    elbow.add(mesh(foreArmGeo, suit))
    const hand = mesh(gloveGeo, trim)
    hand.position.y = -0.33
    elbow.add(hand)
    return { shoulder, elbow }
  })

  return {
    group,
    walk(phase, amount) {
      pelvis.rotation.set(0, 0, 0)
      pelvis.position.y = 0.92 + Math.abs(Math.sin(phase)) * 0.025 * amount
      legs.forEach(({ hip, knee }, i) => {
        const s = Math.sin(phase + i * Math.PI)
        hip.rotation.x = -s * 0.42 * amount
        knee.rotation.x = Math.max(0, Math.sin(phase + i * Math.PI + 0.9)) * 0.75 * amount
      })
      arms.forEach(({ shoulder, elbow }, i) => {
        shoulder.rotation.x = Math.sin(phase + i * Math.PI) * 0.32 * amount
        elbow.rotation.x = -0.25 - 0.2 * amount
      })
    },
    seated() {
      // Lying on the back: torso along +Y of the seat, knees raised toward -Z.
      pelvis.rotation.set(0, 0, 0)
      pelvis.position.set(0, 0, 0)
      legs.forEach(({ hip, knee }) => {
        hip.rotation.x = -1.35
        knee.rotation.x = 1.6
      })
      arms.forEach(({ shoulder, elbow }) => {
        shoulder.rotation.x = -0.5
        elbow.rotation.x = -1.1
      })
    },
  }
}
