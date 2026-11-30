package sim

import (
	"fmt"
	"math"
)

type Phase int

const (
	Prelaunch Phase = iota
	Countdown
	Flying
	Ended // touched down or crashed after liftoff
)

type Mode int

const (
	Manual Mode = iota
	AscentAuto
	Prograde
	Retrograde
	TransferAuto // wait for the window, burn, coast, capture at the target
	modeCount
)

type ascentPhase int

const (
	ascentClimb ascentPhase = iota
	ascentCoast
	ascentCircularize
	ascentDone
)

var WarpLevels = []float64{1, 2, 4, 10, 50, 100, 1000, 10000, 100000}

const (
	PhysicsWarpLimit = 4.0  // highest warp allowed while burning or inside the atmosphere
	CountdownLength  = 10.0 // s
	SlewRate         = 12 * math.Pi / 180
	ManualAttRate    = 25 * math.Pi / 180 // command rate per second of held key, real time
	ManualThrRate    = 0.6
	MaxDebris        = 8
	DebrisLifetime   = 1800.0 // s
	CrashSpeed       = 12.0   // m/s, touchdowns faster than this destroy the vessel
	StageCoast       = 3.0    // s between dropping a stage and lighting the next, as on real vehicles
	SepPush          = 2.0    // m/s the separation springs push the stages apart
	maxRealStep      = 0.25
)

type Event struct {
	Time float64 `json:"t"`
	Kind string  `json:"kind"`
	Text string  `json:"text"`
}

type Debris struct {
	Body  *Body
	Stage int
	State State
	Craft Craft
	Axis  Vec3 // thrust axis at separation, for rendering
	Age   float64
	Down  bool
}

// Flight is one vessel's flight session: its clock, its vessel, its controls.
type Flight struct {
	Clock  *Clock
	Home   *Body // the body the pad is on
	Body   *Body // the current primary; changes at sphere of influence boundaries
	Target *Body // transfer destination, nil for none
	Vessel *Vessel
	State  State
	Phase  Phase
	Mode   Mode

	Throttle             float64
	Pitch, Heading       float64 // rad; pitch from local vertical, heading clockwise from north
	PitchCmd, HeadingCmd float64
	TargetAltitude       float64
	PadLongitude         float64 // rad east of the prime meridian, on the equator

	Debris []Debris

	countdown   float64
	launchTime  float64
	warpLevel   int
	dvAtLaunch  float64
	lifted      bool
	ascent      ascentPhase
	impactSpeed float64
	endedAt     Vec3 // planet-fixed rest position once Ended
	peakQ       float64
	maxAltitude float64
	dragLoss    float64
	gravityLoss float64
	maxQPassed  bool
	events      []Event

	stepTime   float64 // sim time at the start of the integrator step being guided
	relight    float64 // sim time the next stage lights, while relighting
	relighting bool
	transfer   transferState
}

func NewFlight(body *Body, p Preset) *Flight {
	return NewFlightOn(NewClock(0), body, p, 0)
}

// NewFlightOn puts a flight on an existing clock, so several vessels can share
// one session's time, each from its own pad.
func NewFlightOn(clock *Clock, body *Body, p Preset, padLongitude float64) *Flight {
	f := &Flight{
		Clock: clock, Home: body, Body: body, Vessel: NewVessel(p),
		Heading: math.Pi / 2, HeadingCmd: math.Pi / 2,
		TargetAltitude: 200e3,
		PadLongitude:   wrap2pi(padLongitude),
		transfer:       transferState{burnStart: math.Inf(1)},
	}
	f.State = f.restState(f.pad(), clock.Now())
	return f
}

// pad is the launch site in the planet fixed frame.
func (f *Flight) pad() Vec3 {
	s, c := math.Sincos(f.PadLongitude)
	return Vec3{f.Home.Radius * c, f.Home.Radius * s, 0}
}

func rotZ(v Vec3, a float64) Vec3 {
	s, c := math.Sincos(a)
	return Vec3{v.X*c - v.Y*s, v.X*s + v.Y*c, v.Z}
}

// restState is a vessel sitting still on the ground of its current primary, at
// body-fixed position pf.
func (f *Flight) restState(pf Vec3, t float64) State {
	r := rotZ(pf, f.Body.RotationRate*t)
	return State{R: r, V: f.Body.SurfaceVelocity(r), M: f.Vessel.Mass()}
}

