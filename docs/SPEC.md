# Orbital — Multiplayer Rocket Flight Simulator

Context document for Claude Code. Drop this in the repo root as `CLAUDE.md` or
`docs/SPEC.md` and point Claude Code at it before asking for any code.

---

## 1. What this is

A browser-based rocket flight simulator with real orbital mechanics. A player
builds a launch profile, lifts off from Earth, reaches orbit, and can transfer to
the Moon or Mars. Other players are in the same persistent world, flying their own
vessels from their own launch sites, and can talk to each other by voice from
inside the cockpit.

It is a course project for an astronomy class. The physics is the point. The
simulation must produce numbers that match the analytic equations taught in the
course, and the app must be able to show that side by side.

**Non-negotiable:** no magic numbers for trajectory. Every motion comes out of
integrating real forces. If the rocket reaches orbit, it is because thrust, mass
flow, gravity and drag were integrated correctly, not because a curve was authored.

---

## 2. Build order

Each phase ships something that runs and demos on its own. Do not start a phase
before the one before it is working and tested. If time runs out at phase 2, the
project is still complete and gradeable.

| Phase | Deliverable | Why it stands alone |
| --- | --- | --- |
| 0 | Headless physics core + test suite | Proves the simulation is correct without any graphics |
| 1 | Single player 3D launch to Earth orbit, cockpit HUD | The core experience |
| 2 | Adjustable world parameters (atmosphere, gravity, engine) | The "experiment" the course cares about |
| 3 | Multiplayer shared world, authoritative server | The social hook |
| 4 | Voice comms, cockpit crews, ground control | Presence |
| 5 | Interplanetary: Moon and Mars transfers | The long game |

Phase 0 is not optional and is not a warm-up. It is the thing being graded.

---

## 3. Stack

- **Client:** TypeScript, React, react-three-fiber (Three.js). Vite.
- **Server:** Go. Authoritative physics tick, state broadcast.
- **State transport:** WebSocket, binary frames (not JSON, it gets heavy fast).
- **Voice:** WebRTC. Mesh for cockpit crews up to 6, SFU above that.
- **Persistence:** Postgres for accounts, vessels, saved flights. Redis for live world state.

Rationale: the whole thing runs in a browser with no install, which matters for
submitting it and for getting classmates into the same world during a demo.

---

## 4. Physics core (phase 0)

This is a standalone Go package with no rendering, no networking and no engine
dependency. It must be unit tested against known values.

### 4.1 Integration

Use **RK4** for powered flight and **velocity Verlet** (symplectic) for coasting
orbits. Do not use forward Euler anywhere. Euler bleeds energy and the orbit will
visibly spiral into the planet over a few minutes, which looks like a bug and is one.

Fixed timestep. 50 Hz during powered flight. Larger steps are fine while coasting,
but the step must shrink automatically near periapsis and during any burn.

### 4.2 Forces during atmospheric flight

```
Thrust        F_t = ṁ · v_e              v_e = I_sp · g₀,  g₀ = 9.80665
Gravity       F_g = G·M·m / r²           r measured from the planet CENTRE, not the surface
Drag          F_d = ½ · ρ(h) · v² · C_d · A
Mass          dm/dt = −ṁ   while the engine is lit
```

Atmospheric density uses the exponential (barometric) model:

```
ρ(h) = ρ₀ · exp(−h / H)
```

Earth: `ρ₀ = 1.225 kg·m⁻³`, scale height `H = 8500 m`. Cut the atmosphere off at
140 km where density is negligible.

Note that `dm/dt` is the whole reason the rocket equation falls out of the
simulation instead of being hardcoded. Keep it that way.

### 4.3 Orbital elements

Once the vessel is above the atmosphere, convert the state vector (position,
velocity) to Keplerian elements each tick and display them:

semi-major axis a, eccentricity e, inclination i, longitude of ascending node Ω,
argument of periapsis ω, true anomaly ν.

Derive and show apoapsis, periapsis, and orbital period from these. Period must
satisfy Kepler's third law:

