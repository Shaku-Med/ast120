import * as fmt from '../format'
import type { Preset } from '../sim/client'
import { I, Mode, Phase, WARP_LEVELS } from '../sim/layout'

// The capsule's three glass displays. Everything drawn here is live telemetry;
// nothing is decorative. Colours come from the theme, so light theme reads as the
// displays' day mode and dark theme as night mode.

export const SCREEN_W = 1024
export const SCREEN_H = 640

export interface Palette {
  bg: string
  panel: string
  fg: string
  muted: string
  line: string
  accent: string
  bad: string
  sky: string
  ground: string
}

export function palette(): Palette {
  const s = getComputedStyle(document.documentElement)
  const v = (name: string, a = 1) => `hsl(${s.getPropertyValue(name).trim()} / ${a})`
  return {
    bg: v('--background'),
    panel: v('--card'),
    fg: v('--foreground'),
    muted: v('--muted-foreground'),
    line: v('--border'),
    accent: v('--accent'),
    bad: v('--destructive'),
    sky: v('--muted'),
    ground: v('--accent', 0.55),
  }
}

const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
const SANS = 'ui-sans-serif, system-ui, "Segoe UI", sans-serif'
const TABS = ['FLT', 'TRAJ', 'PROP', 'COMM']
const MODES = ['MANUAL', 'ASCENT', 'PROGRADE', 'RETRO']
const deg = (r: number) => (r * 180) / Math.PI

function text(ctx: CanvasRenderingContext2D, s: string, x: number, y: number, font: string, color: string, align: CanvasTextAlign = 'left') {
  ctx.font = font
  ctx.fillStyle = color
  ctx.textAlign = align
  ctx.fillText(s, x, y)
}

function clockText(t: Float64Array) {
  const p = t[I.phase]
  if (p === Phase.Countdown) return `T−${fmt.clock(Math.ceil(t[I.countdown]))}`
  if (p === Phase.Prelaunch) return 'T−00:00:10'
  return `T+${fmt.clock(t[I.met])}`
}

function header(ctx: CanvasRenderingContext2D, c: Palette, active: number, t: Float64Array) {
  ctx.fillStyle = c.panel
  ctx.fillRect(0, 0, SCREEN_W, 56)
  ctx.fillStyle = c.line
  ctx.fillRect(0, 56, SCREEN_W, 2)
  let x = 14
  ctx.font = `600 29px ${SANS}`
  TABS.forEach((name, i) => {
    const w = ctx.measureText(name).width + 28
    if (i === active) {
      ctx.fillStyle = c.accent
      ctx.beginPath()
      ctx.roundRect(x, 10, w, 36, 4)
      ctx.fill()
    }
    text(ctx, name, x + 14, 36, `600 29px ${SANS}`, i === active ? c.fg : c.muted)
    x += w + 6
  })
  text(ctx, clockText(t), SCREEN_W - 18, 37, `600 31px ${MONO}`, c.fg, 'right')
}

function frame(ctx: CanvasRenderingContext2D, c: Palette) {
  ctx.fillStyle = c.bg
  ctx.fillRect(0, 0, SCREEN_W, SCREEN_H)
}