func (f *Flight) emit(kind, text string) {
	f.events = append(f.events, Event{Time: f.Clock.Now(), Kind: kind, Text: text})
	if len(f.events) > 64 {
		f.events = f.events[len(f.events)-64:]
	}
}

// DrainEvents returns events since the last call.
func (f *Flight) DrainEvents() []Event {
	e := f.events
	f.events = nil
	return e
}

func (f *Flight) Launch() {
	if f.Phase != Prelaunch {
		return
	}
	f.Phase = Countdown
	f.countdown = CountdownLength
	f.SetWarpLevel(0)
	f.emit("countdown", "Countdown started")
}

func (f *Flight) Stage() {
	if f.Phase != Flying {
		return
	}
	axis := f.direction()
	st, m, ok := f.Vessel.Separate()
	if !ok {
		return
	}
	r := st.Diameter / 2
	if st.Parallel {
		f.dropBoosters(st, m, axis)
	} else {
		f.addDebris(Debris{
			Body:  f.Body,
			Stage: f.Vessel.Active - 1,
			State: State{R: f.State.R, V: f.State.V.Sub(axis.Scale(SepPush)), M: m},
			Craft: Craft{DryMass: m, Cd: st.Cd, Area: math.Pi * r * r},
			Axis:  axis,
		})
		// The state position is the base of the stack, which is now the top of the dropped stage.
		f.State.R = f.State.R.Add(axis.Scale(st.Length))
		f.State.V = f.State.V.Add(axis.Scale(SepPush * m / f.Vessel.Mass()))
		f.relight, f.relighting = f.stepTime+StageCoast, true
	}
	f.State.M = f.Vessel.Mass()
	f.emit("stage", st.Name+" separation")
}

// SideAxis is the direction side boosters sit in, perpendicular to the thrust
// axis and as close to east as possible. The renderer uses the same rule to roll
// the model, so a dropped booster starts exactly where it was drawn.
func SideAxis(axis Vec3) Vec3 {
	s := Vec3{0, 0, 1}.Cross(axis)
	if s.Norm() < 1e-9 {
		s = Vec3{1, 0, 0}.Cross(axis)
	}
	return s.Unit()
}

// BoosterOffset is where booster k of n sits relative to the core's axis, for a
// core of radius rc and boosters of radius rb.
func BoosterOffset(axis Vec3, k, n int, rc, rb float64) Vec3 {
	a := 2 * math.Pi * float64(k) / float64(max(n, 1))
	side := SideAxis(axis)
	s, c := math.Sincos(a)
	return side.Scale(c).Add(side.Cross(axis).Scale(s)).Scale(rc + rb + 0.1)
}

// dropBoosters releases each side booster as its own piece of debris. Separation
// thrusters push them out sideways at a couple of metres per second, and they
// lose a little speed against the core, which keeps accelerating.
func (f *Flight) dropBoosters(st Stage, m float64, axis Vec3) {
	n := max(st.Count, 1)
	core := f.Vessel.ActiveStage()
	r := st.Diameter / 2
	each := m / float64(n)
	for k := 0; k < n; k++ {
		off := BoosterOffset(axis, k, n, core.Diameter/2, r)
		f.addDebris(Debris{
			Body:  f.Body,
			Stage: f.Vessel.Active - 1,
			State: State{R: f.State.R.Add(off), V: f.State.V.Add(off.Unit().Scale(2)).Sub(axis.Scale(0.5)), M: each},
			Craft: Craft{DryMass: each, Cd: st.Cd, Area: math.Pi * r * r},
			Axis:  axis,
		})
	}
	f.State.V = f.State.V.Add(axis.Scale(0.5 * m / f.Vessel.Mass()))
}

func (f *Flight) addDebris(d Debris) {
	f.Debris = append(f.Debris, d)
	if len(f.Debris) > MaxDebris {
		f.Debris = f.Debris[len(f.Debris)-MaxDebris:]
	}
}

