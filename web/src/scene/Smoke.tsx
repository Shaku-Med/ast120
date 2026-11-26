import { useFrame } from '@react-three/fiber'
import { useEffect, useMemo } from 'react'
import * as THREE from 'three'
import type { SimClient } from '../sim/client'
import { I, Phase } from '../sim/layout'
import { atmoUniforms, noiseGLSL, skyAmbient, sunColor } from './atmosphere'
import { toThree, view } from './view'

// Exhaust smoke. This is decoration, not physics: puffs are stored in the planet
// fixed frame so they hang in the co-rotating air, slow down by drag and drift.
const MAX = 2400
const BASE_RATE = 90 // puffs per sim second at full throttle
const TRENCH_RATE = 70

class Puffs {
  pos = new Float64Array(MAX * 3) // planet fixed, m
  vel = new Float64Array(MAX * 3)
  age = new Float32Array(MAX)
  life = new Float32Array(MAX)
  size0 = new Float32Array(MAX)
  grow = new Float32Array(MAX)
  seed = new Float32Array(MAX)
  heat = new Float32Array(MAX)
  soot = new Uint8Array(MAX)
  next = 0
  count = 0

  clear() {
    this.count = 0
    this.next = 0
    this.age.fill(0)
    this.life.fill(0)
  }

  spawn(x: number, y: number, z: number, vx: number, vy: number, vz: number, size: number, grow: number, life: number, heat: number, soot = false) {
    const i = this.next
    this.next = (i + 1) % MAX
    this.count = Math.min(MAX, this.count + 1)
    this.pos.set([x, y, z], i * 3)
    this.vel.set([vx, vy, vz], i * 3)
    this.age[i] = 0
    this.life[i] = life
    this.size0[i] = size
    this.grow[i] = grow
    this.seed[i] = Math.random() * 100
    this.heat[i] = heat
    this.soot[i] = soot ? 1 : 0
  }
}

const material = new THREE.ShaderMaterial({
  transparent: true,
  depthWrite: false,
  uniforms: {
    uSunDir: atmoUniforms.uSun,
    uSunCol: { value: new THREE.Color() },
    uSkyCol: { value: new THREE.Color() },
  },
  vertexShader: /* glsl */ `
    attribute vec3 aOffset;
    attribute vec4 aData; // size, alpha, seed, heat
    varying vec2 vUv;
    varying vec4 vData;
    varying vec3 vToCam;
    void main() {
      vUv = uv;
      vData = aData;
      vec4 mv = viewMatrix * vec4(aOffset, 1.0);
      float a = aData.z * 6.2831;
      vec2 c = vec2(cos(a), sin(a));
      vec2 q = vec2(position.x * c.x - position.y * c.y, position.x * c.y + position.y * c.x);
      mv.xy += q * aData.x;
      vToCam = normalize(-aOffset);
      gl_Position = projectionMatrix * mv;
    }`,
  fragmentShader: /* glsl */ `
    uniform vec3 uSunDir;
    uniform vec3 uSunCol;
    uniform vec3 uSkyCol;
    varying vec2 vUv;
    varying vec4 vData;
    varying vec3 vToCam;
    ${noiseGLSL}
    void main() {
      vec2 p = vUv * 2.0 - 1.0;
      float r = length(p);
      float n = fbm4(vec3(p * 2.2, vData.z));
      float shape = smoothstep(1.0, 0.25, r + (n - 0.5) * 0.9);
      float a = shape * vData.y;
      if (a < 0.003) discard;
      float mu = dot(-vToCam, uSunDir);
      float phase = 0.55 + 0.45 * pow(max(mu, 0.0), 3.0);
      float self = 0.55 + 0.45 * smoothstep(-0.6, 0.6, dot(normalize(vec3(p, 0.6)), vec3(0.0, 0.7, 0.3)) + n - 0.5);
      // w below zero marks burning fuel smoke: dark soot whose glow is -w - 1.
      float soot = step(vData.w, -0.5);
      float heat = mix(vData.w, -vData.w - 1.0, soot);
      vec3 albedo = mix(vec3(0.72, 0.71, 0.69), vec3(0.11, 0.1, 0.095), soot);
      vec3 col = albedo / 3.14159 * (uSunCol * phase * self + uSkyCol * 1.4);
      col += vec3(1.0, 0.5, 0.16) * heat * 1.8 * shape;
      gl_FragColor = vec4(col, a);
      #include <colorspace_fragment>
    }`,
})

