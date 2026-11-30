import type { OrbitalSim } from './bridge'
import { I, LAYOUT_VERSION, ORBIT_POINTS, TELEMETRY_LEN } from './layout'

export interface Stage {
  name: string
  dryMass: number
  propMass: number
  engine: { isp: number; massFlow: number }
  cd: number
  diameter: number
  length: number
  parallel?: boolean // strap-on side boosters burning with the next stage
  count?: number
}

export interface Preset {
  name: string
  description: string
  payloadMass: number
  payloadLength: number
  stages: Stage[]
}

export interface SimEvent {
  id: number
  t: number
  kind: string
  text: string
}

export interface CheckRow {
  group: string
  name: string
  unit: string
  expected: number
  got: number
  tol: number
  limit: boolean
  relErr: number
  pass: boolean
}

export interface World {
  gravity: number
  rho0: number
  scaleHeight: number
  isp: number
  cd: number
  radius: number
}

export interface Report {
  phase: number
  met: number
  deltaVBudget: number
  deltaVSpent: number
  dragLoss: number
  gravityLoss: number
  maxAltitude: number
  maxQ: number
  orbitalSpeed: number
  apoapsis: number
  periapsis: number
  inOrbit: boolean
  impactSpeed: number
}

export type CalcResult = { ok: true; values: Record<string, number> } | { ok: false; error: string }

const WORLD_KEYS = ['gravity', 'rho0', 'scaleHeight', 'isp', 'cd', 'radius'] as const

