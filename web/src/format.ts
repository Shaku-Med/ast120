// Values that round to zero would otherwise print as -0.
const nf = (d: number) => {
  const f = new Intl.NumberFormat('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })
  return { format: (x: number) => f.format(x).replace(/^-(?=0(\.0+)?$)/, '') }
}
const n0 = nf(0)
const n1 = nf(1)
const n2 = nf(2)

const dash = '—'

export function distance(m: number) {
  if (!Number.isFinite(m)) return dash
  if (Math.abs(m) < 10_000) return `${n0.format(m)} m`
  if (Math.abs(m) < 1e9) return `${n1.format(m / 1000)} km`
  return `${n2.format(m / 1e9)} Gm`
}

export const speed = (v: number) => (Number.isFinite(v) ? `${n0.format(v)} m/s` : dash)
export const pressure = (p: number) => (Number.isFinite(p) ? (p < 1000 ? `${n0.format(p)} Pa` : `${n1.format(p / 1000)} kPa`) : dash)
export const mass = (kg: number) => (kg < 10_000 ? `${n0.format(kg)} kg` : `${n1.format(kg / 1000)} t`)
export const degrees = (rad: number) => (Number.isFinite(rad) ? `${n1.format((rad * 180) / Math.PI)}°` : dash)
export const fixed = (x: number, d = 2) => (Number.isFinite(x) ? nf(d).format(x) : dash)
export const percent = (x: number) => `${n0.format(Math.round(x * 100))}%`

export function duration(s: number) {
  if (!Number.isFinite(s)) return dash
  s = Math.max(0, s)
  const d = Math.floor(s / 86400)
  const h = Math.floor((s % 86400) / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = Math.floor(s % 60)
  if (d > 0) return `${d}d ${h}h ${m}m`
  if (h > 0) return `${h}h ${m}m ${sec}s`
  if (m > 0) return `${m}m ${sec}s`
  return `${n1.format(s)} s`
}

export function clock(s: number) {
  const t = Math.max(0, Math.floor(s))
  const pad = (x: number) => String(x).padStart(2, '0')
  return `${pad(Math.floor(t / 3600))}:${pad(Math.floor((t % 3600) / 60))}:${pad(t % 60)}`
}

export const warp = (w: number) => `${w >= 1000 ? n0.format(w) : w}×`