func (f *Flight) SetMode(m int) {
	if m < 0 || m >= int(modeCount) {
		return
	}
	if Mode(m) == TransferAuto && !f.startTransfer() {
		return
	}
	f.Mode = Mode(m)
	if f.Mode == AscentAuto {
		f.ascent = ascentClimb
		if f.Phase == Flying && f.Body.Altitude(f.State.R) > AtmosphereCeiling {
			f.ascent = ascentCoast
		}
	}
}

func (f *Flight) SetThrottle(x float64) {
	if !finite(x) || f.Mode == AscentAuto {
		return
	}
	f.Throttle = math.Min(math.Max(x, 0), 1)
}

// warpLimit is the highest warp this flight allows right now: the physics limit
// while burning or in the atmosphere, and ahead of an autopilot burn a ramp that
// leaves burnLeadReal seconds of wall time before ignition.
func (f *Flight) warpLimit() float64 {
	if f.physicsLimited() {
		return PhysicsWarpLimit
	}
	if lead := f.transfer.burnStart - f.Clock.Now(); f.Mode == TransferAuto && f.Phase == Flying && finite(lead) {
		return math.Max(1, lead/burnLeadReal)
	}
	return math.Inf(1)
}

func (f *Flight) physicsLimited() bool {
	burning := f.Throttle > 0 && f.Vessel.Prop[f.Vessel.Active] > 0
	return f.Phase == Countdown || (f.Phase == Flying && (burning || f.Body.InAtmosphere(f.State.R)))
}

// SetWarpLevel picks an index into WarpLevels, capped while physics needs small steps.
func (f *Flight) SetWarpLevel(i int) {
	i = max(0, min(i, len(WarpLevels)-1))
	if f.Phase == Countdown {
		i = 0
	}
	for i > 0 && f.physicsLimited() && WarpLevels[i] > PhysicsWarpLimit {
		i--
	}
	f.warpLevel = i
	f.applyWarp()
}

// applyWarp runs the clock at the request, held down by the autopilot's ramp
// before a planned burn. The ramp never rewrites the request, so warp comes back
// on its own once the burn is over.
func (f *Flight) applyWarp() {
	i := f.warpLevel
	for i > 0 && WarpLevels[i] > f.warpLimit() {
		i--
	}
	_ = f.Clock.SetWarp(WarpLevels[i])
}

func (f *Flight) WarpLevel() int { return f.warpLevel }

func clampAxis(x float64) float64 {
	if !finite(x) {
		return 0
	}
	return math.Min(math.Max(x, -1), 1)
}

// Input applies held-key axes in [−1, 1] over realDt seconds. Touching the
// attitude keys hands control back to the pilot.
func (f *Flight) Input(pitch, yaw, throttle, realDt float64) {
	if !finite(realDt) || realDt <= 0 {
		return
	}
	realDt = math.Min(realDt, maxRealStep)
	pitch, yaw, throttle = clampAxis(pitch), clampAxis(yaw), clampAxis(throttle)
	if (pitch != 0 || yaw != 0) && f.Mode != Manual {
		f.Mode = Manual
		f.emit("mode", "Autopilot off, manual control")
	}
	if f.Mode == Manual {
		f.PitchCmd = math.Min(math.Max(f.PitchCmd+pitch*ManualAttRate*realDt, 0), math.Pi)
		f.HeadingCmd = wrap2pi(f.HeadingCmd + yaw*ManualAttRate*realDt)
	}
	if throttle != 0 && f.Mode != AscentAuto {
		f.Throttle = math.Min(math.Max(f.Throttle+throttle*ManualThrRate*realDt, 0), 1)
	}
}

func (f *Flight) localFrame() (up, east, north Vec3) {
	up = f.State.R.Unit()
	east = Vec3{0, 0, 1}.Cross(up).Unit()
	if east.Norm() == 0 {
		east = Vec3{0, 1, 0}
	}
	return up, east, up.Cross(east)
}

func (f *Flight) attitudeVector(pitch, heading float64) Vec3 {
	up, east, north := f.localFrame()
	sp, cp := math.Sincos(pitch)
	sh, ch := math.Sincos(heading)
	return up.Scale(cp).Add(north.Scale(sp * ch)).Add(east.Scale(sp * sh))
}

func (f *Flight) direction() Vec3 { return f.attitudeVector(f.Pitch, f.Heading) }

