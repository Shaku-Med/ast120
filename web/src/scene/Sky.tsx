import { useFrame } from '@react-three/fiber'
import { useMemo, useRef } from 'react'
import * as THREE from 'three'
import type { SimClient } from '../sim/client'
import { I } from '../sim/layout'
import { atmoUniforms, atmosphereGLSL, noiseGLSL, SUN_I, skyAmbient, sunColor } from './atmosphere'
import { relThree, toThree, view } from './view'

const MOON_RADIUS = 1.737e6
const SKY_DISTANCE = 1e12
const SUN_ANGULAR_RADIUS = 0.0047 // rad, a little larger than real so it reads on screen

// skyBrightness is how much daylight scatters at the camera, 0 in space or at night.
export function skyBrightness(t: Float64Array) {
  const R = t[I.bodyRadius]
  const c = view.cam
  const alt = Math.max(0, view.camDistance - R)
  const dist = view.camDistance || 1
  const sunElev = (c[0] * t[I.sunX] + c[1] * t[I.sunY] + c[2] * t[I.sunZ]) / dist
  return Math.exp(-alt / 9000) * THREE.MathUtils.smoothstep(sunElev, -0.18, 0.12)
}

const skyMaterial = new THREE.ShaderMaterial({
  uniforms: { ...atmoUniforms, uSpace: { value: 0 } },
  depthTest: false,
  depthWrite: false,
  vertexShader: /* glsl */ `
    varying vec3 vDir;
    void main() {
      vec3 v = vec3(position.x / projectionMatrix[0][0], position.y / projectionMatrix[1][1], -1.0);
      vDir = transpose(mat3(viewMatrix)) * v;
      gl_Position = vec4(position.xy, 1.0, 1.0);
    }`,
  fragmentShader: /* glsl */ `
    varying vec3 vDir;
    ${noiseGLSL}
    ${atmosphereGLSL}
    const float SUN_R = ${SUN_ANGULAR_RADIUS};
    uniform float uSpace;
    void main() {
      vec3 rd = normalize(vDir);
      vec3 ro = uCamPos;
      vec2 g = sphereHit(ro, rd, uRg);
      bool ground = g.x > 0.0 && g.y >= g.x; // a miss comes back as (1e9, -1e9)
      float tEnd = ground ? g.x : 1e9;
      vec3 T;
      vec3 S = scatter(ro, rd, tEnd, 14, T);
      vec3 col = S;
      if (!ground) {
        float mu = dot(rd, uSun);
        float r = acos(clamp(mu, -1.0, 1.0)) / SUN_R;
        float limb = sqrt(max(1.0 - r * r, 0.0));
        float disk = (0.4 + 0.6 * limb) * (1.0 - smoothstep(0.92, 1.0, r));
        col += T * disk * 320.0;
        // Glare around the disk, only out of the air; in daylight the scattering
        // already makes the halo.
        float a = acos(clamp(mu, -1.0, 1.0));
        col += T * uSpace * (1.6 * exp(-a / 0.012) + 0.08 * exp(-a / 0.09)) * vec3(1.0, 0.94, 0.86);
      }
      col = applyClouds(ro, rd, tEnd, col, S, T);
      gl_FragColor = vec4(col, 1.0);
      #include <colorspace_fragment>
    }`,
})

const quad = new THREE.PlaneGeometry(2, 2)

// SkyDome is one fullscreen triangle pair drawn first in the far pass. Every pixel
// marches the same scattering integral the planet uses, so the horizon, the limb
// seen from orbit and the sunset colours all fall out of one model.
export function SkyDome({ client }: { client: SimClient }) {
  useFrame(() => {
    skyMaterial.uniforms.uSpace.value = 1 - Math.min(1, skyBrightness(client.t) * 4)
  }, -1)
  return <mesh geometry={quad} material={skyMaterial} frustumCulled={false} renderOrder={-100} />
}

const sunOut = new THREE.Color()
const skyOut = new THREE.Color()
const bounce = new THREE.Color()
const camKm = new THREE.Vector3()
const sunDir = new THREE.Vector3()

