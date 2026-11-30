# AST120 Orbital

Browser rocket flight simulator with real orbital mechanics. Full spec in
[docs/SPEC.md](docs/SPEC.md).

## Status

| Phase | State |
| --- | --- |
| 0 Physics core and validation suite | Done, all checks pass |
| 1 Single player 3D launch to orbit, cockpit HUD | Done |
| 2 Adjustable world parameters | Done: World lab, flight results with drag and gravity losses, calculators (solo) |
| 3 Multiplayer shared world, authoritative server | Working, simplified netcode (see below) |
| 4 Voice comms, cockpit crews, ground control | Shared cockpits for up to 4 crew and room voice chat; no ground control or proximity channels |
| 5 Moon and Mars transfers | Moon done: patched conics, window countdown, transfer autopilot, room vote. Mars not started |

## World lab and calculators

**World lab** (top bar) is the spec section 8 experiment. Change surface
gravity, sea level air density, scale height, engine Isp, drag coefficient or
planet radius, or pick a preset (No air, Thick air, Heavy world, Mars like,
Better engines). Apply puts the rocket back on the pad in that world. Gravity
and radius set μ = g·R², Isp scales every stage by Isp / 300, and the sky and
clouds thin out with the air. Every value is range checked in Go
(`sim/world.go`).

Once you launch, the **Results** panel shows the Δv in the tanks, Δv spent, and
how much went to drag and to gravity, integrated step by step. Try Real Earth
and No air with the Ascent autopilot: the vacuum flight has zero drag loss and
reaches orbit for less Δv.

**Calculators** take your own numbers for the rocket equation, circular and
escape speed, an elliptical orbit, a Hohmann transfer (with Earth to Mars,
LEO to GEO and LEO to Moon presets) and drag. They call `sim.Calc` through the
WebAssembly build, so the answers use the same constants the simulator flies on.

A multiplayer room always flies real Earth; the lab is for solo flights.

The interface is built with HeroUI v3 on Tailwind CSS v4, themed to the zinc
palette in `web/src/styles.css`.

## Run it

Needs Go 1.22+ and Node 20+.

```
cd web
npm install
npm run dev
```

Open http://127.0.0.1:5173. `npm run dev` compiles `/sim` to WebAssembly first,
so the browser runs exactly the Go physics the tests validate. There is no
TypeScript copy of the physics.

Headless checks:

```
cd sim
go test ./...
go run ./cmd/validate
cd ../server
go test ./...
```

## Multiplayer

The server in `/server` runs the same Go physics for everyone and streams it to
the browsers. It needs to know which page origins may connect, and refuses to
start without that list.

Development, two terminals:

```
cd server
ORBITAL_ORIGINS=http://127.0.0.1:5173,http://localhost:5173 go run .
```

```
cd web
npm run dev
```

Vite proxies `/ws` to the server, so open http://127.0.0.1:5173 in two windows
and join the same room with different callsigns. Multiplayer is the default: the
first visit asks for a callsign, later visits rejoin the last room, and if the
server cannot be reached the page says so and flies solo.

### Phones and other computers on your Wi-Fi

On Windows, one command builds everything and serves it to the local network:

```
powershell -ExecutionPolicy Bypass -File scripts\lan.ps1
```

It finds this machine's Wi-Fi (or Ethernet) address and opens the game there
only while it runs:

- The server listens on that one address, not on VPNs, hotspots or other
  adapters, and allows only that origin.
- It adds one Windows Firewall rule (Windows asks for admin): TCP on port 8090,
  only for `orbital-server.exe`, only from your local subnet, only on networks
  marked **Private**. It replaces any broader rules the old "allow access" prompt
  made for that exe, and removes its own rule when you stop with Ctrl+C (admin
  again). If the window is closed instead, the next run replaces the rule.
- It refuses to start if Windows marks the network Public. On your own home
  Wi-Fi, set it to Private in Settings > Network & internet > Wi-Fi; never do
  that on café or campus Wi-Fi.
- The static server never lists folders, and serves only `web/dist`.

Open the address it prints (for example `https://192.168.1.20:8090`) on the PC
and on phones; `localhost` is not served in this mode.

