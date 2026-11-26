// Mirrors the telemetry layout in sim/pack.go. Keep the two in sync.
export const LAYOUT_VERSION = 5
export const BASE_FIELDS = 65
export const DEBRIS_FIELDS = 7
export const MAX_DEBRIS = 8
export const TELEMETRY_LEN = BASE_FIELDS + MAX_DEBRIS * DEBRIS_FIELDS
export const ORBIT_POINTS = 256

export const I = {
  version: 0, time: 1, met: 2, countdown: 3, warp: 4, warpLevel: 5,
  phase: 6, mode: 7, ascentDone: 8,
  rx: 9, ry: 10, rz: 11, vx: 12, vy: 13, vz: 14, dx: 15, dy: 16, dz: 17,
  mass: 18, throttle: 19, pitch: 20, heading: 21,
  stage: 22, stages: 23, stageFuel: 24, stackLength: 25,
  altitude: 26, surfaceSpeed: 27, orbitalSpeed: 28, verticalSpeed: 29,
  apoapsis: 30, periapsis: 31, sma: 32, ecc: 33, inc: 34, period: 35, timeToApo: 36,
  q: 37, twr: 38, dv: 39, dvSpent: 40,
  bodyRotation: 41, bodyRadius: 42,
  sunX: 43, sunY: 44, sunZ: 45, moonX: 46, moonY: 47, moonZ: 48,
  debrisCount: 49, padLon: 50,
  // The current primary (sim body id), its world position and radius. Positions
  // above are world frame, centred on Earth; altitude and the orbit are relative
  // to the primary.
  primary: 51, primaryX: 52, primaryY: 53, primaryZ: 54, primaryRadius: 55,
  // Transfer planner (spec 4.7). NaN when there is no window from the current orbit.
  target: 56, window: 57, transferDv: 58, transferTime: 59, phaseAngle: 60, phaseWant: 61,
  transferPhase: 62, arrivalIn: 63, burnTime: 64,
} as const

export const Body = { Sun: 0, Earth: 1, Moon: 2, Mars: 3 } as const
export const BODY_NAMES = ['Sun', 'Earth', 'Moon', 'Mars']
export const TransferPhase = { Off: 0, Waiting: 1, Burning: 2, Coasting: 3, Capture: 4, Done: 5 } as const

export const Phase = { Prelaunch: 0, Countdown: 1, Flying: 2, Ended: 3 } as const
export const Mode = { Manual: 0, Ascent: 1, Prograde: 2, Retrograde: 3, Transfer: 4 } as const
export const WARP_LEVELS = [1, 2, 4, 10, 50, 100, 1000, 10000, 100000]
