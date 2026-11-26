import { useFrame } from '@react-three/fiber'
import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import * as THREE from 'three'
import type { SimClient } from '../sim/client'
import { BASE_FIELDS, DEBRIS_FIELDS, I, MAX_DEBRIS, Phase } from '../sim/layout'
import { burningEngines, makeStack, orientAlong, stagePiece } from './vehicle'
import { relThree, toThree, view } from './view'

export const useSim = (client: SimClient) => useSyncExternalStore(client.subscribe, client.snapshot)

export const plumeGeometry = new THREE.CylinderGeometry(1, 1, 1, 36, 48, true).translate(0, -0.5, 0)

// The plume is a cylinder reshaped in the vertex shader. Near sea level the
// exhaust is over-expanded: a tight column with shock diamonds. With altitude
// the ambient pressure drops and it balloons into a wide, faint bell.
export function plumeMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uExit: { value: 1 },
      uLen: { value: 10 },
      uExpand: { value: 1.5 },
      uBright: { value: 1 },
      uVac: { value: 0 },
      uTime: { value: 0 },
      uSolid: { value: 0 },
    },
    vertexShader: /* glsl */ `
      uniform float uExit, uLen, uExpand, uTime;
      varying float vS;
      varying vec3 vN;
      varying vec3 vView;
      void main() {
        float s = -position.y;
        float wob = 1.0 + 0.04 * sin(s * 23.0 - uTime * 40.0) * s;
        float r = uExit * mix(1.0, uExpand, pow(s, 0.55)) * wob;
        vec3 p = vec3(position.x * r, -s * uLen, position.z * r);
        vS = s;
        vN = normalize(normalMatrix * vec3(position.x, 0.0, position.z));
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        vView = -mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uExit, uLen, uBright, uVac, uTime, uSolid;
      varying float vS;
      varying vec3 vN;
      varying vec3 vView;
      float h1(float x) { return fract(sin(x * 127.1) * 43758.5453); }
      void main() {
        float s = vS;
        float facing = abs(dot(normalize(vN), normalize(vView)));
        float body = pow(facing, mix(1.6, 0.8, uVac));
        float fall = pow(1.0 - s, mix(1.8, 1.1, uVac));
        float cells = s * uLen / (uExit * 2.6);
        float shock = pow(0.5 + 0.5 * cos(cells * 6.2831853), 10.0) * (1.0 - smoothstep(0.1, 0.5, s)) * (1.0 - uVac);
        float flick = 0.88 + 0.24 * h1(floor(uTime * 30.0) + floor(s * 6.0));
        vec3 hot = mix(vec3(1.0, 0.88, 0.66), vec3(1.0, 0.95, 0.85), uSolid);
        vec3 mid = mix(vec3(1.0, 0.48, 0.14), vec3(1.0, 0.7, 0.4), uSolid);
        vec3 tail = vec3(0.7, 0.22, 0.05);
        vec3 col = mix(hot, mid, smoothstep(0.0, 0.3, s));
        col = mix(col, tail, smoothstep(0.35, 0.9, s));
        float core = exp(-s * 14.0) * 1.5;
        float b = uBright * (body * fall * flick + core * body + shock * 2.5);
        gl_FragColor = vec4(col * b, 1.0);
      }`,
  })
}

const axis = new THREE.Vector3()
const localX = new THREE.Vector3()
const rel = new THREE.Vector3()
const ship = new THREE.Vector3()
const tumble = new THREE.Quaternion()
const AX = new THREE.Vector3(1, 0, 0)
const AZ = new THREE.Vector3(0, 0, 1)

// crashed is true once the vessel has hit the ground too hard; the wreck is
// drawn by the explosion, not the model.
export const crashed = (client: SimClient) => client.t[I.phase] === Phase.Ended && client.milestones.has('crash')

