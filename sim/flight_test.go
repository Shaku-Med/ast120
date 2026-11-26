package sim

import (
	"math"
	"testing"
)

func flyAscent(t *testing.T, p Preset, limit float64) (*Flight, []Event) {
	t.Helper()
	f := NewFlight(NewSolarSystem().Earth, p)
	f.SetMode(int(AscentAuto))
	f.Launch()
	var events []Event
	for f.Clock.Now() < limit && f.ascent != ascentDone && f.Phase != Ended {
		f.Update(0.1)
		events = append(events, f.DrainEvents()...)
	}
	return f, events
}

func hasEvent(events []Event, kind string) bool {
	for _, e := range events {
		if e.Kind == kind {
			return true
		}
	}
	return false
}

func TestPresetsReachOrbit(t *testing.T) {
	for _, p := range Presets() {
		if len(p.Stages) < 2 {
			continue
		}
		t.Run(p.Name, func(t *testing.T) {
			f, events := flyAscent(t, p, 3000)
			tel := f.Telemetry()
			t.Logf("%s: %.1f × %.1f km, i %.3f°, Δv spent %.0f m/s, left %.0f m/s, MET %.0f s",
				p.Name, tel.Periapsis/1000, tel.Apoapsis/1000, tel.Elements.I*180/math.Pi,
				tel.DeltaVSpent, tel.DeltaV, tel.MET)
			if f.ascent != ascentDone {
				t.Fatalf("ascent did not finish, phase %d ascent %d alt %.0f", f.Phase, f.ascent, tel.Altitude)
			}
			if tel.Periapsis < AtmosphereCeiling {
				t.Errorf("periapsis %.0f m is inside the atmosphere", tel.Periapsis)
			}
			if math.Abs(tel.Apoapsis-f.TargetAltitude) > 30e3 {
				t.Errorf("apoapsis %.0f m far from target %.0f m", tel.Apoapsis, f.TargetAltitude)
			}
			for _, k := range []string{"countdown", "ignition", "liftoff", "maxq", "stage", "meco", "orbit"} {
				if !hasEvent(events, k) {
					t.Errorf("missing %q event", k)
				}
			}
		})
	}
}

func TestOrbitHoldsAfterAscent(t *testing.T) {
	f, _ := flyAscent(t, Presets()[0], 3000)
	a0 := f.Telemetry().Elements.A
	_ = f.Clock.SetWarp(1)
	f.SetWarpLevel(len(WarpLevels) - 1)
	for i := 0; i < 400; i++ {
		f.Update(0.25)
	}
	tel := f.Telemetry()
	if f.Phase != Flying || math.Abs(tel.Elements.A-a0)/a0 > 1e-6 {
		t.Errorf("orbit changed under warp: a %.1f → %.1f, phase %d", a0, tel.Elements.A, f.Phase)
	}
	if tel.Warp != WarpLevels[len(WarpLevels)-1] {
		t.Errorf("warp %g, expected max outside the atmosphere with engine off", tel.Warp)
	}
}

func TestSoundingRocketComesBack(t *testing.T) {
	f := NewFlight(NewSolarSystem().Earth, Presets()[1])
	f.Launch()
	maxAlt := 0.0
	for f.Phase != Ended && f.Clock.Now() < 4000 {
		f.SetWarpLevel(2)
		f.Update(0.1)
		maxAlt = math.Max(maxAlt, f.Telemetry().Altitude)
	}
	if maxAlt < 100e3 {
		t.Errorf("apex %.0f m, expected above 100 km", maxAlt)
	}
	if f.Phase != Ended || !hasEvent(f.DrainEvents(), "crash") {
		t.Errorf("expected a crash on return, phase %d", f.Phase)
	}
}

func TestStagingConservesMass(t *testing.T) {
	f := NewFlight(NewSolarSystem().Earth, Presets()[0])
	f.Launch()
	for f.Phase != Flying {
		f.Update(0.1)
	}
	f.Update(0.1)
	before := f.State.M
	f.Stage()
	if len(f.Debris) != 1 {
		t.Fatalf("expected one debris, got %d", len(f.Debris))
	}
	near(t, "mass split", f.State.M+f.Debris[0].State.M, before, 1e-6)
	near(t, "vessel mass matches stack", f.State.M, f.Vessel.Mass(), 1e-9)
}

