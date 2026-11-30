// Pilot voice chat: a WebRTC mesh between everyone in the room who joined voice
// (spec section 7, cockpit channel). The game server only relays the offers,
// answers and ICE candidates; the audio itself goes straight between browsers.

// A public STUN server is free and only tells each browser its own address.
// Without a TURN relay (a paid service) some strict networks cannot connect.
const RTC: RTCConfiguration = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] }
const MAX_SDP = 5800
const MAX_CANDIDATE = 600
const MAX_QUEUED_ICE = 40
const SPEAKING = 0.035 // RMS level counted as talking

export interface VoiceLink {
  readonly slot: number
  readonly roster: readonly { slot: number; voice: boolean }[]
  sendSignal(to: number, payload: string): void
  setVoice(on: boolean): void
  voiceChanged(): void
}

type Signal =
  | { type: 'offer' | 'answer'; sdp: string }
  | { type: 'ice'; candidate: RTCIceCandidateInit | null }

// parseSignal accepts only the three shapes this module sends, with bounded
// strings, before anything reaches the browser's WebRTC stack.
export function parseSignal(text: string): Signal | null {
  let v: unknown
  try {
    v = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof v !== 'object' || v === null) return null
  const o = v as Record<string, unknown>
  if ((o.type === 'offer' || o.type === 'answer') && typeof o.sdp === 'string' && o.sdp.length > 0 && o.sdp.length <= MAX_SDP) {
    return { type: o.type, sdp: o.sdp }
  }
  if (o.type !== 'ice') return null
  if (o.candidate === null) return { type: 'ice', candidate: null }
  if (typeof o.candidate !== 'object' || o.candidate === null) return null
  const c = o.candidate as Record<string, unknown>
  if (typeof c.candidate !== 'string' || c.candidate.length > MAX_CANDIDATE) return null
  const mid = c.sdpMid
  const line = c.sdpMLineIndex
  if (!(mid === null || mid === undefined || (typeof mid === 'string' && mid.length <= 32))) return null
  if (!(line === null || line === undefined || (Number.isInteger(line) && (line as number) >= 0 && (line as number) < 8))) return null
  return { type: 'ice', candidate: { candidate: c.candidate, sdpMid: mid ?? null, sdpMLineIndex: (line as number | null | undefined) ?? null } }
}

interface Peer {
  pc: RTCPeerConnection
  audio: HTMLAudioElement | null
  source: MediaStreamAudioSourceNode | null
  highpass: BiquadFilterNode | null
  lowpass: BiquadFilterNode | null
  meter: AnalyserNode | null
  queued: RTCIceCandidateInit[]
}

export type VoiceState = 'off' | 'starting' | 'on'

export class VoiceChat {
  state: VoiceState = 'off'
  error: string | null = null
  muted = false
  radio = true // band limited like a headset radio; off is full range
  private talking = false // push to talk held while muted
  private local: MediaStream | null = null
  private ctx: AudioContext | null = null
  private localMeter: AnalyserNode | null = null
  private peers = new Map<number, Peer>()
  private speaking = new Set<number>()
  private timer = 0
  private buf = new Float32Array(512)

  constructor(private link: VoiceLink) {}

  isSpeaking(slot: number) {
    return this.speaking.has(slot)
  }

  connected(slot: number) {
    const s = this.peers.get(slot)?.pc.connectionState
    return s === 'connected'
  }

