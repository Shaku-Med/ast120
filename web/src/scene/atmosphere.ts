import * as THREE from 'three'

// Single scattering atmosphere (Rayleigh + Mie + ozone), in kilometres. The same
// GLSL drives the sky, the haze over the ground and the clouds, so they agree.
export const SUN_I = 20
export const ATMO_TOP = 100 // km above the surface
export const CLOUD_ALT = 6000 // m

const BR: [number, number, number] = [5.802e-3, 13.558e-3, 33.1e-3]
const BM = 3.996e-3
const OZ: [number, number, number] = [0.65e-3, 1.881e-3, 0.085e-3]
const HR = 8
const HM = 1.2
const SKY_TINT: [number, number, number] = [0.05, 0.075, 0.12]

export const atmoUniforms = {
  uCamPos: { value: new THREE.Vector3() }, // km, planet centred, render axes
  uSun: { value: new THREE.Vector3(1, 0, 0) },
  uRg: { value: 6371 },
  uRa: { value: 6371 + ATMO_TOP },
  uTime: { value: 0 },
  uSpin: { value: new THREE.Matrix3() }, // render axes to planet fixed
  uSite: { value: new THREE.Vector3(1, 0, 0) }, // own pad, planet fixed, render axes
  uAir: { value: 1 }, // surface density relative to real Earth, from the world settings
}

// setAirDensity follows the world's ρ₀, so a thinner or thicker atmosphere looks it.
export function setAirDensity(rho0: number) {
  atmoUniforms.uAir.value = Math.max(0, rho0 / 1.225)
}

export const noiseGLSL = /* glsl */ `
float hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float noise(vec3 x) {
  vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x), mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x), mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z);
}
float fbm(vec3 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 6; i++) { s += a * noise(p); p *= 2.03; a *= 0.5; } return s; }
float fbm4(vec3 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 4; i++) { s += a * noise(p); p *= 2.07; a *= 0.5; } return s; }
`