function parseObject(raw: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(raw)
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function asWorld(o: Record<string, unknown> | null): World | null {
  if (!o || !WORLD_KEYS.every((k) => typeof o[k] === 'number')) return null
  return o as unknown as World
}

export interface Axes {
  pitch: number
  yaw: number
  throttle: number
}

const HUD_HZ = 15

function parseArray<T>(raw: string, valid: (v: unknown) => v is T): T[] {
  const v: unknown = JSON.parse(raw)
  return Array.isArray(v) ? v.filter(valid) : []
}

const isEvent = (v: unknown): v is Omit<SimEvent, 'id'> =>
  typeof v === 'object' && v !== null && typeof (v as SimEvent).kind === 'string' && typeof (v as SimEvent).text === 'string'

const isPreset = (v: unknown): v is Preset =>
  typeof v === 'object' && v !== null && typeof (v as Preset).name === 'string' && Array.isArray((v as Preset).stages)

const isCheck = (v: unknown): v is CheckRow =>
  typeof v === 'object' && v !== null && typeof (v as CheckRow).name === 'string' && typeof (v as CheckRow).pass === 'boolean'

// SimClient owns the wasm sim and the shared telemetry buffers. The renderer reads
// `t` every frame; React subscribes and re-renders the HUD at HUD_HZ.
export class SimClient {
  readonly presets: Preset[]
  preset = 0
  readonly t: Float64Array
  readonly orbit: Float64Array
  orbitCount = 0
  log: SimEvent[] = []
  readonly milestones = new Map<string, number>() // event kind → sim time
  readonly online: boolean = false
  // canFly is false for a passenger: the commander's stick flies the rocket.
  get canFly() { return true }

  protected readonly sim: OrbitalSim
  protected readonly tBytes: Uint8Array
  protected readonly oBytes: Uint8Array
  protected listeners = new Set<() => void>()
  protected eventListeners = new Set<(e: SimEvent) => void>()
  protected version = 0
  protected acc = 0
  protected nextId = 1

  constructor(sim: OrbitalSim) {
    this.sim = sim
    this.tBytes = new Uint8Array(TELEMETRY_LEN * 8)
    this.t = new Float64Array(this.tBytes.buffer)
    this.oBytes = new Uint8Array(ORBIT_POINTS * 3 * 8)
    this.orbit = new Float64Array(this.oBytes.buffer)
    this.presets = parseArray(sim.presets(), isPreset)
    this.refresh()
    if (this.t[I.version] !== LAYOUT_VERSION) {
      throw new Error('Telemetry layout mismatch. Rebuild the wasm with npm run wasm.')
    }
  }

  step(realDt: number, axes: Axes) {
    this.sim.step(realDt, axes.pitch, axes.yaw, axes.throttle)
    this.refresh()
    this.pollEvents()
    this.acc += realDt
    if (this.acc >= 1 / HUD_HZ) {
      this.acc = 0
      this.notify()
    }
  }

  protected refresh() {
    this.sim.telemetry(this.tBytes)
    this.orbitCount = this.sim.orbit(this.oBytes)
  }

  protected pollEvents() {
    const fresh = parseArray(this.sim.events(), isEvent)
    if (fresh.length === 0) return
    for (const e of fresh) this.pushEvent(e, true)
    this.notify()
  }

  // pushEvent records an event in the feed. Only your own vessel's events count
  // as milestones and trigger callouts.
  protected pushEvent(e: Omit<SimEvent, 'id'>, own: boolean) {
    const ev: SimEvent = { id: this.nextId++, t: e.t, kind: e.kind, text: e.text }
    this.log = [...this.log, ev].slice(-5)
    if (!own) return
    if (!this.milestones.has(ev.kind)) this.milestones.set(ev.kind, ev.t)
    this.eventListeners.forEach((fn) => fn(ev))
  }

  protected notify() {
    this.version++
    this.listeners.forEach((fn) => fn())
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  snapshot = () => this.version

  onEvent(fn: (e: SimEvent) => void) {
    this.eventListeners.add(fn)
    return () => {
      this.eventListeners.delete(fn)
    }
  }

  launch() { this.sim.launch(); this.pollEvents() }
  stage() { this.sim.stage(); this.pollEvents() }
  setMode(m: number) { this.sim.mode(m); this.notify() }
  setThrottle(x: number) { this.sim.throttle(x); this.notify() }
  setWarp(level: number) { this.sim.warp(level); this.refresh(); this.notify() }
  // setTarget picks the transfer destination by sim body id, 0 for none. Online
  // the room decides, so NetClient turns this into a vote.
  setTarget(body: number) { this.sim.target(body); this.refresh(); this.notify() }
  // warpRequest is the level this pilot asked for, which online can differ from what runs.
  warpRequest() { return this.t[I.warpLevel] }

  reset(preset: number) {
    if (!Number.isInteger(preset) || preset < 0 || preset >= this.presets.length) return
    this.preset = preset
    this.sim.reset(preset)
    this.log = []
    this.milestones.clear()
    this.refresh()
    this.notify()
  }

  validate(): CheckRow[] {
    return parseArray(this.sim.validate(), isCheck)
  }

  world(): World | null { return asWorld(parseObject(this.sim.world())) }
  worldDefaults(): World | null { return asWorld(parseObject(this.sim.worldDefaults())) }

  // setWorld rebuilds the flight on the pad with new world parameters. The Go
  // side range checks every value; the message comes back on a bad one.
  setWorld(w: World): string | null {
    const o = parseObject(this.sim.setWorld(JSON.stringify(w)))
    if (!o) return 'The physics core did not answer'
    if (typeof o.error === 'string') return o.error
    this.log = []
    this.milestones.clear()
    this.refresh()
    this.notify()
    return null
  }

  report(): Report | null {
    const o = parseObject(this.sim.report())
    return o && typeof o.deltaVSpent === 'number' ? (o as unknown as Report) : null
  }

  calc(kind: string, inputs: Record<string, number>): CalcResult {
    const o = parseObject(this.sim.calc(kind, JSON.stringify(inputs)))
    if (!o) return { ok: false, error: 'The physics core did not answer' }
    if (typeof o.error === 'string') return { ok: false, error: o.error }
    const values: Record<string, number> = {}
    for (const [k, v] of Object.entries(o)) if (typeof v === 'number') values[k] = v
    return { ok: true, values }
  }
}
