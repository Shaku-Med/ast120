package sim

import (
	"math"
	"testing"
)

func TestMoonOrbit(t *testing.T) {
	sys := NewSolarSystem()
	m := sys.Moon
	// Real sidereal month, 27.32 days.
	if got := m.SiderealPeriod() / 86400; math.Abs(got-27.32)/27.32 > 2e-3 {
		t.Errorf("sidereal month %.3f days", got)
	}
	// Apsides at a(1 ∓ e), and the orbit repeats after one period.
	lo, hi := math.Inf(1), 0.0
	for i := 0; i < 2000; i++ {
		r, _ := m.StateAt(float64(i) * m.SiderealPeriod() / 2000)
		lo, hi = math.Min(lo, r.Norm()), math.Max(hi, r.Norm())
	}
	if math.Abs(lo-3.844e8*(1-0.0549)) > 2e4 || math.Abs(hi-3.844e8*(1+0.0549)) > 2e4 {
		t.Errorf("perigee %.0f km, apogee %.0f km", lo/1000, hi/1000)
	}
	r0, _ := m.StateAt(1e5)
	r1, _ := m.StateAt(1e5 + m.SiderealPeriod())
	if d := r0.Sub(r1).Norm(); d > 1 {
		t.Errorf("orbit does not close after one period, off by %.3f m", d)
	}
	// Velocity is the derivative of position, and the elements recover e and a.
	const tt, h = 3.7e5, 1.0
	ra, _ := m.StateAt(tt - h)
	rb, _ := m.StateAt(tt + h)
	r, v := m.StateAt(tt)
	if d := rb.Sub(ra).Scale(1 / (2 * h)).Sub(v).Norm(); d > 1e-3 {
		t.Errorf("velocity off the derivative of position by %g m/s", d)
	}
	el := StateToElements(sys.Earth.Mu+m.Mu, r, v)
	if math.Abs(el.E-0.0549) > 1e-9 || math.Abs(el.A-3.844e8)/3.844e8 > 1e-9 {
		t.Errorf("elements a %.0f e %.6f", el.A, el.E)
	}
}

func TestOffsetFrom(t *testing.T) {
	sys := NewSolarSystem()
	const tt = 2e6
	rm, vm := sys.Moon.StateAt(tt)
	r, v := sys.Moon.OffsetFrom(sys.Earth, tt)
	if r != rm || v != vm {
		t.Fatal("a moon's offset from its parent is its orbit state")
	}
	re, ve := sys.Earth.StateAt(tt)
	r, v = sys.Sun.OffsetFrom(sys.Moon, tt)
	if d := r.Add(re).Add(rm).Norm(); d > 1e-3 {
		t.Errorf("Sun from Moon off by %g m", d)
	}
	if d := v.Add(ve).Add(vm).Norm(); d > 1e-9 {
		t.Errorf("Sun from Moon velocity off by %g m/s", d)
	}
}

func parking(sys *System, alt, lon float64) State {
	r := sys.Earth.Radius + alt
	vc := CircularVelocity(sys.Earth.Mu, r)
	s, c := math.Sincos(lon)
	return State{R: Vec3{r * c, r * s, 0}, V: Vec3{-vc * s, vc * c, 0}, M: 1}
}

