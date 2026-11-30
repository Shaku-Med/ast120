// Mirrors server/protocol.go. All little endian.
import { TELEMETRY_LEN } from '../sim/layout'

export const Msg = {
  Hello: 0x01,
  Input: 0x02,
  Command: 0x03,
  Signal: 0x04,
  Welcome: 0x10,
  Telemetry: 0x11,
  Orbit: 0x12,
  Traffic: 0x13,
  Roster: 0x14,
  Events: 0x15,
  Error: 0x16,
  SignalIn: 0x17,
} as const

export const Cmd = { Launch: 1, Stage: 2, Mode: 3, Warp: 4, Reset: 5, Throttle: 6, Board: 7, Vote: 8, Voice: 9 } as const
export const MAX_SIGNAL = 6000 // mirrors server MaxSignal
export const MAX_PLAYERS = 8
export const BOARD_OWN = 255
export const ROOM_SLOT = 255 // events with this slot are for the whole room

// Destination ids are sim body ids (sim/body.go). Only open ones may be voted for;
// the server rejects the rest (sim.IsDestination).
export const NO_DESTINATION = 0
export const DESTINATIONS = [
  { id: 2, name: 'Moon', open: true },
  { id: 3, name: 'Mars', open: false },
] as const
export const destinationName = (id: number) => DESTINATIONS.find((d) => d.id === id)?.name ?? ''
export const canVoteFor = (id: number) => id === NO_DESTINATION || DESTINATIONS.some((d) => d.id === id && d.open)
export const CREW_SEATS = 4

// padLongitude mirrors server/room.go: pads 0.02° apart, alternately east and west.
const PAD_SPACING = (0.02 * Math.PI) / 180
export function padLongitude(id: number) {
  const k = Math.ceil(id / 2) * (id % 2 === 1 ? 1 : -1)
  return k * PAD_SPACING
}

export const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,18}[A-Za-z0-9._-]$/
export const ROOM_RE = /^[a-z0-9][a-z0-9-]{0,15}$/

export const ERROR_TEXT: Record<number, string> = {
  1: 'The server did not accept that name or room.',
  2: 'That room is full.',
  3: 'The server is full right now.',
  4: 'Too many messages; disconnected.',
  5: 'Too many connections from this address.',
}

const ascii = (s: string) => Array.from(s, (c) => c.charCodeAt(0) & 0x7f)

export function encodeHello(preset: number, name: string, room: string) {
  const n = ascii(name)
  const r = ascii(room)
  return new Uint8Array([Msg.Hello, preset, n.length, ...n, r.length, ...r])
}

const axis = (v: number) => Math.round(Math.max(-1, Math.min(1, Number.isFinite(v) ? v : 0)) * 127) & 0xff

export function encodeInput(pitch: number, yaw: number, throttle: number) {
  return new Uint8Array([Msg.Input, axis(pitch), axis(yaw), axis(throttle)])
}

export function encodeCommand(cmd: number, arg = 0) {
  return new Uint8Array([Msg.Command, cmd & 0xff, Math.max(0, Math.min(255, Math.round(arg)))])
}

// encodeSignal wraps one WebRTC message for another pilot; null if it is too big.
export function encodeSignal(to: number, payload: string) {
  const body = new TextEncoder().encode(payload)
  if (body.length === 0 || body.length > MAX_SIGNAL || to < 0 || to >= MAX_PLAYERS) return null
  const b = new Uint8Array(2 + body.length)
  b[0] = Msg.Signal
  b[1] = to
  b.set(body, 2)
  return b
}

export interface Traffic {
  slot: number
  preset: number
  stage: number
  phase: number
  burning: boolean
  throttle: number
  r: [number, number, number]
  v: [number, number, number]
  dir: [number, number, number]
}

export interface RosterEntry {
  slot: number
  vessel: number
  seat: number
  commander: boolean
  voice: boolean
  preset: number
  wantWarp: number
  phase: number
  vote: number
  name: string
}

export interface WireEvent {
  t: number
  slot: number
  kind: string
  text: string
}

export type Incoming =
  | { kind: 'welcome'; slot: number; max: number; room: string }
  | { kind: 'telemetry'; values: Float64Array }
  | { kind: 'orbit'; points: Float64Array; count: number }
  | { kind: 'traffic'; time: number; list: Traffic[] }
  | { kind: 'roster'; warp: number; target: number; list: RosterEntry[] }
  | { kind: 'events'; list: WireEvent[] }
  | { kind: 'error'; code: number }
  | { kind: 'signal'; from: number; payload: string }

