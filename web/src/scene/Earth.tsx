import { useFrame } from '@react-three/fiber'
import { useRef } from 'react'
import * as THREE from 'three'
import { I } from '../sim/layout'
import { ATMO_TOP, atmoUniforms, atmosphereGLSL, noiseGLSL } from './atmosphere'
import { toThree, view } from './view'

// The planet is one spherical cap centred under the camera, dense near the middle
// and coarse toward a hemisphere edge. Vertices sit exactly on the sphere and are
// stored relative to the cap centre, so the ground under the rocket is precise to
// millimetres while the whole visible hemisphere is still covered.
function capGeometry(radius: number, rings = 150, segs = 256) {
  const theta0 = 2e-7
  const theta1 = Math.PI / 2 + 0.2
  const q = Math.pow(theta1 / theta0, 1 / (rings - 1))
  const n = 1 + rings * segs
  const pos = new Float32Array(n * 3)
  const nrm = new Float32Array(n * 3)
  nrm[1] = 1
  for (let k = 0; k < rings; k++) {
    const th = theta0 * Math.pow(q, k)
    const st = Math.sin(th)
    const drop = -2 * radius * Math.sin(th / 2) ** 2
    for (let j = 0; j < segs; j++) {
      const ph = (2 * Math.PI * j) / segs
      const i = 1 + k * segs + j
      const nx = st * Math.cos(ph)
      const nz = st * Math.sin(ph)
      pos.set([radius * nx, drop, radius * nz], i * 3)
      nrm.set([nx, Math.cos(th), nz], i * 3)
    }
  }
  const idx: number[] = []
  for (let j = 0; j < segs; j++) idx.push(0, 1 + ((j + 1) % segs), 1 + j)
  for (let k = 0; k < rings - 1; k++) {
    for (let j = 0; j < segs; j++) {
      const i0 = 1 + k * segs + j
      const i1 = 1 + k * segs + ((j + 1) % segs)
      const o0 = i0 + segs
      const o1 = i1 + segs
      idx.push(i0, o1, o0, i0, i1, o1)
    }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3))
  g.setIndex(idx)
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), radius * 2)
  return g
}

const uniforms = { ...atmoUniforms, uToPlanet: { value: new THREE.Matrix3() }, uToPad: { value: new THREE.Matrix3() } }

