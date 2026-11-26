import * as THREE from 'three'
import type { Preset, Stage } from '../sim/client'

// Vehicle meshes are built from the preset's stage sizes. Nothing here feeds back
// into the physics; mass, drag area and length come from /sim.

export interface EngineSpot {
  x: number
  z: number
  exit: number // nozzle exit radius, m
}

export interface StageLayout {
  engines: EngineSpot[]
  bell: number // bell length, m
  vacuum: boolean
  solid: boolean
}

// coreIndex is the first stage stacked on the pad; strap-on boosters before it
// stand beside it rather than below it.
export function coreIndex(preset: Preset) {
  const i = preset.stages.findIndex((s) => !s.parallel)
  return i < 0 ? 0 : i
}

export function stageLayout(st: Stage, index: number, preset: Preset): StageLayout {
  const r = st.diameter / 2
  const solid = preset.stages.length === 1
  if (index > coreIndex(preset)) {
    const exit = r * 0.62
    return { engines: [{ x: 0, z: 0, exit }], bell: exit * 2.3, vacuum: true, solid }
  }
  if (solid) return { engines: [{ x: 0, z: 0, exit: r * 0.6 }], bell: r * 0.9, vacuum: false, solid }
  const ring = st.diameter >= 3.5 ? 8 : 4
  const exit = st.diameter >= 3.5 ? r * 0.2 : r * 0.27
  const engines: EngineSpot[] = [{ x: 0, z: 0, exit }]
  const rr = r * 0.66
  for (let k = 0; k < ring; k++) {
    const a = (k / ring) * Math.PI * 2 + Math.PI / ring
    engines.push({ x: Math.cos(a) * rr, z: Math.sin(a) * rr, exit })
  }
  return { engines, bell: exit * 2.1, vacuum: false, solid }
}

let seed = 1
const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646

function stageTexture(preset: Preset, index: number, length: number, interstage: number, label: string) {
  const W = 1024
  const pxPerM = Math.min(48, 2048 / length)
  const H = Math.max(64, Math.round(length * pxPerM))
  const c = document.createElement('canvas')
  c.width = W
  c.height = H
  const g = c.getContext('2d')!
  seed = 11 + index * 7
  g.fillStyle = '#e8e7e2'
  g.fillRect(0, 0, W, H)

  // Panel seams: faint rings every couple of metres and four stringer lines.
  g.strokeStyle = 'rgba(60,60,60,0.18)'
  g.lineWidth = 1
  for (let y = 2; y < length; y += 2.4) {
    const py = H - y * pxPerM
    g.beginPath()
    g.moveTo(0, py)
    g.lineTo(W, py)
    g.stroke()
  }
  for (let k = 0; k < 4; k++) {
    const x = (k / 4) * W + W / 8
    g.beginPath()
    g.moveTo(x, 0)
    g.lineTo(x, H)
    g.stroke()
  }

  // Interstage in bare carbon at the top of a lower stage.
  if (interstage > 0) {
    const h = interstage * pxPerM
    g.fillStyle = '#232326'
    g.fillRect(0, 0, W, h)
    g.fillStyle = 'rgba(255,255,255,0.04)'
    for (let x = 0; x < W; x += 6) g.fillRect(x, 0, 2, h)
  }

  // Roll pattern on the first stage so rotation reads on camera.
  if (index <= coreIndex(preset) && preset.stages.length > 1) {
    const top = interstage * pxPerM + 0.6 * pxPerM
    const h = Math.min(2.2, length * 0.08) * pxPerM
    g.fillStyle = '#1d1d1f'
    for (let k = 0; k < 4; k += 2) g.fillRect((k / 4) * W, top, W / 4, h)
  }

  // Vertical name down one side, and a small serial on the opposite side.
  g.save()
  g.translate(W * 0.25, H - (length * 0.18) * pxPerM)
  g.rotate(-Math.PI / 2)
  const size = Math.min(W * 0.11, length * pxPerM * 0.075)
  g.font = `600 ${size}px "Inter", "Segoe UI", system-ui, sans-serif`
  g.fillStyle = '#1b1b1d'
  g.textBaseline = 'middle'
  g.fillText(label, 0, 0)
  g.restore()
  g.font = `500 ${Math.max(10, size * 0.28)}px ui-monospace, "Cascadia Mono", monospace`
  g.fillStyle = '#3a3a3c'
  g.fillText(`AST120 · ${preset.name.toUpperCase()} ${index + 1}`, W * 0.72, H - (length * 0.3) * pxPerM)

  // Soot toward the engines, streaky.
  const soot = index <= coreIndex(preset) ? 0.42 : 0.18
  const grad = g.createLinearGradient(0, H, 0, H - Math.min(length, 9) * pxPerM)
  grad.addColorStop(0, `rgba(28,26,24,${soot})`)
  grad.addColorStop(1, 'rgba(28,26,24,0)')
  g.fillStyle = grad
  g.fillRect(0, 0, W, H)
  g.fillStyle = `rgba(30,28,26,${soot * 0.25})`
  for (let k = 0; k < 90; k++) {
    const x = rand() * W
    const h = (0.5 + rand() * 4) * pxPerM
    g.fillRect(x, H - h, 1 + rand() * 3, h)
  }

  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = 8
  return tex
}