func TestPlanTransfer(t *testing.T) {
	sys := NewSolarSystem()
	for _, start := range []float64{0, 1e5, 9e5, 2e6} {
		s := parking(sys, 200e3, 1.3)
		p, err := PlanTransfer(sys.Earth, sys.Moon, s, start)
		if err != nil {
			t.Fatalf("t=%g: %v", start, err)
		}
		p = p.Refined()
		if p.Wait < 0 || p.Wait > p.Synodic {
			t.Fatalf("wait %g outside one synodic period %g", p.Wait, p.Synodic)
		}
		// Spec 4.7 from 200 km: about 3.1 km/s and five days, moving with lunar
		// perigee (363 000 km) and apogee (405 000 km).
		if math.Abs(p.Hohmann.DV1-3125) > 40 || math.Abs(p.Hohmann.Time/86400-4.95) > 0.45 {
			t.Errorf("Δv₁ %.0f m/s, t %.2f days", p.Hohmann.DV1, p.Hohmann.Time/86400)
		}

		// Coast to the window, burn impulsively to the aim apoapsis and fly it.
		_, s = Coast(sys.Earth, s, start, p.Wait, nil)
		r := s.R.Norm()
		v := math.Sqrt(sys.Earth.Mu * (2/r - 2/(r+p.Aim)))
		s.V = s.V.Unit().Scale(v)
		var entered bool
		peri := math.Inf(1)
		var periAt float64
		Coast(sys.Earth, s, start+p.Wait, 1.5*p.Hohmann.Time, func(b *Body, s State, tt float64) {
			if b == sys.Moon {
				entered = true
				if n := s.R.Norm(); n < peri {
					peri, periAt = n, tt
				}
			}
		})
		if !entered {
			t.Fatalf("t=%g: never entered the Moon's SOI", start)
		}
		alt := peri - sys.Moon.Radius
		flight := periAt - start - p.Wait
		t.Logf("t=%g: wait %.0f s, phase %.1f° want %.1f°, periselene %.0f km after %.2f days",
			start, p.Wait, p.Phase*180/math.Pi, p.PhaseWant*180/math.Pi, alt/1000, flight/86400)
		if alt < 0 {
			t.Errorf("t=%g: impact, periselene %.0f km below the surface", start, -alt/1000)
		}
		if want := p.ArriveAt - start - p.Wait; math.Abs(flight-want)/want > 2e-3 {
			t.Errorf("t=%g: flight %.0f s vs patched conic prediction %.0f s", start, flight, want)
		}
		if math.Abs(alt-TransferPeriAlt) > 0.3*TransferPeriAlt {
			t.Errorf("t=%g: periselene %.0f km, aimed for %.0f km", start, alt/1000, TransferPeriAlt/1000)
		}
	}
}

func TestPlanTransferNeedsAParkingOrbit(t *testing.T) {
	sys := NewSolarSystem()
	s := parking(sys, 200e3, 0)
	s.V = s.V.Scale(-1) // retrograde
	if _, err := PlanTransfer(sys.Earth, sys.Moon, s, 0); err == nil {
		t.Error("planned from a retrograde orbit")
	}
	if _, err := PlanTransfer(sys.Earth, sys.Mars, parking(sys, 200e3, 0), 0); err == nil {
		t.Error("planned to a body that does not orbit Earth")
	}
	if _, err := PlanTransfer(sys.Earth, sys.Moon, State{R: Vec3{sys.Earth.Radius, 0, 0}, M: 1}, 0); err == nil {
		t.Error("planned from the ground")
	}
}

func TestTimeToPeriapsis(t *testing.T) {
	mu := 4.9e12
	// Hyperbola: 2000 s before periapsis, coasting gets there.
	el := NewElements(mu, -5e6, 1.4, 0, 0, 0, 0)
	r, v := el.State()
	s := State{R: r, V: v.Scale(-1), M: 1} // reverse time: now approaching
	s, _ = probe.Advance(&Body{Mu: mu}, s, Control{}, 0)
	got := StateToElements(mu, s.R, s.V)
	if tp := got.TimeToPeriapsis(); math.Abs(tp) > 1e-6 {
		t.Errorf("at periapsis, time to periapsis %g", tp)
	}
	back, _ := probe.Advance(&Body{Mu: mu}, State{R: r, V: v.Scale(-1), M: 1}, Control{}, 2000)
	el = StateToElements(mu, back.R, back.V.Scale(-1))
	if tp := el.TimeToPeriapsis(); math.Abs(tp-2000) > 1 {
		t.Errorf("2000 s out on a hyperbola, time to periapsis %g", tp)
	}
	// Ellipse at apoapsis: half a period.
	el = NewElements(mu, 5e6, 0.3, 0, 0, 0, math.Pi)
	if tp := el.TimeToPeriapsis(); math.Abs(tp-el.Period()/2) > 1e-6 {
		t.Errorf("at apoapsis, time to periapsis %g, half period %g", tp, el.Period()/2)
	}
}

