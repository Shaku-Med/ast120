package sim

import "math"

// Telemetry is everything a HUD or renderer needs for one frame. Positions and
// velocities (R, V, debris, the orbit path) are in the world frame: centred on
// the home planet, non-rotating. Altitude, speeds and orbital elements are
// relative to the current primary.
type Telemetry struct {
	Time, MET, Countdown, Warp float64
	WarpLevel                  int
	Phase                      Phase
	Mode                       Mode
	AscentDone                 bool

	R, V, Dir      Vec3
	Mass, Throttle float64
	Pitch, Heading float64
	Stage, Stages  int
	StageFuel      float64 // fraction of the active stage's propellant left
	StackLength    float64

	Altitude, SurfaceSpeed, OrbitalSpeed, VerticalSpeed float64

	Elements                               Elements
	Apoapsis, Periapsis, Period, TimeToApo float64 // apsides as altitudes

	DynamicPressure, TWR, DeltaV, DeltaVSpent float64

	BodyRotation, BodyRadius float64
	PadLongitude             float64
	SunDir, MoonPos          Vec3
	Debris                   []Debris

	Primary       int  // body id of the current primary
	PrimaryPos    Vec3 // world position of the current primary
	PrimaryRadius float64

	Target                   int     // destination body id, 0 for none
	Window                   float64 // s until the departure burn point, NaN when no window
	TransferDV, TransferTime float64 // Hohmann Δv₁ and flight time, spec 4.7
	PhaseAngle, PhaseWant    float64 // rad, vessel to target now, and needed at the burn
	BurnTime                 float64 // s, departure burn length on the current stages
	TransferPhase            int
	ArrivalIn                float64 // s to closest approach on a transfer under way, NaN otherwise
}

func (f *Flight) Telemetry() Telemetry {
	b, s, v, home := f.Body, f.State, f.Vessel, f.Home
	now := f.Clock.Now()
	off, offV := b.OffsetFrom(home, now)
	el := StateToElements(b.Mu, s.R, s.V)
	up := s.R.Unit()
	craft := v.Craft()

	t := Telemetry{
		Time: now, Countdown: math.Max(f.countdown, 0), Warp: f.Clock.Warp(), WarpLevel: f.warpLevel,
		Phase: f.Phase, Mode: f.Mode, AscentDone: f.ascent == ascentDone,
		R: s.R.Add(off), V: s.V.Add(offV), Dir: f.direction(),
		Mass: s.M, Throttle: f.shownThrottle(), Pitch: f.Pitch, Heading: f.Heading,
		Stage: v.Active, Stages: len(v.Preset.Stages), StackLength: v.StackLength(),
		Altitude:      b.Altitude(s.R),
		SurfaceSpeed:  s.V.Sub(b.SurfaceVelocity(s.R)).Norm(),
		OrbitalSpeed:  s.V.Norm(),
		VerticalSpeed: s.V.Dot(up),
		Elements:      el,
		Apoapsis:      el.Apoapsis() - b.Radius,
		Periapsis:     el.Periapsis() - b.Radius,
		Period:        el.Period(),
		TimeToApo:     el.TimeToApoapsis(),

		DynamicPressure: DynamicPressure(b, s),
		DeltaV:          v.DeltaV(),
		BodyRotation:    wrap2pi(home.RotationRate * now),
		BodyRadius:      home.Radius,
		PadLongitude:    f.PadLongitude,
		Debris:          f.worldDebris(now),

		Primary: b.ID, PrimaryPos: off, PrimaryRadius: b.Radius,
		Window: math.NaN(), TransferDV: math.NaN(), TransferTime: math.NaN(),
		PhaseAngle: math.NaN(), PhaseWant: math.NaN(), BurnTime: math.NaN(),
		TransferPhase: f.TransferPhase(), ArrivalIn: f.ArrivalIn(),
	}
	if f.Target != nil {
		t.Target = f.Target.ID
	}
	if p, ok := f.TransferPlan(); ok {
		t.Window, t.TransferDV, t.TransferTime = p.Wait, p.Hohmann.DV1, p.Hohmann.Time
		t.PhaseAngle, t.PhaseWant, t.BurnTime = p.Phase, p.PhaseWant, f.burnTime(p.AimDV)
	}
	if f.Phase >= Flying {
		t.MET = now - f.launchTime
		t.DeltaVSpent = math.Max(0, f.dvAtLaunch-t.DeltaV)
	}
	if st := v.ActiveStage(); st.PropMass > 0 {
		t.StageFuel = v.Prop[v.Active] / st.PropMass
	}
	if v.Prop[v.Active] > 0 {
		t.TWR = craft.TWR(b, s, 1)
	}
	if home.Parent != nil {
		r, _ := home.StateAt(now)
		t.SunDir = r.Scale(-1).Unit()
	}
	if len(home.Children) > 0 {
		t.MoonPos, _ = home.Children[0].StateAt(now)
	}
	return t
}

// worldDebris returns the debris with positions moved into the world frame.
func (f *Flight) worldDebris(now float64) []Debris {
	if len(f.Debris) == 0 {
		return nil
	}
	out := make([]Debris, len(f.Debris))
	for i, d := range f.Debris {
		if d.Body != nil && d.Body != f.Home {
			off, offV := d.Body.OffsetFrom(f.Home, now)
			d.State.R, d.State.V = d.State.R.Add(off), d.State.V.Add(offV)
		}
		out[i] = d
	}
	return out
}

// OrbitPath samples the current conic for drawing. Escape trajectories are cut
// off at the sphere of influence.
func (f *Flight) OrbitPath(n int) []Vec3 {
	b, s := f.Body, f.State
	el := StateToElements(b.Mu, s.R, s.V)
	if n < 2 || !finite(el.P) || el.P <= 0 {
		return nil
	}
	lo, hi := 0.0, 2*math.Pi
	if el.E >= 1 {
		limit := math.Acos(-1/el.E) - 1e-3
		if finite(b.SOI) {
			if c := (el.P/b.SOI - 1) / el.E; c > -1 && c < 1 {
				limit = math.Min(limit, math.Acos(c))
			}
		}
		lo, hi = -limit, limit
	}
	off, _ := b.OffsetFrom(f.Home, f.Clock.Now())
	pts := make([]Vec3, n)
	for i := range pts {
		el.TrueAnomaly = lo + (hi-lo)*float64(i)/float64(n-1)
		p, _ := el.State()
		pts[i] = p.Add(off)
	}
	return pts
}

// shownThrottle is what the engine is doing right now, so the flame and the
// sound cut out during the coast after staging.
func (f *Flight) shownThrottle() float64 {
	if f.relighting && f.Clock.Now() < f.relight {
		return 0
	}
	return f.Throttle
}