The script serves HTTPS (`-tls`), because phones only share their motion sensors
with secure pages. The certificate is made in memory each time the server starts
and covers the addresses in `ORBITAL_ORIGINS`, so every device shows a warning
once per run: choose to continue to the site. Without `-tls` plain HTTP works,
just without motion look. Elsewhere, do the same by hand:

```
cd web && npm run build
cd ../server
ORBITAL_ADDR=<lan-ip>:8090 ORBITAL_ORIGINS=https://<lan-ip>:8090 go run . -static ../web/dist -tls
```

**On a phone** the layout folds into a compact top strip and a bottom band;
**Data** in the top strip opens the flight, orbit and transfer panels. Use
the browser's **Add to Home Screen** (Safari share sheet, or the Chrome menu) and
Orbital opens full screen like an app. In the cockpit, tap **Look with phone**
and move the phone to look around the cabin; **Re-centre** makes the way you are
holding it count as straight ahead. iPhones ask for permission on that tap.

Go through the built server rather than the Vite dev proxy for this: behind the
proxy every player looks like 127.0.0.1 and the per address cap of 12 sockets
applies to all of them together. See `.env.example` for the variables.

### Hosting on Render (free)

`Dockerfile` builds one small image (server plus built client, no shell, not
root) and `render.yaml` describes a free Render web service for it. Render
serves it over HTTPS, so phone motion look works without certificate warnings.

1. Push this repository to GitHub (private is fine).
2. In the Render dashboard choose **New > Blueprint**, connect the repository and
   apply `render.yaml`.
3. When it asks for `ORBITAL_ORIGINS`, enter the address the service will have,
   `https://<service name>.onrender.com`. If Render gives the service a
   different address, change the variable to match under **Environment**; the
   server will not start without it, and refuses pages from any other origin.

`ORBITAL_TRUST_PROXY=1` (set by the Blueprint) makes the per address limits
count the address Render's proxy appends to `X-Forwarded-For`, instead of the
proxy's own address. Only use it behind a proxy that adds that header; never
with `-tls` or on the LAN, where a player could write the header themselves.

Free tier limits: the service sleeps after 15 minutes without traffic and
takes about a minute to wake, Render may restart it at any time, and rooms
live in memory, so a restart or sleep ends every flight in progress.

To try the image locally:

```
docker build -t orbital .
docker run -p 10000:10000 -e ORBITAL_ORIGINS=http://localhost:10000 orbital
```

### Crews

Every player rolls out their own rocket on their own pad. While both rockets are
still on the pad you can **Take a seat** in someone else's (Room panel, or the
Room button on a phone). A capsule holds 4. The first person aboard commands it:
only their stick, staging and autopilot reach the flight, and everyone aboard
sees the same telemetry and the same cabin, each from their own seat with the
others suited up beside them. Once the countdown starts nobody gets in or out.
If the commander leaves, the next person aboard takes command.

Each new crew member walks out of the tower elevator, along the crew access arm
and through the hatch, and the chase camera eases in on the arm while they do.

How a room works:

- Nothing is streamed as video. Every browser runs its own copy of the scene and
  draws it from a few hundred bytes of state per snapshot.
- One clock per room. Warp runs at the lowest level anyone asked for, and drops
  to 4x while anyone is burning or in the atmosphere (spec section 5.1).
- Each rocket launches from its own pad in one launch complex, 2.2 km apart and
  alternately east and west, so a full room can see each other's rockets.
- The server ticks physics at 50 Hz and sends snapshots at 20 Hz. Your own
  telemetry and predicted orbit come only to you; everyone else gets position,
  velocity and attitude for drawing the other rockets.
- Clients send held keys and commands, never positions. The server owns the
  trajectory.

Limits and checks on the server: an origin allow list; at most 12 sockets and
one new connection every 3 seconds (burst 12) per address, so a classroom
behind one school address still fits a full room; 60 messages a second
per socket (burst 120); client messages capped at 64 bytes, except voice call setup at 6 KB and 8 a second (burst 20); callsign and room
names checked against strict patterns on both sides; 8 pilots a room and 32
rooms; a hello within 15 seconds; clients that cannot keep up are dropped instead
of slowing the room. No addresses or internal ids reach other players.

What is simplified compared with spec section 6:

- The client dead-reckons between snapshots (position plus velocity times
  elapsed time) instead of full prediction with reconciliation. At 20 Hz with
  50 ms of input lag it feels fine for a rocket. Above 4x warp it just shows the
  latest snapshot.