// thrustLevel is the throttle the engine actually runs at: nothing during the
// coast after a stage drops, so the spent stage can fall clear first.
func (f *Flight) thrustLevel() float64 {
	if f.relighting {
		if f.stepTime < f.relight {
			return 0
		}
		f.relighting = false
		if f.Throttle > 0 {
			f.emit("ignition", f.Vessel.ActiveStage().Name+" ignition")
		}
	}
	return f.Throttle
}

// relightStepLimit ends a coasting step at the moment the next stage lights.
func (f *Flight) relightStepLimit(rem float64) float64 {
	if !f.relighting || f.relight <= f.stepTime {
		return rem
	}
	return math.Min(rem, math.Max(f.relight-f.stepTime, 1e-3))
}

func (f *Flight) pointAt(d Vec3) {
	if d.Norm() == 0 {
		return
	}
	f.PitchCmd, f.HeadingCmd = f.anglesOf(d, f.HeadingCmd)
}

// anglesOf is the pitch from vertical and heading of d in the local frame. A
// vertical d has no heading, so the old one is kept.
func (f *Flight) anglesOf(d Vec3, heading float64) (float64, float64) {
	d = d.Unit()
	up, east, north := f.localFrame()
	if h := d.Sub(up.Scale(d.Dot(up))); h.Norm() > 1e-9 {
		heading = wrap2pi(math.Atan2(h.Dot(east), h.Dot(north)))
	}
	return clampedAcos(d.Dot(up)), heading
}

func approach(cur, target, maxStep float64) float64 {
	return cur + math.Max(-maxStep, math.Min(maxStep, target-cur))
}

func (f *Flight) slew(dt float64) {
	step := SlewRate * dt
	f.Pitch = approach(f.Pitch, f.PitchCmd, step)
	dh := math.Remainder(f.HeadingCmd-f.Heading, 2*math.Pi)
	f.Heading = wrap2pi(f.Heading + math.Max(-step, math.Min(step, dh)))
}

// Update advances the session by realDt seconds of wall time.
func (f *Flight) Update(realDt float64) {
	if !finite(realDt) || realDt <= 0 {
		return
	}
	if f.physicsLimited() && f.Clock.Warp() > PhysicsWarpLimit {
		f.SetWarpLevel(f.warpLevel)
	}
	f.applyWarp()
	f.Advance(f.Clock.Tick(math.Min(realDt, maxRealStep)))
}

// Advance moves the flight forward by dt sim seconds. The clock must already
// read the new time; Update and Session.Update tick it first.
func (f *Flight) Advance(dt float64) {
	if !finite(dt) || dt < 0 {
		return
	}
	now := f.Clock.Now()
	pad := f.pad()

	switch f.Phase {
	case Prelaunch:
		f.State = f.restState(pad, now)
	case Countdown:
		f.countdown -= dt
		f.State = f.restState(pad, now)
		if f.countdown <= 0 {
			late := -f.countdown
			f.Phase = Flying
			f.launchTime = now - late
			f.Throttle = 1
			f.dvAtLaunch = f.Vessel.DeltaV()
			f.emit("ignition", "Ignition")
			f.State = f.restState(pad, f.launchTime)
			f.integrate(late)
		}
	case Flying:
		f.integrate(dt)
	case Ended:
		f.State = f.restState(f.endedAt, now)
	}
	f.advanceDebris(dt)
}