// SunLight lights the standard materials. Near the ground the sun is the beam that
// survived the atmosphere and the fill is the sky; in the far pass (the Moon) it is
// the unfiltered sun.
export function SunLight({ client, space = false }: { client: SimClient; space?: boolean }) {
  const light = useRef<THREE.DirectionalLight>(null)
  const hemi = useRef<THREE.HemisphereLight>(null)
  useFrame(() => {
    const t = client.t
    const l = light.current
    const h = hemi.current
    if (!l || !h) return
    toThree(sunDir, t[I.sunX], t[I.sunY], t[I.sunZ])
    if (space) {
      l.position.copy(sunDir)
      l.color.setRGB(SUN_I, SUN_I, SUN_I)
      h.visible = false
      return
    }
    // Shadows only matter near the ground: aim the shadow camera at the rocket.
    // In the cockpit it hugs the cabin instead, so sunlight only gets in through
    // the windows, at any altitude.
    const inside = view.mode === 'cockpit'
    if (inside) l.target.position.set(0, 0, 0)
    else relThree(l.target.position, t[I.rx], t[I.ry], t[I.rz])
    l.target.updateMatrixWorld()
    l.position.copy(l.target.position).addScaledVector(sunDir, inside ? 30 : 400)
    l.castShadow = inside || (t[I.altitude] < 1500 && l.target.position.length() < 2000)
    const extent = inside ? 3 : 110
    const sc = l.shadow.camera
    if (sc.right !== extent) {
      sc.left = sc.bottom = -extent
      sc.right = sc.top = extent
      sc.near = inside ? 0.5 : 1
      sc.far = inside ? 60 : 1000
      l.shadow.bias = inside ? -0.0002 : -0.0004
      l.shadow.normalBias = inside ? 0.01 : 0.04
      sc.updateProjectionMatrix()
    }
    h.intensity = inside ? 0.18 : 1
    const c = view.cam
    const R = t[I.bodyRadius] * 0.001
    toThree(camKm, c[0], c[1], c[2]).multiplyScalar(0.001)
    sunColor(camKm, sunDir, R, l.color)
    skyAmbient(camKm, sunDir, R, skyOut)
    h.color.copy(skyOut)
    sunOut.copy(l.color).multiplyScalar(0.05 * Math.max(0, sunDir.dot(h.position.copy(camKm).normalize())))
    h.groundColor.copy(sunOut.add(bounce.copy(skyOut).multiplyScalar(0.15)))
  }, -1)
  return (
    <>
      <directionalLight
        ref={light}
        intensity={1}
        shadow-mapSize={[2048, 2048]}
        shadow-bias={-0.0004}
        shadow-normalBias={0.04}
        shadow-camera-left={-110}
        shadow-camera-right={110}
        shadow-camera-top={110}
        shadow-camera-bottom={-110}
        shadow-camera-near={1}
        shadow-camera-far={1000}
      />
      <hemisphereLight ref={hemi} intensity={1} />
    </>
  )
}

function starGeometry(count = 6000) {
  const pos = new Float32Array(count * 3)
  const col = new Float32Array(count * 3)
  let seed = 7
  const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646
  for (let i = 0; i < count; i++) {
    const z = rand() * 2 - 1
    const a = rand() * Math.PI * 2
    const s = Math.sqrt(1 - z * z)
    pos.set([s * Math.cos(a) * SKY_DISTANCE, z * SKY_DISTANCE, s * Math.sin(a) * SKY_DISTANCE], i * 3)
    const b = Math.pow(rand(), 4) * 2.4 + 0.12
    const warm = rand() - 0.5
    col.set([b * (1 + 0.12 * warm), b, b * (1 - 0.12 * warm)], i * 3)
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  g.setAttribute('color', new THREE.BufferAttribute(col, 3))
  return g
}

export function Stars({ client }: { client: SimClient }) {
  const geometry = useMemo(() => starGeometry(), [])
  const material = useMemo(
    () =>
      new THREE.PointsMaterial({
        size: 1.5,
        sizeAttenuation: false,
        vertexColors: true,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    [],
  )
  useFrame(() => {
    material.opacity = 1 - Math.min(1, skyBrightness(client.t) * 4)
  }, -1)
  return <points geometry={geometry} material={material} renderOrder={-10} frustumCulled={false} />
}

export function Moon({ client }: { client: SimClient }) {
  const ref = useRef<THREE.Mesh>(null)
  useFrame(() => {
    const t = client.t
    ref.current && relThree(ref.current.position, t[I.moonX], t[I.moonY], t[I.moonZ])
  }, -1)
  return (
    <mesh ref={ref}>
      <sphereGeometry args={[MOON_RADIUS, 96, 48]} />
      <meshStandardMaterial color="#56544f" roughness={1} />
    </mesh>
  )
}
