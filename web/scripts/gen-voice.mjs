// Generates the launch control callouts in web/public/voice with Kokoro TTS.
// It runs once on a dev machine; the browser only ever loads the small mp3s.
//
//   mkdir some-temp-dir && cd some-temp-dir
//   npm init -y && npm install kokoro-js
//   node <repo>/web/scripts/gen-voice.mjs <repo>/web/public/voice
//
// Needs ffmpeg on PATH. Delete the temp dir afterwards; it holds the model.
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const VOICE = 'af_heart'

// Keep ids in sync with web/src/audio/voice.ts.
export const LINES = {
  t10: 'T minus ten.',
  n9: 'Nine.',
  n8: 'Eight.',
  n7: 'Seven.',
  n6: 'Six.',
  n5: 'Five.',
  n4: 'Four.',
  n3: 'Three.',
  n2: 'Two.',
  n1: 'One.',
  ignition: 'Ignition.',
  liftoff: 'And liftoff.',
  maxq: 'Vehicle is passing through max Q.',
  meco: 'Main engine cutoff.',
  burnout: 'Motor burnout.',
  stage: 'Stage separation confirmed.',
  circularize: 'Starting the circularization burn.',
  orbit: 'Orbit insertion confirmed.',
  crash: 'We have lost the vehicle.',
  landed: 'Touchdown. The vehicle is down.',
  manual: 'Autopilot off. You have manual control.',
  joined: 'A new pilot has joined the range.',
}

const out = resolve(process.argv[2] ?? '')
if (!process.argv[2]) {
  console.error('usage: node gen-voice.mjs <output dir>')
  process.exit(1)
}
mkdirSync(out, { recursive: true })

// Resolve kokoro-js from the directory this is run in, not from the repo.
const require = createRequire(join(process.cwd(), 'noop.js'))
const { KokoroTTS } = await import(pathToFileURL(require.resolve('kokoro-js')).href)
const tts = await KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX', { dtype: 'fp32', device: 'cpu' })

for (const [id, text] of Object.entries(LINES)) {
  const wav = join(process.cwd(), `${id}.wav`)
  const audio = await tts.generate(text, { voice: VOICE, speed: 1 })
  await audio.save(wav)
  // Trim the silence at both ends, level every line the same, mono 64 kbps mp3.
  execFileSync('ffmpeg', [
    '-y', '-loglevel', 'error', '-i', wav,
    '-af', 'silenceremove=start_periods=1:start_threshold=-50dB,areverse,silenceremove=start_periods=1:start_threshold=-50dB,areverse,loudnorm=I=-16:TP=-1.5:LRA=7',
    '-ar', '24000', '-ac', '1', '-b:a', '64k', join(out, `${id}.mp3`),
  ])
  rmSync(wav)
  console.log(`${id}: ${text}`)
}