func (f *Flight) integrate(dt float64) {
	end := f.Clock.Now()
	for rem := dt; rem > 0 && f.Phase == Flying; {
		f.stepTime = end - rem
		f.guide()
		craft := f.Vessel.Craft()
		ctl := Control{Throttle: f.thrustLevel(), Dir: f.direction()}
		// With the engine off at high warp nothing turns the vessel, so it keeps
		// its direction in space instead of swinging round with the horizon.
		// Autopilots slew to their burn attitude once warp ramps down.
		coast := f.Throttle == 0 && f.Clock.Warp() > PhysicsWarpLimit
		holdCmd := f.attitudeVector(f.PitchCmd, f.HeadingCmd)
		before := f.State.V.Sub(f.Body.SurfaceVelocity(f.State.R)).Norm()

		s, h, hit := craft.Step(f.Body, f.State, ctl, f.relightStepLimit(f.transferStepLimit(rem)))
		if h == 0 {
			return
		}
		rem -= h
		used := f.State.M - s.M
		f.State = s
		f.syncPropellant(craft, used)
		f.trackLosses(craft, used > 0, h)
		if !coast {
			f.slew(h)
		}
		if b, ns := Transition(f.Body, f.State, end-rem); b != f.Body {
			f.changePrimary(b, ns)
		}
		if coast {
			f.Pitch, f.Heading = f.anglesOf(ctl.Dir, f.Heading)
			if f.Mode == Manual {
				f.PitchCmd, f.HeadingCmd = f.anglesOf(holdCmd, f.HeadingCmd)
			}
		}

		if !f.lifted && f.Body.Altitude(s.R) > 1 {
			f.lifted = true
			f.emit("liftoff", "Liftoff")
		}
		f.watchMaxQ()
		if hit && f.lifted {
			f.touchdown(before)
		}
	}
}

// MaxQFloor is the smallest peak worth announcing; a hop off the pad has no Max Q.
const MaxQFloor = 5000 // Pa

// watchMaxQ reports the moment dynamic pressure stops rising on the way up.
func (f *Flight) watchMaxQ() {
	if f.maxQPassed || !f.lifted {
		return
	}
	q := DynamicPressure(f.Body, f.State)
	if q > f.peakQ {
		f.peakQ = q
		return
	}
	if f.peakQ > MaxQFloor && q < f.peakQ*0.995 {
		f.maxQPassed = true
		f.emit("maxq", fmt.Sprintf("Max Q, %.1f kPa", f.peakQ/1000))
	}
}

func (f *Flight) syncPropellant(craft Craft, used float64) {
	a := f.Vessel.Active
	prev := f.Vessel.Prop[a]
	if f.Vessel.boosting() {
		f.Vessel.Burn(used)
		// The integrator stops exactly at booster burnout; snap off rounding dust.
		if f.State.M-craft.DryMass < 1e-6 {
			f.Vessel.Prop[a] = 0
		}
	} else {
		f.Vessel.Prop[a] = math.Max(0, f.State.M-craft.DryMass)
	}
	if prev > 0 && f.Vessel.Prop[a] == 0 && f.Throttle > 0 {
		f.emit("burnout", f.Vessel.ActiveStage().Name+" burnout")
	}
}

func (f *Flight) touchdown(speed float64) {
	f.impactSpeed = speed
	f.Phase = Ended
	f.Throttle = 0
	f.endedAt = rotZ(f.State.R, -f.Body.RotationRate*f.Clock.Now())
	if speed > CrashSpeed {
		f.emit("crash", fmt.Sprintf("Impact at %.0f m/s. Vessel lost", speed))
	} else {
		f.emit("landed", fmt.Sprintf("Touchdown at %.1f m/s", speed))
	}
}

func (f *Flight) advanceDebris(dt float64) {
	kept := f.Debris[:0]
	for _, d := range f.Debris {
		if !d.Down {
			var hit bool
			d.State, hit = d.Craft.Advance(d.Body, d.State, Control{}, dt)
			d.Down = hit
		}
		d.Age += dt
		if d.Age < DebrisLifetime {
			kept = append(kept, d)
		}
	}
	f.Debris = kept
}

func (f *Flight) guide() {
	switch f.Mode {
	case AscentAuto:
		f.ascentGuidance()
	case Prograde:
		f.pointAt(f.State.V)
	case Retrograde:
		f.pointAt(f.State.V.Scale(-1))
	case TransferAuto:
		f.transferGuidance()
	}
	spent := f.Vessel.Prop[f.Vessel.Active] == 0 && f.Vessel.CanStage()
	// Empty side boosters always drop on their own, as on real vehicles; in
	// manual mode every other stage waits for the pilot.
	if spent && (f.Vessel.boosting() || (f.Mode != Manual && f.Throttle > 0)) {
		f.Stage()
	}
}