  async join() {
    if (this.state !== 'off') return
    this.error = null
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      this.error = 'Voice needs a secure page (https or localhost) and a browser with microphone access.'
      this.link.voiceChanged()
      return
    }
    this.state = 'starting'
    this.link.voiceChanged()
    try {
      this.local = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: false,
      })
    } catch (e) {
      this.state = 'off'
      this.error = e instanceof DOMException && e.name === 'NotAllowedError'
        ? 'Microphone access was blocked. Allow it in the browser and try again.'
        : 'Could not open a microphone.'
      this.link.voiceChanged()
      return
    }
    if (this.state !== 'starting') {
      // Left while the permission prompt was open.
      this.local.getTracks().forEach((t) => t.stop())
      this.local = null
      return
    }
    this.ctx = new AudioContext()
    void this.ctx.resume()
    this.localMeter = this.ctx.createAnalyser()
    this.localMeter.fftSize = 512
    this.ctx.createMediaStreamSource(this.local).connect(this.localMeter)
    this.applyMic()
    this.state = 'on'
    this.link.setVoice(true)
    window.addEventListener('keydown', this.onKey)
    window.addEventListener('keyup', this.onKey)
    this.timer = window.setInterval(() => this.measure(), 120)
    this.sync()
    this.link.voiceChanged()
  }

  leave() {
    if (this.state === 'off') return
    const wasOn = this.state === 'on'
    this.state = 'off'
    window.removeEventListener('keydown', this.onKey)
    window.removeEventListener('keyup', this.onKey)
    window.clearInterval(this.timer)
    for (const slot of [...this.peers.keys()]) this.drop(slot)
    this.local?.getTracks().forEach((t) => t.stop())
    this.local = null
    void this.ctx?.close()
    this.ctx = null
    this.localMeter = null
    this.speaking.clear()
    this.talking = false
    if (wasOn) this.link.setVoice(false)
    this.link.voiceChanged()
  }

  setMuted(m: boolean) {
    this.muted = m
    this.applyMic()
    this.link.voiceChanged()
  }

  setRadio(on: boolean) {
    this.radio = on
    for (const p of this.peers.values()) this.tune(p)
    this.link.voiceChanged()
  }

  // sync matches the peer connections to whoever is in voice. The lower slot
  // always makes the offer, so two pilots never call each other at once.
  sync() {
    if (this.state !== 'on') return
    const others = this.link.roster.filter((r) => r.voice && r.slot !== this.link.slot)
    for (const slot of [...this.peers.keys()]) {
      if (!others.some((o) => o.slot === slot)) this.drop(slot)
    }
    for (const o of others) {
      if (this.peers.has(o.slot)) continue
      const p = this.open(o.slot)
      if (this.link.slot < o.slot) void this.offer(o.slot, p)
    }
  }

  async receive(from: number, payload: string) {
    if (this.state !== 'on' || from === this.link.slot) return
    if (!this.link.roster.some((r) => r.slot === from && r.voice)) return
    const sig = parseSignal(payload)
    if (!sig) return
    let p = this.peers.get(from) ?? this.open(from)
    try {
      if (sig.type === 'offer') {
        if (this.link.slot < from) return
        if (p.pc.remoteDescription) {
          // They reconnected and are calling again: start this link over.
          this.drop(from)
          p = this.open(from)
        }
        await p.pc.setRemoteDescription({ type: 'offer', sdp: sig.sdp })
        await this.flush(p)
        await p.pc.setLocalDescription(await p.pc.createAnswer())
        this.send(from, { type: 'answer', sdp: p.pc.localDescription?.sdp ?? '' })
      } else if (sig.type === 'answer') {
        if (p.pc.signalingState !== 'have-local-offer') return
        await p.pc.setRemoteDescription({ type: 'answer', sdp: sig.sdp })
        await this.flush(p)
      } else if (sig.type === 'ice' && sig.candidate) {
        if (p.pc.remoteDescription) await p.pc.addIceCandidate(sig.candidate)
        else if (p.queued.length < MAX_QUEUED_ICE) p.queued.push(sig.candidate)
      }
    } catch {
      // A bad or stale message from one pilot only costs that one link.
    }
  }

  private open(slot: number): Peer {
    const pc = new RTCPeerConnection(RTC)
    const peer: Peer = { pc, audio: null, source: null, highpass: null, lowpass: null, meter: null, queued: [] }
    this.local?.getTracks().forEach((t) => pc.addTrack(t, this.local!))
    pc.onicecandidate = (e) => this.send(slot, { type: 'ice', candidate: e.candidate ? e.candidate.toJSON() : null })
    pc.ontrack = (e) => this.play(peer, e.streams[0] ?? new MediaStream([e.track]))
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed') {
        // Try once more from scratch; the roster sync reopens it.
        this.drop(slot)
        window.setTimeout(() => this.sync(), 1500)
      }
      this.link.voiceChanged()
    }
    this.peers.set(slot, peer)
    return peer
  }

  private async offer(slot: number, p: Peer) {
    try {
      await p.pc.setLocalDescription(await p.pc.createOffer())
      this.send(slot, { type: 'offer', sdp: p.pc.localDescription?.sdp ?? '' })
    } catch {
      this.drop(slot)
    }
  }

  private async flush(p: Peer) {
    const q = p.queued.splice(0)
    for (const c of q) await p.pc.addIceCandidate(c).catch(() => {})
  }

  // play routes a pilot's audio through a band pass and a compressor. The muted
  // element is still needed: Chrome only feeds a remote stream to Web Audio
  // while something is playing it.
  private play(p: Peer, stream: MediaStream) {
    const ctx = this.ctx
    if (!ctx || p.source) return
    const audio = new Audio()
    audio.muted = true
    audio.srcObject = stream
    void audio.play().catch(() => {})
    p.audio = audio
    p.source = ctx.createMediaStreamSource(stream)
    p.highpass = ctx.createBiquadFilter()
    p.highpass.type = 'highpass'
    p.lowpass = ctx.createBiquadFilter()
    p.lowpass.type = 'lowpass'
    const squash = ctx.createDynamicsCompressor()
    squash.threshold.value = -28
    squash.ratio.value = 4
    p.meter = ctx.createAnalyser()
    p.meter.fftSize = 512
    p.source.connect(p.meter)
    p.source.connect(p.highpass).connect(p.lowpass).connect(squash).connect(ctx.destination)
    this.tune(p)
  }

  private tune(p: Peer) {
    if (!p.highpass || !p.lowpass) return
    p.highpass.frequency.value = this.radio ? 320 : 40
    p.lowpass.frequency.value = this.radio ? 3200 : 16000
  }

  private drop(slot: number) {
    const p = this.peers.get(slot)
    if (!p) return
    p.pc.onicecandidate = p.pc.ontrack = p.pc.onconnectionstatechange = null
    p.pc.close()
    p.source?.disconnect()
    if (p.audio) p.audio.srcObject = null
    this.peers.delete(slot)
    this.speaking.delete(slot)
  }

  private send(to: number, s: Signal) {
    this.link.sendSignal(to, JSON.stringify(s))
  }

  private applyMic() {
    const on = !this.muted || this.talking
    this.local?.getAudioTracks().forEach((t) => (t.enabled = on))
  }

  // Hold V to talk while muted, like a push to talk radio.
  private onKey = (e: KeyboardEvent) => {
    if (e.code !== 'KeyV' || e.repeat) return
    const el = e.target as HTMLElement | null
    if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return
    this.talk(e.type === 'keydown')
  }

  talk(down: boolean) {
    if (down === this.talking || this.state !== 'on') return
    this.talking = down
    this.applyMic()
    this.link.voiceChanged()
  }

  private level(a: AnalyserNode | null) {
    if (!a) return 0
    a.getFloatTimeDomainData(this.buf)
    let sum = 0
    for (const x of this.buf) sum += x * x
    return Math.sqrt(sum / this.buf.length)
  }

  private measure() {
    const next = new Set<number>()
    const micLive = !this.muted || this.talking
    if (micLive && this.level(this.localMeter) > SPEAKING) next.add(this.link.slot)
    for (const [slot, p] of this.peers) if (this.level(p.meter) > SPEAKING) next.add(slot)
    const same = next.size === this.speaking.size && [...next].every((s) => this.speaking.has(s))
    if (same) return
    this.speaking = next
    this.link.voiceChanged()
  }

  get transmitting() {
    return this.state === 'on' && (!this.muted || this.talking)
  }
}