// Surface colour comes from latitude bands and a moisture field: rainforest near the
// equator, desert belts around 25°, temperate and boreal forest, tundra, ice. Light is
// the sun through the atmosphere plus sky irradiance, then the air between the camera
// and the ground is added on top (aerial perspective), then the cloud layer.
const earthMaterial = new THREE.ShaderMaterial({
  uniforms,
  vertexShader: /* glsl */ `
    uniform mat3 uToPlanet;
    uniform mat3 uToPad;
    varying vec3 vPlanetDir;
    varying vec3 vPadDir;
    varying vec3 vNormalW;
    varying vec3 vRel;
    void main() {
      vPlanetDir = uToPlanet * normal;
      vPadDir = uToPad * normal;
      vNormalW = normalize(mat3(modelMatrix) * normal);
      vec4 wp = modelMatrix * vec4(position, 1.0);
      vRel = wp.xyz;
      gl_Position = projectionMatrix * viewMatrix * wp;
    }`,
  fragmentShader: /* glsl */ `
    varying vec3 vPlanetDir;
    varying vec3 vPadDir;
    varying vec3 vNormalW;
    varying vec3 vRel;
    ${noiseGLSL}
    ${atmosphereGLSL}

    vec3 biome(vec3 p, out float water, out float lights) {
      float lat = abs(p.y);
      vec3 toSite = p - uSite;
      float site = exp(-dot(toSite, toSite) / 0.004);
      float n = fbm(p * 1.7 + vec3(3.1, 1.7, 0.4)) + 0.14 * site;
      float land = smoothstep(0.515, 0.522, n);
      water = 1.0 - land;
      float wet = fbm4(p * 3.1 + vec3(7.3, 2.2, 5.1));
      float belt = smoothstep(0.2, 0.32, lat) * (1.0 - smoothstep(0.5, 0.62, lat));
      float dry = smoothstep(0.45, 0.66, wet + 0.28 * belt - 0.18 * (1.0 - smoothstep(0.522, 0.56, n)) - 0.3 * exp(-dot(toSite, toSite) / 0.03));
      vec3 jungle = vec3(0.028, 0.055, 0.02);
      vec3 savanna = vec3(0.11, 0.1, 0.05);
      vec3 desert = vec3(0.36, 0.26, 0.15);
      vec3 forest = vec3(0.04, 0.065, 0.03);
      vec3 boreal = vec3(0.025, 0.04, 0.028);
      vec3 tundra = vec3(0.12, 0.11, 0.09);
      vec3 hot = mix(jungle, mix(savanna, desert, smoothstep(0.55, 0.85, dry)), smoothstep(0.25, 0.6, dry));
      vec3 cool = mix(forest, savanna * 1.1, smoothstep(0.5, 0.8, dry));
      vec3 cold = mix(boreal, tundra, smoothstep(0.82, 0.9, lat));
      vec3 ground = mix(hot, cool, smoothstep(0.42, 0.6, lat));
      ground = mix(ground, cold, smoothstep(0.7, 0.8, lat));
      float ridge = 1.0 - abs(2.0 * fbm4(p * 9.0 + 2.0) - 1.0);
      ridge = pow(ridge, 3.0) * smoothstep(0.53, 0.6, n);
      ground = mix(ground, vec3(0.13, 0.115, 0.1), ridge * 0.7);
      float detail = fbm4(p * 40.0);
      ground *= 0.8 + 0.45 * detail;
      float shelf = smoothstep(0.46, 0.515, n);
      vec3 sea = mix(vec3(0.004, 0.014, 0.034), vec3(0.012, 0.05, 0.06), shelf * shelf);
      float ice = smoothstep(0.86, 0.9, lat + 0.05 * (detail - 0.5));
      vec3 col = mix(sea, ground, land);
      water *= 1.0 - ice;
      col = mix(col, vec3(0.75, 0.78, 0.82), ice);
      float settled = land * (1.0 - ice) * (1.0 - smoothstep(0.6, 0.75, lat)) * smoothstep(0.66, 0.4, dry);
      float town = smoothstep(0.62, 0.8, noise(p * 160.0) * 0.6 + noise(p * 900.0) * 0.4);
      lights = settled * town * (0.35 + 0.65 * smoothstep(0.56, 0.522, n));
      return col;
    }

    void main() {
      vec3 p = normalize(vPlanetDir);
      float dist = length(vRel);
      float water, lights;
      vec3 albedo = biome(p, water, lights);
      // Up close, detail is sampled in metres around the pad, in a frame where the
      // pad is +X. The other two components are small there, so float32 keeps
      // centimetre precision where a plain unit vector would not.
      vec3 pp = normalize(vPadDir);
      float close = (1.0 - smoothstep(800.0, 2.5e4, dist)) * step(0.99, pp.x) * (1.0 - water);
      if (close > 0.0) {
        vec2 m = vec2(pp.z, pp.y) * uRg * 1000.0;
        float big = fbm4(vec3(m / 900.0, 1.3));
        float mid = noise(vec3(m / 70.0, 4.1));
        float fine = noise(vec3(m / 9.0, 7.7)) * 0.6 + noise(vec3(m / 2.5, 2.9)) * 0.4;
        vec3 grass = mix(vec3(0.045, 0.06, 0.022), vec3(0.075, 0.085, 0.03), big);
        vec3 dirt = vec3(0.13, 0.105, 0.075);
        float bare = smoothstep(0.62, 0.8, mid * 0.6 + big * 0.5) * 0.7;
        vec3 near = mix(grass, dirt, bare) * (0.78 + 0.4 * fine);
        float fade = smoothstep(4e3, 200.0, dist);
        near = mix(near, mix(grass, dirt, 0.25) * 0.97, 1.0 - fade);
        albedo = mix(albedo, near, close);
      }

      vec3 nrm = normalize(vNormalW);
      vec3 rd = vRel / max(dist, 1e-3);
      // Far facets sag below the sphere by kilometres; use the exact hit there.
      // Up close the facet distance is the precise one.
      float tKm = dist * 0.001;
      if (tKm > 20.0) {
        vec2 gh = sphereHit(uCamPos, rd, uRg);
        if (gh.x > 0.0 && gh.y >= gh.x) tKm = gh.x;
      }
      vec3 pKm = uCamPos + rd * tKm;
      float ndl = dot(nrm, uSun);
      vec3 sunT = sunTransmittance(pKm + nrm * 0.05) * SUN_I * cloudShadow(pKm);
      vec3 col = albedo / PI * (sunT * max(ndl, 0.0) + skyIrradiance(ndl, 0.0));

      if (water > 0.0) {
        vec3 v = -rd;
        vec3 h = normalize(uSun + v);
        float fv = 0.02 + 0.98 * pow(1.0 - max(dot(nrm, v), 0.0), 5.0);
        float fh = 0.02 + 0.98 * pow(1.0 - max(dot(h, v), 0.0), 5.0);
        float spec = 18.0 / (8.0 * PI) * pow(max(dot(nrm, h), 0.0), 300.0) * fh * max(ndl, 0.0);
        vec3 skyRefl = SKY_TINT * SUN_I * smoothstep(-0.15, 0.3, ndl) * 0.35;
        col += water * (sunT * spec + fv * skyRefl);
      }
      float night = smoothstep(0.02, -0.12, ndl);
      col += lights * night * vec3(1.0, 0.62, 0.32) * 0.06;

      vec3 T;
      vec3 S = scatter(uCamPos, rd, tKm, 8, T);
      col = S + T * col;
      col = applyClouds(uCamPos, rd, tKm, col, S, T);
      gl_FragColor = vec4(col, 1.0);
      #include <colorspace_fragment>
    }`,
})