func TestAutopilotFliesToTheMoon(t *testing.T) {
	lf := FlyLunarTransfer(NewSolarSystem())
	for _, k := range []string{"transfer", "tli", "tlidone", "soi", "capture", "orbit"} {
		if !hasEvent(lf.Events, k) {
			t.Errorf("missing %q event", k)
		}
	}
	if !lf.Captured {
		t.Fatalf("not captured; events %v", lf.Events)
	}
	t.Logf("burn %.0f s, %.0f m/s; periselene %.1f km; lunar orbit e %.4f",
		lf.BurnEnd-lf.BurnStart, lf.DVSpent, (lf.Periselene-1.737e6)/1000, lf.Final.E)
}

func TestTelemetryInTheMoonsSOI(t *testing.T) {
	sys := NewSolarSystem()
	clock := NewClock(5e5)
	f := inOrbit(clock, sys.Earth, lunarStage, 200e3, 0)
	r := sys.Moon.Radius + 100e3
	vc := CircularVelocity(sys.Moon.Mu, r)
	f.changePrimary(sys.Moon, State{R: Vec3{r, 0, 0}, V: Vec3{0, vc, 0}, M: f.Vessel.Mass()})
	if ev := f.DrainEvents(); len(ev) != 1 || ev[0].Kind != "soi" {
		t.Fatalf("hand-over events %v", ev)
	}
	tel := f.Telemetry()
	moon, moonV := sys.Moon.StateAt(clock.Now())
	if tel.Primary != MoonID || tel.PrimaryRadius != sys.Moon.Radius || tel.BodyRadius != sys.Earth.Radius {
		t.Fatalf("primary %d radius %g, home radius %g", tel.Primary, tel.PrimaryRadius, tel.BodyRadius)
	}
	if tel.R.Sub(moon.Add(Vec3{r, 0, 0})).Norm() > 1e-3 || tel.V.Sub(moonV.Add(Vec3{0, vc, 0})).Norm() > 1e-9 {
		t.Errorf("world position off: %v", tel.R.Sub(moon))
	}
	if math.Abs(tel.Altitude-100e3) > 1e-6 || math.Abs(tel.Periapsis-100e3) > 1 {
		t.Errorf("altitude %g, periapsis %g; both should be above the Moon", tel.Altitude, tel.Periapsis)
	}
	if tel.MoonPos != moon {
		t.Error("the Moon is still drawn relative to Earth")
	}
	for _, p := range f.OrbitPath(16) {
		if d := p.Sub(moon).Norm(); math.Abs(d-r) > 1 {
			t.Fatalf("orbit path point %.0f m from the Moon, want %.0f", d, r)
		}
	}
	out := PackTelemetry(tel, make([]float64, TelemetryLen))
	if out[51] != MoonID || out[55] != sys.Moon.Radius || out[52] != moon.X {
		t.Errorf("packed primary %v radius %v x %v", out[51], out[55], out[52])
	}
}

func TestTargetIDs(t *testing.T) {
	f := NewFlight(NewSolarSystem().Earth, lunarStage)
	if !f.SetTargetID(MoonID) || f.Target == nil || f.Target.ID != MoonID {
		t.Fatal("could not target the Moon")
	}
	for _, id := range []int{SunID + 1, MarsID, 4, -1, 255} {
		if f.SetTargetID(id) || f.Target.ID != MoonID {
			t.Errorf("id %d accepted", id)
		}
	}
	if !f.SetTargetID(0) || f.Target != nil {
		t.Error("0 should clear the target")
	}
	f.SetMode(int(TransferAuto))
	if f.Mode == TransferAuto {
		t.Error("transfer autopilot armed with no target, on the pad")
	}
}