function fairingTexture() {
  const c = document.createElement('canvas')
  c.width = 512
  c.height = 256
  const g = c.getContext('2d')!
  g.fillStyle = '#ecebe6'
  g.fillRect(0, 0, 512, 256)
  g.strokeStyle = 'rgba(40,40,40,0.35)'
  g.lineWidth = 2
  for (const x of [128, 384]) {
    g.beginPath()
    g.moveTo(x, 0)
    g.lineTo(x, 256)
    g.stroke()
  }
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

export const bellMaterial = new THREE.MeshStandardMaterial({
  color: '#3a3836',
  roughness: 0.6,
  metalness: 0.85,
  side: THREE.DoubleSide,
})
const heatShield = new THREE.MeshStandardMaterial({ color: '#2a2928', roughness: 0.9 })
const finMaterial = new THREE.MeshStandardMaterial({ color: '#202022', roughness: 0.6 })

function bellGeometry(exit: number, length: number) {
  const throat = exit * 0.32
  const pts: THREE.Vector2[] = []
  const n = 18
  for (let i = 0; i <= n; i++) {
    const s = i / n
    pts.push(new THREE.Vector2(throat + (exit - throat) * Math.pow(s, 0.62), length * (1 - s)))
  }
  pts.unshift(new THREE.Vector2(throat * 1.25, length * 1.08))
  return new THREE.LatheGeometry(pts, 40)
}

function ogiveGeometry(radius: number, length: number) {
  const rho = (radius * radius + length * length) / (2 * radius)
  const pts: THREE.Vector2[] = []
  const n = 28
  for (let i = 0; i <= n; i++) {
    const x = (i / n) * length
    const r = Math.sqrt(Math.max(0, rho * rho - (length - x) ** 2)) + radius - rho
    pts.push(new THREE.Vector2(Math.max(r, 0.001), length - x))
  }
  return new THREE.LatheGeometry(pts.reverse(), 48)
}

function finGeometry(span: number, root: number, tip: number, sweep: number) {
  const s = new THREE.Shape()
  s.moveTo(0, 0)
  s.lineTo(span, sweep)
  s.lineTo(span, sweep + tip)
  s.lineTo(0, root)
  s.closePath()
  const g = new THREE.ExtrudeGeometry(s, { depth: Math.max(0.03, root * 0.03), bevelEnabled: false })
  g.translate(0, 0, -Math.max(0.03, root * 0.03) / 2)
  return g
}

// stageModel builds one stage with its base at y = 0. A lower stage carries the
// interstage that hides the bell of the stage above it.
export function stageModel(preset: Preset, index: number) {
  const st = preset.stages[index]
  const r = st.diameter / 2
  const above = preset.stages[index + 1]
  const lay = stageLayout(st, index, preset)
  const aboveLay = above ? stageLayout(above, index + 1, preset) : null
  const interstage = aboveLay ? aboveLay.bell * 0.82 : 0
  const g = new THREE.Group()
  g.userData.layout = lay

  const bodyBottom = lay.bell * 0.82
  const bodyLen = st.length - bodyBottom + interstage
  const tex = stageTexture(preset, index, bodyLen, interstage, index === coreIndex(preset) ? preset.name.toUpperCase() : '')
  const skin = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.48, metalness: 0.02 })
  const body = new THREE.Mesh(new THREE.CylinderGeometry(r, r, bodyLen, 64, 1, true), skin)
  body.position.y = bodyBottom + bodyLen / 2
  body.castShadow = true
  body.receiveShadow = true
  g.add(body)

  const base = new THREE.Mesh(new THREE.CircleGeometry(r * 0.995, 48), heatShield)
  base.rotation.x = Math.PI / 2
  base.position.y = bodyBottom
  g.add(base)

  if (above && above.diameter < st.diameter) {
    const ra = above.diameter / 2
    const h = (r - ra) * 1.6
    const adapter = new THREE.Mesh(new THREE.CylinderGeometry(ra, r, h, 64, 1, true), skin)
    adapter.position.y = st.length + interstage + h / 2
    g.add(adapter)
  }

  for (const e of lay.engines) {
    const bell = new THREE.Mesh(bellGeometry(e.exit, lay.bell), bellMaterial)
    bell.position.set(e.x, 0, e.z)
    bell.castShadow = true
    g.add(bell)
  }

  if (index === 0 && st.diameter < 3.5 && !st.parallel) {
    const span = r * 0.9
    const root = Math.min(st.length * 0.16, 3.2)
    const fin = finGeometry(span, root, root * 0.45, root * 0.42)
    for (let k = 0; k < 4; k++) {
      const m = new THREE.Mesh(fin, finMaterial)
      const a = (k * Math.PI) / 2 + Math.PI / 4
      m.position.set(Math.cos(a) * r * 0.98, bodyBottom + 0.1, Math.sin(a) * r * 0.98)
      m.rotation.y = -a
      m.castShadow = true
      g.add(m)
    }
  }
  return g
}

