import type { OrbitalSim } from '../sim/bridge'
import { SimClient, type Axes } from '../sim/client'
import { BASE_FIELDS, DEBRIS_FIELDS, I, MAX_DEBRIS, Phase, TELEMETRY_LEN, WARP_LEVELS } from '../sim/layout'
import { VoiceChat, type VoiceLink } from '../voice/chat'
import {
  BOARD_OWN, canVoteFor, Cmd, CREW_SEATS, decode, encodeCommand, encodeHello, encodeInput, encodeSignal, ERROR_TEXT, ROOM_SLOT,
  type RosterEntry, type Traffic,
} from './protocol'

const INPUT_HZ = 20
const HUD_HZ = 15
const EARTH_SPIN = (2 * Math.PI) / 86164 // rad/s, matches sim/body.go
const PREDICT_WARP = 4 // above this, dead reckoning over one snapshot is too coarse
const SHOWN_EVENTS = new Set(['liftoff', 'orbit', 'crash', 'landed', 'stage'])

export type NetStatus = 'connecting' | 'live' | 'closed'

export interface OtherVessel extends Traffic {
  name: string
  at: number // performance.now() when the snapshot arrived
}

export interface JoinOptions {
  name: string
  room: string
  preset: number
}

// NetClient flies against the multiplayer server. It keeps SimClient's shape so
// the renderer and HUD do not care which one they have: `t` is filled from the
// server's 20 Hz telemetry and advanced by dead reckoning between snapshots.
// The local wasm core is still used for presets and the physics checks.
export class NetClient extends SimClient implements VoiceLink {
  override readonly online = true
  status: NetStatus = 'connecting'
  error: string | null = null
  room = ''
  slot = -1
  roster: RosterEntry[] = []
  vessel = -1 // the rocket you are aboard; traffic and events are keyed by it
  sessionWarp = 0
  roomTarget = 0 // destination everyone agreed on, 0 until they do
  others: OtherVessel[] = []
  readonly voice: VoiceChat = new VoiceChat(this)

  private ws: WebSocket
  private base = new Float64Array(TELEMETRY_LEN)
  private prev = new Float64Array(TELEMETRY_LEN)
  private debrisVel = new Float64Array(MAX_DEBRIS * 3) // estimated from the last two snapshots
  private baseAt = 0
  private haveBase = false
  private inputAcc = 0
  private lastAxes = { pitch: 0, yaw: 0, throttle: 0 }
  private hudAcc = 0

  constructor(sim: OrbitalSim, opts: JoinOptions, url = NetClient.defaultUrl()) {
    super(sim)
    // Show the chosen vessel on the pad until the first snapshot arrives.
    this.preset = opts.preset
    this.sim.reset(opts.preset)
    this.refresh()
    this.ws = new WebSocket(url)
    this.ws.binaryType = 'arraybuffer'
    this.ws.onopen = () => this.ws.send(encodeHello(opts.preset, opts.name, opts.room))
    this.ws.onmessage = (e) => {
      if (e.data instanceof ArrayBuffer) this.receive(e.data)
    }
    this.ws.onclose = () => {
      this.voice.leave()
      this.status = 'closed'
      this.error ??= 'Disconnected from the server.'
      this.notify()
    }
    this.ws.onerror = () => {
      this.error ??= 'Could not reach the multiplayer server.'
    }
  }

  static defaultUrl() {
    const scheme = location.protocol === 'https:' ? 'wss' : 'ws'
    return `${scheme}://${location.host}/ws`
  }

  close() {
    this.voice.leave()
    this.ws.close(1000)
  }

  sendSignal(to: number, payload: string) {
    const b = encodeSignal(to, payload)
    if (b) this.send(b)
  }

  setVoice(on: boolean) { this.send(encodeCommand(Cmd.Voice, on ? 1 : 0)) }

  voiceChanged() { this.notify() }