```
P² = (4π² / GM) · a³
```

### 4.4 Patched conics

Do **not** do n-body. Use patched conics: exactly one gravitating body acts on the
vessel at a time, the one whose sphere of influence the vessel is inside.

```
r_SOI = a_body · (m_body / M_parent)^(2/5)
```

When the vessel crosses a SOI boundary, re-express its state vector relative to the
new primary and keep going. This is what KSP does. It is stable, it is fast, and it
is analytically tractable, which matters because the course teaches two-body
problems.

### 4.5 Constants

```
G        = 6.674e-11 m³·kg⁻¹·s⁻²
g₀       = 9.80665 m·s⁻²
AU       = 1.496e11 m

Sun      M = 1.989e30 kg    μ = 1.327e20
Earth    M = 5.972e24 kg    R = 6.371e6 m    μ = 3.986e14
         sidereal day 86164 s,  SOI 9.25e8 m,  ρ₀ 1.225,  H 8500 m
Moon     M = 7.342e22 kg    R = 1.737e6 m    a = 3.844e8 m   SOI 6.62e7 m   no atmosphere
Mars     M = 6.417e23 kg    R = 3.390e6 m    a = 2.279e11 m  μ = 4.283e13   SOI 5.77e8 m
         ρ₀ 0.020 kg·m⁻³,  H 11100 m
```

### 4.6 Test suite — these must pass before any 3D work starts

| Test | Expected |
| --- | --- |
| Circular LEO velocity at 200 km | `√(μ/r)` ≈ 7784 m·s⁻¹ |
| Earth escape velocity at surface | `√(2μ/R)` ≈ 11 186 m·s⁻¹ |
| Simulated Δv in vacuum, no gravity | matches `Δv = v_e·ln(m₀/m_f)` to < 0.5 % |
| Circular orbit held for 100 orbits | semi-major axis drift < 0.1 % |
| Kepler check | simulated period matches `P² = 4π²a³/μ` to < 0.1 % |
| Hohmann Earth→Mars | Δv₁ ≈ 2.94 km·s⁻¹, Δv₂ ≈ 2.65 km·s⁻¹, transfer 259 days |

That last row is the headline demo. The app computes the transfer analytically,
then flies it, and the two agree.

### 4.7 Hohmann transfer

```
Δv₁ = √(μ/r₁) · ( √(2r₂/(r₁+r₂)) − 1 )
Δv₂ = √(μ/r₂) · ( 1 − √(2r₁/(r₁+r₂)) )
t   = π · √( (r₁+r₂)³ / (8μ) )
```

Also compute the **phase angle** at departure, or the player will arrive at an
empty orbit:

```
φ = π − ω_target · t
```

The UI must show a transfer window countdown. This is the single feature that makes
interplanetary travel feel like a real mission instead of pointing and burning.

---

## 5. Three problems that will break this if they are not handled up front

### 5.1 Time scale

A launch takes 8 minutes. An Earth→Mars transfer takes 259 days. The sim needs time
warp up to about 100 000×.

**Time warp plus multiplayer is the reason KSP multiplayer never worked.** If one
player warps and another does not, they are living in different nows and cannot
interact.

Chosen solution: warp is a property of a **flight session**, not a player. Players
sharing a session vote to warp and warp together. Players in different sessions run
on independent clocks and simply cannot see each other until their clocks are
reconciled at a sync point. Build the clock as an explicit object from day one —
retrofitting this is a rewrite.

### 5.2 Floating point precision

1 AU is 1.5e11 m. float32 carries about 7 significant digits, so at Mars distance a
float32 position is quantised to roughly 10 km. The rocket is 10 m long. Everything
will jitter violently.

- Server stores all positions as **float64**.
- Client renders with a **floating origin**: the world is translated every frame so
  the active camera sits near (0,0,0), and only nearby objects are drawn in real units.
- Distant bodies are drawn in a separate scaled-down pass.

### 5.3 Depth range