- Snapshots are full float64 state every time, not quantised deltas with
  keyframes. With a full room that is about 1.1 KB per snapshot plus a 6 KB
  orbit path twice a second, roughly 35 KB/s down per pilot.
- Interest management is a no-op for now because every vessel is in Earth's
  SOI. The filter goes in `server/room.go` once vessels can leave it.
- The per-address limit uses the socket address. Behind a reverse proxy every
  player would look like one address, so serve directly with `-static` as above.
- WebSocket framing is written by hand on the standard library (`server/ws.go`)
  instead of adding a dependency. It speaks only what this game needs: masked
  binary frames, no fragmentation, no extensions.

### Voice chat

**Join voice** in the Room panel to talk to the other pilots in the room. Your
mic is open while **Mic on** is lit; mute it and hold **V** (or the Hold to talk
button) to talk like a push to talk radio. **Radio filter** band limits voices
to 320 to 3200 Hz like a headset; turn it off for full range. A dot before each
name fills in while that pilot is talking.

It is a WebRTC mesh (spec section 7). The server only relays the offers,
answers and ICE candidates over the game socket, and only between two pilots
who have both joined voice; the audio goes straight between browsers. The lower
slot always places the call. Every relayed message is size checked on the server
and parsed against a strict shape in the browser before it reaches WebRTC.

Things to know:

- The microphone needs a secure page: https (Render, or `-tls` on the LAN) or
  localhost.
- People in voice can see each other's network address, because that is how
  peer to peer audio works. The panel says so before you join.
- There is a free public STUN server but no TURN relay (that is a paid service),
  so a strict school or office network can block the audio even when the game
  itself works. The room panel still shows who is in voice.
- Not done from spec section 7: ground control radio, proximity channels and
  light delay.

## Sound

All sound is made in the browser with Web Audio from procedural noise, so
nothing large is downloaded: engine roar and crackle that is delayed by the
distance to the camera (you hear liftoff late from the press site), wind from
dynamic pressure, pad venting, staging pyros, and a cabin mix in the cockpit
where the engine comes through the structure.

Voice callouts are short clips in `web/public/voice`, generated offline with the
open Kokoro 82M model (voice `af_heart`) and played through a radio filter. They
are not generated at runtime. To change a line, edit `web/scripts/gen-voice.mjs`
and follow the steps at the top of that file; it installs `kokoro-js` in a
scratch folder, so the project gains no dependency. Sound starts on your first
click or key press, as browsers require. **Sound** in the top bar mutes it.

## Flying

Pick a vessel, choose **Ascent** (or press 2), then **Launch** (Space). The
autopilot flies a gravity turn to a 200 km orbit. It only sets attitude and
throttle; the trajectory comes from integrating thrust, gravity and drag. Press
1 to fly by hand.

| Key | Action |
| --- | --- |
| Space | Launch, then stage |
| W / S, A / D | Pitch toward horizon / vertical, heading |
| R / F, Z / X | Throttle up / down, full / cut |
| 1 to 5 | Manual, Ascent, Prograde, Retrograde, Transfer |
| , / . | Time warp (capped at 4x while burning or in atmosphere) |
| C | Chase, track, map, cockpit camera |
| H | Key help |

### Vehicles and staging

Four presets: Heron (a single stage sounding rocket), Kestrel (two stages),
Condor (three), and Harrier Heavy, a core with two strap-on side boosters. The
boosters and the core light together and burn from separate tanks; the boosters
drain first and drop away on their own, in any mode, then the core and upper
stage carry on. Thrust is the sum of the lit engines and Isp is their
flow-weighted mean, so the rocket equation still falls out of the integration
(`TestSideBoostersBurnWithCore` checks the flown Δv against the analytic one).

In a serial stack the upper stage does not light the moment the one below drops.
Separation pushes the two apart at 2 m/s (momentum is conserved, so the
heavier upper stage barely moves), then there is a 3 second coast before
ignition, like a real rocket, so the spent stage visibly falls away first. The
throttle readout shows 0 until the engine lights.

Spent stages and boosters become debris with their own physics and drift apart
from the vehicle. Each preset's models are built once and only shown or hidden
at staging, so separation does not hitch.