func TestWarpRampsDownBeforeTheBurn(t *testing.T) {
	sys := NewSolarSystem()
	clock := NewClock(0)
	f := inOrbit(clock, sys.Earth, lunarStage, 200e3, 0)
	f.SetTarget(sys.Moon)
	f.SetMode(int(TransferAuto))
	if f.Mode != TransferAuto {
		t.Fatalf("not armed: %v", f.DrainEvents())
	}
	f.SetWarpLevel(len(WarpLevels) - 1)
	for i := 0; i < 200000 && f.transfer.phase == transferWait; i++ {
		lead := f.transfer.burnStart - clock.Now()
		f.Update(0.02)
		if finite(lead) && clock.Warp() > math.Max(1, lead/burnLeadReal) {
			t.Fatalf("warp %g×, %g s before ignition", clock.Warp(), lead)
		}
		if f.transfer.phase == transferWait && f.WarpLevel() != len(WarpLevels)-1 {
			t.Fatalf("the ramp rewrote the warp request to level %d", f.WarpLevel())
		}
	}
	if f.transfer.phase != transferBurn || clock.Warp() > PhysicsWarpLimit {
		t.Fatalf("phase %d at warp %g×", f.transfer.phase, clock.Warp())
	}
}

// TestCondorFromThePadToTheMoon is the whole mission as a player flies it: the
// ascent autopilot to orbit, then the transfer autopilot to lunar orbit.
func TestCondorFromThePadToTheMoon(t *testing.T) {
	var condor Preset
	for _, p := range Presets() {
		if p.Name == "Condor" {
			condor = p
		}
	}
	if condor.Name == "" {
		t.Skip("no Condor preset")
	}
	f, _ := flyAscent(t, condor, 3000)
	if f.ascent != ascentDone {
		t.Fatal("ascent did not finish")
	}
	sys := f.Home
	moon := sys.Children[0]
	f.SetTarget(moon)
	f.SetMode(int(TransferAuto))
	if f.Mode != TransferAuto {
		t.Fatalf("transfer autopilot refused: %v", f.DrainEvents())
	}
	f.warpLevel = 5 // a request only: this loop ticks the clock itself
	var events []Event
	for f.Clock.Now() < 12*86400 && f.Phase == Flying && f.Mode == TransferAuto {
		f.Advance(f.Clock.Tick(2))
		events = append(events, f.DrainEvents()...)
	}
	if f.Body != moon || f.transfer.phase != transferDone {
		t.Fatalf("did not reach lunar orbit: body %s phase %d events %v", f.Body.Name, f.transfer.phase, events)
	}
	tel := f.Telemetry()
	t.Logf("lunar orbit %.0f × %.0f km, %.0f m/s left", tel.Periapsis/1000, tel.Apoapsis/1000, tel.DeltaV)
	if f.WarpLevel() != 0 {
		t.Errorf("warp request still level %d after arriving", f.WarpLevel())
	}
	if tel.Periapsis < 30e3 {
		t.Errorf("periapsis %.0f m is too low", tel.Periapsis)
	}
}

// TestCoastingHoldsAttitude: at full warp in lunar orbit the vessel must not
// swing round with the horizon several times a second.
func TestCoastingHoldsAttitude(t *testing.T) {
	sys := NewSolarSystem()
	clock := NewClock(5e5)
	f := inOrbit(clock, sys.Earth, lunarStage, 200e3, 0)
	r := sys.Moon.Radius + 100e3
	f.changePrimary(sys.Moon, State{R: Vec3{r, 0, 0}, V: Vec3{0, CircularVelocity(sys.Moon.Mu, r), 0}, M: f.Vessel.Mass()})
	f.Throttle = 0
	f.SetWarpLevel(len(WarpLevels) - 1)
	start := f.direction()
	for i := 0; i < 600; i++ {
		f.Update(1.0 / 60)
	}
	if clock.Warp() != WarpLevels[len(WarpLevels)-1] {
		t.Fatalf("warp %g", clock.Warp())
	}
	if turn := clampedAcos(start.Dot(f.direction())); turn > 1e-6 {
		t.Errorf("vessel turned %.1f° while coasting", turn*180/math.Pi)
	}
}