export const atmosphereGLSL = /* glsl */ `
uniform vec3 uCamPos;
uniform vec3 uSun;
uniform float uRg;
uniform float uRa;
uniform float uTime;
uniform mat3 uSpin;
uniform vec3 uSite;
uniform float uAir;
#ifndef PI
#define PI 3.141592653589793
#endif
const vec3 BR = vec3(${BR.join(', ')});
const vec3 BM = vec3(${BM});
const vec3 BME = BM * 1.11;
const vec3 OZ = vec3(${OZ.join(', ')});
const float HR = ${HR.toFixed(1)};
const float HM = ${HM.toFixed(1)};
const float SUN_I = ${SUN_I.toFixed(1)};
const vec3 SKY_TINT = vec3(${SKY_TINT.join(', ')});

// Irradiance from the sky dome on a surface facing up, at altitude h km.
vec3 skyIrradiance(float ndl, float h) {
  return SKY_TINT * SUN_I * min(uAir, 1.0) * smoothstep(-0.2, 0.3, ndl) * exp(-max(h, 0.0) / HR);
}

vec2 sphereHit(vec3 ro, vec3 rd, float r) {
  float b = dot(ro, rd);
  float c = dot(ro, ro) - r * r;
  float d = b * b - c;
  if (d < 0.0) return vec2(1e9, -1e9);
  d = sqrt(d);
  return vec2(-b - d, -b + d);
}

vec3 extinction(float h, out float dR, out float dM) {
  dR = uAir * exp(-max(h, 0.0) / HR);
  dM = uAir * exp(-max(h, 0.0) / HM);
  float dO = uAir * max(0.0, 1.0 - abs(h - 25.0) / 15.0);
  return BR * dR + BME * dM + OZ * dO;
}

vec3 sunTransmittance(vec3 p) {
  vec2 g = sphereHit(p, uSun, uRg);
  if (g.x > 0.0 && g.y >= g.x) return vec3(0.0); // the planet is in the way
  float len = sphereHit(p, uSun, uRa).y;
  if (len <= 0.0) return vec3(1.0);
  float ds = len / 5.0;
  vec3 od = vec3(0.0);
  float dR, dM;
  for (int i = 0; i < 5; i++) {
    vec3 q = p + uSun * (ds * (float(i) + 0.5));
    od += extinction(length(q) - uRg, dR, dM) * ds;
  }
  return exp(-od);
}

// In-scattered radiance along ro + rd·[0, tMax] and the transmittance over it.
vec3 scatter(vec3 ro, vec3 rd, float tMax, int steps, out vec3 trans) {
  trans = vec3(1.0);
  vec2 a = sphereHit(ro, rd, uRa);
  float t0 = max(a.x, 0.0);
  float t1 = min(a.y, tMax);
  if (t1 <= t0) return vec3(0.0);
  float mu = dot(rd, uSun);
  float pR = 3.0 / (16.0 * PI) * (1.0 + mu * mu);
  float g = 0.8;
  float pM = 3.0 / (8.0 * PI) * ((1.0 - g * g) * (1.0 + mu * mu)) / ((2.0 + g * g) * pow(1.0 + g * g - 2.0 * g * mu, 1.5));
  float ds = (t1 - t0) / float(steps);
  vec3 L = vec3(0.0);
  float dR, dM;
  for (int i = 0; i < 32; i++) {
    if (i >= steps) break;
    vec3 p = ro + rd * (t0 + ds * (float(i) + 0.5));
    vec3 st = extinction(length(p) - uRg, dR, dM);
    vec3 stepT = exp(-st * ds);
    vec3 S = (BR * dR * pR + BM * dM * pM) * sunTransmittance(p) * SUN_I;
    L += trans * (S - S * stepT) / max(st, vec3(1e-7));
    trans *= stepT;
  }
  return L;
}

const float CLOUD_H = ${(CLOUD_ALT / 1000).toFixed(1)};

vec3 opticalDepth(vec3 ro, vec3 rd, float len) {
  float ds = len / 4.0;
  vec3 od = vec3(0.0);
  float dR, dM;
  for (int i = 0; i < 4; i++) od += extinction(length(ro + rd * (ds * (float(i) + 0.5))) - uRg, dR, dM) * ds;
  return od;
}

// Cloud cover in planet fixed coordinates. detail adds the small octaves that only
// matter up close. The layer drifts east at about 8 m/s and stays clear over the pad.
float cloudCover(vec3 p, float detail) {
  float a = mod(uTime, 6.0e6) * 1.2e-6;
  float ca = cos(a), sa = sin(a);
  vec3 q = vec3(ca * p.x + sa * p.z, p.y * 1.8, -sa * p.x + ca * p.z) * 4.0;
  vec3 w = vec3(fbm4(q + vec3(5.2, 1.3, 2.8)), fbm4(q * 1.3 + vec3(1.7, 9.2, 3.1)), 0.0);
  float d = fbm(q * 1.9 + w * 2.4);
  float wisp = fbm4(q * 11.0 + w * 3.0);
  d += (wisp - 0.5) * 0.18;
  if (detail > 0.0) d += detail * ((noise(q * 220.0) - 0.5) * 0.12 + (noise(q * 900.0) - 0.5) * 0.06);
  float lat = abs(p.y);
  float cover = 0.47 + 0.08 * smoothstep(0.2, 0.34, lat) * (1.0 - smoothstep(0.5, 0.62, lat)) - 0.05 * (1.0 - smoothstep(0.0, 0.12, lat));
  vec3 ts = p - uSite;
  float site = exp(-dot(ts, ts) / 0.00004);
  float c = smoothstep(cover - 0.03, cover + 0.22, d);
  return c * c * (1.0 - site);
}

float cloudAt(vec3 pKm, float detail) { return min(uAir, 1.0) * cloudCover(uSpin * normalize(pKm), detail); }

// First crossing of the cloud shell along the ray, shaded. rgb is radiance at the
// cloud, a its opacity, tc the distance in km.
vec4 cloudLayer(vec3 ro, vec3 rd, float tMax, out float tc) {
  float rc = uRg + CLOUD_H;
  vec2 h = sphereHit(ro, rd, rc);
  bool below = dot(ro, ro) < rc * rc;
  tc = below ? h.y : h.x;
  if (tc < 0.0 || tc > tMax || h.x > 1e8) return vec4(0.0);
  vec3 p = ro + rd * tc;
  float d = cloudAt(p, 1.0 - smoothstep(20.0, 300.0, tc));
  if (d <= 0.001) return vec4(0.0);
  vec3 up = normalize(p);
  float ndl = dot(up, uSun);
  vec3 sunT = sunTransmittance(p) * SUN_I;
  float thick = below ? 0.18 + 0.5 * (1.0 - d) : 0.75 + 0.25 * (1.0 - d);
  float forward = below ? pow(max(dot(rd, uSun), 0.0), 8.0) * 0.6 * (1.0 - d) : 0.0;
  vec3 sky = skyIrradiance(ndl, CLOUD_H);
  vec3 col = 0.85 / PI * sunT * (max(ndl, 0.0) * thick * (0.55 + 0.45 * d) + forward) + 0.85 * sky * (below ? 0.55 : 0.35);
  float grazing = abs(dot(rd, up));
  float a = d * mix(1.0, 0.96, grazing) * (below ? 1.0 - smoothstep(600.0, 1400.0, tc) : 1.0);
  return vec4(col, a);
}

// Puts a cloud layer in front of a background already lit and scattered.
vec3 applyClouds(vec3 ro, vec3 rd, float tMax, vec3 bg, vec3 S, vec3 T) {
  float tc;
  vec4 c = cloudLayer(ro, rd, tMax, tc);
  if (c.a <= 0.0) return bg;
  vec2 a = sphereHit(ro, rd, uRa);
  float t0 = max(a.x, 0.0);
  vec3 Tc = exp(-opticalDepth(ro + rd * t0, rd, max(tc - t0, 0.0)));
  vec3 front = S * clamp((1.0 - Tc) / max(1.0 - T, vec3(1e-4)), 0.0, 1.0);
  return mix(bg, front + Tc * c.rgb, c.a);
}

// Shadow the cloud layer casts on a surface point.
float cloudShadow(vec3 pKm) {
  vec2 h = sphereHit(pKm, uSun, uRg + CLOUD_H);
  if (h.y < 0.0) return 1.0;
  return 1.0 - 0.8 * cloudAt(pKm + uSun * h.y, 0.3);
}
`