const quad = new THREE.PlaneGeometry(1, 1)

const tmp = new THREE.Vector3()
const camKm = new THREE.Vector3()

export function Smoke({ client, far = false }: { client: SimClient; far?: boolean }) {
  const puffs = shared
  const geometry = useMemo(() => {
    const g = new THREE.InstancedBufferGeometry()
    g.index = quad.index
    g.setAttribute('position', quad.getAttribute('position'))
    g.setAttribute('uv', quad.getAttribute('uv'))
    g.setAttribute('aOffset', new THREE.InstancedBufferAttribute(new Float32Array(MAX * 3), 3).setUsage(THREE.DynamicDrawUsage))
    g.setAttribute('aData', new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4).setUsage(THREE.DynamicDrawUsage))
    g.instanceCount = 0
    return g
  }, [])
  useEffect(() => () => geometry.dispose(), [geometry])

  useFrame(() => {
    if (!far) simulate(client, puffs)
    upload(client, puffs, geometry)
    if (!far) {
      const t = client.t
      const R = t[I.bodyRadius] * 0.001
      toThree(camKm, view.cam[0], view.cam[1], view.cam[2]).multiplyScalar(0.001)
      sunColor(camKm, atmoUniforms.uSun.value, R, material.uniforms.uSunCol.value)
      skyAmbient(camKm, atmoUniforms.uSun.value, R, material.uniforms.uSkyCol.value)
    }
  }, -1)

  return <mesh geometry={geometry} material={material} frustumCulled={false} renderOrder={4} />
}

const shared = new Puffs()
let lastTime = -1
const prevNozzle = new Float64Array(3)
let havePrev = false
let spawnDebt = 0
let trenchDebt = 0

// Planet fixed ↔ inertial is a rotation about the spin axis by the body angle.
function toFixed(out: Float64Array, x: number, y: number, z: number, a: number) {
  const c = Math.cos(a)
  const s = Math.sin(a)
  out[0] = c * x + s * y
  out[1] = -s * x + c * y
  out[2] = z
}
const nz = new Float64Array(3)
const dirF = new Float64Array(3)

