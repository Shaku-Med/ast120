package sim

import (
	"math"
	"testing"
)

func near(t *testing.T, name string, got, want, tol float64) {
	t.Helper()
	if math.Abs(got-want) > tol {
		t.Errorf("%s: got %.12g, want %.12g (±%g)", name, got, want, tol)
	}
}

func TestAtmosphere(t *testing.T) {
	a := NewSolarSystem().Earth.Atmosphere
	near(t, "sea level", a.Density(0), 1.225, 1e-12)
	near(t, "one scale height", a.Density(8500), 1.225/math.E, 1e-12)
	near(t, "below ground clamps to surface", a.Density(-100), 1.225, 1e-12)
	near(t, "above ceiling", a.Density(140e3), 0, 0)
	var none *Atmosphere
	near(t, "nil atmosphere", none.Density(0), 0, 0)
}

func TestSOIMatchesSpec(t *testing.T) {
	sys := NewSolarSystem()
	for _, c := range []struct {
		b    *Body
		want float64
	}{{sys.Earth, 9.25e8}, {sys.Moon, 6.62e7}, {sys.Mars, 5.77e8}} {
		if rel := math.Abs(c.b.SOI-c.want) / c.want; rel > 5e-3 {
			t.Errorf("%s SOI %g, spec %g", c.b.Name, c.b.SOI, c.want)
		}
	}
}

func TestElementsRoundTrip(t *testing.T) {
	mu := 3.986e14
	cases := []Elements{
		NewElements(mu, 7e6, 0.1, 0.5, 1.2, 0.7, 2.0),
		NewElements(mu, 2.4e7, 0.73, 0.1, 4.0, 5.5, 0.3),
		NewElements(mu, 7e6, 0.2, 0, 0, 1.0, 4.0),       // equatorial
		NewElements(mu, 7e6, 0.2, math.Pi, 0, 1.0, 4.0), // equatorial retrograde
		NewElements(mu, -1e7, 1.5, 0.4, 0.2, 0.9, 0.5),  // hyperbolic
	}
	for i, want := range cases {
		r, v := want.State()
		got := StateToElements(mu, r, v)
		near(t, "a", got.A, want.A, math.Abs(want.A)*1e-9)
		near(t, "e", got.E, want.E, 1e-9)
		near(t, "i", got.I, want.I, 1e-9)
		near(t, "Ω", got.RAAN, want.RAAN, 1e-9)
		near(t, "ω", got.ArgPe, want.ArgPe, 1e-9)
		near(t, "ν", got.TrueAnomaly, want.TrueAnomaly, 1e-9)
		r2, v2 := got.State()
		if r2.Sub(r).Norm() > 1e-3 || v2.Sub(v).Norm() > 1e-6 {
			t.Errorf("case %d: state round trip drifted", i)
		}
	}
}

func TestApsidesAndPeriod(t *testing.T) {
	mu, rp, ra := 3.986e14, 6.571e6, 4.2157e7
	a := (rp + ra) / 2
	el := StateToElements(mu, Vec3{rp, 0, 0}, Vec3{0, math.Sqrt(mu * (2/rp - 1/a)), 0})
	near(t, "periapsis", el.Periapsis(), rp, 1e-3)
	near(t, "apoapsis", el.Apoapsis(), ra, 1e-2)
	near(t, "P² = 4π²a³/μ", el.Period()*el.Period(), 4*math.Pi*math.Pi*a*a*a/mu, 1e-3)
}

func TestHohmannPhaseAndWindow(t *testing.T) {
	sys := NewSolarSystem()
	tr, wait, err := NextWindow(sys.Earth, sys.Mars, 0)
	if err != nil {
		t.Fatal(err)
	}
	near(t, "phase angle (deg)", tr.PhaseAngle*180/math.Pi, 44.3, 0.2)
	synodic := 2 * math.Pi / (sys.Earth.MeanMotion() - sys.Mars.MeanMotion())
	if wait < 0 || wait >= synodic {
		t.Errorf("wait %g outside one synodic period %g", wait, synodic)
	}
	rE, _ := sys.Earth.StateAt(wait)
	rM, _ := sys.Mars.StateAt(wait)
	near(t, "phase at window", PhaseAngle(rE, rM), tr.PhaseAngle, 1e-9)

	if _, _, err := NextWindow(sys.Earth, sys.Moon, 0); err == nil {
		t.Error("Earth→Moon do not share a parent, expected error")
	}
	if z := Hohmann(1, 5, 5); z.DV1 != 0 || z.DV2 != 0 {
		t.Errorf("same-orbit transfer should cost nothing, got %+v", z)
	}
}