func TestPadCoRotates(t *testing.T) {
	f := NewFlight(NewSolarSystem().Earth, Presets()[0])
	for i := 0; i < 50; i++ {
		f.Update(0.2)
	}
	near(t, "altitude on pad", f.Body.Altitude(f.State.R), 0, 1e-6)
	near(t, "ground speed on pad", f.Telemetry().SurfaceSpeed, 0, 1e-9)
}

func TestFlightRejectsBadInput(t *testing.T) {
	f := NewFlight(NewSolarSystem().Earth, Presets()[0])
	f.SetMode(99)
	f.SetMode(-1)
	f.SetThrottle(math.NaN())
	f.Input(math.NaN(), math.Inf(1), 1e9, 0.1)
	f.SetWarpLevel(1e6)
	f.Update(math.NaN())
	if f.Mode != Manual || f.Throttle < 0 || f.Throttle > 1 || !finite(f.PitchCmd) || !finite(f.HeadingCmd) {
		t.Errorf("bad input leaked into flight: %+v", f)
	}
	f.Launch()
	f.SetWarpLevel(len(WarpLevels) - 1)
	if f.Clock.Warp() != 1 {
		t.Errorf("warp %g during countdown", f.Clock.Warp())
	}
}

func TestTimeToApoapsis(t *testing.T) {
	mu, rp, ra := 3.986e14, 6.571e6, 1e7
	a := (rp + ra) / 2
	el := StateToElements(mu, Vec3{rp, 0, 0}, Vec3{0, math.Sqrt(mu * (2/rp - 1/a)), 0})
	near(t, "half period from periapsis", el.TimeToApoapsis(), el.Period()/2, 1e-6)
}

// Side boosters burn together with the core. At booster burnout the core must
// have used exactly its own mass flow times the booster burn time, and the Δv
// the vessel reports must match what a vacuum, gravity free flight delivers.
func TestSideBoostersBurnWithCore(t *testing.T) {
	var heavy Preset
	for _, p := range Presets() {
		if len(p.Stages) > 0 && p.Stages[0].Parallel {
			heavy = p
		}
	}
	if heavy.Name == "" {
		t.Fatal("no preset with side boosters")
	}
	b, c := heavy.Stages[0], heavy.Stages[1]
	space := &Body{Name: "void", Mu: 0, Radius: 1}
	f := NewFlight(space, heavy)
	f.Phase, f.Throttle, f.lifted = Flying, 1, true
	f.State = State{R: Vec3{1e9, 0, 0}, V: Vec3{}, M: f.Vessel.Mass()}
	dv0 := f.Vessel.DeltaV()
	tb := b.PropMass / b.Engine.MassFlow
	for f.Vessel.Active == 0 && f.Clock.Now() < tb+5 {
		f.Update(0.02)
	}
	if f.Vessel.Active != 1 {
		t.Fatalf("boosters still attached at T+%.1f s, burnout due at %.1f s", f.Clock.Now(), tb)
	}
	wantCore := c.PropMass - c.Engine.MassFlow*tb
	if got := f.Vessel.Prop[1]; math.Abs(got-wantCore)/c.PropMass > 1e-3 {
		t.Errorf("core propellant at booster sep %.0f kg, want %.0f kg", got, wantCore)
	}
	if n := len(f.Debris); n != b.Count {
		t.Errorf("%d pieces of debris, want one per booster (%d)", n, b.Count)
	}
	for f.Vessel.Prop[1] > 0 && f.Clock.Now() < 2000 {
		f.Update(0.02)
	}
	f.Stage()
	for f.Vessel.Prop[2] > 0 && f.Clock.Now() < 4000 {
		f.Update(0.02)
	}
	got := f.State.V.Norm()
	if math.Abs(got-dv0)/dv0 > 0.005 {
		t.Errorf("flown Δv %.1f m/s, rocket equation says %.1f m/s", got, dv0)
	}
}
