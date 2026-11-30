package sim

import (
	"math"
	"testing"
)

func flyWorld(t *testing.T, w World, p Preset) *Flight {
	t.Helper()
	sys, err := NewSolarSystemWith(w)
	if err != nil {
		t.Fatal(err)
	}
	f := NewFlight(sys.Earth, w.Apply(p))
	f.SetMode(int(AscentAuto))
	f.Launch()
	for f.Clock.Now() < 3000 && f.ascent != ascentDone && f.Phase != Ended {
		f.Update(0.1)
	}
	return f
}

func TestDefaultWorldIsEarth(t *testing.T) {
	w := DefaultWorld()
	if err := w.Check(); err != nil {
		t.Fatal(err)
	}
	sys, _ := NewSolarSystemWith(w)
	ref := NewSolarSystem()
	if rel := math.Abs(sys.Earth.Mu-ref.Earth.Mu) / ref.Earth.Mu; rel > 1e-12 {
		t.Errorf("μ drifted by %g", rel)
	}
	if rel := math.Abs(sys.Earth.SOI-ref.Earth.SOI) / ref.Earth.SOI; rel > 1e-9 {
		t.Errorf("SOI drifted by %g", rel)
	}
	p := Presets()[0]
	if got := w.Apply(p); got.Stages[0].Engine.Isp != p.Stages[0].Engine.Isp || got.Stages[1].Cd != p.Stages[1].Cd {
		t.Errorf("default world changed the vessel: %+v", got.Stages[0])
	}
}

func TestWorldRejectsBadValues(t *testing.T) {
	for _, bad := range []func(*World){
		func(w *World) { w.Gravity = math.NaN() },
		func(w *World) { w.Gravity = 0 },
		func(w *World) { w.Rho0 = -1 },
		func(w *World) { w.ScaleHeight = 500 },
		func(w *World) { w.Isp = math.Inf(1) },
		func(w *World) { w.Cd = 3 },
		func(w *World) { w.Radius = 3e7 },
	} {
		w := DefaultWorld()
		bad(&w)
		if _, err := NewSolarSystemWith(w); err == nil {
			t.Errorf("accepted %+v", w)
		}
	}
}

func TestGravityAndRadiusSetMu(t *testing.T) {
	w := DefaultWorld()
	w.Gravity, w.Radius = 3.71, 3.39e6
	sys, err := NewSolarSystemWith(w)
	if err != nil {
		t.Fatal(err)
	}
	e := sys.Earth
	if g := e.Mu / (e.Radius * e.Radius); math.Abs(g-3.71) > 1e-9 {
		t.Errorf("surface gravity %g", g)
	}
	if sys.Moon.SOI <= NewSolarSystem().Moon.SOI {
		t.Errorf("a lighter planet should give its moon a bigger SOI")
	}
}

// The spec 8 demo: remove the air and the same rocket reaches orbit for less Δv,
// the saving being roughly the drag loss of the normal flight.
func TestNoAtmosphereSavesDragLoss(t *testing.T) {
	p := Presets()[0]
	air := flyWorld(t, DefaultWorld(), p)
	w := DefaultWorld()
	w.Rho0 = 0
	vac := flyWorld(t, w, p)

	ra, rv := air.Report(), vac.Report()
	t.Logf("air: spent %.0f, drag %.0f, gravity %.0f; vacuum: spent %.0f, drag %.0f, gravity %.0f",
		ra.DeltaVSpent, ra.DragLoss, ra.GravityLoss, rv.DeltaVSpent, rv.DragLoss, rv.GravityLoss)
	if !ra.InOrbit || !rv.InOrbit {
		t.Fatalf("both flights should reach orbit: air %v, vacuum %v", ra.InOrbit, rv.InOrbit)
	}
	if ra.DragLoss < 20 || rv.DragLoss != 0 {
		t.Errorf("drag loss air %.1f, vacuum %.1f", ra.DragLoss, rv.DragLoss)
	}
	if ra.GravityLoss < 500 {
		t.Errorf("gravity loss %.0f m/s is too small for a launch", ra.GravityLoss)
	}
	if rv.DeltaVSpent >= ra.DeltaVSpent {
		t.Errorf("vacuum ascent cost %.0f m/s, air %.0f m/s", rv.DeltaVSpent, ra.DeltaVSpent)
	}
}

func TestHeavyGravityStrandsTheRocket(t *testing.T) {
	w := DefaultWorld()
	w.Gravity = 20
	f := flyWorld(t, w, Presets()[0])
	if f.Report().InOrbit {
		t.Errorf("Kestrel should not make orbit at 20 m/s²")
	}
}

func TestCalcMatchesSpecValues(t *testing.T) {
	sys := NewSolarSystem()
	near := func(name string, got, want, tol float64) {
		t.Helper()
		if math.Abs(got-want) > tol*math.Abs(want) {
			t.Errorf("%s = %g, want %g", name, got, want)
		}
	}
	c, err := Calc(sys, "circular", map[string]float64{"body": EarthID, "alt": 200e3})
	if err != nil {
		t.Fatal(err)
	}
	near("LEO speed", c["vCirc"], 7784, 1e-3)
	c, _ = Calc(sys, "circular", map[string]float64{"body": EarthID, "alt": 0})
	near("escape", c["vEsc"], 11186, 1e-3)

	h, err := Calc(sys, "hohmann", map[string]float64{"body": SunID, "r1": AU, "r2": 2.279e11})
	if err != nil {
		t.Fatal(err)
	}
	near("Δv₁", h["dv1"], 2940, 0.01)
	near("Δv₂", h["dv2"], 2650, 0.01)
	near("days", h["time"]/86400, 259, 0.01)

	r, _ := Calc(sys, "rocket", map[string]float64{"isp": 300, "m0": 1000, "mf": 400})
	near("rocket", r["dv"], 300*G0*math.Log(2.5), 1e-12)

	e, _ := Calc(sys, "ellipse", map[string]float64{"body": EarthID, "pe": 200e3, "ap": 200e3})
	near("circular ellipse", e["vPe"], 7784, 1e-3)
}

func TestCalcRejectsBadInput(t *testing.T) {
	sys := NewSolarSystem()
	for _, tc := range []struct {
		kind string
		in   map[string]float64
	}{
		{"rocket", map[string]float64{"isp": 300, "m0": 100, "mf": 200}},
		{"rocket", map[string]float64{"isp": math.NaN(), "m0": 100, "mf": 50}},
		{"circular", map[string]float64{"body": 9, "alt": 0}},
		{"circular", map[string]float64{"body": 1.5, "alt": 0}},
		{"ellipse", map[string]float64{"body": 1, "pe": 500e3, "ap": 200e3}},
		{"hohmann", map[string]float64{"body": 1, "r1": 1000, "r2": 7e6}},
		{"drag", map[string]float64{"body": 1, "alt": 0, "v": 100, "cd": 0.3}},
		{"nope", nil},
	} {
		if _, err := Calc(sys, tc.kind, tc.in); err == nil {
			t.Errorf("%s accepted %v", tc.kind, tc.in)
		}
	}
}