// Flight display: attitude ball with a pitch ladder, speed and altitude tapes,
// heading tape. Pitch in the sim is measured from local vertical.
export function drawFlight(canvas: HTMLCanvasElement, t: Float64Array, c: Palette) {
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  frame(ctx, c)
  header(ctx, c, 0, t)

  const box = { x: 214, y: 76, w: 596, h: 436 }
  const cx = box.x + box.w / 2
  const cy = box.y + box.h / 2
  const ppd = 6
  const elev = 90 - deg(t[I.pitch])
  const horizon = cy + elev * ppd

  ctx.save()
  ctx.beginPath()
  ctx.roundRect(box.x, box.y, box.w, box.h, 6)
  ctx.clip()
  ctx.fillStyle = c.sky
  ctx.fillRect(box.x, box.y, box.w, box.h)
  ctx.fillStyle = c.ground
  ctx.fillRect(box.x, Math.max(box.y, horizon), box.w, box.y + box.h - Math.max(box.y, horizon))
  ctx.fillStyle = c.fg
  ctx.fillRect(box.x, horizon - 1.5, box.w, 3)
  ctx.strokeStyle = c.fg
  ctx.lineWidth = 2
  for (let e = -90; e <= 90; e += 5) {
    if (e === 0) continue
    const y = horizon - e * ppd
    if (y < box.y - 10 || y > box.y + box.h + 10) continue
    const half = e % 10 === 0 ? 70 : 32
    ctx.beginPath()
    ctx.moveTo(cx - half, y)
    ctx.lineTo(cx + half, y)
    ctx.stroke()
    if (e % 10 === 0) {
      text(ctx, String(Math.abs(e)), cx - half - 12, y + 7, `500 23px ${MONO}`, c.fg, 'right')
      text(ctx, String(Math.abs(e)), cx + half + 12, y + 7, `500 23px ${MONO}`, c.fg, 'left')
    }
  }
  ctx.restore()

  // Fixed vehicle symbol.
  ctx.strokeStyle = c.fg
  ctx.lineWidth = 6
  ctx.lineCap = 'round'
  ctx.beginPath()
  ctx.moveTo(cx - 120, cy)
  ctx.lineTo(cx - 44, cy)
  ctx.lineTo(cx - 22, cy + 18)
  ctx.moveTo(cx + 120, cy)
  ctx.lineTo(cx + 44, cy)
  ctx.lineTo(cx + 22, cy + 18)
  ctx.stroke()
  ctx.beginPath()
  ctx.arc(cx, cy, 5, 0, Math.PI * 2)
  ctx.fillStyle = c.fg
  ctx.fill()
  ctx.lineCap = 'butt'
  ctx.strokeStyle = c.line
  ctx.lineWidth = 2
  ctx.strokeRect(box.x, box.y, box.w, box.h)

  text(ctx, `ELEV ${elev.toFixed(1)}°`, box.x + 14, box.y + 30, `600 23px ${MONO}`, c.fg)
  text(ctx, MODES[t[I.mode]] ?? '', box.x + box.w - 14, box.y + 30, `600 23px ${SANS}`, t[I.mode] === Mode.Manual ? c.muted : c.fg, 'right')

  tape(ctx, c, 24, box.y, 170, box.h, t[I.surfaceSpeed], 1.1, 50, 100, (v) => String(Math.round(v)), 'SPD M/S')
  tape(ctx, c, SCREEN_W - 194, box.y, 170, box.h, Math.max(0, t[I.altitude]) / 1000, 9, 1, 5, (v) => v.toFixed(1), 'ALT KM')

  // Heading tape.
  const hy = 536
  const hdg = deg(t[I.heading])
  ctx.save()
  ctx.beginPath()
  ctx.rect(box.x, hy, box.w, 72)
  ctx.clip()
  ctx.fillStyle = c.panel
  ctx.fillRect(box.x, hy, box.w, 72)
  const names: Record<number, string> = { 0: 'N', 90: 'E', 180: 'S', 270: 'W' }
  for (let a = Math.floor((hdg - 80) / 5) * 5; a <= hdg + 80; a += 5) {
    const x = cx + (a - hdg) * 3.6
    const n = ((a % 360) + 360) % 360
    ctx.fillStyle = c.muted
    ctx.fillRect(x - 1, hy, 2, n % 10 === 0 ? 16 : 9)
    if (n % 30 === 0) text(ctx, names[n] ?? String(n / 10), x, hy + 44, `600 26px ${MONO}`, names[n] ? c.fg : c.muted, 'center')
  }
  ctx.restore()
  ctx.fillStyle = c.fg
  ctx.beginPath()
  ctx.moveTo(cx, hy + 18)
  ctx.lineTo(cx - 9, hy)
  ctx.lineTo(cx + 9, hy)
  ctx.fill()
  text(ctx, `${hdg.toFixed(0).padStart(3, '0')}°`, cx, hy + 68, `600 23px ${MONO}`, c.fg, 'center')

  text(ctx, 'V/S', 24, 560, `600 21px ${SANS}`, c.muted)
  text(ctx, fmt.speed(t[I.verticalSpeed]), 24, 590, `600 29px ${MONO}`, c.fg)
  text(ctx, 'Q', SCREEN_W - 24, 560, `600 21px ${SANS}`, c.muted, 'right')
  text(ctx, fmt.pressure(t[I.q]), SCREEN_W - 24, 590, `600 29px ${MONO}`, t[I.q] > 30000 ? c.bad : c.fg, 'right')
}