  private receive(buf: ArrayBuffer) {
    const m = decode(buf)
    if (!m) return
    switch (m.kind) {
      case 'welcome':
        this.status = 'live'
        this.slot = m.slot
        this.room = m.room
        break
      case 'telemetry':
        if (m.values[I.version] !== this.t[I.version]) {
          this.error = 'The server runs a different build. Reload the page.'
          this.close()
          return
        }
        this.prev.set(this.base)
        this.base.set(m.values)
        this.baseAt = performance.now()
        this.estimateDebris()
        this.haveBase = true
        return
      case 'orbit':
        this.orbit.set(m.points.subarray(0, Math.min(m.points.length, this.orbit.length)))
        this.orbitCount = Math.min(m.count, this.orbit.length / 3)
        return
      case 'traffic': {
        const at = performance.now()
        this.others = m.list
          .filter((v) => v.slot !== this.vessel && v.preset < this.presets.length)
          .map((v) => ({ ...v, name: this.vesselName(v.slot), at }))
        return
      }
      case 'roster': {
        this.roster = m.list
        this.sessionWarp = m.warp
        this.roomTarget = m.target
        const me = m.list.find((r) => r.slot === this.slot)
        if (me && me.vessel !== this.vessel) {
          // Boarding someone else's rocket swaps the whole flight under you.
          if (this.vessel >= 0) {
            this.log = []
            this.milestones.clear()
          }
          this.vessel = me.vessel
        }
        if (me && me.preset < this.presets.length) this.preset = me.preset
        this.voice.sync()
        break
      }
      case 'events':
        for (const e of m.list) {
          if (e.slot === ROOM_SLOT) this.pushEvent(e, false)
          else if (e.slot === this.vessel) this.pushEvent(e, true)
          else if (SHOWN_EVENTS.has(e.kind)) this.pushEvent({ ...e, text: `${this.vesselName(e.slot)}: ${e.text}` }, false)
        }
        break
      case 'error':
        this.error = ERROR_TEXT[m.code] ?? 'The server closed the connection.'
        break
      case 'signal':
        void this.voice.receive(m.from, m.payload)
        return
    }
    this.notify()
  }

  // step sends held keys at 20 Hz and advances the last snapshot to now.
  override step(realDt: number, axes: Axes) {
    this.inputAcc += realDt
    const held = axes.pitch !== 0 || axes.yaw !== 0 || axes.throttle !== 0
    const changed = axes.pitch !== this.lastAxes.pitch || axes.yaw !== this.lastAxes.yaw || axes.throttle !== this.lastAxes.throttle
    if ((held && this.inputAcc >= 1 / INPUT_HZ) || changed) {
      this.inputAcc = 0
      this.lastAxes = { ...axes }
      this.send(encodeInput(axes.pitch, axes.yaw, axes.throttle))
    }

    if (this.haveBase) {
      this.t.set(this.base)
      const warp = this.base[I.warp]
      if (warp <= PREDICT_WARP) {
        const dt = (Math.min(performance.now() - this.baseAt, 250) / 1000) * warp
        this.t[I.time] += dt
        if (this.base[I.phase] === Phase.Flying) this.t[I.met] += dt
        this.t[I.bodyRotation] += EARTH_SPIN * dt
        this.t[I.rx] += this.base[I.vx] * dt
        this.t[I.ry] += this.base[I.vy] * dt
        this.t[I.rz] += this.base[I.vz] * dt
        for (let i = 0; i < this.base[I.debrisCount]; i++) {
          const o = BASE_FIELDS + i * DEBRIS_FIELDS
          this.t[o] += this.debrisVel[i * 3] * dt
          this.t[o + 1] += this.debrisVel[i * 3 + 1] * dt
          this.t[o + 2] += this.debrisVel[i * 3 + 2] * dt
        }
      }
    }

    this.hudAcc += realDt
    if (this.hudAcc >= 1 / HUD_HZ) {
      this.hudAcc = 0
      this.notify()
    }
  }