// Ascent autopilot tuning. It only chooses attitude and throttle; the trajectory
// still comes entirely from integrating thrust, gravity and drag.
const (
	kickSpeed    = 50.0               // m/s surface speed before pitching over
	kickAngle    = 6 * math.Pi / 180  // initial pitch-over
	upperAlt     = 45e3               // m, switch from gravity turn to apoapsis-time hold
	holdTimeToAp = 50.0               // s
	holdGain     = 0.01               // rad of pitch per second of time-to-apoapsis error
	maxClimbTilt = 88 * math.Pi / 180 // never point below this during the climb
)

func clamp(x, lo, hi float64) float64 { return math.Max(lo, math.Min(hi, x)) }

// climbPitch flies a gravity turn: vertical, a small kick, then follow surface
// prograde. Above the dense atmosphere it pitches to keep apoapsis ahead of the vessel.
func (f *Flight) climbPitch(alt, vr float64, el Elements) float64 {
	s, up := f.State, f.State.R.Unit()
	if alt < upperAlt {
		vs := s.V.Sub(f.Body.SurfaceVelocity(s.R))
		if vs.Norm() < kickSpeed {
			return 0
		}
		kick := kickAngle * clamp((vs.Norm()-kickSpeed)/kickSpeed, 0, 1)
		return clamp(math.Max(clampedAcos(vs.Unit().Dot(up)), kick), 0, maxClimbTilt)
	}
	tta := el.TimeToApoapsis()
	if vr < 0 {
		tta = 0
	}
	pro := clampedAcos(s.V.Unit().Dot(up))
	return clamp(pro+holdGain*(tta-holdTimeToAp), 0, maxClimbTilt)
}

func (f *Flight) ascentGuidance() {
	b, s := f.Body, f.State
	alt := b.Altitude(s.R)
	el := StateToElements(b.Mu, s.R, s.V)
	apo := el.Apoapsis() - b.Radius
	up, _, _ := f.localFrame()
	vr := s.V.Dot(up)
	vh := s.V.Sub(up.Scale(vr))

	switch f.ascent {
	case ascentClimb:
		f.Throttle = 1
		f.PitchCmd = f.climbPitch(alt, vr, el)
		f.HeadingCmd = math.Pi / 2
		if apo >= f.TargetAltitude {
			f.Throttle = 0
			f.ascent = ascentCoast
			f.emit("meco", "Engine cutoff, coasting to apoapsis")
		}
	case ascentCoast:
		f.pointAt(s.V.Sub(b.SurfaceVelocity(s.R)))
		f.Throttle = 0
		if alt < AtmosphereCeiling {
			if apo < f.TargetAltitude-500 {
				f.Throttle = 0.25
			}
			return
		}
		rApo := el.Apoapsis()
		dv := CircularVelocity(b.Mu, rApo) - math.Sqrt(b.Mu*(2/rApo-1/el.A))
		if el.TimeToApoapsis() <= f.burnTime(dv)/2 || vr < 0 {
			f.ascent = ascentCircularize
			f.emit("circularize", "Circularisation burn")
		}
	case ascentCircularize:
		need := CircularVelocity(b.Mu, s.R.Norm()) - vh.Norm()
		f.pointAt(vh)
		f.PitchCmd = math.Pi/2 + math.Max(-0.6, math.Min(0.6, 0.01*vr))
		craft := f.Vessel.Craft()
		accel := craft.Engine.Thrust(1) / s.M
		f.Throttle = 1
		if accel > 0 {
			f.Throttle = math.Max(0.02, math.Min(1, need/(2*accel)))
		}
		if need <= 0.5 || f.Vessel.DeltaV() == 0 {
			f.Throttle = 0
			f.ascent = ascentDone
			f.Mode = Manual
			f.PitchCmd, f.HeadingCmd = f.Pitch, f.Heading
			el = StateToElements(b.Mu, s.R, s.V)
			f.emit("orbit", fmt.Sprintf("Orbit achieved, %.0f × %.0f km",
				(el.Periapsis()-b.Radius)/1000, (el.Apoapsis()-b.Radius)/1000))
		}
	}
}

// burnTime estimates how long the active stage needs to deliver dv.
func (f *Flight) burnTime(dv float64) float64 {
	e := f.Vessel.Engine()
	if e.MassFlow <= 0 {
		return math.Inf(1)
	}
	m := f.Vessel.Mass()
	return m * (1 - math.Exp(-dv/e.ExhaustVelocity())) / e.MassFlow
}