Rendering a 10 m rocket and a 6371 km planet and a star field in one pass destroys
the depth buffer. Use either a logarithmic depth buffer or, better, **two camera
frustums** (near: 0.1 m – 10 km, far: 10 km – 1e13 m) rendered separately and
composited.

---

## 6. Multiplayer

- Server is **authoritative** for all physics. Clients never own trajectory truth.
- Client-side prediction with server reconciliation for responsiveness.
- Each vessel has exactly one pilot client; passengers get read-only state.
- **Interest management:** a client only receives updates for vessels within its
  current SOI or within some radius. Without this, bandwidth scales with the square
  of the player count and dies at about 20 players.
- Tick rate 20 Hz on the wire, 50 Hz internally. Interpolate on the client.
- Send deltas, quantised. Full state snapshots once a second as a keyframe.

---

## 7. Voice and comms

Lean on WebRTC properly, this is the part that sells "feels real".

- **Cockpit channel:** everyone in the same vessel, always open, mesh topology.
- **Radio channel:** vessel ↔ ground control, push to talk.
- **Proximity:** vessels within a few km of each other can open a channel.
- **Light delay (optional toggle):** one-way delay = distance / c. Earth to Mars runs
  3 to 22 minutes. Make it a server setting. It is the single most authentic detail
  available and it costs almost nothing to implement, but it is miserable as a
  default, so default it off and let a mission enable it.

---

## 8. Adjustable world parameters (phase 2)

Expose these in a panel and let the player change them before launch. This is the
part that makes it a teaching tool rather than a game.

| Parameter | Default | Range |
| --- | --- | --- |
| Surface gravity | 9.81 m·s⁻² | 0 – 30 |
| Atmospheric density ρ₀ | 1.225 kg·m⁻³ | 0 – 10 |
| Scale height H | 8500 m | 1000 – 30000 |
| Specific impulse | 300 s (sea level) | 100 – 450 |
| Drag coefficient | 0.3 | 0.05 – 2.0 |
| Planet radius | 6371 km | 1000 – 20000 km |

Alongside, show live: current Δv remaining, Δv spent, TWR, dynamic pressure,
apoapsis, periapsis, orbital velocity.

A great demo: set ρ₀ to 0 and show the ascent gets cheaper by roughly the drag loss,
then crank gravity and watch the required Δv blow past what the tanks hold.

---

## 9. Cockpit and camera

- Third person chase, orbital map, and first person cockpit.
- Cockpit: an actual 3D interior with readable instruments driven by real state.
  Altitude, velocity, attitude ball, fuel, throttle, T− countdown, stage indicator.
- Launch countdown with audio callouts.
- Stage separation is visible, spent stages persist as debris with their own physics
  for a while.

Do not model a thousand switches. Six working instruments that read true values feel
far more real than a hundred decorative ones.

---

## 10. Explicitly out of scope

Cut these, say so out loud, and do not let them creep in:

- Re-entry heating and ablation
- Procedural planet terrain with LOD quadtrees
- In-game rocket construction (ship 3–4 fixed vessel presets instead)
- Docking and rendezvous
- Life support, crew needs
- N-body perturbations, Lagrange points
- Aerodynamic lift, angle of attack

---

## 11. Repo layout

```
/sim          Go. Pure physics. No I/O, no networking. Heavily tested.
/server       Go. World state, tick loop, websocket, rooms, interest management.
/signal       Go. WebRTC signalling only.
/web          TypeScript. react-three-fiber client.
  /scene      Rendering, floating origin, dual frustum
  /cockpit    Instruments, HUD
  /net        Prediction, reconciliation, interpolation
  /voice      WebRTC
/docs         This file, physics notes, validation plots
```

Keep `/sim` importable and runnable on its own with no server. The validation suite
runs against it in CI.

---

## 12. How to work with this document

When asking for code, name the phase and the package. Do not ask for the whole app.
Good first request:

> Implement `/sim` phase 0: bodies, state vectors, RK4 and Verlet integrators,
> exponential atmosphere, thrust with mass flow, and the six validation tests in
> section 4.6. No rendering, no networking.

Get those tests green before anything is drawn on screen.