func TestSOITransition(t *testing.T) {
	sys := NewSolarSystem()
	const tNow = 1e6
	rE, vE := sys.Earth.StateAt(tNow)

	out := State{R: Vec3{1.01 * sys.Earth.SOI, 0, 0}, V: Vec3{0, 3000, 0}, M: 1}
	b, s := Transition(sys.Earth, out, tNow)
	if b != sys.Sun || s.R.Sub(out.R.Add(rE)).Norm() > 1e-3 || s.V.Sub(out.V.Add(vE)).Norm() > 1e-9 {
		t.Fatalf("leaving Earth SOI: got %s %+v", b.Name, s)
	}

	in := State{R: rE.Add(Vec3{0.5 * sys.Earth.SOI, 0, 0}), V: vE, M: 1}
	b, s = Transition(sys.Sun, in, tNow)
	if b != sys.Earth || s.R.Sub(Vec3{0.5 * sys.Earth.SOI, 0, 0}).Norm() > 1e-3 {
		t.Fatalf("entering Earth SOI: got %s %+v", b.Name, s)
	}

	rMoon, _ := sys.Moon.StateAt(tNow)
	b, _ = Transition(sys.Earth, State{R: rMoon.Add(Vec3{1e6, 0, 0}), M: 1}, tNow)
	if b != sys.Moon {
		t.Fatalf("near the Moon: got %s", b.Name)
	}
}

func TestPadHoldAndLiftoff(t *testing.T) {
	e := NewSolarSystem().Earth
	pad := Vec3{e.Radius, 0, 0}
	craft := Craft{DryMass: 1000, Engine: Engine{Isp: 300, MassFlow: 10}, Cd: 0.3, Area: 1}
	start := State{R: pad, V: e.SurfaceVelocity(pad), M: 2000}

	held, hit := craft.Advance(e, start, Control{}, 10)
	near(t, "altitude with engine off", e.Altitude(held.R), 0, 1e-6)
	if !hit {
		t.Error("expected ground contact while sitting on the pad")
	}
	near(t, "dynamic pressure on pad", DynamicPressure(e, held), 0, 1e-9)

	if twr := craft.TWR(e, start, 1); twr < 1.4 {
		t.Fatalf("test craft TWR %g too low", twr)
	}
	up, _ := craft.Advance(e, start, Control{Throttle: 1, Dir: pad}, 10)
	if e.Altitude(up.R) < 100 {
		t.Errorf("expected liftoff, altitude %g m", e.Altitude(up.R))
	}
	near(t, "mass after 10 s burn", up.M, 2000-100, 1e-6)
}

func TestControlRejectsBadInput(t *testing.T) {
	for _, c := range []Control{
		{Throttle: math.NaN(), Dir: Vec3{1, 0, 0}},
		{Throttle: 1, Dir: Vec3{math.Inf(1), 0, 0}},
		{Throttle: 1, Dir: Vec3{}},
	} {
		if got := c.sanitize(); got.Throttle != 0 {
			t.Errorf("%+v should sanitize to no thrust, got %+v", c, got)
		}
	}
	if got := (Control{Throttle: 7, Dir: Vec3{0, 0, 2}}).sanitize(); got.Throttle != 1 || got.Dir != (Vec3{0, 0, 1}) {
		t.Errorf("clamp failed: %+v", got)
	}
}

func TestClock(t *testing.T) {
	c := NewClock(0)
	for _, w := range []float64{0, 0.5, MaxWarp + 1, math.NaN(), math.Inf(1)} {
		if c.SetWarp(w) == nil {
			t.Errorf("warp %g should be rejected", w)
		}
	}
	if err := c.SetWarp(1000); err != nil {
		t.Fatal(err)
	}
	near(t, "tick", c.Tick(0.02), 20, 1e-12)
	near(t, "negative tick ignored", c.Tick(-1), 0, 0)
	near(t, "now", c.Now(), 20, 1e-12)
}