Hit the ground too fast and the flight ends in an explosion: fireball, flash,
burning wreckage and a smoke cloud. **Revert** puts you back on the pad.

Earth turns at its real sidereal rate (one turn in 86 164 s), which is where the
465 m/s you start with on the pad comes from. At 1x that is a quarter of a
degree a minute; warp in the map view to watch it turn under the orbit.

### Going to the Moon

Pick the Moon as your destination: the **Transfer** panel solo, or a vote in the
Room panel online, where the room only gets a destination once everyone in it
has voted for the same place. From a circular orbit the panel shows the Hohmann
burn (spec 4.7): Δv, transfer time, the phase angle now and the one needed, and
a countdown to the window. It repeats every orbit, about every 90 minutes.

Press 5 (Transfer) in orbit and the autopilot waits for the window, burns
prograde, coasts across the Moon's sphere of influence and burns retrograde at
periselene into a roughly 100 km lunar orbit. Time warp ramps down on its own
before each burn. The Condor reaches lunar orbit with about 1 km/s to spare; the
Kestrel cannot make the departure burn.

The Moon flies its real semi-major axis and eccentricity, in Earth's equatorial
plane (this Earth has no axial tilt and every pad is on the equator). Only one
body pulls at a time; crossing a sphere of influence re-expresses the state
relative to the new primary (spec 4.4).

While coasting under high time warp (engine off, above 4x), the vessel holds
its attitude fixed in space instead of turning with the local horizon, so a
parked orbit does not spin. The chase camera also turns its frame slowly at high
warp, and reaching lunar orbit drops the warp back to 1x.

**Physics checks** in the top bar runs the full validation suite inside the
browser and shows analytic and simulated values side by side.

## Layout

```
sim/            Go physics, no I/O
  body.go         bodies, constants, atmosphere, SOI, ephemerides
  craft.go        forces: thrust with mass flow, gravity, drag on co-rotating air
  integrate.go    RK4 at 50 Hz for burns and atmosphere, adaptive Verlet for coasting
  elements.go     state vector to Keplerian elements and back
  transfer.go     Hohmann, phase angle, window planner, patched conic encounter prediction
  lunar.go        transfer autopilot: window, departure burn, capture
  vessel.go       stages and the fixed vessel presets
  flight.go       flight session: countdown, staging, debris, ascent autopilot
  telemetry.go    per frame snapshot for the HUD and renderer
  validate.go     spec 4.6 checks, shared by tests, CLI and browser
  validate_lunar.go  Moon checks and a flown trans-lunar injection
  cmd/validate    prints the checks table
  cmd/wasm        exposes the sim to the browser
  session.go      shared clock and warp vote for multiplayer rooms
  pack.go         telemetry layout shared by wasm and the server
server/         Go multiplayer server: websocket, rooms, limits
web/            Vite, React, react-three-fiber
  src/sim         wasm loader, telemetry layout, client
  src/scene       floating origin, dual frustum render, planet, rocket, map
  src/cockpit     HUD, 3D cockpit instruments, checks panel, lobby
  src/net         wire protocol and the networked client
```

## Rendering notes

- **Floating origin.** The camera is always at the render origin. Positions are
  differenced in float64 before they reach the GPU as float32.
- **Two frustums.** The far pass (10 km to 1e13 m) draws the planet, sky, Moon and
  map overlay; depth is cleared; the near pass (0.1 m to 10 km) draws the rocket,
  pad, cockpit and nearby ground.
- **Planet.** One spherical cap mesh is re-centred under the camera each frame.
  Its vertices sit exactly on the sphere and are dense near the centre, so the
  ground under the rocket is precise to millimetres. No terrain, which is out of
  scope per the spec.

## Notes

- The spec lists 7784 m/s for a 200 km circular orbit, which assumes the 6378 km
  equatorial radius. With the spec's own R = 6371 km the formula gives 7788 m/s,
  and so does the sim.
- Time adaptive Verlet is not strictly symplectic. The 100 orbit test runs at
  constant step on a circular orbit; the e ≈ 0.73 Kepler test covers variable steps.
- SOI transitions are checked at step boundaries, so a crossing can overshoot by
  one coast step.
- Earth's orbital phase at t = 0 is chosen so the pad sees morning sun. It is an
  epoch choice, not physics.
- Production builds ship a strict Content Security Policy.