export function Rocket({ client }: { client: SimClient }) {
  useSim(client)
  const preset = client.presets[client.preset]
  const stack = useMemo(() => makeStack(preset), [preset])
  const engines = useMemo(() => preset.stages.map((_, i) => burningEngines(preset, i)), [preset])
  const most = Math.max(...engines.map((e) => e.spots.length))
  const material = useMemo(plumeMaterial, [])
  const group = useRef<THREE.Group>(null)
  const nozzles = useRef<(THREE.Mesh | null)[]>([])
  const light = useRef<THREE.PointLight>(null)

  useEffect(() => () => material.dispose(), [material])

  useFrame((state) => {
    const t = client.t
    const g = group.current
    const l = light.current
    if (!g || !l) return
    // Read the stage every frame with the position, so the model and the
    // separation always change in the same frame.
    const active = Math.max(0, Math.min(t[I.stage], preset.stages.length - 1))
    stack.setStage(active)
    relThree(g.position, t[I.rx], t[I.ry], t[I.rz])
    toThree(axis, t[I.dx], t[I.dy], t[I.dz])
    orientAlong(g.quaternion, axis.normalize())
    g.visible = view.mode !== 'cockpit' && g.position.length() < view.nearLimit && !crashed(client)

    const { spots, lay } = engines[active]
    const burning = t[I.phase] === Phase.Flying && t[I.throttle] > 0 && t[I.stageFuel] > 0
    nozzles.current.forEach((m, k) => {
      if (!m) return
      m.visible = burning && k < spots.length
      if (m.visible) m.position.set(spots[k].x, 0.02, spots[k].z)
    })
    l.visible = burning && t[I.altitude] < 3000
    if (!burning) return
    const st = preset.stages[active]
    const r = (st.parallel ? preset.stages[active + 1] ?? st : st).diameter / 2
    const thr = t[I.throttle]
    const vac = 1 - Math.exp(-Math.max(0, t[I.altitude]) / 8500)
    const u = material.uniforms
    const exit = lay.engines[0].exit
    u.uExit.value = exit
    u.uLen.value = (lay.vacuum ? exit * (9 + 30 * vac) : r * (3.2 + 14 * vac)) * (0.5 + 0.5 * Math.sqrt(thr))
    u.uExpand.value = lay.vacuum ? 2 + 7 * vac : 1.5 + 5 * vac * vac
    u.uBright.value = (lay.vacuum ? 0.8 : 2.2) * thr * (1 - 0.7 * vac)
    u.uVac.value = vac
    u.uTime.value = state.clock.elapsedTime
    u.uSolid.value = lay.solid ? 1 : 0
    l.position.y = -r * 6
    l.intensity = 1.2e4 * thr * (r / 1.2) ** 2 * (st.parallel ? 2 : 1) * (0.85 + Math.random() * 0.3)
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
      <pointLight ref={light} color="#ffb070" decay={2} distance={0} />
    </group>
  )
}

// DebrisSlot draws whatever spent stage sits in one telemetry debris slot. The
// piece is swapped inside the frame loop, so it appears in the very frame the
// sim drops it instead of waiting for the next HUD render.
function DebrisSlot({ client, slot }: { client: SimClient; slot: number }) {
  const preset = client.presets[client.preset]
  const ref = useRef<THREE.Group>(null)
  const held = useRef<{ stage: number; obj: THREE.Object3D | null; born: number }>({ stage: -1, obj: null, born: 0 })
  useFrame(() => {
    const g = ref.current
    if (!g) return
    const t = client.t
    const o = BASE_FIELDS + slot * DEBRIS_FIELDS
    const stage = slot < t[I.debrisCount] ? t[o + 3] : -1
    const h = held.current
    if (stage !== h.stage) {
      if (h.obj) g.remove(h.obj)
      h.obj = stage >= 0 && stage < preset.stages.length ? stagePiece(preset, stage) : null
      if (h.obj) g.add(h.obj)
      h.stage = stage
      h.born = t[I.time]
    }
    if (!h.obj) {
      g.visible = false
      return
    }
    relThree(g.position, t[o], t[o + 1], t[o + 2])
    toThree(axis, t[o + 4], t[o + 5], t[o + 6])
    orientAlong(g.quaternion, axis.normalize())
    // A slow tumble once it is free: boosters roll outward, stages pitch over.
    const age = Math.min(Math.max(0, t[I.time] - h.born), 90)
    if (preset.stages[stage].parallel) {
      relThree(ship, t[I.rx], t[I.ry], t[I.rz])
      localX.set(1, 0, 0).applyQuaternion(g.quaternion)
      const out = rel.subVectors(g.position, ship).dot(localX) >= 0 ? 1 : -1
      tumble.setFromAxisAngle(AZ, -out * 0.035 * age)
    } else {
      tumble.setFromAxisAngle(AX, 0.02 * age)
    }
    g.quaternion.multiply(tumble)
    g.visible = g.position.length() < view.nearLimit
  }, -1)
  return <group ref={ref} />
}

// Spent stages keep flying on their own physics in the sim; this only draws them.
export function Debris({ client }: { client: SimClient }) {
  useSim(client)
  return (
    <>
      {Array.from({ length: MAX_DEBRIS }, (_, i) => (
        <DebrisSlot key={`${client.preset}-${i}`} client={client} slot={i} />
      ))}
    </>
  )
}