const TRAFFIC_ENTRY = 6 + 3 * 8 + 6 * 4

function text(b: Uint8Array, at: number, len: number) {
  return new TextDecoder().decode(b.subarray(at, at + len))
}

// decode parses one server message. It returns null for anything malformed
// instead of trusting lengths it cannot verify.
export function decode(buf: ArrayBuffer): Incoming | null {
  const b = new Uint8Array(buf)
  const v = new DataView(buf)
  if (b.length === 0) return null
  try {
    switch (b[0]) {
      case Msg.Welcome:
        if (b.length < 4 || b.length !== 4 + b[3]) return null
        return { kind: 'welcome', slot: b[1], max: b[2], room: text(b, 4, b[3]) }
      case Msg.Telemetry: {
        if (b.length !== 1 + 8 * TELEMETRY_LEN) return null
        const values = new Float64Array(TELEMETRY_LEN)
        for (let i = 0; i < TELEMETRY_LEN; i++) values[i] = v.getFloat64(1 + 8 * i, true)
        return { kind: 'telemetry', values }
      }
      case Msg.Orbit: {
        if (b.length < 3) return null
        const count = v.getUint16(1, true)
        if (b.length !== 3 + count * 24) return null
        const points = new Float64Array(count * 3)
        for (let i = 0; i < count * 3; i++) points[i] = v.getFloat64(3 + 8 * i, true)
        return { kind: 'orbit', points, count }
      }
      case Msg.Traffic: {
        if (b.length < 10) return null
        const n = b[9]
        if (b.length !== 10 + n * TRAFFIC_ENTRY) return null
        const list: Traffic[] = []
        for (let k = 0; k < n; k++) {
          const o = 10 + k * TRAFFIC_ENTRY
          const f = (i: number) => v.getFloat32(o + 30 + 4 * i, true)
          list.push({
            slot: b[o], preset: b[o + 1], stage: b[o + 2], phase: b[o + 3], burning: (b[o + 4] & 1) === 1, throttle: b[o + 5] / 255,
            r: [v.getFloat64(o + 6, true), v.getFloat64(o + 14, true), v.getFloat64(o + 22, true)],
            v: [f(0), f(1), f(2)],
            dir: [f(3), f(4), f(5)],
          })
        }
        return { kind: 'traffic', time: v.getFloat64(1, true), list }
      }
      case Msg.Roster: {
        if (b.length < 4) return null
        const list: RosterEntry[] = []
        let o = 4
        for (let k = 0; k < b[3]; k++) {
          if (o + 9 > b.length) return null
          const len = b[o + 8]
          if (o + 9 + len > b.length) return null
          list.push({
            slot: b[o], vessel: b[o + 1], seat: b[o + 2], commander: (b[o + 3] & 1) === 1, voice: (b[o + 3] & 2) === 2,
            preset: b[o + 4], wantWarp: b[o + 5], phase: b[o + 6], vote: b[o + 7], name: text(b, o + 9, len),
          })
          o += 9 + len
        }
        return o === b.length ? { kind: 'roster', warp: b[1], target: b[2], list } : null
      }
      case Msg.Events: {
        if (b.length < 2) return null
        const list: WireEvent[] = []
        let o = 2
        for (let k = 0; k < b[1]; k++) {
          if (o + 11 > b.length) return null
          const t = v.getFloat64(o, true)
          const slot = b[o + 8]
          const kl = b[o + 9]
          if (o + 10 + kl + 1 > b.length) return null
          const kind = text(b, o + 10, kl)
          const tl = b[o + 10 + kl]
          if (o + 11 + kl + tl > b.length) return null
          list.push({ t, slot, kind, text: text(b, o + 11 + kl, tl) })
          o += 11 + kl + tl
        }
        return o === b.length ? { kind: 'events', list } : null
      }
      case Msg.Error:
        return b.length === 2 ? { kind: 'error', code: b[1] } : null
      case Msg.SignalIn:
        if (b.length < 3 || b.length > 2 + MAX_SIGNAL || b[1] >= MAX_PLAYERS) return null
        return { kind: 'signal', from: b[1], payload: text(b, 2, b.length - 2) }
    }
  } catch {
    return null
  }
  return null
}