export function fairingModel(preset: Preset) {
  const top = preset.stages[preset.stages.length - 1]
  const r = top.diameter / 2
  const g = new THREE.Group()
  const mat = new THREE.MeshStandardMaterial({ map: fairingTexture(), roughness: 0.42 })
  const cylH = preset.payloadLength * 0.38
  const cyl = new THREE.Mesh(new THREE.CylinderGeometry(r, r, cylH, 64, 1, true), mat)
  cyl.position.y = cylH / 2
  cyl.castShadow = true
  const nose = new THREE.Mesh(ogiveGeometry(r, preset.payloadLength - cylH), mat)
  nose.position.y = cylH
  nose.castShadow = true
  g.add(cyl, nose)
  return g
}

// boosterModel is one strap-on side booster with its base at y = 0: engines and
// a body with its own nose cone.
function boosterModel(preset: Preset, index: number) {
  const st = preset.stages[index]
  const r = st.diameter / 2
  const lay = stageLayout(st, index, preset)
  const g = new THREE.Group()
  const bodyBottom = lay.bell * 0.82
  const noseLen = Math.min(st.length * 0.14, r * 3.4)
  const bodyLen = st.length - bodyBottom - noseLen
  const skin = new THREE.MeshStandardMaterial({ map: stageTexture(preset, index, bodyLen, 0, ''), roughness: 0.48, metalness: 0.02 })
  const body = new THREE.Mesh(new THREE.CylinderGeometry(r, r, bodyLen, 48, 1, true), skin)
  body.position.y = bodyBottom + bodyLen / 2
  body.castShadow = true
  body.receiveShadow = true
  const nose = new THREE.Mesh(ogiveGeometry(r, noseLen), new THREE.MeshStandardMaterial({ color: '#e8e7e2', roughness: 0.45 }))
  nose.position.y = bodyBottom + bodyLen
  nose.castShadow = true
  const base = new THREE.Mesh(new THREE.CircleGeometry(r * 0.995, 40), heatShield)
  base.rotation.x = Math.PI / 2
  base.position.y = bodyBottom
  g.add(body, nose, base)
  for (const e of lay.engines) {
    const bell = new THREE.Mesh(bellGeometry(e.exit, lay.bell), bellMaterial)
    bell.position.set(e.x, 0, e.z)
    bell.castShadow = true
    g.add(bell)
  }
  return g
}

// boosterSpots is where each side booster's axis sits in the vessel frame. The
// X axis is the sim's side axis (sim.BoosterOffset), so a booster dropped by the
// sim starts exactly where it was drawn.
export function boosterSpots(preset: Preset, index: number) {
  const st = preset.stages[index]
  const core = preset.stages[index + 1] ?? st
  const n = Math.max(1, st.count ?? 1)
  const ring = core.diameter / 2 + st.diameter / 2 + 0.1
  return Array.from({ length: n }, (_, k) => {
    const a = (2 * Math.PI * k) / n
    return { x: Math.cos(a) * ring, z: Math.sin(a) * ring }
  })
}

