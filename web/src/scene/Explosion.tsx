import { useFrame } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import type { SimClient } from '../sim/client'
import { I } from '../sim/layout'
import { noiseGLSL } from './atmosphere'
import { smokeBurst } from './Smoke'
import { relThree, toThree, view } from './view'

// What happens when the vehicle hits the ground too hard: a fireball, a flash,
// burning wreckage thrown out, and a cloud of fuel smoke. All of it is
// decoration timed in real seconds; the crash itself is decided by the sim.

const CHUNKS = 48
const G = 9.81

const fireMaterial = new THREE.ShaderMaterial({
  transparent: true,
  depthWrite: false,
  blending: THREE.AdditiveBlending,
  uniforms: { uAge: { value: 0 }, uFade: { value: 1 } },
  vertexShader: /* glsl */ `
    uniform float uAge;
    varying vec3 vP;
    varying vec3 vN;
    varying vec3 vView;
    ${noiseGLSL}
    void main() {
      vec3 p = position;
      float n = fbm4(normalize(p) * 2.5 + vec3(0.0, -uAge * 1.4, uAge * 0.3));
      p *= 0.75 + 0.5 * n;
      vP = position;
      vN = normalize(normalMatrix * normal);
      vec4 mv = modelViewMatrix * vec4(p, 1.0);
      vView = -mv.xyz;
      gl_Position = projectionMatrix * mv;
    }`,
  fragmentShader: /* glsl */ `
    uniform float uAge, uFade;
    varying vec3 vP;
    varying vec3 vN;
    varying vec3 vView;
    ${noiseGLSL}
    void main() {
      float facing = abs(dot(normalize(vN), normalize(vView)));
      float n = fbm4(vP * 3.0 + vec3(0.0, -uAge * 2.0, 0.0));
      float heat = clamp(facing * 1.2 + n * 0.6 - uAge * 0.35, 0.0, 1.0);
      vec3 col = mix(vec3(0.5, 0.08, 0.01), vec3(1.0, 0.55, 0.12), smoothstep(0.15, 0.6, heat));
      col = mix(col, vec3(1.0, 0.93, 0.75), smoothstep(0.7, 1.0, heat));
      gl_FragColor = vec4(col * (0.4 + 1.6 * heat) * uFade, 1.0);
    }`,
})

const chunkGeometry = new THREE.BoxGeometry(1, 1, 1)
const chunkMaterial = new THREE.MeshStandardMaterial({ color: '#1c1b1a', roughness: 0.8, emissive: '#ff6a1a', emissiveIntensity: 0 })

const up = new THREE.Vector3()
const east = new THREE.Vector3()
const north = new THREE.Vector3()
const NORTH = new THREE.Vector3(0, 1, 0)
const basis = new THREE.Matrix4()
const dummy = new THREE.Object3D()

interface Blast {
  start: number // performance.now() / 1000
  size: number // m, fireball radius
}