  // estimateDebris works out each spent stage's velocity from two snapshots, so
  // it can be moved smoothly between them like the vessel. A slot that changed
  // piece, or a first sighting, stays put until the next snapshot.
  private estimateDebris() {
    const dt = this.base[I.time] - this.prev[I.time]
    const ok = this.haveBase && dt > 0 && dt < 5 && this.prev[I.debrisCount] <= this.base[I.debrisCount]
    for (let i = 0; i < MAX_DEBRIS; i++) {
      const o = BASE_FIELDS + i * DEBRIS_FIELDS
      const same = ok && i < this.prev[I.debrisCount] && this.prev[o + 3] === this.base[o + 3]
      let speed = 0
      for (let k = 0; k < 3; k++) {
        const v = same ? (this.base[o + k] - this.prev[o + k]) / dt : 0
        this.debrisVel[i * 3 + k] = Number.isFinite(v) ? v : 0
        speed += this.debrisVel[i * 3 + k] ** 2
      }
      // A slot that was refilled with another piece shows up as an absurd jump.
      if (speed > 12e3 ** 2) this.debrisVel.fill(0, i * 3, i * 3 + 3)
    }
  }

  // otherPosition dead-reckons another vessel to now, in sim coordinates.
  otherPosition(o: OtherVessel, out: [number, number, number]) {
    const warp = this.base[I.warp] || 1
    const dt = warp <= PREDICT_WARP ? (Math.min(performance.now() - o.at, 250) / 1000) * warp : 0
    out[0] = o.r[0] + o.v[0] * dt
    out[1] = o.r[1] + o.v[1] * dt
    out[2] = o.r[2] + o.v[2] * dt
    return out
  }

  private send(b: Uint8Array<ArrayBuffer>) {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(b)
  }

  me() {
    return this.roster.find((r) => r.slot === this.slot)
  }

  // crew lists everyone aboard a vessel, by seat.
  crewOf(vessel: number) {
    return this.roster.filter((r) => r.vessel === vessel).sort((a, b) => a.seat - b.seat)
  }

  vesselName(vessel: number) {
    const crew = this.crewOf(vessel)
    const cmdr = crew.find((r) => r.commander) ?? crew[0]
    if (!cmdr) return `Vessel ${vessel + 1}`
    return crew.length > 1 ? `${cmdr.name} +${crew.length - 1}` : cmdr.name
  }

  override get canFly() {
    return this.me()?.commander ?? true
  }

  // canBoard says whether there is a seat for you in that rocket right now.
  canBoard(vessel: number) {
    const crew = this.crewOf(vessel)
    const mine = this.me()
    return vessel !== this.vessel && crew.length > 0 && crew.length < CREW_SEATS &&
      crew[0].phase === Phase.Prelaunch && mine?.phase === Phase.Prelaunch
  }

  board(vessel: number) {
    if (this.canBoard(vessel)) this.send(encodeCommand(Cmd.Board, vessel))
  }

  myVote() {
    return this.me()?.vote ?? 0
  }

  // vote picks a destination for the room; it becomes the target once everyone agrees.
  vote(id: number) {
    if (canVoteFor(id)) this.send(encodeCommand(Cmd.Vote, id))
  }

  override setTarget(body: number) { this.vote(body) }

  stepOut() {
    this.send(encodeCommand(Cmd.Board, BOARD_OWN))
  }

  override launch() { this.send(encodeCommand(Cmd.Launch)) }
  override stage() { this.send(encodeCommand(Cmd.Stage)) }
  override setMode(m: number) { this.send(encodeCommand(Cmd.Mode, m)) }
  override setThrottle(x: number) { this.send(encodeCommand(Cmd.Throttle, x * 255)) }
  override setWarp(level: number) {
    this.send(encodeCommand(Cmd.Warp, Math.max(0, Math.min(WARP_LEVELS.length - 1, level))))
  }

  override reset(preset: number) {
    if (!Number.isInteger(preset) || preset < 0 || preset >= this.presets.length) return
    // The vessel switches when the roster confirms it, together with its telemetry.
    this.log = []
    this.milestones.clear()
    this.send(encodeCommand(Cmd.Reset, preset))
    this.notify()
  }

  // The room runs at the lowest level anyone asked for.
  override warpRequest() {
    return this.roster.find((r) => r.slot === this.slot)?.wantWarp ?? 0
  }
}