let geometry: THREE.BufferGeometry | null = null
let geometryRadius = 0
const getGeometry = (radius: number) => {
  if (!geometry || geometryRadius !== radius) {
    geometry?.dispose()
    geometry = capGeometry(radius)
    geometryRadius = radius
  }
  return geometry
}

const capPos = new THREE.Vector3()
const capQuat = new THREE.Quaternion()
const dir = new THREE.Vector3()
const Y = new THREE.Vector3(0, 1, 0)
const spin = new THREE.Matrix4()
const capM = new THREE.Matrix4()

// updateEarth runs once per frame after the camera, before either pass draws.
export function updateEarth(t: Float64Array) {
  const R = t[I.bodyRadius]
  const c = view.cam
  const dist = view.camDistance || 1
  toThree(dir, c[0] / dist, c[1] / dist, c[2] / dist)
  capPos.copy(dir).multiplyScalar(R - dist)
  capQuat.setFromUnitVectors(Y, dir)
  capM.makeRotationFromQuaternion(capQuat)
  spin.makeRotationY(-t[I.bodyRotation]).multiply(capM)
  uniforms.uToPlanet.value.setFromMatrix4(spin)
  spin.makeRotationY(-t[I.bodyRotation] - t[I.padLon]).multiply(capM)
  uniforms.uToPad.value.setFromMatrix4(spin)
  const u = atmoUniforms
  const lon = t[I.padLon]
  u.uSite.value.set(Math.cos(lon), 0, -Math.sin(lon))
  toThree(u.uSun.value, t[I.sunX], t[I.sunY], t[I.sunZ])
  toThree(u.uCamPos.value, c[0], c[1], c[2]).multiplyScalar(0.001)
  u.uRg.value = R * 0.001
  u.uRa.value = R * 0.001 + ATMO_TOP
  u.uTime.value = t[I.time]
  u.uSpin.value.setFromMatrix4(spin.makeRotationY(-t[I.bodyRotation]))
}

export function Earth({ radius }: { radius: number }) {
  const ref = useRef<THREE.Mesh>(null)
  useFrame(() => {
    ref.current?.position.copy(capPos)
    ref.current?.quaternion.copy(capQuat)
  }, -1)
  return <mesh ref={ref} geometry={getGeometry(radius)} material={earthMaterial} frustumCulled={false} />
}