// CPU twins of the GLSL, used to colour the sun and sky light on standard materials.
function extinctionJS(h: number, out: number[]) {
  const air = atmoUniforms.uAir.value
  const dR = air * Math.exp(-Math.max(h, 0) / HR)
  const dM = air * Math.exp(-Math.max(h, 0) / HM)
  const dO = air * Math.max(0, 1 - Math.abs(h - 25) / 15)
  for (let i = 0; i < 3; i++) out[i] = BR[i] * dR + BM * 1.11 * dM + OZ[i] * dO
  return { dR, dM }
}

function hit(p: THREE.Vector3, d: THREE.Vector3, r: number) {
  const b = p.dot(d)
  const c = p.lengthSq() - r * r
  const disc = b * b - c
  if (disc < 0) return [1e9, -1e9]
  const s = Math.sqrt(disc)
  return [-b - s, -b + s]
}

const q = new THREE.Vector3()
const ext = [0, 0, 0]

// sunColor writes SUN_I times the transmittance from the camera to the sun.
export function sunColor(camKm: THREE.Vector3, sun: THREE.Vector3, rg: number, out: THREE.Color) {
  const ra = rg + ATMO_TOP
  const g = hit(camKm, sun, rg)
  if (g[0] > 0 && g[1] >= g[0]) return out.setRGB(0, 0, 0)
  const len = hit(camKm, sun, ra)[1]
  if (len <= 0) return out.setRGB(SUN_I, SUN_I, SUN_I)
  const n = 16
  const ds = len / n
  const od = [0, 0, 0]
  for (let i = 0; i < n; i++) {
    q.copy(camKm).addScaledVector(sun, ds * (i + 0.5))
    extinctionJS(q.length() - rg, ext)
    for (let k = 0; k < 3; k++) od[k] += ext[k] * ds
  }
  return out.setRGB(SUN_I * Math.exp(-od[0]), SUN_I * Math.exp(-od[1]), SUN_I * Math.exp(-od[2]))
}

// skyAmbient matches skyIrradiance in the GLSL. Three's ambient and hemisphere
// terms take irradiance and apply albedo/π themselves, like the shader does.
export function skyAmbient(camKm: THREE.Vector3, sun: THREE.Vector3, rg: number, out: THREE.Color) {
  const h = camKm.length() - rg
  const ndl = q.copy(camKm).normalize().dot(sun)
  const k = SUN_I * Math.min(atmoUniforms.uAir.value, 1) * THREE.MathUtils.smoothstep(ndl, -0.2, 0.3) * Math.exp(-Math.max(h, 0) / HR)
  return out.setRGB(SKY_TINT[0] * k, SKY_TINT[1] * k, SKY_TINT[2] * k)
}
