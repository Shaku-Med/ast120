import { view } from '../scene/view'
import { I, Phase } from '../sim/layout'
import { getMixer, loop, noiseBuffer, onMixer, type Mixer } from './mixer'

// The rocket's sound is made from noise, shaped by what the listener would
// actually hear:
//   - emission: thrust sets the level; thin air at the rocket makes it weaker
//   - propagation: a delay of distance / 343 m/s (moving delay gives Doppler for
//     free), inverse distance loss, and a low pass for air absorption
//   - cockpit: no air path at all; the engine comes through the structure, low
//     and muffled, and keeps going in vacuum
// Nothing here is a recording, so there is nothing to license.

const SPEED_OF_SOUND = 343
const MAX_DELAY = 45 // s, about 15 km; past that the level is negligible anyway
const SCALE_HEIGHT = 8500

function brown(out: Float32Array) {
  let x = 0
  for (let i = 0; i < out.length; i++) {
    x = (x + (Math.random() * 2 - 1) * 0.02) * 0.997
    out[i] = x
  }
}

function pink(out: Float32Array) {
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0
  for (let i = 0; i < out.length; i++) {
    const w = Math.random() * 2 - 1
    b0 = 0.99886 * b0 + w * 0.0555179
    b1 = 0.99332 * b1 + w * 0.0750759
    b2 = 0.969 * b2 + w * 0.153852
    b3 = 0.8665 * b3 + w * 0.3104856
    b4 = 0.55 * b4 + w * 0.5329522
    b5 = -0.7616 * b5 - w * 0.016898
    out[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362
    b6 = w * 0.115926
  }
}

function white(out: Float32Array) {
  for (let i = 0; i < out.length; i++) out[i] = Math.random() * 2 - 1
}

// Rocket crackle: sparse, sharp, mostly positive pressure spikes with a heavy
// tailed size distribution. It is what separates a rocket from a jet or a waterfall.
function crackle(out: Float32Array, rate: number) {
  const p = 1100 / rate
  const decay = Math.exp(-1 / (0.00022 * rate))
  let env = 0
  let amp = 0
  for (let i = 0; i < out.length; i++) {
    if (Math.random() < p) {
      amp = Math.random() ** 4 * (Math.random() < 0.85 ? 1 : -0.5)
      env = 1
    }
    out[i] = amp * env + (Math.random() * 2 - 1) * 0.03
    env *= decay
  }
}

interface Bank {
  brown: AudioBuffer
  pink: AudioBuffer
  white: AudioBuffer
  crackle: AudioBuffer
}

class RocketSound {
  private m: Mixer
  private bank: Bank
  private src: GainNode
  private rumble: GainNode
  private roar: GainNode
  private crack: GainNode
  private hiss: GainNode
  private air: BiquadFilterNode
  private delay: DelayNode
  private dist: GainNode
  private fade: GainNode
  private wind: GainNode
  private windBand: BiquadFilterNode
  private cabin: GainNode
  private lastMode = view.mode
  private holdUntil = 0
  private lastThrust = 0
  private emission = 1

  constructor(m: Mixer) {
    this.m = m
    const ctx = m.ctx
    this.bank = {
      brown: noiseBuffer(ctx, 7, brown),
      pink: noiseBuffer(ctx, 6, pink),
      white: noiseBuffer(ctx, 5, white),
      crackle: noiseBuffer(ctx, 6, crackle),
    }
    const g = (gain = 0) => new GainNode(ctx, { gain })

    this.fade = g(1)
    this.fade.connect(m.engine)
    this.dist = g(1)
    this.dist.connect(this.fade)
    this.delay = new DelayNode(ctx, { maxDelayTime: MAX_DELAY, delayTime: 0 })
    this.delay.connect(this.dist)
    this.air = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 16000, Q: 0.5 })
    this.air.connect(this.delay)
    this.src = g(1)
    this.src.connect(this.air)

    // The low end carries the weight; a gentle shelf keeps it from going muddy.
    this.rumble = g()
    const rumbleShape = new BiquadFilterNode(ctx, { type: 'lowshelf', frequency: 90, gain: 6 })
    rumbleShape.connect(this.rumble).connect(this.src)
    loop(ctx, this.bank.brown, rumbleShape)

    this.roar = g()
    const roarShape = new BiquadFilterNode(ctx, { type: 'peaking', frequency: 420, Q: 0.6, gain: 3 })
    roarShape.connect(this.roar).connect(this.src)
    loop(ctx, this.bank.pink, roarShape)

    this.crack = g()
    const crackHp = new BiquadFilterNode(ctx, { type: 'highpass', frequency: 450, Q: 0.6 })
    crackHp.connect(this.crack).connect(this.src)
    loop(ctx, this.bank.crackle, crackHp)

    // Oxygen venting on the pad before launch.
    this.hiss = g()
    const hissHp = new BiquadFilterNode(ctx, { type: 'highpass', frequency: 2600, Q: 0.4 })
    hissHp.connect(this.hiss).connect(this.src)
    loop(ctx, this.bank.white, hissHp)

    // Wind and buffeting happen at the listener, so they skip the delay.
    this.wind = g()
    this.windBand = new BiquadFilterNode(ctx, { type: 'bandpass', frequency: 500, Q: 0.7 })
    this.windBand.connect(this.wind).connect(m.engine)
    loop(ctx, this.bank.white, this.windBand)

    // Cabin fans and electronics, only in the cockpit.
    this.cabin = g()
    const cabinLp = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 520, Q: 0.3 })
    cabinLp.connect(this.cabin).connect(m.engine)
    loop(ctx, this.bank.pink, cabinLp)
    const hum = new OscillatorNode(ctx, { type: 'sine', frequency: 120 })
    const humGain = g(0.08)
    hum.connect(humGain).connect(this.cabin)
    hum.start()
  }

  update(t: Float64Array) {
    const ctx = this.m.ctx
    const now = ctx.currentTime
    const mode = view.mode
    const flying = t[I.phase] === Phase.Flying
    const burning = flying && t[I.throttle] > 0 && t[I.stageFuel] > 0
    // Upper stages run one small vacuum engine; the booster is the loud one.
    const size = t[I.stage] === 0 ? 1 : 0.4
    const thrust = burning ? t[I.throttle] * size : 0
    const alt = Math.max(0, t[I.altitude])
    const airAtRocket = Math.exp(-alt / SCALE_HEIGHT)
    const cockpit = mode === 'cockpit'

    const dx = view.cam[0] - t[I.rx]
    const dy = view.cam[1] - t[I.ry]
    const dz = view.cam[2] - t[I.rz]
    const d = cockpit ? 0 : Math.hypot(dx, dy, dz)
    const warp = Math.max(1, t[I.warp])

    this.emission = cockpit ? 1 : airAtRocket ** 0.55
    const ground = 1 + 1.4 * Math.exp(-alt / 150) // pad and trench reflections
    const rising = thrust > this.lastThrust
    this.lastThrust = thrust
    const tau = rising ? 0.35 : 0.12 // spool up slowly, cut off fast
    const e = this.emission
    set(this.rumble.gain, thrust * 0.9 * e * (cockpit ? 1 : ground), now, tau)
    set(this.roar.gain, thrust * (cockpit ? 0.25 : 0.5) * e, now, tau)
    set(this.crack.gain, thrust ** 1.5 * (cockpit ? 0.08 : 0.65) * e, now, tau)
    const venting = t[I.phase] === Phase.Prelaunch || t[I.phase] === Phase.Countdown
    set(this.hiss.gain, venting && !cockpit ? 0.09 : 0, now, 0.4)

    let cutoff: number
    let level: number
    if (cockpit) {
      cutoff = 240
      level = 0.85
    } else if (mode === 'map') {
      cutoff = 2000
      level = 0
    } else {
      cutoff = Math.max(140, 16000 * Math.exp(-d / 2500))
      level = d / SPEED_OF_SOUND > MAX_DELAY - 1 ? 0 : (300 / (300 + d)) ** 0.9
    }
    set(this.air.frequency, cutoff, now, 0.08)
    set(this.dist.gain, level, now, 0.08)

    const delay = Math.min(MAX_DELAY - 1, d / SPEED_OF_SOUND / warp)
    const jump = Math.abs(delay - this.delay.delayTime.value) > 0.75
    if (mode !== this.lastMode || jump) {
      // A camera cut: dip, move the delay line, come back. What you hear after the
      // cut is what the rocket emitted delay seconds ago, which is the real thing.
      this.lastMode = mode
      this.fade.gain.cancelScheduledValues(now)
      this.fade.gain.setTargetAtTime(0, now, 0.015)
      this.delay.delayTime.cancelScheduledValues(now)
      this.delay.delayTime.setValueAtTime(delay, now + 0.08)
      this.fade.gain.setTargetAtTime(1, now + 0.09, 0.06)
      this.holdUntil = now + 0.1
    } else if (now > this.holdUntil) {
      set(this.delay.delayTime, delay, now, 0.12)
    }

    const q = t[I.q]
    const buffet = Math.min(1, q / 35000) ** 0.8
    const onGround = alt < 1500
    let wind = 0
    if (cockpit) wind = flying ? buffet * 0.45 : 0
    else if (mode === 'chase') wind = (flying ? buffet * 0.35 : 0) + (onGround ? 0.025 : 0)
    else if (mode === 'track') wind = 0.03
    set(this.wind.gain, wind, now, 0.2)
    set(this.windBand.frequency, 320 + Math.min(1, t[I.surfaceSpeed] / 900) * 1100, now, 0.3)
    set(this.cabin.gain, cockpit ? 0.035 : 0, now, 0.2)
  }

  // A short burst routed through the same emission path as the engine, so it
  // arrives late and muffled from far away just like the engine does.
  private burst(buffer: AudioBuffer, peak: number, attack: number, decay: number, lowpass: number) {
    const ctx = this.m.ctx
    const now = ctx.currentTime
    const s = new AudioBufferSourceNode(ctx, { buffer })
    const lp = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: lowpass, Q: 0.4 })
    const env = new GainNode(ctx, { gain: 0 })
    s.connect(lp).connect(env).connect(this.src)
    env.gain.setValueAtTime(0, now)
    env.gain.linearRampToValueAtTime(peak * this.emission, now + attack)
    env.gain.setTargetAtTime(0, now + attack, decay / 4)
    s.start(now, Math.random() * (buffer.duration - decay - 0.5))
    s.stop(now + attack + decay + 0.1)
  }

  event(kind: string) {
    const b = this.bank
    switch (kind) {
      case 'ignition':
        this.burst(b.brown, 1.4, 0.01, 0.9, 900)
        break
      case 'stage':
        // Pyro bolts: a sharp crack, then the stages knocking apart.
        this.burst(b.white, 0.9, 0.002, 0.06, 6000)
        this.burst(b.brown, 1.2, 0.01, 0.5, 400)
        break
      case 'crash':
        this.burst(b.brown, 2.2, 0.02, 3.5, 1200)
        this.burst(b.crackle, 1.5, 0.005, 1.6, 5000)
        break
      case 'landed':
        this.burst(b.brown, 0.7, 0.01, 0.4, 300)
        break
    }
  }
}

let sound: RocketSound | null = null
onMixer((m) => {
  sound = new RocketSound(m)
})

export function updateRocketSound(t: Float64Array) {
  if (sound && getMixer()?.ctx.state === 'running') sound.update(t)
}

export function rocketEvent(kind: string) {
  sound?.event(kind)
}

function set(p: AudioParam, v: number, now: number, tau: number) {
  p.setTargetAtTime(Number.isFinite(v) ? v : 0, now, tau)
}
