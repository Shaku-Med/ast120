// One AudioContext for the whole app. Browsers only let audio start after a user
// gesture, so everything is created lazily on the first click or key press.

const KEY = 'orbital:muted'
let muted = localStorage.getItem(KEY) === '1'

export interface Mixer {
  ctx: AudioContext
  engine: GainNode // rocket and ambience, goes through the compressor
  voice: GainNode // launch control, stays clear of the compressor
  duck: GainNode // engine level, dipped while a callout plays
}

let mixer: Mixer | null = null
const ready: ((m: Mixer) => void)[] = []

type AudioSession = { audioSession?: { type: string } }

function build(): Mixer {
  // iOS treats Web Audio as ambient and silences it with the ring switch; a
  // flight sim is media the player chose to hear.
  const session = (navigator as Navigator & AudioSession).audioSession
  if (session) session.type = 'playback'
  const ctx = new AudioContext({ latencyHint: 'interactive' })
  const master = new GainNode(ctx, { gain: muted ? 0 : 1 })
  master.connect(ctx.destination)
  const comp = new DynamicsCompressorNode(ctx, { threshold: -20, knee: 12, ratio: 4, attack: 0.01, release: 0.25 })
  comp.connect(master)
  const duck = new GainNode(ctx, { gain: 1 })
  duck.connect(comp)
  const engine = new GainNode(ctx, { gain: 0.9 })
  engine.connect(duck)
  const voice = new GainNode(ctx, { gain: 0.9 })
  voice.connect(master)
  masterNode = master
  return { ctx, engine, voice, duck }
}

let masterNode: GainNode | null = null

// unlockAudio is called from the first gesture; later calls just resume.
export function unlockAudio() {
  if (!mixer) {
    mixer = build()
    ready.splice(0).forEach((fn) => fn(mixer as Mixer))
  }
  if (mixer.ctx.state !== 'running') void mixer.ctx.resume().catch(() => {}) // iOS also reports 'interrupted'
}

export function onMixer(fn: (m: Mixer) => void) {
  if (mixer) fn(mixer)
  else ready.push(fn)
}

export const getMixer = () => mixer
export const isMuted = () => muted

export function setMuted(m: boolean) {
  muted = m
  localStorage.setItem(KEY, m ? '1' : '0')
  if (mixer && masterNode) masterNode.gain.setTargetAtTime(m ? 0 : 1, mixer.ctx.currentTime, 0.05)
}

// noiseBuffer fills a looping stereo buffer; each channel is independent so the
// sound has width instead of sitting in the middle of the head.
export function noiseBuffer(ctx: AudioContext, seconds: number, fill: (out: Float32Array, rate: number) => void) {
  const b = ctx.createBuffer(2, Math.floor(seconds * ctx.sampleRate), ctx.sampleRate)
  for (let c = 0; c < 2; c++) {
    const d = b.getChannelData(c)
    fill(d, ctx.sampleRate)
    let peak = 0
    for (let i = 0; i < d.length; i++) peak = Math.max(peak, Math.abs(d[i]))
    if (peak > 0) for (let i = 0; i < d.length; i++) d[i] /= peak
    // Crossfade the tail into the head; loop() then wraps to just after the head,
    // so the seam is continuous and never clicks.
    const fade = seam(d.length)
    for (let i = 0; i < fade; i++) {
      const k = i / fade
      d[d.length - fade + i] = d[d.length - fade + i] * (1 - k) + d[i] * k
    }
  }
  return b
}

const seam = (n: number) => Math.min(2048, n >> 4)

export function loop(ctx: AudioContext, buffer: AudioBuffer, to: AudioNode) {
  const start = seam(buffer.length) / buffer.sampleRate
  const s = new AudioBufferSourceNode(ctx, { buffer, loop: true, loopStart: start, loopEnd: buffer.duration })
  s.connect(to)
  s.start(0, start + Math.random() * (buffer.duration - start))
  return s
}
