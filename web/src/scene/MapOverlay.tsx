import { useFrame } from '@react-three/fiber'
import { useMemo, useRef } from 'react'
import * as THREE from 'three'
import type { SimClient } from '../sim/client'
import { I, ORBIT_POINTS } from '../sim/layout'
import { relThree, view } from './view'

const tmp = new THREE.Vector3()

// Orbit line and markers for the map view. The conic comes from the sim's own
// orbital elements, so what is drawn is exactly what the integrator will fly.
export function MapOverlay({ client }: { client: SimClient }) {
  const line = useMemo(() => {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(ORBIT_POINTS * 3), 3).setUsage(THREE.DynamicDrawUsage))
    const m = new THREE.LineBasicMaterial({ color: '#e4e4e7', transparent: true, opacity: 0.85 })
    const l = new THREE.Line(g, m)
    l.frustumCulled = false
    return l
  }, [])
  const vessel = useRef<THREE.Mesh>(null)
  const apo = useRef<THREE.Mesh>(null)
  const peri = useRef<THREE.Mesh>(null)

  useFrame(() => {
    const show = view.mode === 'map'
    line.visible = show
    for (const m of [vessel.current, apo.current, peri.current]) if (m) m.visible = show
    if (!show || !vessel.current || !apo.current || !peri.current) return

    const t = client.t
    const o = client.orbit
    const n = client.orbitCount
    const attr = line.geometry.getAttribute('position') as THREE.BufferAttribute
    let hi = -1
    let lo = -1
    let rHi = -Infinity
    let rLo = Infinity
    // Apsides are measured from the body being orbited, which is not always Earth.
    const px = t[I.primaryX]
    const py = t[I.primaryY]
    const pz = t[I.primaryZ]
    for (let i = 0; i < n; i++) {
      const x = o[3 * i]
      const y = o[3 * i + 1]
      const z = o[3 * i + 2]
      relThree(tmp, x, y, z)
      attr.setXYZ(i, tmp.x, tmp.y, tmp.z)
      const r = (x - px) ** 2 + (y - py) ** 2 + (z - pz) ** 2
      if (r > rHi) { rHi = r; hi = i }
      if (r < rLo) { rLo = r; lo = i }
    }
    attr.needsUpdate = true
    line.geometry.setDrawRange(0, n)

    const s = view.camDistance * 0.004
    relThree(vessel.current.position, t[I.rx], t[I.ry], t[I.rz])
    vessel.current.scale.setScalar(s)
    const closed = t[I.ecc] < 1 && n > 0
    apo.current.visible = closed && t[I.apoapsis] > 0
    peri.current.visible = closed && t[I.periapsis] > -t[I.primaryRadius] * 0.99
    if (hi >= 0) relThree(apo.current.position, o[3 * hi], o[3 * hi + 1], o[3 * hi + 2])
    if (lo >= 0) relThree(peri.current.position, o[3 * lo], o[3 * lo + 1], o[3 * lo + 2])
    apo.current.scale.setScalar(s * 0.7)
    peri.current.scale.setScalar(s * 0.7)
  }, -1)

  return (
    <>
      <primitive object={line} />
      <mesh ref={vessel} frustumCulled={false}>
        <sphereGeometry args={[1, 16, 8]} />
        <meshBasicMaterial color="#fafafa" />
      </mesh>
      <mesh ref={apo} frustumCulled={false}>
        <octahedronGeometry args={[1]} />
        <meshBasicMaterial color="#d4d4d8" />
      </mesh>
      <mesh ref={peri} frustumCulled={false}>
        <octahedronGeometry args={[1]} />
        <meshBasicMaterial color="#a1a1aa" />
      </mesh>
    </>
  )
}