interface Kit {
  pieces: THREE.Group[] // what a dropped stage looks like: one booster for a parallel stage
  bases: number[] // height of each stage's base in the full stack
  top: number // height of the fairing base
  fairing: THREE.Group
}

const kits = new Map<string, Kit>()

// kit builds every stage of a preset once. Canvas textures are slow to draw, so
// rebuilding them at staging made the picture stutter; everything after this is
// cheap clones that share geometry, materials and textures.
function kit(preset: Preset): Kit {
  const hit = kits.get(preset.name)
  if (hit) return hit
  const bases: number[] = []
  let y = 0
  const pieces = preset.stages.map((st, k) => {
    bases.push(y)
    if (st.parallel) return boosterModel(preset, k)
    y += st.length
    return stageModel(preset, k)
  })
  const k: Kit = { pieces, bases, top: y, fairing: fairingModel(preset) }
  kits.set(preset.name, k)
  return k
}

export interface Stack {
  group: THREE.Group
  // setStage shows the stages still attached and moves them so the lowest one
  // sits at the vessel's origin, which is the base of the stack in the sim.
  setStage(active: number): void
}

// makeStack is the whole vehicle with every stage present; staging only toggles
// visibility, so it never waits on a rebuild.
export function makeStack(preset: Preset): Stack {
  const k = kit(preset)
  const group = new THREE.Group()
  const inner = new THREE.Group()
  group.add(inner)
  const parts: THREE.Object3D[] = preset.stages.map((st, i) => {
    if (!st.parallel) {
      const p = k.pieces[i].clone()
      p.position.y = k.bases[i]
      return p
    }
    const ring = new THREE.Group()
    for (const s of boosterSpots(preset, i)) {
      const b = k.pieces[i].clone()
      b.position.set(s.x, k.bases[i], s.z)
      ring.add(b)
    }
    return ring
  })
  inner.add(...parts)
  const f = k.fairing.clone()
  f.position.y = k.top
  inner.add(f)
  let shown = -1
  return {
    group,
    setStage(active) {
      const a = Math.max(0, Math.min(active, parts.length - 1))
      if (a === shown) return
      shown = a
      parts.forEach((p, i) => { p.visible = i >= a })
      inner.position.y = -k.bases[a]
    },
  }
}

// stagePiece is a dropped stage, base at y = 0, sharing the kit's resources.
export function stagePiece(preset: Preset, index: number) {
  return kit(preset).pieces[index].clone()
}

// burningEngines lists every nozzle that fires with the given stage active, in
// the vessel frame, plus the layout that shapes their plumes.
export function burningEngines(preset: Preset, active: number) {
  const st = preset.stages[active]
  const lay = stageLayout(st, active, preset)
  if (!st.parallel || active + 1 >= preset.stages.length) return { spots: lay.engines, lay }
  const core = stageLayout(preset.stages[active + 1], active + 1, preset)
  const spots = [...core.engines]
  for (const s of boosterSpots(preset, active)) {
    for (const e of lay.engines) spots.push({ x: s.x + e.x, z: s.z + e.z, exit: e.exit })
  }
  return { spots, lay: core }
}

// stackHeight is the height of the stacked vehicle on the pad; side boosters
// stand beside the core and add none.
export function stackHeight(preset: Preset) {
  return preset.stages.reduce((s, st) => s + (st.parallel ? 0 : st.length), preset.payloadLength)
}

const NORTH = new THREE.Vector3(0, 1, 0) // the sim's +Z, the spin axis
const EAST = new THREE.Vector3(1, 0, 0)
const side = new THREE.Vector3()
const third = new THREE.Vector3()
const basis = new THREE.Matrix4()

// orientAlong points a model's +Y down the thrust axis with its +X on the sim's
// side axis (sim.SideAxis), so the models and the sim agree on roll.
export function orientAlong(q: THREE.Quaternion, axis: THREE.Vector3) {
  side.crossVectors(NORTH, axis)
  if (side.lengthSq() < 1e-12) side.crossVectors(EAST, axis)
  side.normalize()
  third.crossVectors(side, axis)
  basis.makeBasis(side, axis, third)
  return q.setFromRotationMatrix(basis)
}

export function disposeTree(o: THREE.Object3D) {
  o.traverse((c) => {
    if (!(c instanceof THREE.Mesh)) return
    c.geometry.dispose()
    const m = c.material as THREE.Material
    if (m !== bellMaterial && m !== heatShield && m !== finMaterial) {
      ;(m as THREE.MeshStandardMaterial).map?.dispose()
      m.dispose()
    }
  })
}