function simulate(client: SimClient, p: Puffs) {
  const t = client.t
  const now = t[I.time]
  const phase = t[I.phase]
  if (phase === Phase.Prelaunch || now < lastTime) {
    if (p.count) p.clear()
    havePrev = false
  }
  const dt = lastTime < 0 ? 0 : Math.min(now - lastTime, 5)
  lastTime = now
  if (dt <= 0) return

  const R = t[I.bodyRadius]
  const rot = t[I.bodyRotation]
  const alt = t[I.altitude]

  for (let i = 0; i < p.count; i++) {
    if (p.age[i] >= p.life[i]) continue
    p.age[i] += dt
    const o = i * 3
    const x = p.pos[o]
    const y = p.pos[o + 1]
    const z = p.pos[o + 2]
    const r = Math.hypot(x, y, z)
    const h = r - R
    const air = Math.exp(-Math.max(h, 0) / 8500)
    const k = Math.exp(-dt * (0.15 + 1.6 * air))
    const ux = x / r
    const uy = y / r
    const uz = z / r
    let vx = p.vel[o] * k
    let vy = p.vel[o + 1] * k
    let vz = p.vel[o + 2] * k
    const lift = 1.2 * air * dt
    vx += ux * lift
    vy += uy * lift
    vz += uz * lift
    let nx = x + vx * dt
    let ny = y + vy * dt
    let nzz = z + vz * dt
    const floor = R + p.size0[i] * 0.35
    const nr = Math.hypot(nx, ny, nzz)
    if (nr < floor) {
      const vr = vx * ux + vy * uy + vz * uz
      if (vr < 0) {
        // Hitting the ground turns the downward speed into outward spread.
        vx -= vr * ux
        vy -= vr * uy
        vz -= vr * uz
        const sp = Math.hypot(vx, vy, vz) || 1
        const boost = (-vr * 0.7) / sp
        vx += vx * boost
        vy += vy * boost
        vz += vz * boost
      }
      const s = floor / nr
      nx *= s
      ny *= s
      nzz *= s
    }
    p.pos[o] = nx
    p.pos[o + 1] = ny
    p.pos[o + 2] = nzz
    p.vel[o] = vx
    p.vel[o + 1] = vy
    p.vel[o + 2] = vz
  }

  const burning = phase === Phase.Flying && t[I.throttle] > 0 && t[I.stageFuel] > 0
  toFixed(nz, t[I.rx], t[I.ry], t[I.rz], rot)
  toFixed(dirF, t[I.dx], t[I.dy], t[I.dz], rot)
  if (!burning || alt > 48e3) {
    havePrev = false
    prevNozzle.set(nz)
    return
  }
  const pvx = havePrev ? (nz[0] - prevNozzle[0]) / dt : 0
  const pvy = havePrev ? (nz[1] - prevNozzle[1]) / dt : 0
  const pvz = havePrev ? (nz[2] - prevNozzle[2]) / dt : 0
  const thr = t[I.throttle]
  const air = Math.exp(-Math.max(alt, 0) / 8500)
  const diameter = client.presets[client.preset].stages[t[I.stage]].diameter
  const n = BASE_RATE * thr * dt + spawnDebt
  const count = Math.floor(n)
  spawnDebt = n - count
  const exhaust = 28
  for (let j = 0; j < count; j++) {
    const f = (j + Math.random()) / Math.max(count, 1)
    const bx = havePrev ? prevNozzle[0] + (nz[0] - prevNozzle[0]) * f : nz[0]
    const by = havePrev ? prevNozzle[1] + (nz[1] - prevNozzle[1]) * f : nz[1]
    const bz = havePrev ? prevNozzle[2] + (nz[2] - prevNozzle[2]) * f : nz[2]
    const back = diameter * (1.6 + Math.random() * 1.2) * (1 + 4 * (1 - air))
    const jitter = diameter * 0.5
    const ex = bx - dirF[0] * back + (Math.random() - 0.5) * jitter
    const ey = by - dirF[1] * back + (Math.random() - 0.5) * jitter
    const ez = bz - dirF[2] * back + (Math.random() - 0.5) * jitter
    const spread = exhaust * (0.6 + Math.random() * 0.5)
    const vx = pvx * 0.2 - dirF[0] * spread + (Math.random() - 0.5) * 12
    const vy = pvy * 0.2 - dirF[1] * spread + (Math.random() - 0.5) * 12
    const vz = pvz * 0.2 - dirF[2] * spread + (Math.random() - 0.5) * 12
    const thin = 1 / Math.max(0.08, Math.sqrt(air))
    p.spawn(ex, ey, ez, vx, vy, vz, diameter * 1.5, diameter * 0.55 * thin, (40 + Math.random() * 30) * (0.35 + 0.65 * air), alt < 400 ? 0.3 : 0)
  }

  if (alt < 120) {
    // Flame trench: two billowing jets along the ground, east and west.
    const m = TRENCH_RATE * thr * dt * (1 - alt / 120) + trenchDebt
    const c = Math.floor(m)
    trenchDebt = m - c
    const ur = Math.hypot(nz[0], nz[1], nz[2])
    const ux = nz[0] / ur
    const uy = nz[1] / ur
    const uz = nz[2] / ur
    // East in the planet fixed frame is Z × up; north is close to Z near the equator.
    const el = Math.hypot(ux, uy) || 1
    const ex = -uy / el
    const ey = ux / el
    for (let j = 0; j < c; j++) {
      const side = Math.random() < 0.5 ? -1 : 1
      const sp = 45 + Math.random() * 45
      const lat = (Math.random() - 0.5) * 22
      const along = side * (12 + Math.random() * 6)
      p.spawn(
        R * ux + ex * along,
        R * uy + ey * along,
        R * uz + lat * 0.2,
        ex * side * sp + ux * 6,
        ey * side * sp + uy * 6,
        lat + uz * 6,
        diameter * 3,
        diameter * 2.2,
        50 + Math.random() * 40,
        0,
      )
    }
  }
  prevNozzle.set(nz)
  havePrev = true
}

