package sim

import (
	"math"
	"testing"
)

func TestSessionSharesOneClock(t *testing.T) {
	s := NewSession(NewSolarSystem().Earth)
	a := s.Join(Presets()[0], 0)
	b := s.Join(Presets()[1], 0.4)
	for i := 0; i < 50; i++ {
		s.Update(0.02)
	}
	if a.Clock != b.Clock || math.Abs(s.Clock.Now()-1) > 1e-9 {
		t.Fatalf("clock not shared: now %.6f", s.Clock.Now())
	}
	if d := a.State.R.Sub(b.State.R).Norm(); d < 1e6 {
		t.Errorf("pads 0.4 rad apart should be far apart, got %.0f m", d)
	}
	ta, tb := a.Telemetry(), b.Telemetry()
	if math.Abs(ta.Altitude) > 1e-3 || math.Abs(tb.Altitude) > 1e-3 {
		t.Errorf("vessels should sit on their pads: %.4f m, %.4f m", ta.Altitude, tb.Altitude)
	}
}

func TestSessionWarpIsTheLowestVote(t *testing.T) {
	s := NewSession(NewSolarSystem().Earth)
	a := s.Join(Presets()[0], 0)
	b := s.Join(Presets()[0], 1)
	a.SetWarpLevel(len(WarpLevels) - 1)
	b.SetWarpLevel(4)
	s.Update(0.02)
	if s.WarpLevel() != 4 || s.Clock.Warp() != WarpLevels[4] {
		t.Fatalf("session warp level %d (%.0fx), want 4", s.WarpLevel(), s.Clock.Warp())
	}
	s.Leave(b)
	s.Update(0.02)
	if s.WarpLevel() != len(WarpLevels)-1 {
		t.Errorf("after the slow member leaves, warp level %d", s.WarpLevel())
	}
}

func TestSessionWarpDropsWhileAnyoneBurns(t *testing.T) {
	s := NewSession(NewSolarSystem().Earth)
	a := s.Join(Presets()[0], 0)
	b := s.Join(Presets()[0], 1)
	a.SetWarpLevel(len(WarpLevels) - 1)
	b.SetWarpLevel(len(WarpLevels) - 1)
	b.Launch()
	for i := 0; i < 50*15; i++ {
		s.Update(0.02)
	}
	if b.Phase != Flying {
		t.Fatalf("b should be flying, phase %d", b.Phase)
	}
	if s.Clock.Warp() > PhysicsWarpLimit {
		t.Errorf("warp %.0fx while a member is burning in the atmosphere", s.Clock.Warp())
	}
	if a.Phase != Prelaunch || math.Abs(a.Telemetry().Altitude) > 1e-3 {
		t.Errorf("idle member moved: phase %d alt %.3f", a.Phase, a.Telemetry().Altitude)
	}
}

func TestSessionReplaceKeepsTime(t *testing.T) {
	s := NewSession(NewSolarSystem().Earth)
	a := s.Join(Presets()[0], 0.2)
	for i := 0; i < 100; i++ {
		s.Update(0.02)
	}
	n := s.Replace(a, Presets()[2])
	if len(s.Flights) != 1 || s.Flights[0] != n || n.Clock != s.Clock || n.PadLongitude != a.PadLongitude {
		t.Fatal("replace should keep one flight on the same clock and pad")
	}
	if math.Abs(n.Telemetry().Time-2) > 1e-9 {
		t.Errorf("time reset on replace: %.3f", n.Telemetry().Time)
	}
}

func TestPackTelemetryLayout(t *testing.T) {
	f := NewFlightOn(NewClock(0), NewSolarSystem().Earth, Presets()[0], 0.3)
	out := PackTelemetry(f.Telemetry(), make([]float64, TelemetryLen))
	if out[0] != LayoutVersion || out[42] != f.Body.Radius || math.Abs(out[50]-0.3) > 1e-12 {
		t.Errorf("layout drifted: version %v radius %v pad %v", out[0], out[42], out[50])
	}
}