function tape(
  ctx: CanvasRenderingContext2D, c: Palette, x: number, y: number, w: number, h: number,
  value: number, ppu: number, minor: number, major: number, label: (v: number) => string, title: string,
) {
  ctx.save()
  ctx.beginPath()
  ctx.rect(x, y, w, h)
  ctx.clip()
  ctx.fillStyle = c.panel
  ctx.fillRect(x, y, w, h)
  const mid = y + h / 2
  const span = h / 2 / ppu
  const v0 = Math.ceil((value - span) / minor) * minor
  for (let v = v0; v <= value + span; v += minor) {
    if (v < 0) continue
    const ty = mid - (v - value) * ppu
    const isMajor = Math.abs(v / major - Math.round(v / major)) < 1e-6
    ctx.fillStyle = c.muted
    ctx.fillRect(x + w - (isMajor ? 22 : 12), ty - 1, isMajor ? 22 : 12, 2)
    if (isMajor) text(ctx, label(v), x + w - 30, ty + 7, `500 23px ${MONO}`, c.muted, 'right')
  }
  ctx.restore()
  ctx.strokeStyle = c.line
  ctx.lineWidth = 2
  ctx.strokeRect(x, y, w, h)
  ctx.fillStyle = c.bg
  ctx.beginPath()
  ctx.roundRect(x + 6, mid - 24, w - 12, 48, 4)
  ctx.fill()
  ctx.strokeStyle = c.fg
  ctx.stroke()
  text(ctx, label(value), x + w - 18, mid + 10, `700 34px ${MONO}`, c.fg, 'right')
  text(ctx, title, x + 4, y - 8, `600 20px ${SANS}`, c.muted)
}