export function Explosion({ client }: { client: SimClient }) {
  const group = useRef<THREE.Group>(null)
  const fire = useRef<THREE.Mesh>(null)
  const light = useRef<THREE.PointLight>(null)
  const chunks = useRef<THREE.InstancedMesh>(null)
  const blast = useRef<Blast | null>(null)
  const parts = useMemo(() => ({
    pos: new Float32Array(CHUNKS * 3),
    vel: new Float32Array(CHUNKS * 3),
    spin: new Float32Array(CHUNKS * 3),
    size: new Float32Array(CHUNKS),
  }), [])
  const sphere = useMemo(() => new THREE.SphereGeometry(1, 48, 32), [])
  useEffect(() => () => sphere.dispose(), [sphere])

  useEffect(() => client.onEvent((e) => {
    if (e.kind !== 'crash') return
    const t = client.t
    const size = 10 + t[I.stackLength] * 0.6
    blast.current = { start: performance.now() / 1000, size }
    view.kick = 1
    smokeBurst(t, t[I.rx], t[I.ry], t[I.rz], size)
    for (let i = 0; i < CHUNKS; i++) {
      const a = Math.random() * Math.PI * 2
      const el = 0.25 + Math.random() * 1.2
      const sp = (20 + Math.random() * 55) * (size / 30)
      parts.vel.set([Math.cos(a) * Math.cos(el) * sp, Math.sin(el) * sp, Math.sin(a) * Math.cos(el) * sp], i * 3)
      parts.pos.set([0, 1, 0], i * 3)
      parts.spin.set([Math.random() * 8, Math.random() * 8, Math.random() * 8], i * 3)
      parts.size[i] = 0.3 + Math.random() * Math.random() * 2.4
    }
  }), [client, parts])

  // A new flight clears the wreck.
  useEffect(() => {
    const off = client.subscribe(() => {
      if (blast.current && !client.milestones.has('crash')) blast.current = null
    })
    return () => { off() }
  }, [client])

  useFrame((_, delta) => {
    const g = group.current
    const f = fire.current
    const l = light.current
    const c = chunks.current
    if (!g || !f || !l || !c) return
    const b = blast.current
    g.visible = !!b && view.mode !== 'map'
    if (!b) {
      view.kick = 0
      return
    }
    const t = client.t
    const age = performance.now() / 1000 - b.start
    // The crash site turns with the planet; build the local ground frame there.
    relThree(g.position, t[I.rx], t[I.ry], t[I.rz])
    toThree(up, t[I.rx], t[I.ry], t[I.rz]).normalize()
    east.crossVectors(NORTH, up).normalize()
    north.crossVectors(up, east)
    basis.makeBasis(east, up, north.negate())
    g.quaternion.setFromRotationMatrix(basis)

    const grow = 1 - Math.exp(-age * 3.2)
    const fade = Math.exp(-age / 1.6)
    f.visible = fade > 0.01
    f.scale.set(b.size * grow, b.size * grow * 0.8, b.size * grow)
    f.position.y = b.size * grow * 0.45 + age * 2.5
    fireMaterial.uniforms.uAge.value = age
    fireMaterial.uniforms.uFade.value = fade
    l.intensity = 4e6 * Math.exp(-age * 2.5) * (b.size / 30) ** 2
    l.visible = l.intensity > 50
    view.kick = Math.max(0, 1 - age / 2.5)

    const dt = Math.min(delta, 0.05)
    for (let i = 0; i < CHUNKS; i++) {
      const o = i * 3
      if (parts.pos[o + 1] > 0.05 || parts.vel[o + 1] > 0) {
        parts.vel[o + 1] -= G * dt
        parts.pos[o] += parts.vel[o] * dt
        parts.pos[o + 1] = Math.max(0.05, parts.pos[o + 1] + parts.vel[o + 1] * dt)
        parts.pos[o + 2] += parts.vel[o + 2] * dt
        if (parts.pos[o + 1] <= 0.05) parts.vel.fill(0, o, o + 3)
      }
      const moving = parts.vel[o] !== 0 || parts.vel[o + 1] !== 0 ? Math.min(age, 6) : 6
      dummy.position.set(parts.pos[o], parts.pos[o + 1], parts.pos[o + 2])
      dummy.rotation.set(parts.spin[o] * moving, parts.spin[o + 1] * moving, parts.spin[o + 2] * moving)
      dummy.scale.setScalar(parts.size[i])
      dummy.updateMatrix()
      c.setMatrixAt(i, dummy.matrix)
    }
    c.instanceMatrix.needsUpdate = true
    chunkMaterial.emissiveIntensity = 3 * Math.exp(-age / 6)
  }, -1)

  return (
    <group ref={group} visible={false}>
      <mesh ref={fire} geometry={sphere} material={fireMaterial} renderOrder={6} frustumCulled={false} />
      <pointLight ref={light} color="#ffa04a" position={[0, 12, 0]} decay={2} distance={0} />
      <instancedMesh ref={chunks} args={[chunkGeometry, chunkMaterial, CHUNKS]} castShadow frustumCulled={false} />
    </group>
  )
}
