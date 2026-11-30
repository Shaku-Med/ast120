export interface OrbitalSim {
  presets(): string
  reset(preset: number): void
  launch(): void
  stage(): void
  mode(mode: number): void
  throttle(value: number): void
  warp(level: number): number
  target(body: number): boolean
  step(realDt: number, pitch: number, yaw: number, throttle: number): void
  telemetry(out: Uint8Array): number
  orbit(out: Uint8Array): number
  events(): string
  validate(): string
  world(): string
  worldDefaults(): string
  setWorld(json: string): string
  report(): string
  calc(kind: string, inputs: string): string
}

interface GoRuntime {
  importObject: WebAssembly.Imports
  run(instance: WebAssembly.Instance): Promise<void>
}

declare global {
  interface Window {
    Go?: new () => GoRuntime
    orbitalSim?: OrbitalSim
  }
}

let pending: Promise<OrbitalSim> | null = null

// Loads the Go physics core compiled to WebAssembly, once per page. Go's main
// registers window.orbitalSim synchronously before it blocks.
export function loadSim(): Promise<OrbitalSim> {
  pending ??= start()
  return pending
}

async function start(): Promise<OrbitalSim> {
  if (!window.Go) throw new Error('wasm_exec.js did not load')
  const go = new window.Go()
  const { instance } = await WebAssembly.instantiateStreaming(fetch('/sim.wasm'), go.importObject)
  void go.run(instance)
  if (!window.orbitalSim) throw new Error('physics core did not register')
  return window.orbitalSim
}
