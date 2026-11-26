package sim

import "math"

// lunarStage is a fixed departure stage for the trans-lunar check, so the result
// does not move when the vessel presets are retuned.
var lunarStage = Preset{
	Name: "Lunar stage", PayloadMass: 2000, PayloadLength: 4,
	Stages: []Stage{{Name: "Departure", DryMass: 1500, PropMass: 15000, Engine: Engine{Isp: 345, MassFlow: 35.5}, Cd: 0.3, Diameter: 3, Length: 7}},
}

// inOrbit puts a flight straight into a circular, equatorial, prograde orbit.
func inOrbit(clock *Clock, body *Body, p Preset, alt, lon float64) *Flight {
	f := NewFlightOn(clock, body, p, 0)
	r := body.Radius + alt
	vc := CircularVelocity(body.Mu, r)
	s, c := math.Sincos(lon)
	f.State = State{R: Vec3{r * c, r * s, 0}, V: Vec3{-vc * s, vc * c, 0}, M: f.Vessel.Mass()}
	f.Phase, f.lifted, f.launchTime = Flying, true, clock.Now()
	f.ascent = ascentDone
	f.dvAtLaunch = f.Vessel.DeltaV()
	f.pointAt(f.State.V)
	f.Pitch, f.Heading = f.PitchCmd, f.HeadingCmd
	return f
}

// LunarFlight is what the trans-lunar check measured.
type LunarFlight struct {
	Plan               Plan
	PlanAt             float64 // sim time the plan was made; Plan.Wait counts from here
	BurnStart, BurnEnd float64
	DVSpent            float64
	Predicted          float64 // closest approach predicted under patched conics from the state after cutoff
	Entered            bool
	Periselene, PeriAt float64 // radius and time of closest approach to the Moon
	Captured           bool
	Final              Elements
	Events             []Event
}

// FlyLunarTransfer flies the transfer autopilot from a 200 km parking orbit
// until it reports lunar orbit, or gives up after ten days.
func FlyLunarTransfer(sys *System) LunarFlight {
	clock := NewClock(0)
	f := inOrbit(clock, sys.Earth, lunarStage, 200e3, 0)
	f.SetTarget(sys.Moon)
	f.SetMode(int(TransferAuto))

	out := LunarFlight{Periselene: math.Inf(1)}
	var dvBefore float64
	last := f.transfer.phase
	for clock.Now() < 10*86400 && f.Phase == Flying && f.transfer.phase != transferDone && f.Mode == TransferAuto {
		f.Advance(clock.Tick(1))
		ph := f.transfer.phase
		if ph != last {
			switch {
			case ph == transferBurn:
				out.BurnStart, out.Plan, out.PlanAt, dvBefore = clock.Now(), f.transfer.plan, f.transfer.planAt, f.transfer.dvBefore
			case last == transferBurn:
				out.BurnEnd, out.DVSpent = clock.Now(), dvBefore-f.Vessel.DeltaV()
				if enc := PredictEncounter(f.Body.Mu, sys.Moon, f.State.R, f.State.V, clock.Now()); enc.Entered {
					out.Predicted = enc.T + enc.Rel.TimeToPeriapsis()
				}
			}
			last = ph
		}
		if f.Body == sys.Moon {
			out.Entered = true
			if r := f.State.R.Norm(); r < out.Periselene {
				out.Periselene, out.PeriAt = r, clock.Now()
			}
		}
		out.Events = append(out.Events, f.DrainEvents()...)
	}
	out.Captured = f.transfer.phase == transferDone && f.Body == sys.Moon
	out.Final = StateToElements(f.Body.Mu, f.State.R, f.State.V)
	return out
}

func validateMoon(sys *System) []Check {
	const g = "Moon"
	m := sys.Moon
	return []Check{
		{g, "SOI a·(m/M)^(2/5) vs spec", "m", 6.62e7, m.SOI, 2e-3, false},
		{g, "sidereal month from Kepler's third law vs 27.32 d", "days", 27.32, m.SiderealPeriod() / 86400, 2e-3, false},
	}
}

// validateLunar checks the transfer twice. An impulsive Hohmann burn flown about
// Earth alone must reach r₂ in t (spec 4.7). Then the autopilot flies the real
// thing with the Moon present: a finite burn from a 200 km orbit, the sphere of
// influence hand-over and a capture burn.
func validateLunar(sys *System) []Check {
	const g = "Trans-lunar injection"
	earth := *sys.Earth
	earth.Children = nil
	r1, r2 := earth.Radius+200e3, sys.Moon.OrbitRadius
	tr := Hohmann(earth.Mu, r1, r2)
	s := State{R: Vec3{r1, 0, 0}, V: Vec3{0, CircularVelocity(earth.Mu, r1) + tr.DV1, 0}, M: 1}
	var apoAt, apoR float64
	Coast(&earth, s, 0, 1.2*tr.Time, func(_ *Body, s State, t float64) {
		if apoAt == 0 && s.R.Dot(s.V) < 0 {
			apoAt, apoR = t, s.R.Norm()
		}
	})

	lf := FlyLunarTransfer(sys)
	p := lf.Plan
	return []Check{
		{g, "Hohmann to 384 400 km: flown apoapsis vs r₂", "m", r2, apoR, 1e-3, false},
		{g, "Hohmann to 384 400 km: flown time to apoapsis vs t", "s", tr.Time, apoAt, 2e-3, false},
		{g, "autopilot: Δv burned vs analytic Δv₁ to the aim point", "m/s", p.AimDV, lf.DVSpent, 1e-2, false},
		{g, "autopilot: entered the Moon's SOI", "", 1, b2f(lf.Entered), 0, false},
		{g, "autopilot: coast to closest approach vs patched conic prediction", "s", lf.Predicted - lf.BurnEnd, lf.PeriAt - lf.BurnEnd, 2e-3, false},
		{g, "autopilot: periselene altitude vs aim", "km", TransferPeriAlt / 1000, (lf.Periselene - sys.Moon.Radius) / 1000, 0.15, false},
		{g, "autopilot: captured, lunar orbit eccentricity", "", 0.02, captureEcc(lf), 0, true},
	}
}

func captureEcc(lf LunarFlight) float64 {
	if !lf.Captured {
		return math.Inf(1)
	}
	return lf.Final.E
}
