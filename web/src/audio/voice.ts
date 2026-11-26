import { isMuted, onMixer, type Mixer } from './mixer'

// Launch control callouts, voiced ahead of time with Kokoro (web/scripts/gen-voice.mjs)
// and played through a radio channel: band limited, slightly driven, with squelch.

// Keep in sync with LINES in web/scripts/gen-voice.mjs.
const LINES: Record<string, string> = {
  t10: 'T minus ten', n9: 'Nine', n8: 'Eight', n7: 'Seven', n6: 'Six', n5: 'Five', n4: 'Four', n3: 'Three', n2: 'Two', n1: 'One',
  ignition: 'Ignition',
  liftoff: 'And liftoff',
  maxq: 'Vehicle is passing through max Q',
  meco: 'Main engine cutoff',
  burnout: 'Motor burnout',
  stage: 'Stage separation confirmed',
  circularize: 'Starting the circularization burn',
  orbit: 'Orbit insertion confirmed',
  crash: 'We have lost the vehicle',
  landed: 'Touchdown. The vehicle is down',
  manual: 'Autopilot off. You have manual control',
  joined: 'A new pilot has joined the range',
}

const EVENT_LINE: Record<string, string> = {
  ignition: 'ignition', liftoff: 'liftoff', maxq: 'maxq', meco: 'meco', burnout: 'burnout', stage: 'stage',
  circularize: 'circularize', orbit: 'orbit', crash: 'crash', landed: 'landed', mode: 'manual',
}

export const lineForEvent = (kind: string) => EVENT_LINE[kind]
export const countdownLine = (n: number) => (n === 10 ? 't10' : n >= 1 && n <= 9 ? `n${n}` : undefined)

const buffers = new Map<string, AudioBuffer>()
let radio: { input: GainNode; m: Mixer; squelch: AudioBuffer } | null = null
let playing: AudioBufferSourceNode | null = null
const queue: string[] = []

onMixer((m) => {
  const ctx = m.ctx
  const input = new GainNode(ctx, { gain: 1 })
  const hp = new BiquadFilterNode(ctx, { type: 'highpass', frequency: 280, Q: 0.7 })
  const lp = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 3600, Q: 0.7 })
  const presence = new BiquadFilterNode(ctx, { type: 'peaking', frequency: 1900, Q: 1, gain: 4 })
  const drive = new WaveShaperNode(ctx, { curve: softClip(1.6), oversample: '2x' })
  input.connect(hp).connect(presence).connect(lp).connect(drive).connect(m.voice)

  const squelch = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.12), ctx.sampleRate)
  const d = squelch.getChannelData(0)
  for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.exp(-i / (d.length * 0.35))
  radio = { input, m, squelch }

  for (const id of Object.keys(LINES)) {
    fetch(`${import.meta.env.BASE_URL}voice/${id}.mp3`)
      .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(r.statusText))))
      .then((b) => ctx.decodeAudioData(b))
      .then((a) => buffers.set(id, a))
      .catch(() => {
        // Missing file: say() falls back to the browser's speech for this line.
      })
  }
})

function softClip(k: number) {
  const n = 1024
  const c = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1
    c[i] = Math.tanh(k * x) / Math.tanh(k)
  }
  return c
}

function click(at: number, level: number) {
  if (!radio) return
  const { m, squelch } = radio
  const s = new AudioBufferSourceNode(m.ctx, { buffer: squelch })
  const g = new GainNode(m.ctx, { gain: level })
  s.connect(g).connect(radio.input)
  s.start(at)
}

function playNext() {
  const id = queue.shift()
  if (!id || !radio) return
  const { m } = radio
  const buffer = buffers.get(id)
  if (!buffer) {
    fallback(LINES[id])
    playNext()
    return
  }
  const now = m.ctx.currentTime
  click(now, 0.12)
  const s = new AudioBufferSourceNode(m.ctx, { buffer })
  s.connect(radio.input)
  s.start(now + 0.05)
  m.duck.gain.setTargetAtTime(0.55, now, 0.08)
  playing = s
  s.onended = () => {
    if (playing !== s) return
    playing = null
    const end = m.ctx.currentTime
    click(end, 0.07)
    if (queue.length) playNext()
    else m.duck.gain.setTargetAtTime(1, end, 0.25)
  }
}

// say queues a line. Countdown numbers interrupt, so the count stays on time.
export function say(id: string | undefined, interrupt = false) {
  if (!id || !(id in LINES)) return
  if (!radio) return
  if (interrupt) {
    queue.length = 0
    if (playing) {
      const p = playing
      playing = null
      p.stop()
    }
  }
  if (queue.length >= 3) queue.shift()
  queue.push(id)
  if (!playing) playNext()
}

function fallback(text: string | undefined) {
  if (!text || isMuted() || !('speechSynthesis' in window)) return
  const u = new SpeechSynthesisUtterance(text)
  u.rate = 1.05
  speechSynthesis.speak(u)
}