// Trajectory display: the predicted orbit drawn in its own plane, to scale, and
// the ascent profile so far.
export function drawTrajectory(
  canvas: HTMLCanvasElement, t: Float64Array, c: Palette, orbit: Float64Array, count: number, history: number[],
) {
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  frame(ctx, c)
  header(ctx, c, 1, t)

  // Everything is drawn around the body being orbited; positions arrive in the
  // Earth-centred world frame, so take the primary off first.
  const R = t[I.primaryRadius] || t[I.bodyRadius]
  const p0 = [t[I.primaryX], t[I.primaryY], t[I.primaryZ]]
  const local = new Float64Array(count * 3)
  for (let k = 0; k < count * 3; k++) local[k] = orbit[k] - p0[k % 3]
  orbit = local
  const r = [t[I.rx] - p0[0], t[I.ry] - p0[1], t[I.rz] - p0[2]]
  // The world velocity carries the primary's own motion, so the orbit plane comes
  // from the path's direction of travel when there is one.
  const v = count > 1 ? [orbit[3] - orbit[0], orbit[4] - orbit[1], orbit[5] - orbit[2]] : [t[I.vx], t[I.vy], t[I.vz]]
  const rl = Math.hypot(r[0], r[1], r[2]) || 1
  const e1 = r.map((x) => x / rl)
  // In-plane axis: h × r̂, where h = r × v.
  const h = [r[1] * v[2] - r[2] * v[1], r[2] * v[0] - r[0] * v[2], r[0] * v[1] - r[1] * v[0]]
  let e2 = [h[1] * e1[2] - h[2] * e1[1], h[2] * e1[0] - h[0] * e1[2], h[0] * e1[1] - h[1] * e1[0]]
  const e2l = Math.hypot(e2[0], e2[1], e2[2])
  e2 = e2l > 1e-6 ? e2.map((x) => x / e2l) : [-e1[1], e1[0], 0]

  let maxR = R * 1.18
  for (let i = 0; i < count; i++) maxR = Math.max(maxR, Math.hypot(orbit[3 * i], orbit[3 * i + 1], orbit[3 * i + 2]))
  const cx = 300
  const cy = 262
  const s = 180 / maxR
  const proj = (x: number, y: number, z: number): [number, number] => [
    cx + (x * e1[0] + y * e1[1] + z * e1[2]) * s,
    cy - (x * e2[0] + y * e2[1] + z * e2[2]) * s,
  ]

  ctx.beginPath()
  ctx.arc(cx, cy, R * s, 0, Math.PI * 2)
  ctx.fillStyle = c.sky
  ctx.fill()
  ctx.strokeStyle = c.muted
  ctx.lineWidth = 2
  ctx.stroke()
  ctx.setLineDash([4, 6])
  ctx.beginPath()
  ctx.arc(cx, cy, (R + 100e3) * s, 0, Math.PI * 2)
  ctx.strokeStyle = c.line
  ctx.stroke()
  ctx.setLineDash([])

  let hi = -1, lo = -1, rHi = -Infinity, rLo = Infinity
  if (count > 1) {
    ctx.beginPath()
    for (let i = 0; i < count; i++) {
      const [px, py] = proj(orbit[3 * i], orbit[3 * i + 1], orbit[3 * i + 2])
      if (i === 0) ctx.moveTo(px, py)
      else ctx.lineTo(px, py)
      const ri = Math.hypot(orbit[3 * i], orbit[3 * i + 1], orbit[3 * i + 2])
      if (ri > rHi) { rHi = ri; hi = i }
      if (ri < rLo) { rLo = ri; lo = i }
    }
    ctx.strokeStyle = c.fg
    ctx.lineWidth = 3
    ctx.stroke()
    const mark = (i: number, label: string) => {
      const [px, py] = proj(orbit[3 * i], orbit[3 * i + 1], orbit[3 * i + 2])
      ctx.fillStyle = c.fg
      ctx.fillRect(px - 4, py - 4, 8, 8)
      text(ctx, label, px + 10, py - 8, `600 21px ${MONO}`, c.fg)
    }
    if (t[I.phase] === Phase.Flying) {
      mark(hi, `AP ${fmt.distance(rHi - R)}`)
      if (rLo > R) mark(lo, `PE ${fmt.distance(rLo - R)}`)
    }
  }
  const [vx, vy] = proj(r[0], r[1], r[2])
  ctx.beginPath()
  ctx.arc(vx, vy, 9, 0, Math.PI * 2)
  ctx.strokeStyle = c.fg
  ctx.lineWidth = 3
  ctx.stroke()
  ctx.beginPath()
  ctx.arc(vx, vy, 3.5, 0, Math.PI * 2)
  ctx.fillStyle = c.fg
  ctx.fill()

  const flying = t[I.phase] === Phase.Flying
  const rows: [string, string][] = [
    ['APOAPSIS', flying ? fmt.distance(t[I.apoapsis]) : '—'],
    ['PERIAPSIS', flying ? fmt.distance(t[I.periapsis]) : '—'],
    ['INCLINATION', flying ? fmt.degrees(t[I.inc]) : '—'],
    ['ECCENTRICITY', flying ? fmt.fixed(t[I.ecc], 4) : '—'],
    ['PERIOD', flying ? fmt.duration(t[I.period]) : '—'],
    ['TIME TO AP', flying ? fmt.duration(t[I.timeToApo]) : '—'],
  ]
  rows.forEach(([k, val], i) => {
    const y = 96 + i * 58
    text(ctx, k, 620, y, `600 20px ${SANS}`, c.muted)
    text(ctx, val, 1004, y + 28, `600 34px ${MONO}`, c.fg, 'right')
    ctx.fillStyle = c.line
    ctx.fillRect(620, y + 40, 384, 1)
  })

  // Ascent profile: altitude against mission time.
  const px0 = 64, py0 = 612, pw = 940, ph = 120
  ctx.fillStyle = c.line
  ctx.fillRect(px0, py0, pw, 2)
  ctx.fillRect(px0, py0 - ph, 2, ph)
  let tMax = 120
  let aMax = 20
  for (let i = 0; i < history.length; i += 2) {
    tMax = Math.max(tMax, history[i] * 1.1)
    aMax = Math.max(aMax, history[i + 1] * 1.15)
  }
  text(ctx, `${Math.round(aMax)} km`, px0 - 8, py0 - ph + 14, `500 18px ${MONO}`, c.muted, 'right')
  text(ctx, fmt.duration(tMax), px0 + pw, py0 + 22, `500 18px ${MONO}`, c.muted, 'right')
  text(ctx, 'ASCENT PROFILE', px0 + 10, py0 - ph + 14, `600 18px ${SANS}`, c.muted)
  if (history.length >= 4) {
    ctx.beginPath()
    for (let i = 0; i < history.length; i += 2) {
      const x = px0 + (history[i] / tMax) * pw
      const y = py0 - (history[i + 1] / aMax) * ph
      if (i === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    }
    ctx.strokeStyle = c.fg
    ctx.lineWidth = 2.5
    ctx.stroke()
  }
}

// Propulsion and sequence: the stack, what is burning, and the mission events
// with the time each one happened.
export function drawPropulsion(
  canvas: HTMLCanvasElement, t: Float64Array, c: Palette, preset: Preset, milestones: Map<string, number>,
) {
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  frame(ctx, c)
  header(ctx, c, 2, t)

  const active = t[I.stage]
  text(ctx, 'STACK', 24, 92, `600 20px ${SANS}`, c.muted)
  preset.stages.forEach((st, i) => {
    const y = 108 + i * 74
    const frac = i < active ? 0 : i === active ? t[I.stageFuel] : 1
    if (i === active) {
      ctx.fillStyle = c.accent
      ctx.beginPath()
      ctx.roundRect(16, y, 464, 64, 6)
      ctx.fill()
    }
    const dim = i < active
    text(ctx, st.name.toUpperCase(), 32, y + 26, `600 26px ${SANS}`, dim ? c.muted : c.fg)
    text(ctx, dim ? 'SEP' : fmt.percent(frac), 464, y + 26, `600 26px ${MONO}`, dim ? c.muted : frac < 0.1 ? c.bad : c.fg, 'right')
    ctx.fillStyle = c.line
    ctx.fillRect(32, y + 42, 432, 8)
    ctx.fillStyle = frac < 0.1 ? c.bad : c.fg
    ctx.fillRect(32, y + 42, 432 * frac, 8)
  })

  const burning = t[I.phase] === Phase.Flying && t[I.throttle] > 0 && t[I.stageFuel] > 0
  const ey = 120 + preset.stages.length * 74
  const engine = t[I.phase] < Phase.Flying ? 'SAFE' : burning ? 'RUNNING' : 'SHUTDOWN'
  const eng: [string, string, boolean?][] = [
    ['ENGINE', engine, !burning],
    ['THROTTLE', fmt.percent(t[I.throttle])],
    ['TWR AT FULL', fmt.fixed(t[I.twr])],
    ['MASS', fmt.mass(t[I.mass])],
  ]
  eng.forEach(([k, val, dim], i) => {
    const y = ey + i * 40
    text(ctx, k, 24, y, `600 20px ${SANS}`, c.muted)
    text(ctx, val, 480, y, `600 29px ${MONO}`, dim ? c.muted : c.fg, 'right')
  })

  const launch = t[I.time] - t[I.met]
  const steps: [string, string[]][] = preset.stages.length < 2
    ? [['LIFTOFF', ['liftoff']], ['MAX Q', ['maxq']], ['BURNOUT', ['burnout']], ['TOUCHDOWN', ['landed', 'crash']]]
    : [['LIFTOFF', ['liftoff']], ['MAX Q', ['maxq']], ['MECO', ['meco', 'burnout']], ['STAGE SEP', ['stage']], ['ORBIT', ['orbit']]]
  text(ctx, 'SEQUENCE', 540, 92, `600 20px ${SANS}`, c.muted)
  let nextFound = false
  steps.forEach(([name, kinds], i) => {
    const y = 108 + i * 56
    const at = kinds.map((k) => milestones.get(k)).find((x) => x !== undefined)
    const done = at !== undefined
    const next = !done && !nextFound
    if (next) nextFound = true
    if (next) {
      ctx.fillStyle = c.accent
      ctx.beginPath()
      ctx.roundRect(532, y, 476, 46, 6)
      ctx.fill()
    }
    ctx.strokeStyle = done ? c.fg : c.muted
    ctx.lineWidth = 2.5
    ctx.strokeRect(548, y + 14, 18, 18)
    if (done) {
      ctx.fillStyle = c.fg
      ctx.fillRect(552, y + 18, 10, 10)
    }
    text(ctx, name, 582, y + 31, `600 26px ${SANS}`, done || next ? c.fg : c.muted)
    if (done) text(ctx, `T+${fmt.clock(Math.max(0, (at as number) - launch))}`, 996, y + 31, `500 26px ${MONO}`, c.muted, 'right')
  })

  const dy = 108 + steps.length * 56 + 24
  text(ctx, 'ΔV LEFT', 548, dy, `600 20px ${SANS}`, c.muted)
  text(ctx, fmt.speed(t[I.dv]), 996, dy, `600 29px ${MONO}`, c.fg, 'right')
  text(ctx, 'ΔV SPENT', 548, dy + 40, `600 20px ${SANS}`, c.muted)
  text(ctx, fmt.speed(t[I.dvSpent]), 996, dy + 40, `600 29px ${MONO}`, c.fg, 'right')

  ctx.fillStyle = c.line
  ctx.fillRect(0, SCREEN_H - 50, SCREEN_W, 2)
  text(ctx, `MODE ${MODES[t[I.mode]] ?? ''}`, 24, SCREEN_H - 17, `600 23px ${MONO}`, c.fg)
  text(ctx, `WARP ${fmt.warp(WARP_LEVELS[t[I.warpLevel]] ?? 1)}`, SCREEN_W - 24, SCREEN_H - 17, `600 23px ${MONO}`, c.fg, 'right')
}