// smokeBurst throws a ball of burning fuel smoke out from an inertial point on
// the ground: the cloud a lost vehicle leaves behind. Decoration only.
export function smokeBurst(t: Float64Array, x: number, y: number, z: number, size: number) {
  const p = shared
  toFixed(nz, x, y, z, t[I.bodyRotation])
  const r = Math.hypot(nz[0], nz[1], nz[2]) || 1
  const ux = nz[0] / r
  const uy = nz[1] / r
  const uz = nz[2] / r
  for (let k = 0; k < 220; k++) {
    // Mostly outward and up, a hemisphere squashed toward the ground.
    let dx = Math.random() * 2 - 1
    let dy = Math.random() * 2 - 1
    let dz = Math.random() * 2 - 1
    const up = dx * ux + dy * uy + dz * uz
    if (up < 0) {
      dx -= 1.6 * up * ux
      dy -= 1.6 * up * uy
      dz -= 1.6 * up * uz
    }
    const n = Math.hypot(dx, dy, dz) || 1
    const sp = size * (0.6 + Math.random() * 1.8)
    const lift = size * (0.4 + Math.random() * 0.8)
    p.spawn(
      nz[0] + (dx / n) * size * 0.2, nz[1] + (dy / n) * size * 0.2, nz[2] + (dz / n) * size * 0.2,
      (dx / n) * sp + ux * lift, (dy / n) * sp + uy * lift, (dz / n) * sp + uz * lift,
      size * (0.25 + Math.random() * 0.25), size * 0.18, 70 + Math.random() * 80, k < 120 ? 1 : 0.2, true,
    )
  }
}

const order = new Uint16Array(MAX)
const dist = new Float32Array(MAX)

function upload(client: SimClient, p: Puffs, g: THREE.InstancedBufferGeometry) {
  const t = client.t
  const rot = t[I.bodyRotation]
  const c = Math.cos(rot)
  const s = Math.sin(rot)
  const cam = view.cam
  const off = g.getAttribute('aOffset') as THREE.InstancedBufferAttribute
  const dat = g.getAttribute('aData') as THREE.InstancedBufferAttribute
  const oa = off.array as Float32Array
  const da = dat.array as Float32Array
  let n = 0
  for (let i = 0; i < p.count; i++) {
    if (p.age[i] >= p.life[i]) continue
    const o = i * 3
    const x = p.pos[o]
    const y = p.pos[o + 1]
    const ix = c * x - s * y - cam[0]
    const iy = s * x + c * y - cam[1]
    const iz = p.pos[o + 2] - cam[2]
    toThree(tmp, ix, iy, iz)
    oa[i * 3] = tmp.x
    oa[i * 3 + 1] = tmp.y
    oa[i * 3 + 2] = tmp.z
    dist[i] = tmp.lengthSq()
    order[n++] = i
  }
  const sorted = Array.from(order.subarray(0, n)).sort((a, b) => dist[b] - dist[a])
  const tmpOff = scratchOff
  const tmpDat = scratchDat
  for (let k = 0; k < n; k++) {
    const i = sorted[k]
    tmpOff[k * 3] = oa[i * 3]
    tmpOff[k * 3 + 1] = oa[i * 3 + 1]
    tmpOff[k * 3 + 2] = oa[i * 3 + 2]
    const a = p.age[i]
    const life = p.life[i]
    const u = a / life
    const size = p.size0[i] + p.grow[i] * Math.sqrt(a) * 3
    const fadeIn = Math.min(1, a * 5)
    const alpha = 0.62 * fadeIn * (1 - u) * (1 - u)
    tmpDat[k * 4] = size
    tmpDat[k * 4 + 1] = alpha
    tmpDat[k * 4 + 2] = p.seed[i]
    tmpDat[k * 4 + 3] = p.soot[i] ? -1 - p.heat[i] * Math.max(0, 1 - a * 0.5) : p.heat[i] * Math.max(0, 1 - a * 2)
  }
  oa.set(tmpOff.subarray(0, n * 3))
  da.set(tmpDat.subarray(0, n * 4))
  off.needsUpdate = true
  dat.needsUpdate = true
  off.clearUpdateRanges()
  dat.clearUpdateRanges()
  off.addUpdateRange(0, n * 3)
  dat.addUpdateRange(0, n * 4)
  g.instanceCount = n
}

const scratchOff = new Float32Array(MAX * 3)
const scratchDat = new Float32Array(MAX * 4)
